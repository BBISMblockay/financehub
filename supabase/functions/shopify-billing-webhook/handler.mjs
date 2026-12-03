// shopify-billing-webhook -- Shopify telling SILO that an app subscription
// changed, or that the app was uninstalled.
//
// PUBLIC (verify_jwt off): Shopify has no SILO login, so the HMAC signature is
// the entire authorization and is checked against SILO's app secrets before
// anything is read or written. A bad signature is 401, as Shopify requires.
//
// WHAT THIS IS AND IS NOT. It is an ACCELERATOR. Shopify's guidance is to gate
// access on the live subscription, because a webhook can describe a plan the
// merchant has not paid for -- so the pay gate reads the mirror that
// shopify-app-billing's `status` action and the nightly reconcile write, and
// this function only brings a change forward. That is why it writes a
// non-entitling status happily (FROZEN, CANCELLED, DECLINED) and an entitling
// one too: either way the next read confirms it, and a lock that arrives a few
// minutes early costs nothing, while one that arrives late costs money.
//
// Topics:
//   app_subscriptions/update -- the subscription's status, by its own words.
//   app/uninstalled          -- the charge is gone with the app. The mirror
//                               says CANCELLED and the PUBLIC-app connection
//                               for that store is closed, because its token has
//                               been revoked and a sync would only fail. A
//                               connection the merchant's own custom app
//                               issued is untouched: uninstalling our App Store
//                               listing says nothing about theirs.
//
// A verified request always answers 200, with what was done in the body. A
// retry is harmless: every write here is an upsert keyed by the workspace.
import { verifyWebhookHmac, webhookSigningApp } from './shopify-auth-lib.mjs';

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Shopify's topic header, in the form it sends ('app_subscriptions/update'). */
function topicOf(headers) {
  return String(headers.get('X-Shopify-Topic') ?? '').trim().toLowerCase();
}

/** Shopify's statuses are upper case in the payload; keep them verbatim so the
 *  mirror reads as Shopify's own word and nothing has to be mapped back. */
export function subscriptionStatus(payload) {
  const raw = payload?.app_subscription?.status ?? payload?.status ?? null;
  const s = String(raw ?? '').trim().toUpperCase();
  return s || null;
}

export function createHandler({ createDb, env = {}, verify = null }) {
  const verifySignature = verify
    ?? (async (raw, header) => (await webhookSigningApp(raw, header, env)) ?? null);

  return async (request) => {
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

    const raw = new Uint8Array(await request.arrayBuffer());
    const app = await verifySignature(raw, request.headers.get('X-Shopify-Hmac-Sha256'));
    if (!app) return json({ error: 'unauthorized' }, 401);

    const topic = topicOf(request.headers);
    const shop = String(request.headers.get('X-Shopify-Shop-Domain') ?? '').trim().toLowerCase();
    let payload = {};
    try { payload = JSON.parse(new TextDecoder().decode(raw)); } catch { payload = {}; }

    if (!shop) return json({ ok: true, topic, handled: false, reason: 'no_shop_domain' });

    const db = createDb();

    if (topic === 'app_subscriptions/update') {
      const status = subscriptionStatus(payload);
      if (!status) return json({ ok: true, topic, handled: false, reason: 'no_status' });
      const sub = payload?.app_subscription ?? {};
      const { data, error } = await db.rpc('shopify_app_subscription_upsert', {
        p_shop_domain: shop,
        p_status: status,
        p_subscription_gid: sub.admin_graphql_api_id ?? null,
        p_plan_handle: null,
        p_plan_name: sub.name ?? null,
        p_trial_ends_at: null,
        p_cycle_start_at: null,
        p_cycle_end_at: null,
        p_price_amount: null,
        p_price_currency: sub.currency ?? null,
        p_is_test: false,
        p_shop_gid: sub.admin_graphql_api_shop_id ?? null,
        p_raw: { webhook: topic, app_subscription: sub },
      });
      if (error) {
        // Shopify retries a 5xx, which is what we want: the next delivery is a
        // second chance at writing this down.
        return json({ error: 'mirror_write_failed', detail: error.message }, 503);
      }
      return json({ ok: true, topic, handled: data?.applied === true,
        reason: data?.reason ?? null, status });
    }

    if (topic === 'app/uninstalled') {
      const { data, error } = await db.rpc('shopify_app_subscription_upsert', {
        p_shop_domain: shop,
        p_status: 'CANCELLED',
        p_subscription_gid: null,
        p_plan_handle: null,
        p_plan_name: null,
        p_trial_ends_at: null,
        p_cycle_start_at: null,
        p_cycle_end_at: null,
        p_price_amount: null,
        p_price_currency: null,
        p_is_test: false,
        p_shop_gid: null,
        p_raw: { webhook: topic },
      });
      if (error) return json({ error: 'mirror_write_failed', detail: error.message }, 503);

      let closed = 0;
      // Only the app that was actually uninstalled. SILO's public app being
      // removed says nothing about a store's own custom app, and closing that
      // connection would stop a sync nobody asked to stop.
      if (app === 'public') {
        const { data: rows, error: connErr } = await db
          .from('shopify_connections')
          .update({ is_active: false, sync_enabled: false })
          .eq('shop_domain', shop)
          .eq('oauth_app', 'public')
          .eq('is_active', true)
          .select('id');
        if (connErr) return json({ error: 'connection_close_failed', detail: connErr.message }, 503);
        closed = rows?.length ?? 0;
      }

      return json({ ok: true, topic, handled: data?.applied === true,
        reason: data?.reason ?? null, connections_closed: closed, signed_by: app });
    }

    // A topic this function is not for. Answer 200 so Shopify stops retrying;
    // saying what was ignored is what makes a misconfigured subscription
    // visible in the logs rather than invisible.
    return json({ ok: true, topic, handled: false, reason: 'topic_not_handled' });
  };
}

export { verifyWebhookHmac };
