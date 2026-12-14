// Shopify order webhooks: the one address every connected store delivers to.
//
// PUBLIC (verify_jwt off): Shopify's signature is the only authentication, and
// nothing in the body is read before it verifies.
//
//   verify HMAC -> record the delivery once -> mark the shop-local day dirty
//   -> answer 200 -> (off the response path) kick the live refresh
//
// TWO RULES THIS FILE IS BUILT ON.
//
//  1. ANSWER 200 TO EVERYTHING SIGNED. Shopify retries anything else for days
//     and removes a subscription that keeps failing. A topic SILO does not
//     act on, a shop no workspace has connected, a body with no usable date:
//     all are reported in the answer and none is an error.
//
//  2. NOTHING IS COMPUTED FROM THE BODY. The payload decides one thing only --
//     which shop-local DAY changed. The totals come from re-reading Shopify in
//     the rebuild, through the nightly sync's own code, so a forged or partial
//     body cannot put a number in front of anyone.
//
// The handler takes its collaborators as arguments so node can execute it
// (scripts/tests/shopify-order-webhooks.test.mjs); index.ts wires the real ones.
import { allAppSecrets, verifyWebhookHmac, normalizeShopDomain } from './shopify-auth-lib.mjs';
import {
  webhookHeaders, isOrderTopic, affectedDays, daysWithinLiveHorizon,
} from './shopify-webhooks-lib.mjs';

/** Run work that must not delay the response. */
function defaultWaitUntil(promise) {
  const w = globalThis.EdgeRuntime?.waitUntil;
  if (typeof w === 'function') { try { w.call(globalThis.EdgeRuntime, promise); return; } catch { /* fall through */ } }
  promise.catch(() => {});
}

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

/** A delivery's identity. Shopify sends X-Shopify-Webhook-Id on every webhook;
 *  without it there is still something idempotent to key on -- the order and
 *  the version of it this body describes -- and keying on the body's own
 *  stamps is better than treating every retry as news. */
export function deliveryKey(head, payload) {
  if (head.deliveryId) return head.deliveryId;
  const id = payload?.id ?? payload?.order_id ?? '';
  const stamp = payload?.updated_at || payload?.processed_at || payload?.created_at || '';
  const key = `${head.topic}:${id}:${stamp}`;
  return key.length > 3 ? key.slice(0, 200) : '';
}

/** The secret a store's OWN Dev Dashboard app signs with. SILO holds it (that
 *  is what client_credentials means), and a webhook SILO registered with that
 *  app's token is signed with it rather than with either of SILO's app
 *  secrets. Read only after the two app secrets have already failed, and read
 *  by shop domain alone -- which is a lookup, not a trust decision: the secret
 *  it finds still has to verify the body. */
async function storeAppSecrets(db, shop) {
  if (!db || !shop) return [];
  // Two plain reads rather than one embedded select: an embed depends on
  // PostgREST resolving the relationship, and a store whose signature cannot
  // be checked is a store whose orders stop arriving.
  const { data: conns, error } = await db
    .from('shopify_connections')
    .select('id')
    .eq('shop_domain', shop)
    .eq('is_active', true)
    .eq('auth_method', 'client_credentials');
  if (error || !Array.isArray(conns) || !conns.length) return [];
  const { data: creds, error: credError } = await db
    .from('shopify_client_credentials')
    .select('client_secret')
    .in('connection_id', conns.map((c) => c.id));
  if (credError || !Array.isArray(creds)) return [];
  return creds.map((c) => String(c?.client_secret ?? '').trim()).filter(Boolean);
}

export function createOrderWebhookHandler({
  env = {}, db, fetchImpl = fetch, waitUntil = defaultWaitUntil, now = () => Date.now(),
} = {}) {
  return async function handle(req) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204 });
    if (req.method !== 'POST') return json({ error_code: 'method_not_allowed' }, 405);

    const raw = await req.text();
    const head = webhookHeaders(req.headers);
    const shop = normalizeShopDomain(head.shop);

    // Both of SILO's app secrets first: whichever app signed it, and no
    // database read at all in the ordinary case.
    let verified = await verifyWebhookHmac(raw, head.hmac, allAppSecrets(env));
    if (!verified && shop) {
      verified = await verifyWebhookHmac(raw, head.hmac, await storeAppSecrets(db, shop));
    }
    // 401 is what Shopify's own documentation asks for on a bad signature, and
    // the only answer this function ever gives that is not 200.
    if (!verified) return json({ error_code: 'bad_signature' }, 401);

    if (!isOrderTopic(head.topic)) return json({ ok: true, ignored: 'topic', topic: head.topic });
    if (!shop) return json({ ok: true, ignored: 'shop' });

    let payload;
    try { payload = JSON.parse(raw); } catch { return json({ ok: true, ignored: 'unreadable_body' }); }

    const all = affectedDays(head.topic, payload);
    if (!all.length) return json({ ok: true, ignored: 'no_day' });
    // A refund or an edit on an old order names an OLD day, and rebuilding one
    // of those inside an edge worker is what killed 99 runs in four hours
    // (WORKER_RESOURCE_LIMIT, 2026-12-14). The nightly sync reconciles those
    // days with hours and a gigabyte to do it in; the live feed is for today.
    // The delivery is still RECORDED, with no day on it: the receipt is what
    // makes Shopify's retries a no-op, and the log is where someone looks to
    // see that a refund arrived at all.
    const days = daysWithinLiveHorizon(all, { now: now() });

    const key = deliveryKey(head, payload);
    if (!key) return json({ ok: true, ignored: 'no_delivery_id' });

    const { data, error } = await db.rpc('shopify_webhook_record', {
      p_shop: shop,
      p_topic: String(head.topic || '').toLowerCase(),
      p_webhook_id: key,
      p_triggered_at: head.triggeredAt || null,
      p_days: days,
    });
    // A recording that failed is the one case worth a retry: Shopify will send
    // this delivery again, and nothing has been written for it.
    if (error) return json({ error_code: 'not_recorded', detail: String(error.message || error).slice(0, 200) }, 500);

    const result = data && typeof data === 'object' ? data : {};
    if (!days.length) return json({ ok: true, ignored: 'beyond_live_horizon', days: all, ...result });
    // Only news starts work, and only when nothing is already working. A retry
    // of a delivery SILO already took has changed nothing; a shop with no live
    // connection has nothing to do; and during a drop the rebuild in flight
    // will leave the day dirty for the next delivery or the minute job, so
    // hundreds of deliveries do not become hundreds of calls that can claim
    // nothing (`kick` is the recording's own answer to that).
    if (Number(result.recorded || 0) > 0 && result.kick !== false) {
      waitUntil(kickLiveRefresh({ env, fetchImpl }));
    }

    return json({ ok: true, days, ...result });
  };
}

/** Ask the live refresh to drain the queue now. Best effort by design: the
 *  database's own minute job is the guarantee, this is only what makes the
 *  usual case seconds rather than up to a minute. */
export async function kickLiveRefresh({ env = {}, fetchImpl = fetch } = {}) {
  const base = String(env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!base || !key) return { kicked: false, reason: 'not_configured' };
  try {
    const res = await fetchImpl(`${base}/functions/v1/shopify-live-refresh`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, apikey: key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'webhook' }),
    });
    return { kicked: res.ok, status: res.status };
  } catch (err) {
    return { kicked: false, reason: String(err?.message ?? err).slice(0, 200) };
  }
}
