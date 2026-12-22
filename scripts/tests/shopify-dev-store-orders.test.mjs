// A Shopify DEVELOPMENT store's orders are all test orders, so the rule that
// keeps test orders out of a real store's books imported NOTHING from one --
// which is what Shopify's App Store reviewer saw on 2026-12-11: 6 orders
// fetched, 0 rows written, and the stage still reported "done" (requirement
// 2.1.4, "the data didn't sync properly").
//
// Four things are pinned here, for both copies of the core:
//   1. test orders count only on a store Shopify itself calls a development
//      store, read from the store and cached on the connection as data;
//   2. a refused Shopify call carries its status, so an empty error body can
//      never again be reported as the bare word "Error";
//   3. a store with no Shopify Payments SKIPS payouts (402/403/404) instead of
//      failing the step -- raising there abandoned the rest of the run, so
//      collections, customers, inventory and the catalog never imported;
//   4. a temporary 5xx on a READ is asked again, a bounded number of times,
//      instead of abandoning the store for the whole run.
import {
  includesTestOrders,
  readShopPlan,
  ensureShopPlan,
  shopifyHttpError,
  ordersToSalesRows,
  ordersToOrderRows,
  orderNeedsPaidDate,
  runPayoutsSync,
  getAll,
  fetchOrderPaidDates,
  fetchWithRetry,
  DEV_STORE_PLAN_NAMES,
} from '../lib/shopify-sync-core.mjs';
import * as edge from '../../supabase/functions/shopify-sync-run/lib/shopify-sync-core.mjs';
import { createFakeSupabase } from './lib/fake-supabase.mjs';
import { runOutcomeReport, STAGE_STATES } from '../lib/sync-plan.mjs';

let failures = 0;
let count = 0;
async function test(name, fn) {
  count++;
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (err) { failures++; console.log(`  FAIL ${name}\n       ${err.message}`); }
}
function eq(actual, expected, what) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}
function ok(v, what) { if (!v) throw new Error(what); }

const DEV_META = { shop_plan: { partner_development: true, read_at: new Date().toISOString() } };
const baseConn = {
  id: 'c-1',
  company_entity_id: 'co-1',
  shop_domain: 'app-review-x.myshopify.com',
  access_token: 'shpat_x',
  default_location_code: 'online',
};
const realStore = { ...baseConn, meta: {} };
const devStore = { ...baseConn, meta: DEV_META };

const testOrder = {
  id: 9001,
  test: true,
  source_name: 'web',
  created_at: '2026-12-10T12:00:00-08:00',
  updated_at: '2026-12-10T12:00:00-08:00',
  currency: 'USD',
  total_price: '50.00',
  subtotal_price: '50.00',
  total_discounts: '0.00',
  line_items: [{ id: 1, sku: 'sku-1', title: 'The Snowboard', quantity: 1, price: '50.00', total_discount: '0.00' }],
  refunds: [],
};

for (const [label, lib] of [['node', { includesTestOrders, ordersToSalesRows, ordersToOrderRows }], ['edge', edge]]) {
  await test(`${label}: a real store's test order is still not a sale`, async () => {
    const { salesRows } = await lib.ordersToSalesRows({
      orders: [testOrder], connection: realStore, locationMap: new Map(), skuMeta: new Map(),
      syncedAt: '2026-12-11T00:00:00Z', batchId: 'b1',
    });
    eq(salesRows.length, 0, 'sales rows');
    const { orderRows } = lib.ordersToOrderRows({
      orders: [testOrder], connection: realStore, skuMeta: new Map(),
      syncedAt: '2026-12-11T00:00:00Z', batchId: 'b1',
    });
    eq(orderRows.length, 0, 'order rows');
  });

  await test(`${label}: a development store's test order IS its sale`, async () => {
    const { salesRows } = await lib.ordersToSalesRows({
      orders: [testOrder], connection: devStore, locationMap: new Map(), skuMeta: new Map(),
      syncedAt: '2026-12-11T00:00:00Z', batchId: 'b1',
    });
    ok(salesRows.length > 0, 'a development store wrote no sales row');
    const { orderRows } = lib.ordersToOrderRows({
      orders: [testOrder], connection: devStore, skuMeta: new Map(),
      syncedAt: '2026-12-11T00:00:00Z', batchId: 'b1',
    });
    eq(orderRows.length, 1, 'order rows');
  });

  await test(`${label}: only the store's own answer turns it on`, () => {
    eq(lib.includesTestOrders(realStore), false, 'no shop_plan');
    eq(lib.includesTestOrders({ ...baseConn, meta: { shop_plan: { partner_development: false } } }), false, 'paying store');
    eq(lib.includesTestOrders({ ...baseConn, meta: { shop_plan: { partner_development: 'true' } } }), false, 'a string is not the boolean');
    eq(lib.includesTestOrders(devStore), true, 'development store');
  });
}

