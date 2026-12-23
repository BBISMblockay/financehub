// What an incremental sales sync asks Shopify for (2026-12-23).
//
// The largest store's sync took between 25 and 81 minutes for the same work,
// with the database busy for under ten of them. It was asking Shopify for the
// payments of ~2,600 orders whose answer was already stored, and looking two
// days behind the watermark on every run, which re-reads the whole creation
// day of everything touched in that time. This suite runs the REAL
// runIncrementalSales against a stand-in Shopify and counts the requests.
import assert from 'node:assert/strict';
import { createFakeSupabase } from './lib/fake-supabase.mjs';
import {
  planIncrementalWindow, loadReusablePaidDates, upsertOrderFacts, runIncrementalSales, rebuildSalesDays,
} from '../lib/shopify-sync-core.mjs';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (e) { console.error(`FAILED: ${name}\n`, e); process.exit(1); }
}

const SHOP = 'a-store.myshopify.com';
const HOUR = 3_600_000;
const ago = (hours) => new Date(Date.now() - hours * HOUR).toISOString();
const connection = (meta = {}) => ({
  id: 'conn', company_entity_id: 'co', shop_domain: SHOP, access_token: 't',
  scopes_granted: ['read_orders', 'read_all_orders', 'read_products', 'read_inventory', 'read_locations'],
  meta: { shop_plan: { partner_development: false, read_at: ago(1) }, ...meta },
});
const draft = (id, patch = {}) => ({
  id, name: `#${id}`, source_name: 'shopify_draft_order', financial_status: 'paid', total_price: '50.00',
  created_at: ago(30), updated_at: ago(20), line_items: [], ...patch,
});

