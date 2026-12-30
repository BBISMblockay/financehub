// Shopify authorization rules shared by every place SILO talks to Shopify:
// the OAuth start/callback, the Dev Dashboard connect function, the privacy
// (GDPR) webhook, the Test button and every sync entry point.
//
// One file, copied BYTE-IDENTICAL into each function directory that needs it
// (each edge function deploys its own directory) and into scripts/lib for the
// node syncs. scripts/tests/shopify-auth.test.mjs fails if any copy drifts.
// Pure: no Deno or node globals beyond fetch and Web Crypto, both present in
// Node 18+ and in Deno.
//
// THREE WAYS A SHOPIFY CONNECTION GETS ITS TOKEN (shopify_connections.auth_method):
//   'oauth'              Connect with Shopify -- an offline token that never
//                        expires, issued to one of SILO's two Shopify apps.
//   'manual_token'       a shpat_ token pasted from a legacy custom app. Shopify
//                        stopped letting stores create those on 2026-01-01;
//                        existing ones keep working.
//   'client_credentials' the store's own Dev Dashboard app. SILO holds its
//                        client id + secret (shopify_client_credentials,
//                        service role only) and mints a 24-hour token, which
//                        works only when the app and the store belong to the
//                        same Shopify organization.
// NULL is a connection made before this column existed: it behaves as a
// stored token, exactly as it always has.

/** A shop's myshopify.com domain, or null. Accepts "bat-nutz" or
 *  "bat-nutz.myshopify.com" (any case); refuses anything else, because the
 *  domain is put into a URL SILO then sends a secret to. */
export function normalizeShopDomain(input) {
  let s = String(input ?? '').trim().toLowerCase();
  s = s.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!s) return null;
  if (!s.includes('.')) s = `${s}.myshopify.com`;
  return /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(s) ? s : null;
}

/** May this caller connect a store for this company? Same rule as
 *  google-oauth-lib's mayConnect: a disabled account never may (deactivation
 *  keeps memberships), then the membership role, then the legacy profile role
 *  for the active company. Any lookup error refuses. */
export function mayConnect({ profile, profileError, membership, membershipError, companyId }) {
  if (profileError || membershipError) return false;
  if (!profile || profile.is_active !== true) return false;
  if (membership) return ['owner_admin', 'admin'].includes(String(membership.role));
  return profile.active_company_id === companyId
    && ['owner', 'admin', 'executive'].includes(String(profile.role));
}

// ── SILO's two Shopify apps ─────────────────────────────────────────────────
// 'legacy': the original app, CUSTOM-distributed to Baseballism's Shopify
//   organization -- no other store can install it (reproduced 2026-09-27).
// 'public': SILO's public (unlisted) app. Only development stores can install
//   it until Shopify approves it.
// Connect uses the public app once SHOPIFY_PUBLIC_CLIENT_ID is set, and the
// legacy one until then; the callback verifies with whichever app the state
// row says started the flow. Existing connections are unaffected either way:
// an offline token keeps working whatever the env says.

/** What the public app asks for: what SILO actually uses, nothing else.
 *  Shopify's review rejects an app asking for scopes it does not use, so this
 *  list and the listing copy have to agree. read_all_orders is deliberately
 *  absent until Shopify grants it -- without it a store's history stops at 60
 *  days, which the Test button reports (fullHistory). */
export const PUBLIC_SCOPES = [
  'read_orders',
  'read_customers',
  'read_products',
  'read_inventory',
  'read_locations',
  'read_shopify_payments_payouts',
  'read_draft_orders',
  'read_reports',
  'read_publications',
  // The one WRITE (Blake 2026-11-30, when the public app was configured):
  // SILO creates affiliate discount codes in the store itself
  // (affiliate-invite/shopify-codes.mjs, CODE_SCOPE). Without it a new
  // tenant's affiliate codes have to be made by hand, so it goes in the first
  // submission and the listing copy says so rather than claiming the app
  // changes nothing.
  'write_discounts',
];