await test('paid-date lookup follows the same rule', () => {
  const draft = { ...testOrder, source_name: 'shopify_draft_order' };
  eq(orderNeedsPaidDate(draft), false, 'test order on a real store');
  eq(orderNeedsPaidDate(draft, { includeTestOrders: true }), true, 'test order on a development store');
  eq(orderNeedsPaidDate({ ...draft, test: false }), true, 'a real draft order is unaffected');
});

await test('the plan is read from GraphQL first, REST second', async () => {
  const graphql = async () => ({ shop: { plan: { partnerDevelopment: true, displayName: 'Developer Preview' } } });
  const viaGraphql = await readShopPlan(baseConn, { graphql });
  eq([viaGraphql.partner_development, viaGraphql.source], [true, 'graphql'], 'graphql answer');

  const refuse = async () => { throw new Error('Field partnerDevelopment does not exist'); };
  const viaRest = await readShopPlan(baseConn, {
    graphql: refuse,
    fetchJson: async () => ({ shop: { plan_name: 'partner_test', plan_display_name: 'Developer Preview' } }),
  });
  eq([viaRest.partner_development, viaRest.plan_name, viaRest.source], [true, 'partner_test', 'rest'], 'rest fallback');

  const paying = await readShopPlan(baseConn, {
    graphql: refuse,
    fetchJson: async () => ({ shop: { plan_name: 'basic' } }),
  });
  eq(paying.partner_development, false, 'a paying plan');

  const neither = await readShopPlan(baseConn, {
    graphql: refuse,
    fetchJson: async () => { throw new Error('403'); },
  });
  eq(neither, null, 'both refused');
  ok(DEV_STORE_PLAN_NAMES.has('partner_test'), 'partner_test is a development plan');
});

await test('the plan reaches THIS run even when the row cannot be written', async () => {
  // The caller reads connection.meta, not the return value, so a failed write
  // used to leave the run that had just learned this is a development store
  // treating it as a real one -- writing 0 rows and reporting success.
  // A Supabase whose writes all fail.
  const broken = {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'down' } }) }) }),
      update: () => ({ eq: async () => ({ data: null, error: { message: 'down' } }) }),
    }),
  };
  const conn = { ...baseConn, meta: {} };
  await ensureShopPlan(broken, conn, { graphql: async () => ({ shop: { plan: { partnerDevelopment: true } } }) });
  eq(includesTestOrders(conn), true, 'this run must still import the store it just identified');
});

await test('the stored plan is merged into the row as it stands, not over it', async () => {
  // meta also carries history_backfill, which a Cancel or a newer Start may
  // have changed since this process loaded the row.
  const supabase = createFakeSupabase();
  supabase.from('shopify_connections').insert({
    id: 'c-1', meta: { last_order_sync_at: '2026-12-10T00:00:00Z' },
  });
  const conn = { ...baseConn, meta: { last_order_sync_at: '2026-01-01T00:00:00Z' } };
  await ensureShopPlan(supabase, conn, { graphql: async () => ({ shop: { plan: { partnerDevelopment: false } } }) });
  const written = supabase.calls.updates.filter((u) => u.table === 'shopify_connections').pop();
  eq(written.patch.meta.last_order_sync_at, '2026-12-10T00:00:00Z',
    'the write put back the value this process had loaded, overwriting a newer one');
  eq(written.patch.meta.shop_plan.partner_development, false, 'and still stored the plan');
  eq(conn.meta.last_order_sync_at, '2026-12-10T00:00:00Z',
    'and the in-memory copy kept the stale value, which the next write pushes back');
});

// A running backfill owns `meta`: writing the whole column back is the stomp
// shopify-sync-run/lib/history-chunk-persist.mjs exists to prevent, and a
// Cancel landing mid-probe would be reverted to `running`.
await test('nothing is written while a history backfill is running', async () => {
  const supabase = createFakeSupabase();
  supabase.from('shopify_connections').insert({ id: 'c-1', meta: { history_backfill: { status: 'running' } } });
  const conn = { ...baseConn, meta: { history_backfill: { status: 'running' } } };
  await ensureShopPlan(supabase, conn, { graphql: async () => ({ shop: { plan: { partnerDevelopment: true } } }) });
  eq(supabase.calls.updates.filter((u) => u.table === 'shopify_connections').length, 0, 'no write');
  eq(includesTestOrders(conn), true, 'but this import still knows what kind of store it is');
});

