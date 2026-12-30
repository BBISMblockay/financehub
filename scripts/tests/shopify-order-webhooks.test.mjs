/* Shopify ORDER webhooks: the shared rules (scripts/lib/shopify-webhooks-lib.mjs)
 * and the public function that receives a delivery.
 *
 * Proven:
 *   1. Every copy of the lib is byte-identical (each edge function deploys its
 *      own directory, so a copy that drifts is a function with other rules).
 *   2. A bad signature is 401 and reaches no database. Everything else that is
 *      SIGNED is 200 -- Shopify retries anything else for days and eventually
 *      deletes the subscription.
 *   3. The body names a DAY and nothing else: the shop's own offset date, never
 *      a total, never a shifted UTC date.
 *   4. A retried delivery starts no work.
 *   5. A recording that failed is the one case that asks Shopify to retry.
 *   6. Registration: "already been taken" is subscribed; anything refused is
 *      NOT recorded as registered, so the next run tries again.
 *   7. needsRegistration: due when never registered, due again after a week,
 *      never for a paused store or one without read_orders.
 *
 * Mutations (each must make this file FAIL):
 *   SHOPIFY_WEBHOOK_MUTATION=anysignature  the HMAC check always passes
 *   SHOPIFY_WEBHOOK_MUTATION=utcday        the day is taken in UTC, not the shop's own offset
 *   SHOPIFY_WEBHOOK_MUTATION=retryisnews   a retried delivery starts a rebuild
 *   SHOPIFY_WEBHOOK_MUTATION=stampanyway   a refused topic still counts as registered
 *   SHOPIFY_WEBHOOK_MUTATION=anycaller     the live refresh stops checking who is calling it
 *   SHOPIFY_WEBHOOK_MUTATION=anyoldday     a live rebuild touches a day Shopify will not answer for in full
 *   SHOPIFY_WEBHOOK_MUTATION=anytenant    the live path stops asking whether another company holds this store's orders
 *   SHOPIFY_WEBHOOK_MUTATION=noplan       a live rebuild builds rows without asking which kind of store this is
 *   SHOPIFY_WEBHOOK_MUTATION=statefail    a failed read of the live-state row reads as a store that was never registered
 *   SHOPIFY_WEBHOOK_MUTATION=nowarm       the nightly sync stops warming the live catalogue cache
 *   SHOPIFY_WEBHOOK_MUTATION=shortlease   the lease is shorter than a worker's own wall clock, so a slow rebuild loses its day
 *   SHOPIFY_WEBHOOK_MUTATION=anyoldmark   a refund on a Black Friday order queues that day for a live rebuild again
 *   SHOPIFY_WEBHOOK_MUTATION=quietlease   a lost lease goes unreported, which is how a lease too short stays invisible
 *   SHOPIFY_WEBHOOK_MUTATION=keepstamp    a reinstalled store keeps the stamp of the webhooks its uninstall removed
 *
 * No network, no database. Run: node scripts/tests/shopify-order-webhooks.test.mjs */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MUT = process.env.SHOPIFY_WEBHOOK_MUTATION || '';