/** Which app starts a new Connect flow, given the env.
 *
 *  SHOPIFY_CONNECT_APP pins the choice. It exists for the window between
 *  setting the public app's keys (needed to test the install on a development
 *  store) and Shopify approving it: in that window an UNAPPROVED public app
 *  can only be installed by development stores, so a live store pressing
 *  "Connect with Shopify" -- a reconnect of an existing tenant -- would be
 *  refused by Shopify. Set it to 'legacy' while the app is in review, then
 *  remove it. Unset it means "prefer the public app once its keys are set",
 *  which is the end state and the behaviour before this flag existed.
 *
 *  It only picks which app STARTS a flow. Connections already issued hold
 *  their own offline tokens and are not affected either way. */
export function chooseOAuthApp(env) {
  const pub = String(env?.SHOPIFY_PUBLIC_CLIENT_ID ?? '').trim();
  const pubSecret = String(env?.SHOPIFY_PUBLIC_CLIENT_SECRET ?? '').trim();
  const legacy = String(env?.SHOPIFY_CLIENT_ID ?? '').trim();
  const legacySecret = String(env?.SHOPIFY_CLIENT_SECRET ?? '').trim();
  const publicApp = pub && pubSecret ? { app: 'public', clientId: pub, clientSecret: pubSecret } : null;
  const legacyApp = legacy && legacySecret ? { app: 'legacy', clientId: legacy, clientSecret: legacySecret } : null;

  // An explicit pin wins, and a pin to an app that is not configured is a
  // misconfiguration, not a reason to quietly use the other one: a silent
  // fallback here would send live stores to the unapproved app, which is the
  // single thing this flag exists to prevent.
  const pinned = String(env?.SHOPIFY_CONNECT_APP ?? '').trim().toLowerCase();
  if (pinned === 'legacy') return legacyApp;
  if (pinned === 'public') return publicApp;
  // A pin nobody recognises is a TYPO, and falling through to the default
  // would resolve it to the public app -- the one outcome the pin exists to
  // prevent. `SHOPIFY_CONNECT_APP=legcay` must refuse, not silently send a
  // live store's reconnect to an app Shopify has not approved.
  if (pinned) return null;

  return publicApp ?? legacyApp;
}

/** The credentials of a named app, or null. A state row with no app is a
 *  flow started before this column existed: the legacy app. */
export function appCredentials(env, app) {
  const which = app === 'public' ? 'public' : 'legacy';
  const id = String((which === 'public' ? env?.SHOPIFY_PUBLIC_CLIENT_ID : env?.SHOPIFY_CLIENT_ID) ?? '').trim();
  const secret = String((which === 'public' ? env?.SHOPIFY_PUBLIC_CLIENT_SECRET : env?.SHOPIFY_CLIENT_SECRET) ?? '').trim();
  return id && secret ? { app: which, clientId: id, clientSecret: secret } : null;
}

/** Every app secret configured, for verifying a webhook whose app is unknown. */
export function allAppSecrets(env) {
  return [env?.SHOPIFY_PUBLIC_CLIENT_SECRET, env?.SHOPIFY_CLIENT_SECRET]
    .map((s) => String(s ?? '').trim())
    .filter(Boolean);
}

// ── Signatures ──────────────────────────────────────────────────────────────

async function hmacSha256(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, typeof message === 'string' ? enc.encode(message) : message));
}