// 6 fetched and 0 written was the whole report. Say which filter did it.
await test('the dropped test orders are counted and reported', async () => {
  const r = await ordersToSalesRows({
    orders: [testOrder, { ...testOrder, id: 9002 }], connection: realStore,
    locationMap: new Map(), skuMeta: new Map(), syncedAt: '2026-12-11T00:00:00Z', batchId: 'b1',
  });
  eq(r.skipped.test_orders, 2, 'the count a log and a stored record can name');
  const kept = await ordersToSalesRows({
    orders: [testOrder], connection: devStore,
    locationMap: new Map(), skuMeta: new Map(), syncedAt: '2026-12-11T00:00:00Z', batchId: 'b1',
  });
  eq([kept.skipped.test_orders, kept.testOrdersKept], [0, 1], 'and the count on a development store');
});

await test('an unread plan never makes a real store look like a development one', async () => {
  const supabase = createFakeSupabase();
  const conn = { ...baseConn, meta: {} };
  const plan = await ensureShopPlan(supabase, conn, {
    graphql: async () => { throw new Error('nope'); },
    fetchJson: async () => { throw new Error('nope'); },
  });
  eq(plan, null, 'nothing stored');
  eq(includesTestOrders(conn), false, 'and test orders stay out');
});

await test('an unreadable probe says which answer is actually in force', async () => {
  // The whole 2.1.4 failure was a log that did not say what happened. A
  // warning that names the wrong outcome is the same fault: this one fired
  // "treated as a real one" while a stored development-store flag was still
  // in force, i.e. while test orders WERE being imported.
  const dead = { graphql: async () => { throw new Error('nope'); }, fetchJson: async () => { throw new Error('nope'); } };
  const stale = (partner_development) => ({
    ...baseConn,
    meta: { shop_plan: { partner_development, read_at: new Date(Date.now() - 48 * 3600 * 1000).toISOString() } },
  });

  for (const [label, lib] of [['node', { ensureShopPlan }], ['edge', edge]]) {
    const said = [];
    const warn = console.warn;
    console.warn = (m) => said.push(String(m));
    try {
      const devConn = stale(true);
      await lib.ensureShopPlan(createFakeSupabase(), devConn, dead);
      eq(includesTestOrders(devConn), true, `${label}: a stored development flag stays in force`);
      const devSaid = said.join(' | ');
      ok(/development store/.test(devSaid), `${label}: did not name the outcome: ${devSaid}`);
      ok(!/treated as a real/.test(devSaid), `${label}: claimed a real store while importing test orders: ${devSaid}`);
      ok(/out of date/.test(devSaid), `${label}: did not say the reading is stale: ${devSaid}`);

      said.length = 0;
      const realConn = stale(false);
      await lib.ensureShopPlan(createFakeSupabase(), realConn, dead);
      eq(includesTestOrders(realConn), false, `${label}: a stored real-store flag stays in force`);
      ok(/treated as a real store/.test(said.join(' | ')), `${label}: did not name the outcome: ${said.join(' | ')}`);

      said.length = 0;
      await lib.ensureShopPlan(createFakeSupabase(), { ...baseConn, meta: {} }, dead);
      ok(/no stored answer/.test(said.join(' | ')), `${label}: did not say there was nothing stored: ${said.join(' | ')}`);
    } finally {
      console.warn = warn;
    }
  }
});

await test('the plan is stored on the connection and re-read once a day', async () => {
  const supabase = createFakeSupabase();
  let reads = 0;
  const graphql = async () => { reads += 1; return { shop: { plan: { partnerDevelopment: true } } }; };
  const conn = { ...baseConn, meta: { last_order_sync_at: '2026-12-01T00:00:00Z' } };

  await ensureShopPlan(supabase, conn, { graphql });
  eq(reads, 1, 'first read');
  eq(conn.meta.shop_plan.partner_development, true, 'stored on the connection');
  eq(conn.meta.last_order_sync_at, '2026-12-01T00:00:00Z', 'other meta kept');
  ok(supabase.calls.updates.some((u) => u.table === 'shopify_connections'), 'written back to the row');

  await ensureShopPlan(supabase, conn, { graphql });
  eq(reads, 1, 'a fresh answer is not re-read');

  conn.meta.shop_plan.read_at = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
  await ensureShopPlan(supabase, conn, { graphql });
  eq(reads, 2, 'a day-old answer is re-read -- a development store can be bought');
});