const MUTS = ['anysignature', 'utcday', 'retryisnews', 'stampanyway', 'anycaller', 'anyoldday',
  'anytenant', 'noplan', 'statefail', 'nowarm', 'shortlease', 'anyoldmark', 'quietlease',
  'clientdelete', 'noswap', 'keepstamp'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

// The lib and the handler are loaded from a temp copy, so a mutation can be
// applied to the real source without touching the working tree.
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
let libSrc = read('scripts/lib/shopify-webhooks-lib.mjs');
let handlerSrc = read('supabase/functions/shopify-order-webhook/handler.mjs');
let authSrc = read('scripts/lib/shopify-auth-lib.mjs');
let liveSrc = read('supabase/functions/shopify-live-refresh/handler.mjs');
let coreMutation = (src) => src;
const swap = (which, from, to) => {
  const src = which === 'lib' ? libSrc : which === 'handler' ? handlerSrc : authSrc;
  assert.ok(src.includes(from), `mutation anchor missing: ${from.slice(0, 60)}`);
  const next = src.replace(from, to);
  if (which === 'lib') libSrc = next; else if (which === 'handler') handlerSrc = next; else authSrc = next;
};
if (MUT === 'anysignature') {
  swap('auth', 'export async function verifyWebhookHmac(rawBody, header, secrets) {',
    'export async function verifyWebhookHmac(rawBody, header, secrets) {\n  return true;');
}
if (MUT === 'utcday') {
  // The shop's own offset thrown away: a 9pm order in a UTC-08:00 store moves
  // to the next day, and that day's sales are rebuilt instead of today's.
  swap('lib', "  return /^\\d{4}-\\d{2}-\\d{2}/.test(s) ? s.slice(0, 10) : null;",
    '  return /^\\d{4}-\\d{2}-\\d{2}/.test(s) ? new Date(s).toISOString().slice(0, 10) : null;');
}
if (MUT === 'retryisnews') {
  swap('handler', "    if (Number(result.recorded || 0) > 0 && result.kick !== false) {\n      waitUntil(kickLiveRefresh({ env, fetchImpl }));\n    }",
    '    waitUntil(kickLiveRefresh({ env, fetchImpl }));');
}
if (MUT === 'anyoldday') {
  coreMutation = (src) => {
    const from = "  const wanted = asked.filter((day) => windowFullyReadable(connection, day, new Date(now)));";
    assert.ok(src.includes(from), 'mutation anchor missing: the readable-day filter');
    return src.replace(from, '  const wanted = asked;');
  };
}
if (MUT === 'anycaller') {
  liveSrc = (() => {
    const from = "    if (!byCron && !byService) return json({ error: 'unauthorized' }, 401);";
    assert.ok(liveSrc.includes(from), 'mutation anchor missing: the live refresh auth check');
    return liveSrc.replace(from, '    // the caller check, removed');
  })();
}
if (MUT === 'keepstamp') {
  swap('lib', '  if (Number.isFinite(reopened) && reopened >= stamp) return true;', '');
}
if (MUT === 'statefail') {
  swap('lib', "    if (stateErr) return { skipped: 'state_unreadable', error: stateErr.message };",
    '    // the failed-read check, removed');
}
if (MUT === 'nowarm') {
  coreMutation = (src) => {
    const from = '  await cacheLiveSkuMeta(supabase, connection, skuMeta);';
    assert.ok(src.includes(from), 'mutation anchor missing: the nightly catalogue warm-up');
    return src.replace(from, '  // the nightly warm-up, removed');
  };
}
if (MUT === 'clientdelete') {
  // The fault itself: delete through PostgREST, then upsert in chunks. Each is
  // its own transaction, so the day is visibly half-built in between.
  coreMutation = (src) => {
    const from = `    rowsUpserted += await swapSalesDayRows(supabase, connection, {
      rows: keepRows, start: run.start, end: run.end,
    });`;
    assert.ok(src.includes(from), 'mutation anchor missing: the atomic swap');
    return src.replace(from, `    await supabase.from('sales_by_day').delete()
      .eq('company_entity_id', connection.company_entity_id)
      .eq('shop_domain', connection.shop_domain)
      .eq('source', SOURCE).gt('total_orders', 0)
      .gte('day_date', run.start).lte('day_date', run.end);
    rowsUpserted += await upsertInChunks(supabase, 'sales_by_day', keepRows, 'row_hash');`);
  };
}
if (MUT === 'noswap') {
  // Staged and never swapped in: the day keeps its OLD rows for ever and
  // nothing says so, because staging succeeded.
  coreMutation = (src) => {
    const from = "  const { error } = await supabase.rpc('shopify_commit_sales_day_rebuild', {";
    assert.ok(src.includes(from), 'mutation anchor missing: the swap call');
    return src.replace(from, "  const { error } = await Promise.resolve({ error: null }) && { error: null };\n  if (false) await supabase.rpc('shopify_commit_sales_day_rebuild', {");
  };
}
if (MUT === 'anyoldmark') {
  swap('handler', '    const days = daysWithinLiveHorizon(all, { now: now() });', '    const days = all;');
}
if (MUT === 'quietlease') {
  const from = '    if (!settleError && data === false) leaseLost = true;';
  assert.ok(liveSrc.includes(from), 'mutation anchor missing: the lost-lease report');
  liveSrc = liveSrc.replace(from, '    // the lost-lease report, removed');
}
if (MUT === 'shortlease') {
  const from = 'export const LEASE_SECONDS = 420;';
  assert.ok(liveSrc.includes(from), 'mutation anchor missing: the lease');
  liveSrc = liveSrc.replace(from, 'export const LEASE_SECONDS = 180;');
}
if (MUT === 'anytenant') {
  const from = "    if (held?.blocked) throw new Error(`order facts for this store are held by another workspace: ${held.reason || 'blocked'}`);";
  assert.ok(liveSrc.includes(from), 'mutation anchor missing: the live path tenant guard');
  liveSrc = liveSrc.replace(from, '    // the tenant guard, removed');
}
if (MUT === 'noplan') {
  coreMutation = (src) => {
    const from = '  // usual path.\n  await ensureShopPlan(supabase, connection);';
    assert.ok(src.includes(from), 'mutation anchor missing: ensureShopPlan on the live path');
    return src.replace(from, '  // the shop-plan read, removed');
  };
}
if (MUT === 'stampanyway') {
  swap('lib', "export function allTopicsLive(result, topics = ORDER_WEBHOOK_TOPICS) {\n  if (!result) return false;",
    'export function allTopicsLive(result, topics = ORDER_WEBHOOK_TOPICS) {\n  return true;\n  // eslint-disable-next-line no-unreachable\n  if (!result) return false;');
}

const dir = mkdtempSync(join(tmpdir(), 'shopify-order-webhooks-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
writeFileSync(join(dir, 'shopify-webhooks-lib.mjs'), libSrc);
writeFileSync(join(dir, 'shopify-auth-lib.mjs'), authSrc);
writeFileSync(join(dir, 'handler.mjs'), handlerSrc);
const lib = await import(pathToFileURL(join(dir, 'shopify-webhooks-lib.mjs')).href);
const handlerMod = await import(pathToFileURL(join(dir, 'handler.mjs')).href);

const SECRET = 'shpss_test_secret';
const ENV = {
  SHOPIFY_PUBLIC_CLIENT_ID: 'pub', SHOPIFY_PUBLIC_CLIENT_SECRET: SECRET,
  SHOPIFY_CLIENT_ID: 'leg', SHOPIFY_CLIENT_SECRET: 'other_secret',
  SUPABASE_URL: 'https://project.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'service-key',
};
const sign = (body, secret = SECRET) => createHmac('sha256', secret).update(body).digest('base64');

// The fixtures carry FIXED dates, and the live-day horizon is measured against
// a clock -- so every handler in this suite is built with a pinned one. Without
// it the suite passes today and starts failing three days from now, with
// nothing having changed (found in review).
const PINNED_NOW = () => Date.parse('2026-12-14T06:00:00Z');

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

// 1 ── the copies ----------------------------------------------------------
check('1 every copy of the webhook lib is byte-identical', () => {
  const original = readFileSync(join(ROOT, 'scripts/lib/shopify-webhooks-lib.mjs'));
  const copies = ['supabase/functions/shopify-order-webhook/shopify-webhooks-lib.mjs'];
  for (const copy of copies) {
    assert.ok(readFileSync(join(ROOT, copy)).equals(original),
      `${copy} has drifted from scripts/lib/shopify-webhooks-lib.mjs`);
  }
});

check('1 the live refresh carries the NODE sync core, byte for byte', () => {
  // Not shopify-sync-run's Web-Crypto variant of the same file. The whole
  // claim of this feature is that a live number and a nightly number come out
  // of the same code; the moment this copy is a different implementation,
  // that claim is gone and nothing would report it. (node:crypto runs in this
  // runtime -- on-deck-prepare has imported it in production since September.)
  for (const f of ['shopify-sync-core', 'shopify-auth-lib', 'shopify-scopes', 'shopify-order-fact-keys', 'shopify-tenant-guard']) {
    assert.ok(readFileSync(join(ROOT, `supabase/functions/shopify-live-refresh/lib/${f}.mjs`))
      .equals(readFileSync(join(ROOT, `scripts/lib/${f}.mjs`))),
    `supabase/functions/shopify-live-refresh/lib/${f}.mjs has drifted from scripts/lib/${f}.mjs`);
  }
});

// 3 ── what the body is allowed to say -------------------------------------
check('3 the day is the SHOP\'s own date, taken from its offset-carrying stamp', () => {
  // 21:40 on the 13th in a UTC-08:00 shop is 05:40 on the 14th in UTC. The
  // sales row belongs to the 13th, because that is the day the store had.
  const day = lib.shopLocalDay('2026-12-13T21:40:02-08:00');
  assert.equal(day, '2026-12-13');
  assert.equal(lib.shopLocalDay(''), null);
  assert.equal(lib.shopLocalDay('not a date'), null);
});

check('3 an order names its own day, and every refund on it names the refund\'s day', () => {
  const days = lib.affectedDays('orders/updated', {
    id: 1, created_at: '2026-11-02T10:00:00-07:00',
    refunds: [{ processed_at: '2026-12-13T09:00:00-08:00' }],
  });
  assert.deepEqual(days, ['2026-11-02', '2026-12-13']);
});

check('3 a refund delivery names the day it was processed', () => {
  assert.deepEqual(lib.affectedDays('refunds/create',
    { order_id: 9, processed_at: '2026-12-13T09:00:00-08:00', created_at: '2026-12-14T01:00:00-08:00' }),
  ['2026-12-13']);
});

check('3 a topic SILO does not act on names no day at all', () => {
  assert.deepEqual(lib.affectedDays('products/update', { created_at: '2026-12-13T00:00:00-08:00' }), []);
  assert.equal(lib.isOrderTopic('orders/paid'), false);
  assert.equal(lib.isOrderTopic('ORDERS/CREATE'), true);
});

// 2 ── the signature -------------------------------------------------------
const makeDb = ({ rpcResult = { connections: 1, recorded: 1, duplicate: 0 }, rpcError = null } = {}) => {
  const calls = [];
  return {
    calls,
    rpc: async (name, args) => { calls.push({ name, args }); return { data: rpcResult, error: rpcError }; },
    // Generic enough to answer whatever shape the handler asks for: the point
    // of these checks is what reaches the database, not how it is spelled.
    from: (table) => {
      const answer = { data: table === 'shopify_connections' ? [] : [], error: null };
      const chain = { select: () => chain, eq: () => chain, in: () => chain, then: (f) => Promise.resolve(answer).then(f) };
      return chain;
    },
  };
};
const post = (body, { hmac, topic = 'orders/create', shop = 'one.myshopify.com', deliveryId = 'd-1' } = {}) =>
  new Request('https://fn/shopify-order-webhook', {
    method: 'POST',
    headers: {
      'X-Shopify-Hmac-Sha256': hmac ?? sign(body),
      'X-Shopify-Topic': topic,
      'X-Shopify-Shop-Domain': shop,
      'X-Shopify-Webhook-Id': deliveryId,
      'X-Shopify-Triggered-At': '2026-12-14T05:40:02Z',
    },
    body,
  });

const ORDER = JSON.stringify({ id: 55, created_at: '2026-12-13T21:40:02-08:00', total_price: '120.00' });

check('2 a forged body is 401 and reaches no database', async () => {
  const db = makeDb();
  const handle = handlerMod.createOrderWebhookHandler({ now: PINNED_NOW, env: ENV, db, fetchImpl: async () => ({ ok: true }) });
  const res = await handle(post(ORDER, { hmac: sign(ORDER, 'wrong-secret') }));
  assert.equal(res.status, 401);
  assert.equal(db.calls.length, 0, 'an unverified body reached the database');
});

check('2 either of SILO\'s app secrets verifies, because either app may have sent it', async () => {
  const db = makeDb();
  const handle = handlerMod.createOrderWebhookHandler({ now: PINNED_NOW, env: ENV, db, fetchImpl: async () => ({ ok: true }) });
  const res = await handle(post(ORDER, { hmac: sign(ORDER, 'other_secret') }));
  assert.equal(res.status, 200);
});

check('2 a signed topic SILO does not act on is 200 and does nothing', async () => {
  const db = makeDb();
  const handle = handlerMod.createOrderWebhookHandler({ now: PINNED_NOW, env: ENV, db, fetchImpl: async () => ({ ok: true }) });
  const res = await handle(post(ORDER, { topic: 'products/update' }));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ignored, 'topic');
  assert.equal(db.calls.length, 0);
});

check('2 a signed body with no usable date is 200 and does nothing', async () => {
  const db = makeDb();
  const body = JSON.stringify({ id: 7 });
  const handle = handlerMod.createOrderWebhookHandler({ now: PINNED_NOW, env: ENV, db, fetchImpl: async () => ({ ok: true }) });
  const res = await handle(post(body));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ignored, 'no_day');
});

check('2 a verified delivery records the shop, the topic and the DAY, and no total', async () => {
  const db = makeDb();
  let kicked = 0;
  const handle = handlerMod.createOrderWebhookHandler({
    now: PINNED_NOW,
    env: ENV, db, fetchImpl: async () => { kicked += 1; return { ok: true, status: 200 }; },
    waitUntil: (p) => p,
  });
  const res = await handle(post(ORDER));
  assert.equal(res.status, 200);
  const [call] = db.calls;
  assert.equal(call.name, 'shopify_webhook_record');
  assert.deepEqual(call.args.p_days, ['2026-12-13']);
  assert.equal(call.args.p_shop, 'one.myshopify.com');
  assert.equal(call.args.p_topic, 'orders/create');
  assert.equal(JSON.stringify(call.args).includes('120.00'), false, 'a total from the body was passed on');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(kicked, 1, 'the live refresh was not asked to run');
});

// 4 ── retries -------------------------------------------------------------
check('4 a retried delivery starts no work', async () => {
  const db = makeDb({ rpcResult: { connections: 1, recorded: 0, duplicate: 1 } });
  let kicked = 0;
  const handle = handlerMod.createOrderWebhookHandler({
    now: PINNED_NOW,
    env: ENV, db, fetchImpl: async () => { kicked += 1; return { ok: true }; }, waitUntil: (p) => p,
  });
  const res = await handle(post(ORDER));
  assert.equal(res.status, 200);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(kicked, 0, 'a delivery SILO had already taken started another rebuild');
});

check('4 a delivery whose day is already being rebuilt starts no second run', async () => {
  const db = makeDb({ rpcResult: { connections: 1, recorded: 1, duplicate: 0, kick: false } });
  let kicked = 0;
  const handle = handlerMod.createOrderWebhookHandler({
    now: PINNED_NOW,
    env: ENV, db, fetchImpl: async () => { kicked += 1; return { ok: true }; }, waitUntil: (p) => p,
  });
  await handle(post(ORDER));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(kicked, 0, 'a delivery during a rebuild asked for another one');
});

// 5 ── the one retry worth asking for --------------------------------------
check('5 a recording that failed asks Shopify to send it again', async () => {
  const db = makeDb({ rpcResult: null, rpcError: { message: 'connection refused' } });
  const handle = handlerMod.createOrderWebhookHandler({ now: PINNED_NOW, env: ENV, db, fetchImpl: async () => ({ ok: true }) });
  const res = await handle(post(ORDER));
  assert.equal(res.status, 500);
});

check('5 a delivery with no id of its own still has something idempotent to key on', () => {
  const key = handlerMod.deliveryKey({ topic: 'orders/updated', deliveryId: '' },
    { id: 55, updated_at: '2026-12-13T22:00:00-08:00' });
  assert.equal(key, 'orders/updated:55:2026-12-13T22:00:00-08:00');
  assert.equal(handlerMod.deliveryKey({ topic: 'orders/updated', deliveryId: 'given' }, {}), 'given');
});

// 6 ── registration --------------------------------------------------------
check('6 "already been taken" is subscribed; anything refused is not registered', async () => {
  const answers = {
    ORDERS_CREATE: { data: { webhookSubscriptionCreate: { webhookSubscription: { id: 'gid://1' }, userErrors: [] } } },
    ORDERS_UPDATED: { data: { webhookSubscriptionCreate: { webhookSubscription: null, userErrors: [{ message: 'Address for this topic has already been taken' }] } } },
    ORDERS_CANCELLED: { data: { webhookSubscriptionCreate: { webhookSubscription: null, userErrors: [{ message: 'Something else' }] } } },
    REFUNDS_CREATE: { data: { webhookSubscriptionCreate: { webhookSubscription: { id: 'gid://2' }, userErrors: [] } } },
  };
  const result = await lib.registerWebhookTopics({
    shop: 'one.myshopify.com', accessToken: 't', apiVersion: '2025-01',
    callbackUrl: 'https://project.supabase.co/functions/v1/shopify-order-webhook',
    fetchImpl: async (_url, opts) => {
      const topic = JSON.parse(opts.body).variables.topic;
      return { ok: true, json: async () => answers[topic] };
    },
  });
  assert.equal(result.ORDERS_CREATE, 'created');
  assert.equal(result.ORDERS_UPDATED, 'already');
  assert.equal(result.ORDERS_CANCELLED, 'refused');
  assert.equal(lib.allTopicsLive(result), false, 'a refused topic was counted as live');
  assert.equal(lib.allTopicsLive({ ...result, ORDERS_CANCELLED: 'already' }), true);
});

check('6 a partly failed registration is not stamped, so the next run tries again', async () => {
  const updates = [];
  const supabase = {
    from: () => ({
      // shopify_live_state: no row yet, so registration is due.
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
      upsert: async (patch) => { updates.push(patch); return { error: null }; },
    }),
  };
  const connection = { id: 'c1', company_entity_id: 'a', shop_domain: 'one.myshopify.com', access_token: 't', is_active: true, sync_enabled: true, scopes_granted: ['read_orders'], meta: {} };
  const refuseOne = async (_url, opts) => {
    const topic = JSON.parse(opts.body).variables.topic;
    return { ok: true, json: async () => ({ data: { webhookSubscriptionCreate: {
      webhookSubscription: topic === 'REFUNDS_CREATE' ? null : { id: 'gid://x' },
      userErrors: topic === 'REFUNDS_CREATE' ? [{ message: 'Refused' }] : [],
    } } }) };
  };
  const out = await lib.ensureOrderWebhooks(supabase, connection, { env: ENV, fetchImpl: refuseOne });
  assert.equal(out.registered, false);
  assert.equal(updates.length, 0, 'a partial registration was stamped on the connection');

  const allOk = async () => ({ ok: true, json: async () => ({ data: { webhookSubscriptionCreate: { webhookSubscription: { id: 'gid://x' }, userErrors: [] } } }) });
  const good = await lib.ensureOrderWebhooks(supabase, connection, { env: ENV, fetchImpl: allOk });
  assert.equal(good.registered, true);
  assert.equal(updates.length, 1);
  // Its own row in shopify_live_state, not the connection's meta: the stamps
  // are written on every delivery and the connection's jsonb is not the place.
  assert.equal(updates[0].connection_id, 'c1');
  assert.equal(updates[0].webhooks_address,
    'https://project.supabase.co/functions/v1/shopify-order-webhook');
  assert.ok(updates[0].webhooks_registered_at);
});

// 7 ── when it is due ------------------------------------------------------
check('7 registration is due when never done and again after a week, never for a paused store', () => {
  const base = { is_active: true, sync_enabled: true, scopes_granted: ['read_orders'], meta: {} };
  const now = Date.parse('2026-12-14T00:00:00Z');
  assert.equal(lib.needsRegistration(base, { now }), true);
  assert.equal(lib.needsRegistration(base, { now, registeredAt: '2026-12-13T00:00:00Z' }), false);
  // A connection stamped by #1682 and not yet moved into shopify_live_state
  // must not re-register on every run either.
  const fresh = { ...base, meta: { order_webhooks: { registered_at: '2026-12-13T00:00:00Z' } } };
  assert.equal(lib.needsRegistration(fresh, { now }), false);
  const stale = { ...base, meta: { order_webhooks: { registered_at: '2026-12-01T00:00:00Z' } } };
  assert.equal(lib.needsRegistration(stale, { now }), true, 'Shopify drops subscriptions on reinstall; a stamp is not proof for ever');
  assert.equal(lib.needsRegistration({ ...base, sync_enabled: false }, { now }), false);
  assert.equal(lib.needsRegistration({ ...base, is_active: false }, { now }), false);
  assert.equal(lib.needsRegistration({ ...base, scopes_granted: ['read_products'] }, { now }), false);
  // A connection recorded before SILO stored scopes is syncing orders already.
  assert.equal(lib.needsRegistration({ ...base, scopes_granted: [] }, { now }), true);
});

check('7 a reinstalled store registers again at once, and only once', async () => {
  const now = Date.parse('2026-12-30T09:15:00Z');
  const conn = {
    id: 'c1', company_entity_id: 'co', shop_domain: 'a.myshopify.com', access_token: 't',
    is_active: true, sync_enabled: true, scopes_granted: ['read_orders'], meta: {},
    reopened_at: '2026-12-30T09:06:49Z',
  };
  assert.equal(lib.needsRegistration(conn, { now, registeredAt: '2026-12-29T22:27:01Z' }), true);
  assert.equal(lib.needsRegistration(conn, { now, registeredAt: '2026-12-30T09:12:20Z' }), false);
  // The whole path: a stamp from before the uninstall asks Shopify again and is replaced.
  let stamp = '2026-12-29T22:27:01Z';
  let asked = 0;
  const db = { from: () => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { webhooks_registered_at: stamp }, error: null }) }) }),
    upsert: async (row) => { stamp = row.webhooks_registered_at; return { error: null }; },
  }) };
  const fetchImpl = async () => {
    asked += 1;
    return new Response(JSON.stringify({ data: { webhookSubscriptionCreate: { webhookSubscription: { id: 'x' }, userErrors: [] } } }), { status: 200 });
  };
  const opts = { env: { SUPABASE_URL: 'https://p.supabase.co' }, fetchImpl, now };
  assert.equal((await lib.ensureOrderWebhooks(db, conn, opts)).stamped, true);
  assert.equal(asked, 4);
  assert.deepEqual(await lib.ensureOrderWebhooks(db, conn, opts), { skipped: 'not_due' });
  assert.equal(asked, 4);
});