function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function toHex(bytes) {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function toBase64(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

/** The `hmac` on an OAuth callback query: hex HMAC-SHA256 of every other
 *  parameter, sorted and joined with &. */
export async function verifyOAuthHmac(params, secret) {
  const hmac = params.get('hmac');
  if (!hmac || !secret) return false;
  const pairs = [];
  params.forEach((v, k) => { if (k !== 'hmac' && k !== 'signature') pairs.push(`${k}=${v}`); });
  pairs.sort();
  return constantTimeEqual(toHex(await hmacSha256(secret, pairs.join('&'))), hmac);
}

/** X-Shopify-Hmac-Sha256 on a webhook: base64 HMAC-SHA256 of the RAW body.
 *  Returns true if any configured app secret signed it. */
export async function verifyWebhookHmac(rawBody, header, secrets) {
  const got = String(header ?? '').trim();
  if (!got || !secrets?.length) return false;
  for (const secret of secrets) {
    if (constantTimeEqual(toBase64(await hmacSha256(secret, rawBody)), got)) return true;
  }
  return false;
}

/** Which of SILO's apps signed this webhook ('public' / 'legacy'), or null.
 *  The privacy webhooks act per app: an uninstall of one app must not erase
 *  data SILO still holds for the same store through another connection. */
export async function webhookSigningApp(rawBody, header, env) {
  for (const app of ['public', 'legacy']) {
    const creds = appCredentials(env, app);
    if (creds && await verifyWebhookHmac(rawBody, header, [creds.clientSecret])) return app;
  }
  return null;
}

// ── Client-credentials tokens (the store's own Dev Dashboard app) ───────────

export class ShopifyTokenError extends Error {
  constructor(message, { status = null, sameOrgRefusal = false } = {}) {
    super(message);
    this.name = 'ShopifyTokenError';
    this.status = status;
    this.sameOrgRefusal = sameOrgRefusal;
  }
}

/** Mint a 24-hour Admin API token from a Dev Dashboard app's client id and
 *  secret. The secret never appears in an error message. */
export async function mintClientCredentialsToken({ shop, clientId, clientSecret, fetchImpl = fetch, now = Date.now() }) {
  const domain = normalizeShopDomain(shop);
  if (!domain) throw new ShopifyTokenError('Not a myshopify.com domain');
  if (!clientId || !clientSecret) throw new ShopifyTokenError('Client ID and client secret are both required');
  const res = await fetchImpl(`https://${domain}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }).toString(),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  if (!res.ok || !json?.access_token) {
    const raw = String(json?.error_description || json?.error || json?.errors || text || '');
    // Classify BEFORE redacting: redaction rewrites the text it matches.
    const sameOrg = /cannot be performed on this shop|client credentials/i.test(raw);
    const detail = raw.replaceAll(clientSecret, '[redacted]').slice(0, 300);
    throw new ShopifyTokenError(
      sameOrg
        ? 'Shopify refused: the app must be created in the SAME Shopify organization as this store (Dev Dashboard, while signed in to the store owner\'s organization).'
        : `Shopify refused the client ID/secret (${res.status}${detail ? `: ${detail}` : ''})`,
      { status: res.status, sameOrgRefusal: sameOrg },
    );
  }
  const seconds = Number(json.expires_in) > 0 ? Number(json.expires_in) : 86399;
  return {
    accessToken: json.access_token,
    expiresAt: new Date(now + seconds * 1000).toISOString(),
    scopes: String(json.scope ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  };
}

/**
 * Exchange an authorization code for an EXPIRING offline token.
 *
 * `expiring=1` is the whole point: Shopify stopped accepting non-expiring
 * Admin API tokens from new public apps, and a token minted without it comes
 * back looking fine and then fails every Admin API call with "Non-expiring
 * access tokens are no longer accepted" (measured live 2026-11-30 on the
 * public app's first install). The default is `0`, so leaving it out is the
 * bug, not an omission.
 *
 * Returns the 1-hour access token AND the 90-day refresh token that replaces
 * it; both have to be stored or the connection dies in an hour with no way
 * back but a reinstall.
 */
export async function exchangeOAuthCode({ shop, clientId, clientSecret, code, fetchImpl = fetch, now = Date.now() }) {
  const domain = normalizeShopDomain(shop);
  if (!domain) throw new ShopifyTokenError('Not a myshopify.com domain');
  if (!clientId || !clientSecret) throw new ShopifyTokenError('Client ID and client secret are both required');
  if (!code) throw new ShopifyTokenError('No authorization code to exchange');
  const res = await fetchImpl(`https://${domain}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code, expiring: '1' }).toString(),
  });
  return readTokenResponse(res, { clientSecret, now, what: 'exchange the authorization code' });
}

/**
 * Swap a NON-EXPIRING offline token for an expiring one, server to server.
 *
 * Shopify's migration path for tokens already issued
 * (shopify.dev/docs/apps/build/authentication-authorization/
 *  migrate-to-expiring-offline-access-tokens, "Migrate all installations at
 * once"). No merchant, no reinstall, no user session: the old token is the
 * subject of the exchange.
 *
 * TWO THINGS MAKE THIS DANGEROUS, and both are why nothing calls it on a
 * schedule:
 *   1. The swap is PERMANENT. Shopify's words: migration "permanently
 *      invalidates the old token for GraphQL Admin API and REST Admin API
 *      requests". If the new pair is not stored, the store is dead until it
 *      reinstalls.
 *   2. The new token lasts an hour, so EVERY consumer of that connection must
 *      be able to refresh it -- which means the issuing app's client id and
 *      secret have to be configured wherever the connection is read, not just
 *      where it was migrated. scripts/shopify-migrate-offline-tokens.mjs
 *      refuses to run until that is true.
 *
 * Shopify keeps the old token usable as the subject of a REPEAT of the same
 * exchange for seven days, which is the recovery path for a lost response.
 */
export async function exchangeNonExpiringOfflineToken({ shop, clientId, clientSecret, token, fetchImpl = fetch, now = Date.now() }) {
  const domain = normalizeShopDomain(shop);
  if (!domain) throw new ShopifyTokenError('Not a myshopify.com domain');
  if (!clientId || !clientSecret) throw new ShopifyTokenError('Client ID and client secret are both required');
  if (!token) throw new ShopifyTokenError('No non-expiring token to exchange');
  const res = await fetchImpl(`https://${domain}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      client_id: clientId,
      client_secret: clientSecret,
      subject_token: token,
      subject_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token',
      requested_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token',
      // Without this the exchange returns ANOTHER non-expiring token, which
      // is the one outcome that makes the whole call pointless.
      expiring: '1',
    }).toString(),
  });
  return readTokenResponse(res, { clientSecret, now, what: 'exchange the non-expiring token' });
}

/** Trade a refresh token for a new access token. Shopify rotates the refresh
 *  token on every use, so the response's refresh token must be stored too. */
export async function refreshOAuthToken({ shop, clientId, clientSecret, refreshToken, fetchImpl = fetch, now = Date.now() }) {
  const domain = normalizeShopDomain(shop);
  if (!domain) throw new ShopifyTokenError('Not a myshopify.com domain');
  if (!clientId || !clientSecret) throw new ShopifyTokenError('Client ID and client secret are both required');
  if (!refreshToken) throw new ShopifyTokenError('No refresh token stored for this connection');
  const res = await fetchImpl(`https://${domain}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      client_id: clientId, client_secret: clientSecret, grant_type: 'refresh_token', refresh_token: refreshToken,
    }).toString(),
  });
  return readTokenResponse(res, { clientSecret, now, what: 'refresh the access token' });
}

