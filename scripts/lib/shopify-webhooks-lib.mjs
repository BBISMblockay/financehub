// Shopify ORDER webhooks: the topics SILO subscribes a store to, where they
// are delivered, and what one delivery means.
//
// One file, copied BYTE-IDENTICAL into each function directory that needs it
// (each edge function deploys its own directory) and kept here for the node
// syncs. scripts/tests/shopify-order-webhooks.test.mjs fails if any copy
// drifts. Pure: fetch and nothing else.
//
// WHY ORDER WEBHOOKS AT ALL. The nightly sync is the authority and stays one,
// but a day's sales were only as current as the last run. These four topics
// are what make today's number move while the day is happening: Shopify calls
// SILO, SILO marks the shop-local day dirty, and the same code the nightly run
// uses rebuilds that day.
//
// WHY THESE FOUR TOPICS AND NOT MORE. Each one changes what a day's sales are:
// a new order, any edit (which is also how a payment, a fulfilment and most
// refunds reach SILO), a cancellation, and a refund. ORDERS_PAID is left out
// deliberately -- payment also fires ORDERS_UPDATED, and a second topic for
// the same moment is a second delivery, a second rebuild and no new fact.
export const ORDER_WEBHOOK_TOPICS = Object.freeze([
  'ORDERS_CREATE',
  'ORDERS_UPDATED',
  'ORDERS_CANCELLED',
  'REFUNDS_CREATE',
]);

/** The Shopify scope every one of those topics needs. A connection without it
 *  is never subscribed: Shopify would accept the subscription and then deliver
 *  nothing, which reads exactly like a webhook that is working. */
export const ORDER_WEBHOOK_SCOPE = 'read_orders';

/** How long one registration call may take before it is abandoned. */
export const WEBHOOK_TIMEOUT_MS = 5000;

/** How long a registration is trusted before it is checked again. Shopify
 *  deletes a store's subscriptions when the app is reinstalled, so "registered
 *  once" is not "registered". */
export const REGISTRATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function abortAfter(ms) {
  try { return AbortSignal.timeout(ms); } catch { return undefined; }
}

/** Where the order webhooks are delivered. Derived from the project URL (or
 *  from any other SILO function's URL) rather than taken as a secret, so the
 *  address SILO registers and the function that receives it can never point at
 *  different projects. SHOPIFY_ORDER_WEBHOOK_URL overrides it if the function
 *  is ever moved. */
export function orderWebhookUrl({ supabaseUrl = '', functionUrl = '', override = '' } = {}) {
  if (override) return String(override);
  const base = String(supabaseUrl || '').replace(/\/+$/, '');
  if (base) return `${base}/functions/v1/shopify-order-webhook`;
  const fn = String(functionUrl || '');
  const i = fn.lastIndexOf('/');
  if (i <= 0) return null;
  return `${fn.slice(0, i)}/shopify-order-webhook`;
}

/** Subscribe this store to one topic list, one Admin API call per topic.
 *
 *  Shop-specific, because SILO's public app is on the legacy install flow and
 *  may not declare app-specific subscriptions (shopify.app.toml says why), and
 *  because every current tenant's connection belongs to an app with no config
 *  file at all. Idempotent by Shopify's own behaviour: re-registering a topic
 *  at the same address comes back as "address has already been taken", which
 *  is the state that was wanted, so it counts as registered.
 *
 *  Returns what happened per topic, and never throws: a store whose webhooks
 *  could not be registered keeps its nightly sync, which is the whole point of
 *  the nightly sync. */
export async function registerWebhookTopics({
  shop, accessToken, apiVersion, callbackUrl, topics = ORDER_WEBHOOK_TOPICS,
  fetchImpl = fetch, timeoutMs = WEBHOOK_TIMEOUT_MS,
}) {
  const out = {};
  if (!shop || !accessToken || !callbackUrl) {
    for (const topic of topics) out[topic] = 'not_configured';
    return out;
  }
  for (const topic of topics) {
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
      out[topic] = errs.some((e) => /already been taken|already exists/i.test(e?.message || ''))
        ? 'already' : 'refused';
    } catch { out[topic] = 'unreachable'; }
  }
  return out;
}

/** Did a registration attempt leave every topic subscribed? 'created' and
 *  'already' are both subscribed; anything else is not, and must not be
 *  recorded as a registration -- a stamp that outlives the truth is how a
 *  store ends up believed to be live for a week while it is not. */
export function allTopicsLive(result, topics = ORDER_WEBHOOK_TOPICS) {
  if (!result) return false;
  return topics.every((t) => result[t] === 'created' || result[t] === 'already');
}

/** Should this connection's order webhooks be (re-)registered now? */
export function needsRegistration(connection, { now = Date.now(), ttlMs = REGISTRATION_TTL_MS } = {}) {
  if (!connection || connection.is_active !== true) return false;
  if (connection.sync_enabled === false) return false;
  const granted = Array.isArray(connection.scopes_granted) ? connection.scopes_granted : [];
  // An empty scope list is a connection made before SILO recorded scopes, not a
  // connection without read_orders -- it is syncing orders, which is proof.
  if (granted.length && !granted.includes(ORDER_WEBHOOK_SCOPE)) return false;
  const meta = connection.meta && typeof connection.meta === 'object' ? connection.meta : {};
  const stamp = Date.parse(meta.order_webhooks?.registered_at || '');
  if (!Number.isFinite(stamp)) return true;
  return now - stamp > ttlMs;
}