check('7 the address is derived from the project, never guessed', () => {
  assert.equal(lib.orderWebhookUrl({ supabaseUrl: 'https://p.supabase.co/' }),
    'https://p.supabase.co/functions/v1/shopify-order-webhook');
  assert.equal(lib.orderWebhookUrl({ functionUrl: 'https://p.supabase.co/functions/v1/shopify-app-install' }),
    'https://p.supabase.co/functions/v1/shopify-order-webhook');
  assert.equal(lib.orderWebhookUrl({ supabaseUrl: 'https://p.supabase.co', override: 'https://elsewhere/hook' }),
    'https://elsewhere/hook');
  assert.equal(lib.orderWebhookUrl({}), null);
});

// 8 ── the live refresh, where a claimed day must never be left claimed -----
const liveDir = join(dir, 'live');
mkdirSync(join(liveDir, 'lib'), { recursive: true });
for (const f of ['shopify-sync-core', 'shopify-auth-lib', 'shopify-scopes', 'shopify-order-fact-keys', 'shopify-tenant-guard']) {
  writeFileSync(join(liveDir, 'lib', `${f}.mjs`), read(`scripts/lib/${f}.mjs`));
}
writeFileSync(join(liveDir, 'handler.mjs'), liveSrc);
const liveMod = await import(pathToFileURL(join(liveDir, 'handler.mjs')).href);