/** Shared parsing for both OAuth token calls. The client secret never appears
 *  in an error message. */
async function readTokenResponse(res, { clientSecret, now, what }) {
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  if (!res.ok || !json?.access_token) {
    const raw = String(json?.error_description || json?.error || json?.errors || text || '');
    const detail = raw.replaceAll(clientSecret, '[redacted]').slice(0, 300);
    throw new ShopifyTokenError(`Shopify refused to ${what} (${res.status}${detail ? `: ${detail}` : ''})`, { status: res.status });
  }
  // A response with no expires_in is a NON-expiring token: Shopify ignored
  // `expiring=1`, or the app predates the change. Say so rather than storing
  // a token that will be refused on first use.
  const seconds = Number(json.expires_in);
  if (!(seconds > 0)) {
    throw new ShopifyTokenError('Shopify returned a non-expiring token, which the Admin API no longer accepts.');
  }
  const refreshSeconds = Number(json.refresh_token_expires_in);
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token ?? null,
    expiresAt: new Date(now + seconds * 1000).toISOString(),
    refreshTokenExpiresAt: refreshSeconds > 0 ? new Date(now + refreshSeconds * 1000).toISOString() : null,
    scopes: String(json.scope ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  };
}

/** Refresh margin: a token with less than this left is replaced, so a sync
 *  that runs for an hour never outlives its token. Sized for the 24-hour
 *  client-credentials token. */
