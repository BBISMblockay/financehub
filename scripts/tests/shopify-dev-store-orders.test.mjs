// A Shopify DEVELOPMENT store's orders are all test orders, so the rule that
// keeps test orders out of a real store's books imported NOTHING from one --
// which is what Shopify's App Store reviewer saw on 2026-12-11: 6 orders
// fetched, 0 rows written, and the stage still reported "done" (requirement
// 2.1.4, "the data didn't sync properly").
//
// Three things are pinned here, for both copies of the core:
//   1. test orders count only on a store Shopify itself calls a development
//      store, read from the store and cached on the connection as data;
//   2. a refused Shopify call carries its status, so an empty error body can
//      never again be reported as the bare word "Error";
//   3. a store with no Shopify Payments SKIPS payouts (402/403/404) instead of
//      failing the step -- raising there abandoned the rest of the run, so
//      collections, customers, inventory and the catalog never imported.
import {
  includesTestOrders,
  readShopPlan,
  ensureShopPlan,
  shopifyHttpError,
  ordersToSalesRows,
  ordersToOrderRows,
  orderNeedsPaidDate,
  runPayoutsSync,
  DEV_STORE_PLAN_NAMES,
} from '../lib/shopify-sync-core.mjs';
import * as edge from '../../supabase/functions/shopify-sync-run/lib/shopify-sync-core.mjs';
import { createFakeSupabase } from './lib/fake-supabase.mjs';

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
  return () => { globalThis.fetch = original; };
}

for (const [label, lib] of [['node', { runPayoutsSync }], ['edge', edge]]) {
  for (const status of [402, 403, 404]) {
    await test(`${label}: payouts on a store with no Shopify Payments is a skip (${status})`, async () => {
      const supabase = createFakeSupabase();
      const restore = stubFetch(status);
      try {
        const res = await lib.runPayoutsSync(supabase, {
          ...baseConn, meta: DEV_META, scopes_granted: ['read_shopify_payments_payouts'],
        }, { batchId: 'b1' });
        eq([res.skipped, res.reason], [true, 'no_shopify_payments'], 'skip');
        eq(res.missing, undefined, 'not reported as a missing scope');
      } finally { restore(); }
    });
  }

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

console.log(`\n${count - failures}/${count} passed`);
if (failures) process.exit(1);