for (const [label, lib] of [['node', { shopifyHttpError }], ['edge', edge]]) {
  await test(`${label}: a refused call with an empty body still says what happened`, async () => {
    const res = { status: 403, statusText: 'Forbidden', text: async () => '' };
    const err = await lib.shopifyHttpError(res, 'https://x.myshopify.com/admin/api/2025-01/shopify_payments/payouts.json?limit=250');
    eq(err.status, 403, 'status on the error');
    ok(/403/.test(err.message), `no status in the message: ${err.message}`);
    ok(/empty response body/.test(err.message), `no body note: ${err.message}`);
    ok(/payouts\.json/.test(err.message), `no path: ${err.message}`);
    ok(String(err) !== 'Error', 'printed as the bare word "Error"');
  });
}

// runPayoutsSync over a stubbed Shopify: the store answers the payouts
// endpoint the way one without Shopify Payments does.
function stubFetch(status, body = '') {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false, status, statusText: '', headers: new Map(),
    text: async () => body, json: async () => ({}),
  });
  // A 5xx is now waited out before it is thrown. The waits themselves are
  // pinned further down; here they would only add a minute to the suite.
  const realTimer = globalThis.setTimeout;
  globalThis.setTimeout = (fn, _ms, ...args) => realTimer(fn, 0, ...args);
  return () => { globalThis.fetch = original; globalThis.setTimeout = realTimer; };
}

for (const [label, lib] of [['node', { runPayoutsSync }], ['edge', edge]]) {
  // Only 404 means the store has no Shopify Payments: nothing to read, for
  // ever. 403 is Shopify refusing (which can be a live token whose scopes no
  // longer match SILO's stored copy) and 402 is Shopify's documented "the shop
  // is frozen over an unpaid bill" -- a real store using Shopify Payments
  // whose payouts are unreadable today. Neither may be stored as the durable
  // claim that there was nothing there.
  for (const [status, reason] of [[404, 'no_shopify_payments'],
    [403, 'payouts_refused_by_shopify'], [402, 'shop_frozen_unpaid_shopify_bill']]) {
    await test(`${label}: payouts answers ${status} -> skip, reason ${reason}`, async () => {
      const supabase = createFakeSupabase();
      const restore = stubFetch(status);
      try {
        const res = await lib.runPayoutsSync(supabase, {
          ...baseConn, meta: DEV_META, scopes_granted: ['read_shopify_payments_payouts'],
        }, { batchId: 'b1' });
        eq([res.skipped, res.reason], [true, reason], 'skip');
        eq(res.missing, undefined, 'not reported as a missing scope');
      } finally { restore(); }
    });
  }

  await test(`${label}: a 5xx whose BODY mentions 403 is not a benign skip`, async () => {
    const supabase = createFakeSupabase();
    const restore = stubFetch(503, 'upstream said 403 Not Found while proxying');
    try {
      let threw = null;
      try {
        await lib.runPayoutsSync(supabase, {
          ...baseConn, meta: DEV_META, scopes_granted: ['read_shopify_payments_payouts'],
        }, { batchId: 'b1' });
      } catch (err) { threw = err; }
      ok(threw, 'a 503 was read as "the store has no Shopify Payments"');
    } finally { restore(); }
  });

  await test(`${label}: a real refusal is still an error`, async () => {
    const supabase = createFakeSupabase();
    const restore = stubFetch(500, 'upstream exploded');
    try {
      let threw = null;
      try {
        await lib.runPayoutsSync(supabase, {
          ...baseConn, meta: DEV_META, scopes_granted: ['read_shopify_payments_payouts'],
        }, { batchId: 'b1' });
      } catch (err) { threw = err; }
      ok(threw, 'a 500 was swallowed');
      ok(/500/.test(threw.message), `the status is not in the message: ${threw.message}`);
    } finally { restore(); }
  });
}

// The verdict a first import gets. The bootstrap dispatches a MANUAL run, so a
// step judged "did not do what was asked" fails it -- which is what kept the
// storefront stage red and retrying for a store that simply has no Shopify
// Payments.
await test('"nothing to read" completes a manual run; a missing scope still fails it', () => {
  const one = (state) => runOutcomeReport({
    manual: true,
    outcomes: [{ shopDomain: 's', jobType: 'payouts_sync', state, requested: true, detail: null }],
  });
  eq(one('nothing_to_read').exitCode, 0, 'a store with no payouts must not fail its first import');
  eq(one('scope_skipped').exitCode, 1, 'a missing scope still has a fix to point at');
  eq(one('error').exitCode, 1, 'and a refusal is still a failure');
  ok(STAGE_STATES.includes('nothing_to_read'), 'the state must be a declared one');
});