export const TOKEN_REFRESH_MARGIN_MS = 2 * 60 * 60 * 1000;

/**
 * Refresh margin for an expiring OAuth token, which lasts ONE HOUR.
 *
 * It cannot be the 2-hour margin above: a token that lives an hour is always
 * inside a two-hour window, so every single use would rotate it -- a refresh
 * per API call, and a rotating refresh token spent as fast as it is issued.
 * Ten minutes leaves fifty of runway on a freshly minted token.
 */
export const OAUTH_TOKEN_REFRESH_MARGIN_MS = 10 * 60 * 1000;

/** How long a stored token must have left before it is used as-is. */
export function tokenRefreshMargin(connection) {
  return connection?.auth_method === 'oauth' ? OAUTH_TOKEN_REFRESH_MARGIN_MS : TOKEN_REFRESH_MARGIN_MS;
}

/**
 * Does this stored token need replacing before use?
 *
 * An OAuth connection qualifies ONLY once it carries a refresh token. Every
 * connection made before expiring tokens existed has none, so this stays
 * false for them and they keep working exactly as they did -- which is the
 * whole reason the refresh token, not `auth_method`, is the test.
 */
export function tokenNeedsRefresh(connection, now = Date.now()) {
  const kind = connection?.auth_method;
  if (kind !== 'client_credentials' && !(kind === 'oauth' && connection?.refresh_token)) return false;
  if (!connection.access_token) return true;
  const exp = Date.parse(connection.token_expires_at ?? '');
  return !Number.isFinite(exp) || exp - now < tokenRefreshMargin(connection);
}

/** Everything that says how a store is signed in to. Read together or not at
 *  all: a token from one app cannot be renewed with another app's keys. */
const STORED_AUTHORIZATION = 'auth_method, oauth_app, access_token, token_expires_at, refresh_token, refresh_token_expires_at';

/**
 * The token to use for this connection, minting a fresh one first when it is
 * near expiry. Two kinds qualify:
 *
 *   - client_credentials: a 24-hour token re-minted from the store's own app
 *     credentials, as it has always worked.
 *   - oauth WITH a refresh token: a public-app install whose 1-hour access
 *     token is traded for a new one. `env` carries the public app's
 *     credentials, the same shape `chooseOAuthApp` takes, because the refresh
 *     call needs the client secret of the app that issued the token.
 *
 * `admin` must be a SERVICE-ROLE client: the client secret is readable by
 * nothing else. Writes the new token back to the row and onto `connection`.
 * Every other connection is returned untouched -- this is a no-op for a
 * pre-expiring-token OAuth connection or a pasted token.
 */