check('8 the live refresh takes the clock\'s key or the service key, and nothing else', async () => {
  const env = { SUPABASE_SERVICE_ROLE_KEY: 'service-key', SILO_CRON_KEY: 'cron-key' };
  const refuse = liveMod.createLiveRefreshHandler({
    env, createDb: () => { throw new Error('the database must not be reached'); },
  });
  const ask = (handle, headers) => handle(new Request('https://fn/shopify-live-refresh', { method: 'POST', headers }));

  // A member's own JWT passes the gateway (this function is public, because
  // the database's clock sends no Authorization at all) and must not pass here.
  assert.equal((await ask(refuse, { Authorization: 'Bearer a-members-own-token' })).status, 401);
  assert.equal((await ask(refuse, { 'x-silo-cron-key': 'not-the-cron-key' })).status, 401);
  assert.equal((await ask(refuse, {})).status, 401);

  let reached = 0;
  const allow = liveMod.createLiveRefreshHandler({
    env,
    createDb: () => ({ rpc: async () => { reached += 1; return { data: [], error: null }; } }),
    now: () => Date.parse('2026-12-14T05:40:00Z'),
  });
  // The database's minute job: silo_cron_call sends this header and no bearer.
  assert.equal((await ask(allow, { 'x-silo-cron-key': 'cron-key' })).status, 200);
  // The webhook's kick.
  assert.equal((await ask(allow, { Authorization: 'Bearer service-key' })).status, 200);
  assert.equal(reached, 2);
});