/** What goes on the connection once every topic is subscribed. */
export function registrationStamp({ callbackUrl, topics = ORDER_WEBHOOK_TOPICS, at = new Date() }) {
  return {
    registered_at: (at instanceof Date ? at : new Date(at)).toISOString(),
    address: callbackUrl,
    topics: [...topics],
  };
}

// ── What one delivery means ────────────────────────────────────────────────

/** Shopify's own headers on a webhook. Lower-cased lookups: a Request's
 *  headers are case-insensitive, a plain object from a test is not. */
export function webhookHeaders(headers) {
  const get = (name) => {
    if (!headers) return '';
    if (typeof headers.get === 'function') return String(headers.get(name) ?? '').trim();
    const hit = Object.keys(headers).find((k) => k.toLowerCase() === name);
    return hit ? String(headers[hit] ?? '').trim() : '';
  };
  return {
    shop: get('x-shopify-shop-domain').toLowerCase(),
    topic: get('x-shopify-topic'),
    deliveryId: get('x-shopify-webhook-id'),
    hmac: get('x-shopify-hmac-sha256'),
    apiVersion: get('x-shopify-api-version'),
    triggeredAt: get('x-shopify-triggered-at'),
  };
}

/** The order topics SILO acts on, as Shopify spells them on the wire. */
const ACTED_ON = new Set(['orders/create', 'orders/updated', 'orders/cancelled', 'refunds/create']);

export function isOrderTopic(topic) {
  return ACTED_ON.has(String(topic || '').trim().toLowerCase());
}

/** A Shopify timestamp carries the SHOP's own offset ("2026-12-13T21:40:02-08:00"),
 *  so its first ten characters are the shop-local date -- which is exactly how
 *  sales_by_day.day_date is built (ordersToSalesRows). Anything else, including
 *  a bare date and a UTC "Z" stamp, is taken as given rather than shifted:
 *  guessing a store's timezone here would be a second, disagreeing answer to a
 *  question the sync already answers. */
export function shopLocalDay(stamp) {
  const s = String(stamp || '').trim();
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}

/**
 * Which shop-local days this delivery can have changed.
 *
 * An order topic: the order's own day, plus the day of every refund already on
 * it (a refund is dated by the day it was processed, not the day the order was
 * placed, so a refund today on a November order changes BOTH days).
 *
 * refunds/create: the refund's own day. The order's day comes with the
 * orders/updated that a refund also fires, so nothing is lost by not knowing
 * the order's date here -- and nothing is invented.
 */
export function affectedDays(topic, payload) {
  const t = String(topic || '').trim().toLowerCase();
  if (!ACTED_ON.has(t)) return [];
  const body = payload && typeof payload === 'object' ? payload : {};
  const days = new Set();

  if (t === 'refunds/create') {
    const day = shopLocalDay(body.processed_at || body.created_at);
    if (day) days.add(day);
    return [...days];
  }

  const day = shopLocalDay(body.created_at);
  if (day) days.add(day);
  for (const refund of Array.isArray(body.refunds) ? body.refunds : []) {
    const rday = shopLocalDay(refund?.processed_at || refund?.created_at);
    if (rday) days.add(rday);
  }
  return [...days].sort();
}

/**
 * Make sure this store's order webhooks are registered, and record it on the
 * connection when every topic is subscribed.
 *
 * Called from the nightly sync and from the Integrations sync path, which is
 * what makes it self-healing: Shopify drops a store's subscriptions when the
 * app is reinstalled, and nothing tells SILO that it did. Registration is
 * re-checked once a week (REGISTRATION_TTL_MS) and after any failure, because
 * the stamp is only written when every topic came back subscribed.
 *
 * Never throws and never fails a sync: a store whose webhooks could not be
 * registered simply stays as current as its nightly run, which is where every
 * store was before this existed.
 */
export async function ensureOrderWebhooks(supabase, connection, {
  env = {}, fetchImpl = fetch, now = Date.now(), apiVersion = null,
} = {}) {
  try {
    if (!needsRegistration(connection, { now })) return { skipped: 'not_due' };
    const callbackUrl = orderWebhookUrl({
      supabaseUrl: env.SUPABASE_URL, override: env.SHOPIFY_ORDER_WEBHOOK_URL,
    });
    if (!callbackUrl) return { skipped: 'no_address' };

    const result = await registerWebhookTopics({
      shop: connection.shop_domain,
      accessToken: connection.access_token,
      apiVersion: apiVersion || connection.api_version || '2025-01',
      callbackUrl,
      fetchImpl,
    });
    if (!allTopicsLive(result)) return { registered: false, topics: result, address: callbackUrl };

    // Read-modify-write against the row as it stands NOW: a sync writing meta
    // from the snapshot it opened with is how a stamp gets lost.
    const { data: live } = await supabase
      .from('shopify_connections').select('meta').eq('id', connection.id).maybeSingle();
    const base = live?.meta && typeof live.meta === 'object' ? live.meta : {};
    const stamp = registrationStamp({ callbackUrl, at: new Date(now) });
    const merged = { ...base, order_webhooks: stamp };
    const { error } = await supabase
      .from('shopify_connections').update({ meta: merged }).eq('id', connection.id);
    if (error) return { registered: true, stamped: false, topics: result, error: error.message };
    if (connection.meta && typeof connection.meta === 'object') connection.meta.order_webhooks = stamp;
    return { registered: true, stamped: true, topics: result, address: callbackUrl };
  } catch (err) {
    return { registered: false, error: String(err?.message ?? err).slice(0, 200) };
  }
}