export async function ensureShopifyAccessToken(admin, connection, { fetchImpl = fetch, now = Date.now(), env = null } = {}) {
  if (!tokenNeedsRefresh(connection, now)) return connection?.access_token ?? null;

  if (connection.auth_method === 'oauth') {
    // THE ISSUING APP'S credentials, not the public app's. A refresh is signed
    // by the app that granted the token, so a legacy-app connection refreshed
    // with the public app's secret is refused by Shopify -- and `oauth_app`
    // null means a flow started before that column existed, which is legacy.
    const which = connection.oauth_app === 'public' ? 'public' : 'legacy';
    const creds = appCredentials(env, which);
    if (!creds) {
      // Fail loudly, naming the app. Falling through to the client-credentials
      // branch would report "no stored app credentials" and send someone to
      // reconnect a connection that is fine; the missing thing is a server
      // secret, and WHICH secret is the whole answer.
      throw new ShopifyTokenError(
        `This store's token needs refreshing, but the ${which} app's credentials are not configured on the server `
        + `(${which === 'public' ? 'SHOPIFY_PUBLIC_CLIENT_ID / SHOPIFY_PUBLIC_CLIENT_SECRET' : 'SHOPIFY_CLIENT_ID / SHOPIFY_CLIENT_SECRET'}).`);
    }
    let minted;
    try {
      minted = await refreshOAuthToken({
        shop: connection.shop_domain,
        clientId: creds.clientId,
        clientSecret: creds.clientSecret,
        refreshToken: connection.refresh_token,
        fetchImpl,
        now,
      });
    } catch (refusal) {
      // A sync reads every store when it starts and can reach this one an hour
      // later. Connecting the store again meanwhile retires the token we hold
      // at once, and the row has the live one. Start over from the whole
      // row, only if it has changed: the store may have come back through
      // another app, or with a token that never expires.
      if (!(refusal instanceof ShopifyTokenError)) throw refusal;
      const { data: current } = await admin
        .from('shopify_connections').select(STORED_AUTHORIZATION).eq('id', connection.id).maybeSingle();
      if (!current?.access_token || current.access_token === connection.access_token) throw refusal;
      Object.assign(connection, current);
      return ensureShopifyAccessToken(admin, connection, { fetchImpl, now, env });
    }
    const patch = {
      access_token: minted.accessToken,
      token_expires_at: minted.expiresAt,
      // Shopify rotates the refresh token on every use. Keeping the old one
      // because the response omitted it would strand the connection.
      refresh_token: minted.refreshToken ?? connection.refresh_token,
      refresh_token_expires_at: minted.refreshTokenExpiresAt ?? connection.refresh_token_expires_at ?? null,
    };
    // COMPARE AND SWAP on the refresh token we started from.
    //
    // The nightly sync, a page and a discount-code write can all hold the
    // same connection at once. Writing by id alone, a slow worker's response
    // landing last would put a RETIRED token pair back over a newer one that
    // other workers are already using, and the next refresh then fails with
    // a connection that looked healthy. Matching on the old refresh token
    // means only the worker whose starting point is still current can write.
    const { data: swapped, error: updErr } = await admin
      .from('shopify_connections')
      .update(patch)
      .eq('id', connection.id)
      .eq('refresh_token', connection.refresh_token)
      .select('id');
    if (updErr) throw new ShopifyTokenError(`Refreshed the token but could not store it: ${updErr.message}`);

    if (!Array.isArray(swapped) || swapped.length === 0) {
      // Someone else rotated first. Their pair is the live one; ours is spent
      // either way, so take theirs rather than overwrite it.
      const { data: fresh, error: readErr } = await admin
        .from('shopify_connections')
        .select(STORED_AUTHORIZATION)
        .eq('id', connection.id)
        .maybeSingle();
      if (readErr || !fresh?.access_token) {
        throw new ShopifyTokenError('Another request rotated this store\'s token and the new one could not be read.');
      }
      Object.assign(connection, fresh);
      return fresh.access_token;
    }

    Object.assign(connection, patch);
    return minted.accessToken;
  }

  const { data: cred, error } = await admin
    .from('shopify_client_credentials')
    .select('client_id, client_secret')
    .eq('connection_id', connection.id)
    .maybeSingle();
  if (error) throw new ShopifyTokenError(`Could not read the stored app credentials: ${error.message}`);
  if (!cred) throw new ShopifyTokenError('This connection has no stored app credentials -- reconnect it in Integrations.');
  const minted = await mintClientCredentialsToken({
    shop: connection.shop_domain, clientId: cred.client_id, clientSecret: cred.client_secret, fetchImpl, now,
  });
  const { error: updErr } = await admin
    .from('shopify_connections')
    .update({ access_token: minted.accessToken, token_expires_at: minted.expiresAt })
    .eq('id', connection.id);
  if (updErr) throw new ShopifyTokenError(`Minted a token but could not store it: ${updErr.message}`);
  connection.access_token = minted.accessToken;
  connection.token_expires_at = minted.expiresAt;
  return minted.accessToken;
}