check('8 nothing due is a clean no-op', async () => {
  const calls = [];
  const handle = liveMod.createLiveRefreshHandler({
    env: { SUPABASE_SERVICE_ROLE_KEY: 'service-key' },
    createDb: () => ({ rpc: async (name, args) => { calls.push(name); return { data: [], error: null }; } }),
    // Pinned, because housekeeping runs on one minute of the hour.
    now: () => Date.parse('2026-12-14T05:40:00Z'),
  });
  const res = await handle(new Request('https://fn/shopify-live-refresh', {
    method: 'POST', headers: { Authorization: 'Bearer service-key' },
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.claimed, 0);
  assert.deepEqual(calls, ['shopify_claim_live_refresh']);
});

check('8 the receipt book is pruned once an hour, not once a minute', async () => {
  const seen = (minute) => {
    const calls = [];
    const handle = liveMod.createLiveRefreshHandler({
      env: { SUPABASE_SERVICE_ROLE_KEY: 'service-key' },
      createDb: () => ({ rpc: async (name) => { calls.push(name); return { data: [], error: null }; } }),
      now: () => Date.parse(`2026-12-14T05:${minute}:00Z`),
    });
    return handle(new Request('https://fn/shopify-live-refresh', {
      method: 'POST', headers: { Authorization: 'Bearer service-key' },
    })).then(() => calls);
  };
  assert.equal((await seen('40')).includes('shopify_webhook_prune'), false);
  assert.equal((await seen('07')).includes('shopify_webhook_prune'), true);
});

check('8 a day whose connection has gone is settled as failed, never left claimed', async () => {
  const settled = [];
  const db = {
    rpc: async (name, args) => {
      if (name === 'shopify_finish_live_refresh') { settled.push(args); return { data: true, error: null }; }
      return { data: true, error: null };
    },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
  };
  const out = await liveMod.refreshOneDay({
    db, env: {}, fetchImpl: async () => ({ ok: true }),
    row: { connection_id: 'c1', day_date: '2026-12-13', company_entity_id: 'a' }, owner: 'runner',
  });
  assert.match(out.error, /gone/);
  assert.equal(settled.length, 1, 'a claimed day was abandoned, so it sits out its whole lease');
  assert.equal(settled[0].p_ok, false);
  assert.equal(settled[0].p_day, '2026-12-13');
  assert.equal(settled[0].p_owner, 'runner');
});

// 9 ── which days a live rebuild may touch ----------------------------------
const coreDir = join(dir, 'core');
mkdirSync(coreDir, { recursive: true });
for (const f of ['shopify-sync-core', 'shopify-scopes', 'shopify-order-fact-keys']) {
  writeFileSync(join(coreDir, `${f}.mjs`), f === 'shopify-sync-core'
    ? coreMutation(read('scripts/lib/shopify-sync-core.mjs'))
    : read(`scripts/lib/${f}.mjs`));
}
const core = await import(pathToFileURL(join(coreDir, 'shopify-sync-core.mjs')).href);

check('9 a day Shopify will not answer for in full is never rebuilt', async () => {
  // No read_all_orders: Shopify answers 200 with only the last 60 days and no
  // error, so rebuilding an older day would delete complete sales and write
  // back a fraction. The refusal happens BEFORE anything is fetched -- the
  // fake database and fetch below would both throw if it did not.
  const capped = {
    id: 'c1', shop_domain: 'one.myshopify.com', access_token: 't',
    company_entity_id: 'a', scopes_granted: ['read_orders', 'read_products', 'read_inventory', 'read_locations'],
    meta: {},
  };
  const explode = () => { throw new Error('nothing may be read before the day is judged'); };
  const out = await core.runLiveDayRefresh({ from: explode, rpc: explode }, capped, {
    days: ['2026-09-01'], batchId: 'b', now: Date.parse('2026-12-14T06:00:00Z'),
  });
  assert.equal(out.skipped, true);
  assert.equal(out.reason, 'unreadable_window');
  assert.deepEqual(out.unreadable, ['2026-09-01']);
});

check('9 the same store\'s recent days are rebuilt as normal, and read_all_orders lifts the bound', async () => {
  const capped = {
    id: 'c1', shop_domain: 'one.myshopify.com', access_token: 't',
    company_entity_id: 'a', scopes_granted: ['read_orders', 'read_products', 'read_inventory', 'read_locations'],
    // A stored, fresh shop plan, so the accepted day goes straight on to the
    // read this check is about and asks Shopify nothing (check 11 is where the
    // plan read itself is pinned).
    meta: { shop_plan: { partner_development: false, read_at: new Date().toISOString() } },
  };
  let reached = 0;
  const stop = () => { reached += 1; throw new Error('stop here: the day was accepted'); };
  await assert.rejects(() => core.runLiveDayRefresh({ from: stop, rpc: stop }, capped, {
    days: ['2026-12-13'], batchId: 'b', now: Date.parse('2026-12-14T06:00:00Z'),
  }), /stop here/);
  assert.ok(reached > 0, 'yesterday was refused, and the live feed would do nothing at all');

  reached = 0;
  const full = { ...capped, scopes_granted: [...capped.scopes_granted, 'read_all_orders'] };
  await assert.rejects(() => core.runLiveDayRefresh({ from: stop, rpc: stop }, full, {
    days: ['2026-09-01'], batchId: 'b', now: Date.parse('2026-12-14T06:00:00Z'),
  }), /stop here/);
  assert.ok(reached > 0, 'a store that CAN read its whole history was still refused');
});

// 10 ── one store, two companies, on the live path too ----------------------
check('10 a store whose order facts another workspace holds is refused, and the day is settled failed', async () => {
  // Every other order-fact writer asks this; the live path is the one that
  // fans ONE delivery out to every live connection to the shop, so it has more
  // reason to ask. The fetch below throws if it ever gets as far as Shopify.
  const connection = {
    id: 'c1', shop_domain: 'one.myshopify.com', access_token: 't', auth_method: 'oauth',
    company_entity_id: 'a', meta: {},
    scopes_granted: ['read_orders', 'read_all_orders', 'read_products', 'read_inventory', 'read_locations'],
  };
  const settled = [];
  const db = {
    rpc: async (name, args) => {
      if (name === 'shopify_finish_live_refresh') { settled.push(args); return { data: true, error: null }; }
      if (name === 'shopify_order_facts_keyed_by_company') return { data: false, error: null };
      return { data: null, error: null };
    },
    from: (table) => {
      if (table === 'shopify_connections') {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: connection, error: null }) }) }) };
      }
      if (table === 'shopify_orders') {
        return { select: () => ({ eq: () => ({ limit: async () => ({ data: [{ company_entity_id: 'another-company' }], error: null }) }) }) };
      }
      throw new Error(`nothing else may be read once the store is held elsewhere: ${table}`);
    },
  };
  const out = await liveMod.refreshOneDay({
    db, env: {}, fetchImpl: async () => { throw new Error('Shopify must not be called at all'); },
    row: { connection_id: 'c1', day_date: '2026-12-13', company_entity_id: 'a' }, owner: 'runner',
  });
  assert.match(String(out.error), /held by another workspace/);
  assert.equal(settled.length, 1, 'the day was left claimed for its whole lease');
  assert.equal(settled[0].p_ok, false);
});

