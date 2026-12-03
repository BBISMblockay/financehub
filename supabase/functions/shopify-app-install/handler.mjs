// Shopify-initiated install of SILO's PUBLIC app: the App URL and its OAuth
// callback. PUBLIC (verify_jwt off): Shopify's signature is the only
// authentication, and nothing is trusted before it verifies.
//
//   launch   (?shop&hmac&timestamp[&host]) -> verify -> start OAuth at once
//   callback (?code&state&shop&hmac...)    -> verify -> exchange -> park the
//            token under a one-time claim -> /v2/shopify-install.html#claim=
//
// Design and the reasons for each step: scripts/lib/shopify-install-lib.mjs.
// The handler takes its collaborators as arguments so node can execute it
// (scripts/tests/shopify-install.test.mjs); index.ts wires the real ones.
import { normalizeShopDomain, verifyOAuthHmac, PUBLIC_SCOPES, exchangeOAuthCode } from './shopify-auth-lib.mjs';
import {
  installRequestKind, launchIsFresh, newClaimToken, hashClaim, claimRedirect, errorRedirect,
  BILLING_WEBHOOK_TOPICS, billingWebhookUrl,
} from './shopify-install-lib.mjs';

/** How long one webhook registration may take before it is abandoned. */
export const WEBHOOK_TIMEOUT_MS = 5000;

/** AbortSignal.timeout where the runtime has it, nothing where it does not --
 *  a missing signal costs a bounded call, never an error. */
function abortAfter(ms) {
  try { return AbortSignal.timeout(ms); } catch { return undefined; }
}

/** Subscribe this store to the billing topics, one Admin API call per topic.
 *
 *  Shop-specific, because an app on the legacy install flow may not declare
 *  app-specific subscriptions (see BILLING_WEBHOOK_TOPICS). Idempotent by
 *  Shopify's own behaviour: re-registering a topic at the same address comes
 *  back as a userError saying the address is taken, which is the state we
 *  wanted, so it is counted as registered rather than as a failure -- a
 *  reinstall must not end up reporting a problem that is not one.
 *
 *  Returns what happened per topic. The caller never fails an install on it. */
export async function registerBillingWebhooks({ shop, accessToken, apiVersion, callbackUrl, fetchImpl, timeoutMs = WEBHOOK_TIMEOUT_MS }) {
  const out = {};
  for (const topic of BILLING_WEBHOOK_TOPICS) {
    try {
      const res = await fetchImpl(`https://${shop}/admin/api/${apiVersion}/graphql.json`, {
        method: 'POST',
        signal: abortAfter(timeoutMs),
        headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': accessToken },
        body: JSON.stringify({
          query: `mutation($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) {
            webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) {
              webhookSubscription { id }
              userErrors { field message }
            }
          }`,
          variables: { topic, sub: { callbackUrl, format: 'JSON' } },
        }),
      });
      if (!res.ok) { out[topic] = 'http_error'; continue; }
      const body = await res.json();
      const r = body?.data?.webhookSubscriptionCreate;
      if (r?.webhookSubscription?.id) { out[topic] = 'created'; continue; }
      const errs = Array.isArray(r?.userErrors) ? r.userErrors : [];
      // "Address for this topic has already been taken" -- already subscribed.
      out[topic] = errs.some((e) => /already been taken|already exists/i.test(e?.message || ''))
        ? 'already' : 'refused';
    } catch { out[topic] = 'unreachable'; }
  }
  return out;
}

/** Run work that must not delay the response. Supabase's runtime keeps a
 *  promise alive past the handler when it is handed one; without that, the
 *  work is simply started and its result ignored -- which is the right
 *  trade here, because nothing depends on these webhooks arriving. */
function defaultWaitUntil(promise) {
  const w = globalThis.EdgeRuntime?.waitUntil;
  if (typeof w === 'function') { try { w.call(globalThis.EdgeRuntime, promise); return; } catch { /* fall through */ } }
  promise.catch(() => {});
}

/** How long a parked install waits for an admin to claim it. */
export const PENDING_TTL_MS = 24 * 60 * 60 * 1000;