// A single 503 on orders.json skipped the largest store for a whole run
// (2026-12-22). Driven through the real getAll with only fetch and the wait
// replaced, so pagination and the thrown refusal are the shipped ones.
for (const [label, lib] of [['node', { getAll, fetchWithRetry }], ['edge', edge]]) {
  const url = 'https://x.myshopify.com/admin/api/2025-01/orders.json';
  const page = (rows, next) => new Response(JSON.stringify({ orders: rows }), {
    status: 200, headers: next ? { link: `<${next}>; rel="next"` } : {},
  });
  const drive = async (answers, run) => {
    const real = globalThis.fetch;
    const asked = [];
    const waits = [];
    globalThis.fetch = async (u) => { asked.push(String(u)); return answers[Math.min(asked.length - 1, answers.length - 1)](); };
    try {
      const out = await run(async (ms) => { waits.push(ms); });
      return { out, asked, waits };
    } catch (err) { return { err, asked, waits }; } finally { globalThis.fetch = real; }
  };
  const down = (status, headers) => () => new Response('<html>busy</html>', { status, headers });

  await test(`${label}: a 503 on the second page is asked again and no row is lost or repeated`, async () => {
    const r = await drive([() => page([{ id: 1 }], `${url}?p=2`), down(503), down(502), () => page([{ id: 2 }])],
      (wait) => lib.getAll({}, url, { wait }));
    eq(r.out, [{ id: 1 }, { id: 2 }], 'rows');
    eq(r.asked, [url, `${url}?p=2`, `${url}?p=2`, `${url}?p=2`], 'requests');
    eq(r.waits, [2000, 5000], 'waits');
  });
  await test(`${label}: a store that stays down fails after four attempts, with its status`, async () => {
    const r = await drive([down(503)], (wait) => lib.getAll({}, url, { wait }));
    eq(r.asked.length, 4, 'attempts');
    eq(r.err?.status, 503, 'status');
    ok(/503/.test(r.err?.message || ''), 'the message names the status');
  });
  await test(`${label}: Retry-After is honoured, and capped`, async () => {
    const r = await drive([down(503, { 'retry-after': '9' }), down(503, { 'retry-after': '3600' }), () => page([])],
      (wait) => lib.getAll({}, url, { wait }));
    eq(r.waits, [9000, 15000], 'waits');
  });
  await test(`${label}: a refusal is not a temporary error`, async () => {
    for (const status of [401, 403, 404]) {
      const r = await drive([down(status)], (wait) => lib.getAll({}, url, { wait }));
      eq([r.asked.length, r.err?.status], [1, status], `a ${status}`);
    }
  });
  await test(`${label}: a caller that must not wait gets the refusal at once`, async () => {
    const r = await drive([down(503)], (wait) => lib.getAll({}, url, { wait, waits: [] }));
    eq([r.asked.length, r.waits.length, r.err?.status], [1, 0, 503], 'one request, no wait');
  });
  await test(`${label}: the shared request helper still never repeats a POST on a 5xx`, async () => {
    const r = await drive([down(503)], () => lib.fetchWithRetry(url, { method: 'POST' }));
    eq([r.asked.length, r.out?.status], [1, 503], 'one POST');
  });
}

// One lookup per order: waiting out an outage on each would take hours.
await test('the per-order paid-date lookup does not wait out a 5xx', async () => {
  const real = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = async () => { asked += 1; return new Response('busy', { status: 503 }); };
  try {
    const orders = [1, 2, 3].map((id) => ({ id, financial_status: 'paid', payment_terms: { id: 1 }, source_name: 'web' }));
    const started = Date.now();
    const { stats } = await fetchOrderPaidDates({}, 'https://x.myshopify.com/admin/api/2025-01', orders);
    ok(stats.candidates === 3, `the fixture orders must need a lookup, got ${JSON.stringify(stats)}`);
    eq([asked, stats.failed], [3, 3], 'one request per order, each counted as failed');
    ok(Date.now() - started < 1500, 'it waited');
  } finally { globalThis.fetch = real; }
});

console.log(`\n${count - failures}/${count} passed`);
if (failures) process.exit(1);