// 11 ── which KIND of store, before any row is built ------------------------
check('11 a live rebuild asks which kind of store this is before it reads an order', async () => {
  // On a Shopify development store every order is a test order, and
  // ordersToSalesRows decides whether to keep them from meta.shop_plan. A
  // rebuild that has not read the plan treats a dev store as a real one:
  // it deletes the day's rows and inserts none.
  const connection = {
    id: 'c1', shop_domain: 'one.myshopify.com', access_token: 't',
    company_entity_id: 'a', meta: {},
    scopes_granted: ['read_orders', 'read_all_orders', 'read_products', 'read_inventory', 'read_locations'],
  };
  const asked = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    asked.push({ url: String(url), body: String(init?.body || '') });
    throw new Error('stop here');
  };
  try {
    await core.runLiveDayRefresh({
      from: () => { throw new Error('a row was touched before the store was judged'); },
      rpc: async () => ({ data: null, error: null }),
    }, connection, { days: ['2026-12-13'], batchId: 'b', now: Date.parse('2026-12-14T06:00:00Z') });
  } catch { /* the fake Shopify always throws; what was ASKED is the check */ } finally {
    globalThis.fetch = realFetch;
  }
  assert.ok(asked.length, 'nothing was asked of Shopify at all');
  assert.match(asked[0].body, /partnerDevelopment/,
    'the first thing asked of Shopify was not which kind of store this is');
});

check('11 the catalogue cache is written to the live-state row, by whoever built it', async () => {
  const writes = [];
  const db = { from: (table) => ({ upsert: async (row, opts) => { writes.push({ table, row, opts }); return { error: null }; } }) };
  const connection = { id: 'c1', company_entity_id: 'a' };
  const skuMeta = new Map([['TEE-1', { product_title: 'Tee' }]]);
  const out = await core.cacheLiveSkuMeta(db, connection, skuMeta, { now: Date.parse('2026-12-14T05:00:00Z') });
  assert.equal(out.written, true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].table, 'shopify_live_state', 'the catalogue is back in the connection\'s own row');
  assert.equal(writes[0].opts.onConflict, 'connection_id');
  assert.ok(writes[0].row.sku_meta['TEE-1']);
  assert.equal(writes[0].row.sku_meta_at, '2026-12-14T05:00:00.000Z');

  // Nothing to write, and a failure that cannot fail the run that called it.
  assert.equal((await core.cacheLiveSkuMeta(db, connection, null)).written, false);
  const broken = { from: () => ({ upsert: async () => ({ error: { message: 'nope' } }) }) };
  const bad = await core.cacheLiveSkuMeta(broken, connection, skuMeta);
  assert.equal(bad.written, false);
  assert.match(bad.error, /nope/);
});

check('7 a live-state row that cannot be read is not a store with no stamp', async () => {
  // Treating a failed read as "never registered" would re-register all four
  // topics on every run, silently, for as long as the read keeps failing.
  const calls = [];
  const supabase = {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'relation does not exist' } }) }) }),
      upsert: async () => ({ error: null }),
    }),
  };
  const connection = { id: 'c1', company_entity_id: 'a', shop_domain: 'one.myshopify.com', access_token: 't', is_active: true, sync_enabled: true, scopes_granted: ['read_orders'], meta: {} };
  const out = await lib.ensureOrderWebhooks(supabase, connection, {
    env: ENV, fetchImpl: async (url) => { calls.push(String(url)); throw new Error('Shopify must not be asked'); },
  });
  assert.equal(out.skipped, 'state_unreadable');
  assert.match(String(out.error), /relation does not exist/);
  assert.equal(calls.length, 0, 'the store re-registered every topic off a failed read');
});

check('7 a store that can never register costs no query at all', async () => {
  let queried = 0;
  const supabase = { from: () => { queried += 1; return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }; } };
  const paused = { id: 'c1', company_entity_id: 'a', shop_domain: 'one.myshopify.com', is_active: true, sync_enabled: false, scopes_granted: ['read_orders'], meta: {} };
  const out = await lib.ensureOrderWebhooks(supabase, paused, { env: ENV, fetchImpl: async () => { throw new Error('no'); } });
  assert.equal(out.skipped, 'not_due');
  assert.equal(queried, 0);
});