export function createInstallHandler({ env, db, fetchImpl, now = () => Date.now(), waitUntil = defaultWaitUntil }) {
  const clientId = env.SHOPIFY_PUBLIC_CLIENT_ID;
  const clientSecret = env.SHOPIFY_PUBLIC_CLIENT_SECRET;
  const appUrl = env.SILO_APP_URL || 'https://silo-baseballism.com';
  const selfUrl = env.SHOPIFY_INSTALL_CALLBACK_URL;
  const apiVersion = env.SHOPIFY_API_VERSION || '2025-01';
  const go = (location) => new Response(null, { status: 302, headers: { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
  const fail = (code) => go(errorRedirect(appUrl, code));

  return async function handle(req) {
    if (req.method !== 'GET') return new Response('Method not allowed', { status: 405 });
    if (!clientId || !clientSecret || !selfUrl) return fail('not_configured');

    const params = new URL(req.url).searchParams;
    const kind = installRequestKind(params);
    if (kind === 'invalid') return fail('invalid_request');
    const shop = normalizeShopDomain(params.get('shop'));
    if (!shop) return fail('invalid_request');
    // Nothing below this line runs for a request Shopify did not sign.
    if (!(await verifyOAuthHmac(params, clientSecret))) return fail('invalid_signature');

    // Opportunistic tidy; a failure here never blocks an install.
    try { await db.rpc('shopify_purge_expired_installs'); } catch { /* ignore */ }

    if (kind === 'launch') {
      if (!launchIsFresh(params.get('timestamp'), now())) return fail('stale_launch');
      const nonce = crypto.randomUUID();
      const { error } = await db.from('shopify_install_states').insert({ nonce, shop_domain: shop });
      if (error) return fail('save_failed');
      const authorize = new URL(`https://${shop}/admin/oauth/authorize`);
      authorize.searchParams.set('client_id', clientId);
      authorize.searchParams.set('scope', PUBLIC_SCOPES.join(','));
      authorize.searchParams.set('redirect_uri', selfUrl);
      authorize.searchParams.set('state', nonce);
      return go(authorize.toString());
    }

    // callback
    // Consume the state in ONE statement and continue only if this request
    // is the one that deleted it: a separate read and delete would let a
    // failed delete, or a second request racing the first, exchange again.
    const { data: consumed, error: consumeErr } = await db.from('shopify_install_states')
      .delete().eq('nonce', params.get('state')).gt('expires_at', new Date(now()).toISOString())
      .select('nonce, shop_domain');
    if (consumeErr || !Array.isArray(consumed) || consumed.length !== 1) return fail('invalid_or_expired_state');
    const stateRow = consumed[0];
    if (stateRow.shop_domain !== shop) return fail('shop_mismatch');

    // expiring=1, and a refresh token stored beside the access token: see
    // exchangeOAuthCode. Without it Shopify hands back a non-expiring token
    // that every Admin API call then refuses.
    let minted;
    try {
      minted = await exchangeOAuthCode({
        shop, clientId, clientSecret, code: params.get('code'), fetchImpl, now: now(),
      });
    } catch { return fail('token_exchange_failed'); }
    const accessToken = minted.accessToken;

    let shopInfo = {};
    try {
      const res = await fetchImpl(`https://${shop}/admin/api/${apiVersion}/shop.json`, {
        headers: { 'X-Shopify-Access-Token': accessToken },
      });
      if (res.ok) shopInfo = (await res.json())?.shop ?? {};
    } catch { /* the name is cosmetic; the install still proceeds */ }

    const claim = newClaimToken();
    // One parked token per store, newest wins (shop_domain is unique): a
    // reinstall replaces the earlier token, so an older claim link cannot
    // later write a revoked token over the live one.
    const { error: parkErr } = await db.from('shopify_pending_installs').upsert({
      claim_hash: await hashClaim(claim),
      shop_domain: shop,
      access_token: accessToken,
      refresh_token: minted.refreshToken,
      token_expires_at: minted.expiresAt,
      refresh_token_expires_at: minted.refreshTokenExpiresAt,
      scopes_granted: minted.scopes,
      shop_name: shopInfo.name ?? null,
      shop_currency: shopInfo.currency ?? null,
      created_at: new Date(now()).toISOString(),
      expires_at: new Date(now() + PENDING_TTL_MS).toISOString(),
    }, { onConflict: 'shop_domain' });
    if (parkErr) return fail('save_failed');

    // Billing webhooks, best effort and OFF the response path. Two rules, and
    // the install state is why both matter: the callback has already consumed
    // its single-use state row, so a request that dies here cannot be retried
    // -- the merchant would have to start the install again. So this runs
    // only once the token is parked (the install is already recoverable by
    // then: the claim link is all that is left), and it is never awaited, so
    // a Shopify endpoint that simply never answers cannot hold the redirect
    // open. Each call is bounded as well, in case the runtime does wait.
    const hookUrl = billingWebhookUrl(selfUrl, env.SHOPIFY_BILLING_WEBHOOK_URL);
    if (hookUrl) {
      waitUntil(registerBillingWebhooks({
        shop, accessToken, apiVersion, callbackUrl: hookUrl, fetchImpl,
        timeoutMs: WEBHOOK_TIMEOUT_MS,
      }).then((result) => console.log('billing webhooks', shop, JSON.stringify(result)),
        (e) => console.log('billing webhooks failed', shop, String(e))));
    }
    return go(claimRedirect(appUrl, claim));
  };
}