/** Does this store let SILO read its whole order history? Without
 *  read_all_orders Shopify returns only the last 60 days of orders, with no
 *  error -- so an import silently starts two months ago. */
export function hasFullOrderHistory(scopesGranted) {
  return Array.isArray(scopesGranted) && scopesGranted.includes('read_all_orders');
}

// ── Privacy (GDPR) webhooks ─────────────────────────────────────────────────

export const COMPLIANCE_TOPICS = ['customers/data_request', 'customers/redact', 'shop/redact'];

/**
 * What a compliance webhook asks SILO to do, from its topic and payload.
 * SILO holds a customer's name, email and Shopify id on shopify_orders and
 * shopify_draft_orders -- nothing else about a person. So:
 *   customers/data_request -> record it; a person answers (nothing is sent
 *                             automatically, and there is no endpoint to send to)
 *   customers/redact       -> blank those three fields on that customer's
 *                             orders and on the orders Shopify lists
 *   shop/redact            -> blank them for every order of the shop, and
 *                             delete the shop's stored app credentials/token
 * Sales figures are not personal data and are kept.
 */
export function planCompliance(topic, payload) {
  const shop = normalizeShopDomain(payload?.shop_domain);
  if (!COMPLIANCE_TOPICS.includes(topic)) return { action: 'ignore', reason: `unknown topic ${topic}` };
  if (!shop) return { action: 'ignore', reason: 'payload has no myshopify.com shop_domain' };
  if (topic === 'customers/data_request') {
    return { action: 'record_only', shop, customerId: idOrNull(payload?.customer?.id), email: payload?.customer?.email ?? null };
  }
  if (topic === 'customers/redact') {
    const customerId = idOrNull(payload?.customer?.id);
    const orderIds = (Array.isArray(payload?.orders_to_redact) ? payload.orders_to_redact : []).map(idOrNull).filter(Boolean);
    if (!customerId && !orderIds.length) return { action: 'record_only', shop, reason: 'nothing identifies the customer' };
    return { action: 'redact_customer', shop, customerId, orderIds };
  }
  return { action: 'redact_shop', shop };
}

/**
 * shop/redact arrives 48 hours after a store uninstalls ONE of SILO's apps.
 * Given that store's connections and the app that sent it, what to do:
 *   - the connections that app issued are closed (token cleared, inactive);
 *   - customer details on the store's orders are blanked ONLY if SILO keeps no
 *     other live connection to the store. If it does (Baseballism test-installs
 *     the public app and removes it while its original connection still
 *     syncs), that data is held through the other connection and stays.
 */
export function planShopRedact(connections, signingApp) {
  const list = Array.isArray(connections) ? connections : [];
  const issuedBy = (c) => (c.auth_method === 'oauth' || c.auth_method == null) && (c.oauth_app ?? 'legacy') === signingApp;
  const close = list.filter(issuedBy).map((c) => c.id);
  const stillLive = list.filter((c) => !close.includes(c.id) && c.is_active !== false && c.access_token);
  return { closeConnectionIds: close, redactOrders: stillLive.length === 0, keptBecause: stillLive.map((c) => c.id) };
}

function idOrNull(v) {
  const s = String(v ?? '').trim();
  return /^\d+$/.test(s) ? s : null;
}

export const REDACTED_CUSTOMER_FIELDS = { customer_name: null, customer_email: null, customer_id: null };