// 12 ── the nightly warms the cache the live path reads --------------------
check('12 the nightly sales run writes the catalogue cache the live path reads', () => {
  // There is no harness that drives runIncrementalSales end to end, so this is
  // a shape check on its body: the call it lost once already (it was written in
  // the caller, off a `caches` key runIncrementalSales does not return, so it
  // wrote nothing at all, every night, for every store).
  const src = coreMutation(read('scripts/lib/shopify-sync-core.mjs'));
  const body = src.slice(src.indexOf('export async function runIncrementalSales'));
  const end = body.indexOf('\nexport ', 1);
  assert.match(end > 0 ? body.slice(0, end) : body, /await cacheLiveSkuMeta\(supabase, connection, skuMeta\);/,
    'the nightly no longer warms shopify_live_state.sku_meta, so every live rebuild walks the catalogue');
});

// 13 ── the lease says "still alive", not "should be quick" ----------------
check('13 a lease outlives the longest run a worker can have', async () => {
  // At 180s it did not, and production showed the cost: a 2,500-row day's
  // rebuild outran its lease, another sweep re-claimed the day mid-rebuild, and
  // the first run's settle then found a different owner and cleared nothing --
  // the guard working as designed. attempts climbed with no error until the day
  // parked at the cap and stopped refreshing live.
  const WORKER_WALL_CLOCK_MS = 400_000;
  assert.ok(liveMod.LEASE_SECONDS * 1000 > WORKER_WALL_CLOCK_MS,
    `a lease of ${liveMod.LEASE_SECONDS}s can expire while its run is still working, `
    + 'which costs that run its day');

  // And the claim is actually made for that long.
  const claims = [];
  const handle = liveMod.createLiveRefreshHandler({
    env: { SUPABASE_SERVICE_ROLE_KEY: 'service-key' },
    createDb: () => ({ rpc: async (name, args) => { claims.push({ name, args }); return { data: [], error: null }; } }),
    now: () => Date.parse('2026-12-14T05:40:00Z'),
  });
  await handle(new Request('https://fn/shopify-live-refresh', {
    method: 'POST', headers: { Authorization: 'Bearer service-key' },
  }));
  const claim = claims.find((c) => c.name === 'shopify_claim_live_refresh');
  assert.equal(claim.args.p_lease_seconds, liveMod.LEASE_SECONDS);
});

// 14 ── how far back a LIVE rebuild goes ------------------------------------
check('14 a day beyond the live horizon is recorded and not queued', async () => {
  // Rebuilding a heavy historical day inside an edge worker is what killed 99
  // of 240 runs in four hours. The nightly reconciles those days instead.
  const calls = [];
  const db = {
    rpc: async (name, args) => { calls.push({ name, args }); return { data: { connections: 1, recorded: 1, days_marked: 1, kick: true }, error: null }; },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
  };
  const handle = handlerMod.createOrderWebhookHandler({
    now: PINNED_NOW,
    env: ENV, db, fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
    waitUntil: () => {},
  });
  const send = async (createdAt) => {
    const body = JSON.stringify({ id: 99, created_at: createdAt });
    const res = await handle(new Request('https://fn/shopify-order-webhook', {
      method: 'POST',
      headers: {
        'X-Shopify-Shop-Domain': 'one.myshopify.com', 'X-Shopify-Topic': 'orders/updated',
        'X-Shopify-Webhook-Id': `wh-${createdAt}`, 'X-Shopify-Hmac-Sha256': sign(body),
      },
      body,
    }));
    return res.json();
  };

  const old = await send('2026-11-26T10:00:00-08:00');
  assert.equal(old.ignored, 'beyond_live_horizon');
  assert.deepEqual(old.days, ['2026-11-26']);
  // Recorded, with no day on it: the receipt is what makes Shopify's retries a
  // no-op, and the log is where someone looks to see the refund arrived.
  const oldCall = calls.find((c) => c.name === 'shopify_webhook_record');
  assert.ok(oldCall, 'the delivery was not recorded at all, so a retry is news again');
  assert.deepEqual(oldCall.args.p_days, [], 'a Black Friday day was queued for a live rebuild');

  const recent = await send('2026-12-13T21:00:00-08:00');
  assert.equal(recent.ok, true);
  const marked = calls.filter((c) => c.name === 'shopify_webhook_record')[1];
  assert.deepEqual(marked.args.p_days, ['2026-12-13'], 'yesterday, in the shop\'s own day, was dropped');
});

check('14 the horizon is a bound on days, not on how they are written', () => {
  const now = PINNED_NOW();
  // A horizon of 2 means today, yesterday and the day before -- no more.
  assert.deepEqual(lib.daysWithinLiveHorizon(['2026-12-14', '2026-12-13', '2026-12-12', '2026-12-11', '2026-11-26'], { now }),
    ['2026-12-14', '2026-12-13', '2026-12-12']);
  // A shop a day ahead of the server is still inside it; a day further out than
  // that is a skewed clock, and nothing would ever reconcile it.
  assert.deepEqual(lib.daysWithinLiveHorizon(['2026-12-15'], { now }), ['2026-12-15']);
  assert.deepEqual(lib.daysWithinLiveHorizon(['2026-12-16', '2027-03-01'], { now }), []);
  assert.deepEqual(lib.daysWithinLiveHorizon([], { now }), []);
  assert.deepEqual(lib.daysWithinLiveHorizon(null, { now }), []);
});

// 15 ── a lost lease is the one failure that left no trace -------------------
check('15 a run that lost its lease says so', async () => {
  const connection = {
    id: 'c1', shop_domain: 'one.myshopify.com', access_token: 't', auth_method: 'oauth',
    company_entity_id: 'a', meta: { shop_plan: { partner_development: false, read_at: new Date().toISOString() } },
    scopes_granted: ['read_orders', 'read_all_orders', 'read_products', 'read_inventory', 'read_locations'],
  };
  const db = {
    // false is the RPC saying "you do not hold this lease any more" -- not an error.
    rpc: async (name) => (name === 'shopify_finish_live_refresh'
      ? { data: false, error: null }
      : { data: null, error: null }),
    from: (table) => {
      if (table === 'shopify_connections') {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: connection, error: null }) }) }) };
      }
      if (table === 'shopify_orders') {
        return { select: () => ({ eq: () => ({ limit: async () => ({ data: [], error: null }) }) }) };
      }
      return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
    },
  };
  const out = await liveMod.refreshOneDay({
    db, env: {}, fetchImpl: async () => { throw new Error('Shopify is not reachable in this check'); },
    row: { connection_id: 'c1', day_date: '2026-12-13', company_entity_id: 'a' }, owner: 'runner',
  });
  assert.equal(out.lease_lost, true, 'a stolen lease is still invisible: attempts climb and nothing says why');
});