function stubShopify(orders, { throttleFirst = 0 } = {}) {
  const original = globalThis.fetch;
  const calls = [];
  let refusals = throttleFirst;
  globalThis.fetch = async (url) => {
    const u = String(url);
    calls.push(u);
    if (refusals > 0) { refusals -= 1; return new Response('', { status: 429, headers: { 'retry-after': '0.01' } }); }
    const answer = (body) => new Response(JSON.stringify(body), { status: 200 });
    if (u.includes('/transactions.json')) {
      return answer({ transactions: [{ kind: 'sale', status: 'success', amount: '50.00', processed_at: ago(25) }] });
    }
    if (u.includes('/orders.json')) return answer({ orders });
    if (u.includes('/locations.json')) return answer({ locations: [] });
    if (u.includes('/products.json')) return answer({ products: [] });
    if (u.includes('/variants.json')) return answer({ variants: [] });
    return answer({});
  };
  return {
    lookups: () => calls.filter((u) => u.includes('/transactions.json')).map((u) => u.match(/orders\/(\d+)\//)[1]),
    since: () => new URL(calls.find((u) => u.includes('updated_at_min'))).searchParams.get('updated_at_min'),
    restore: () => { globalThis.fetch = original; },
  };
}
/** The day swap and anything else database-side is pinned by its own suite. */
function fakeDb() {
  const db = createFakeSupabase();
  db.rpc = async () => ({ data: null, error: null });
  return db;
}
function store(rows) {
  const db = fakeDb();
  for (const r of rows) {
    db.from('shopify_orders').insert({ company_entity_id: 'co', shop_domain: SHOP, ...r });
  }
  return db;
}

// ── How far back ───────────────────────────────────────────────────────────
const NOW = '2026-12-23T12:00:00.000Z';
const MARK = '2026-12-23T10:00:00.000Z';

await test('after a recent two-day pass, a run looks six hours behind the watermark', () => {
  assert.deepEqual(planIncrementalWindow(NOW, { lastSyncAt: MARK, lastDeepAt: '2026-12-23T01:00:00Z' }),
    { deep: false, sinceISO: '2026-12-23T04:00:00.000Z' });
});
await test('the window is measured from the WATERMARK, so a sync that has been down misses nothing', () => {
  assert.equal(planIncrementalWindow(NOW, { lastSyncAt: '2026-12-20T00:00:00Z', lastDeepAt: '2026-12-23T01:00:00Z' }).sinceISO,
    '2026-12-19T18:00:00.000Z');
});
await test('the two-day pass comes due daily, and whenever its stamp cannot be trusted', () => {
  for (const lastDeepAt of [undefined, null, 'not a date', '2026-12-22T15:59:00Z', '2026-12-24T00:00:00Z']) {
    const plan = planIncrementalWindow(NOW, { lastSyncAt: MARK, lastDeepAt });
    assert.deepEqual(plan, { deep: true, sinceISO: '2026-12-21T10:00:00.000Z' }, String(lastDeepAt));
  }
});
await test('a store never synced uses its days_back, as before', () => {
  assert.deepEqual(planIncrementalWindow(NOW, { lastDeepAt: '2026-12-23T01:00:00Z', daysBack: 5 }),
    { deep: true, sinceISO: '2026-12-18T12:00:00.000Z' });
});

// ── Which stored paid dates still stand ────────────────────────────────────
await test('a stored answer is reused only when it was read after the order last changed', async () => {
  const db = store([
    { order_id: '1', paid_at: ago(25), paid_at_checked_at: ago(5) },
    { order_id: '2', paid_at: ago(25), paid_at_checked_at: ago(21) },
    { order_id: '3', paid_at: null, paid_at_checked_at: null },
    { order_id: '4', paid_at: null, paid_at_checked_at: ago(5) },
    { order_id: '5', paid_at: null, paid_at_checked_at: ago(5) },
    { order_id: '6', paid_at: null, paid_at_checked_at: ago(21) },
    { order_id: '8', paid_at: ago(25), paid_at_checked_at: ago(5) },
  ]);
  const orders = [draft(1), draft(2), draft(3), draft(4), draft(5, { total_price: '0.00' }),
    draft(6, { total_price: '0.00' }), draft(7), draft(8, { updated_at: undefined })];
  // 2 and 6 changed since; 3 was never asked; 4 has money due and no payment
  // found, so it is asked again; 7 is new; 8 does not say when it changed.
  assert.deepEqual([...await loadReusablePaidDates(db, connection(), orders)].sort(), ['1', '5']);
});
await test("another company's row for the same order id is never reused", async () => {
  const db = createFakeSupabase();
  db.from('shopify_orders').insert({ company_entity_id: 'other', shop_domain: SHOP, order_id: '1', paid_at: ago(25), paid_at_checked_at: ago(5) });
  assert.equal((await loadReusablePaidDates(db, connection(), [draft(1)])).size, 0);
});
await test('when the stored answers cannot be read, every order is looked up', async () => {
  const chain = { select: () => chain, eq: () => chain, in: async () => ({ data: null, error: { message: 'down' } }) };
  assert.equal((await loadReusablePaidDates({ from: () => chain }, connection(), [draft(1)])).size, 0);
});

// ── The wiring ─────────────────────────────────────────────────────────────
const rebuild = (db) => rebuildSalesDays(db, connection(), {
  dates: [ago(30).slice(0, 10)], batchId: 'b', syncedAt: new Date().toISOString(),
  headers: {}, base: `https://${SHOP}/admin/api/2025-01`, locationContext: { dbLocationMap: new Map() }, skuMeta: new Map(),
});
await test('a rebuilt day looks up only what is new, and keeps the stored paid dates', async () => {
  const paidAt = ago(25);
  const db = store([{ order_id: '1', paid_at: paidAt, paid_at_checked_at: ago(5) }]);
  const shopify = stubShopify([draft(1), draft(2)]);
  let r;
  try { r = await rebuild(db); } finally { shopify.restore(); }
  assert.deepEqual(shopify.lookups(), ['2']);
  assert.equal(r.paid_dates.reused, 1);
  assert.equal(r.paid_dates.looked_up, 1);
  const kept = db.rows('shopify_orders').find((o) => o.order_id === '1');
  assert.equal(kept.paid_at, paidAt, 'the reused paid date survives the upsert');
});
await test('a backfill still looks every order up', async () => {
  const db = store([{ order_id: '1', paid_at: ago(25), paid_at_checked_at: ago(5) }]);
  const shopify = stubShopify([]);
  try {
    await upsertOrderFacts(db, connection(), {
      orders: [draft(1)], skuMeta: new Map(), syncedAt: ago(0), batchId: 'b',
      shopify: { headers: {}, base: `https://${SHOP}/admin/api/2025-01` },
    });
  } finally { shopify.restore(); }
  assert.deepEqual(shopify.lookups(), ['1']);
});
await test('a real run: short after a deep pass, deep when due, and only a deep one is stamped', async () => {
  const mark = ago(2);
  const run = async (meta) => {
    const shopify = stubShopify([], { throttleFirst: 1 });
    try { return { r: await runIncrementalSales(fakeDb(), connection(meta), { batchId: 'b' }), since: shopify.since() }; }
    finally { shopify.restore(); }
  };
  const short = await run({ last_order_sync_at: mark, last_deep_order_sync_at: ago(3) });
  assert.equal(short.since, new Date(Date.parse(mark) - 6 * HOUR).toISOString());
  assert.equal(short.r.deep_overlap, false);
  assert.ok(!('last_deep_order_sync_at' in short.r), 'a short run must not put off the next deep one');
  assert.equal(short.r.timing.shopify_throttled, 1, 'being told to slow down is on the record');
  const deep = await run({ last_order_sync_at: mark, last_deep_order_sync_at: ago(21) });
  assert.ok(Date.parse(deep.since) <= Date.parse(mark) - 47 * HOUR);
  assert.equal(deep.r.last_deep_order_sync_at, deep.r.last_sales_sync_at);
});

// ── Every copy of the core ─────────────────────────────────────────────────
await test('the deployed copies are this file, and the script stores the deep stamp', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(`../../${p}`, import.meta.url), 'utf8');
  const core = await read('scripts/lib/shopify-sync-core.mjs');
  for (const fn of ['ad-platform-sync-run', 'shopify-live-refresh']) {
    assert.ok(await read(`supabase/functions/${fn}/lib/shopify-sync-core.mjs`) === core, `${fn} has drifted`);
  }
  assert.match(await read('scripts/shopify-sync.mjs'),
    /if \(result\.last_deep_order_sync_at\) meta\.last_deep_order_sync_at = result\.last_deep_order_sync_at;[\s\S]{0,200}\.update\(\{ meta \}\)/);
});

console.log(`\nshopify-incremental-request-cost: ${passed} passed`);