// 16 ── a day is replaced in ONE transaction --------------------------------
check('16 a rebuild stages its rows and swaps them in; it never deletes the day itself', async () => {
  // The fault this check exists for: delete-then-upsert-in-chunks through
  // PostgREST is several transactions, so between them the day is genuinely
  // incomplete to every reader. Dec 13 was read at $87,750 against a real
  // $135,669 on 2026-12-14, which is what put a false "-$48k" on the page.
  const connection = {
    id: 'c1', shop_domain: 'one.myshopify.com', access_token: 't', company_entity_id: 'a',
    scopes_granted: ['read_orders', 'read_all_orders', 'read_products', 'read_inventory', 'read_locations'],
    meta: { shop_plan: { partner_development: false, read_at: new Date().toISOString() } },
  };
  const staged = [];
  const rpcs = [];
  const forbidden = [];
  const db = {
    rpc: async (name, args) => { rpcs.push({ name, args }); return { data: {}, error: null }; },
    from: (table) => ({
      insert: async (payload) => { staged.push({ table, payload }); return { error: null }; },
      upsert: async (payload) => { staged.push({ table, payload, upsert: true }); return { error: null }; },
      delete: () => {
        forbidden.push(table);
        const chain = new Proxy({}, { get: () => () => chain });
        return chain;
      },
    }),
  };
  const rows = [
    { row_hash: 'h1', day_date: '2026-12-13', total_orders: 1, total_sales: 100 },
    { row_hash: 'h2', day_date: '2026-12-13', total_orders: 0, total_sales: -10 },
  ];
  const written = await core.swapSalesDayRows(db, connection, {
    rows, start: '2026-12-13', end: '2026-12-13', syncedAt: '2026-12-14T06:00:00Z',
    token: '00000000-0000-4000-8000-000000000001',
  });

  assert.equal(written, 2);
  assert.deepEqual(forbidden, [], 'the client deleted the day itself, so a reader can still see it half-built');
  assert.equal(staged.length, 1, 'the rows were not staged in one write');
  assert.equal(staged[0].table, 'sales_by_day_rebuild');
  assert.ok(!staged[0].upsert, 'staging has no conflict target and wants none');
  assert.equal(staged[0].payload.length, 2);
  assert.equal(staged[0].payload[0].token, '00000000-0000-4000-8000-000000000001');
  assert.deepEqual(staged[0].payload[0].row, rows[0], 'the row goes to the database as the client built it');

  assert.equal(rpcs.length, 1, 'nothing swapped the staged rows in');
  assert.equal(rpcs[0].name, 'shopify_commit_sales_day_rebuild');
  assert.deepEqual(rpcs[0].args, {
    p_token: '00000000-0000-4000-8000-000000000001',
    p_company: 'a',
    p_shop: 'one.myshopify.com',
    p_source: 'shopify_api',
    p_start: '2026-12-13',
    p_end: '2026-12-13',
    // The fetch these rows came from: a day already rebuilt from a NEWER fetch
    // must be left alone, however the two runs are ordered.
    p_synced_at: '2026-12-14T06:00:00Z',
  });
});

check('16 a day whose orders all went away is still emptied, and a failed swap is loud', async () => {
  const connection = { id: 'c1', shop_domain: 'one.myshopify.com', company_entity_id: 'a' };
  const rpcs = [];
  const db = {
    rpc: async (name, args) => { rpcs.push(args); return { data: {}, error: null }; },
    from: () => { throw new Error('nothing may be written when there is nothing to stage'); },
  };
  const written = await core.swapSalesDayRows(db, connection, { rows: [], start: '2026-12-13', end: '2026-12-13' });
  assert.equal(written, 0);
  assert.equal(rpcs.length, 1,
    'with nothing to stage the swap was skipped, so a day whose orders were all cancelled keeps its old rows for ever');

  const broken = {
    rpc: async () => ({ data: null, error: { message: 'deadlock detected' } }),
    from: () => ({ insert: async () => ({ error: null }) }),
  };
  await assert.rejects(
    () => core.swapSalesDayRows(broken, connection, { rows: [{ row_hash: 'h' }], start: '2026-12-13', end: '2026-12-13' }),
    /rebuild swap failed: deadlock detected/,
    'a swap that failed was reported as a rebuilt day',
  );
});

check('16 the rebuild itself goes through the swap, with nothing deleted on the way', async () => {
  // End to end through rebuildSalesDays, with Shopify answering "no orders" --
  // which is still a rebuild: the window's rows must go, and they must go in
  // the same transaction as whatever replaces them.
  const connection = {
    id: 'c1', shop_domain: 'one.myshopify.com', access_token: 't', company_entity_id: 'a',
    scopes_granted: ['read_orders', 'read_all_orders', 'read_products', 'read_inventory', 'read_locations'],
    meta: { shop_plan: { partner_development: false, read_at: new Date().toISOString() } },
  };
  const deletes = [];
  const rpcs = [];
  const db = {
    rpc: async (name, args) => { rpcs.push({ name, args }); return { data: {}, error: null }; },
    from: (table) => ({
      insert: async () => ({ error: null }),
      upsert: async () => ({ error: null }),
      select: () => ({ eq: () => ({ eq: () => ({ limit: async () => ({ data: [], error: null }) }) }) }),
      delete: () => {
        deletes.push(table);
        const chain = new Proxy({}, { get: () => () => chain });
        return chain;
      },
    }),
  };
  const syncedAt = new Date().toISOString();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ orders: [] }), {
    status: 200, headers: { 'content-type': 'application/json' },
  });
  let out;
  try {
    out = await core.rebuildSalesDays(db, connection, {
      dates: ['2026-12-13'], batchId: 'b', syncedAt,
      headers: {}, base: 'https://one.myshopify.com/admin/api/2026-10',
      locationContext: { dbLocationMap: new Map() }, skuMeta: new Map(),
    });
  } finally {
    globalThis.fetch = realFetch;
  }

  assert.equal(out.days_rebuilt, 1);
  assert.deepEqual(deletes.filter((t) => t === 'sales_by_day'), [],
    'the rebuild deleted the day through PostgREST, so a reader can see it emptied before it is refilled');
  const swaps = rpcs.filter((r) => r.name === 'shopify_commit_sales_day_rebuild');
  assert.equal(swaps.length, 1, 'the window was never swapped');
  assert.equal(swaps[0].args.p_start, '2026-12-13');
  assert.equal(swaps[0].args.p_end, '2026-12-13');
  assert.equal(swaps[0].args.p_synced_at, syncedAt,
    'the swap was not told which fetch it is carrying, so a slower older run can overwrite a newer day');
});

let failed = 0;
for (const [name, fn] of checks) {
  try { await fn(); console.log(`ok   ${name}`); } catch (err) {
    failed += 1;
    console.error(`FAIL ${name}\n     ${String(err?.message ?? err)}`);
  }
}
if (failed) { console.error(`\n${failed} of ${checks.length} checks failed.`); process.exit(1); }
console.log(`\n${checks.length} checks passed.`);
