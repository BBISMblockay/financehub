// A refund is subtracted once, whichever location it is filed under
// (20261229170000). The migration runs on real PostgreSQL and the rows come
// from the sync's own builders, both copies of them, so a change to how either
// side hashes a refund fails here.
//
//   REFUND_RETAG_MUTATION=
//     nokeep      delete a copy even when the current rows are not there
//     anykeep     one current row present is enough, not all of them
//     anyorder    match on day, SKU and location without proving the order
//     otherloc    treat a second location of the SAME fetch as an old copy
//     anylabel    the one-time cleanup trusts any older row, not only the store's label
//     mappedlabel it ignores that the label was already a mapped location (mappedlegacy: a linked one)
//     openday     it trusts a row written before its day was over
//     anyamount   it does not check the newer rows add up to the older one
//     nowatermark the cleanup does not tell the rollups
//     norebuildcall / nohistorycall / noedgecall   one write path stops asking
//     swallow     a failed cleanup is reported as a clean sync
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, readdirSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { createFakeSupabase } from './lib/fake-supabase.mjs';

const MUT = process.env.REFUND_RETAG_MUTATION || '';
const NODE_CORE = 'scripts/lib/shopify-sync-core.mjs';
const EDGE_CORE = 'supabase/functions/shopify-sync-run/lib/shopify-sync-core.mjs';
const CALL = 'await dropRetaggedRefunds(supabase, connection, refundKeys);';
const MUTATIONS = {
  nokeep: ['sql', /\n     and cardinality\(i\.keep\) > 0\n     and not exists \([\s\S]*?total_orders = 0\)\)/, ''],
  anykeep: ['sql', /\n     and not exists \(\n\s+select 1 from unnest[\s\S]*?total_orders = 0\)\)/, `
     and exists (select 1 from public.sales_by_day k where k.row_hash = any (i.keep))`],
  anyorder: ['sql', /\n     and d\.row_hash = public\.shopify_refund_row_hash\([\s\S]*?i\.order_id, d\.source\)/, ''],
  otherloc: ['sql', '\n     and not (d.row_hash = any (i.keep))', '\n     and d.row_hash is distinct from i.keep[1]'],
  anylabel: ['sql', /     where o\.location_tag = trim\([\s\S]*?'g'\)\)\n/, '     where true\n'],
  mappedlabel: ['sql', "\n                and coalesce(m.created_at, '-infinity') <= o.synced_at", '\n                and false'],
  mappedlegacy: ['sql', "\n                and coalesce(l.created_at, '-infinity') <= o.synced_at", '\n                and false'],
  openday: ['sql', /\n       and o\.synced_at >= \(o\.day_date \+ 2\)[^\n]*/, ''],
  anyamount: ['sql', /\n    having sum\(kept_units\)[\s\S]*?= total/, ''],
  nowatermark: ['sql', /    delete from public\.silo_rollup_watermark\n[^;]*;/, ''],
  norebuildcall: ['node', `    ${CALL}`, ''],
  nohistorycall: ['node', `\n  ${CALL}`, ''],
  noedgecall: ['edge', `    ${CALL}`, ''],
  swallow: ['node', 'if (error) throw new Error(`sales_by_day refund cleanup failed', 'if (false) throw new Error(`sales_by_day refund cleanup failed'],
};
if (MUT && !MUTATIONS[MUT]) throw new Error(`unknown REFUND_RETAG_MUTATION ${MUT}`);
const load = (kind, path) => {
  const src = readFileSync(path, 'utf8');
  if (!MUT || MUTATIONS[MUT][0] !== kind) return src;
  const next = src.replace(MUTATIONS[MUT][1], () => MUTATIONS[MUT][2]);
  if (next === src) throw new Error(`REFUND_RETAG_MUTATION=${MUT} matched nothing`);
  return next;
};
const importCore = async (kind, path) => {
  const dir = mkdtempSync(join(tmpdir(), 'refund-core-'));
  for (const f of readdirSync(dirname(path))) if (f.endsWith('.mjs')) copyFileSync(join(dirname(path), f), join(dir, f));
  writeFileSync(join(dir, 'shopify-sync-core.mjs'), load(kind, path));
  return import(pathToFileURL(join(dir, 'shopify-sync-core.mjs')).href);
};
const cores = { node: await importCore('node', NODE_CORE), edge: await importCore('edge', EDGE_CORE) };
const SQL = load('sql', 'supabase/migrations/20261229170000_refund_rows_once_per_location.sql');
const VERIFY = readFileSync('supabase/verify_v2_schema.d/refund_rows_once_per_location.sql', 'utf8');

const CO = '00000000-0000-4000-a000-00000000000a';
const OTHER = '00000000-0000-4000-a000-00000000000b';
const SHOP = 'one.myshopify.com';
const DAY = '2026-05-12';

let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };
const db = new PGlite();
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
await db.exec(`create role anon; create role authenticated; create role service_role;
create schema supabase_migrations;
create table supabase_migrations.schema_migrations(version text primary key, name text);
create table silo_rollup_watermark(rollup text primary key, synced_through timestamptz default now());
create table shopify_orders(company_entity_id uuid, shop_domain text, order_id text);
create table shopify_location_mappings(company_entity_id uuid, shopify_location_id text, silo_location_code text, created_at timestamptz);
create table locations(company_entity_id uuid, location_code text, location_name text, shopify_location_id text, created_at timestamptz);
create table sales_by_day(id bigint generated by default as identity primary key, company_entity_id uuid not null,
  location_tag text not null, location_name text, source text not null, day_date date not null, product_name text,
  sku text, product_type text, vendor_original text, total_quantity_sold integer, total_orders integer,
  total_gross_sales numeric, total_discounts numeric, total_refunds numeric, total_net_sales numeric,
  taxes numeric, shipping numeric, total_sales numeric, shop_domain text, sync_batch_id text,
  synced_at timestamptz not null, row_hash text not null unique);
alter default privileges in schema public grant execute on functions to anon, authenticated;`);
await db.exec(SQL);

const write = async (rows) => {
  for (const r of rows) {
    const cols = Object.keys(r);
    await db.query(`insert into sales_by_day(${cols.join(',')}) values (${cols.map((_, i) => `$${i + 1}`).join(',')})
      on conflict (row_hash) do update set synced_at = excluded.synced_at, total_net_sales = excluded.total_net_sales`,
      cols.map((c) => r[c]));
  }
};
const supa = { rpc: async (name, a) => {
  assert.equal(name, 'shopify_drop_retagged_refunds');
  const [row] = await q('select public.shopify_drop_retagged_refunds($1,$2,$3,$4::jsonb) n',
    [a.p_company, a.p_shop, a.p_source, JSON.stringify(a.p_refunds)]);
  return { data: row.n, error: null };
} };
const conn = (over = {}) => ({ id: 'c1', company_entity_id: CO, shop_domain: SHOP, shop_name: 'One', access_token: 't',
  api_version: '2026-10', scopes_granted: ['read_orders', 'read_all_orders', 'read_products', 'read_inventory', 'read_locations'],
  meta: { shop_plan: { partner_development: false, read_at: new Date().toISOString() } }, ...over });
const orderWithRefund = (id, { sku = 'TEE-M', title = 'Reel Awesome Dad’s Tee', amount = 27.2, lineLocations = [null], shipping = 0 } = {}) => ({
  id, created_at: `${DAY}T12:00:00Z`, updated_at: `${DAY}T12:00:00Z`, processed_at: `${DAY}T12:00:00Z`, location_id: 900,
  line_items: lineLocations.map((l, i) => ({ id: `${id}-${i}`, sku, title, price: '50.00', quantity: 1, location_id: l })),
  refunds: [{ id: `r${id}`, processed_at: `${DAY}T18:00:00Z`,
    refund_line_items: lineLocations.map((_, i) => ({ line_item_id: `${id}-${i}`, quantity: 1, subtotal: amount, total_tax: 0 })),
    order_adjustments: shipping ? [{ kind: 'shipping_refund', amount: -shipping, tax_amount: 0 }] : [] }],
});
const mapTo = (tags) => new Map(Object.entries(tags).map(([id, tag]) => [id, { location_tag: tag, location_name: tag }]));
// One sync of these orders: build, write, clean up. What each write path does.
const sync = async (core, orders, tags, { at = new Date().toISOString(), connection = conn(), clean = true } = {}) => {
  const built = await core.ordersToSalesRows({ orders, connection, locationMap: mapTo(tags), skuMeta: new Map(), syncedAt: at, batchId: 'b' });
  await write(built.salesRows.filter((r) => r.total_orders === 0));
  const dropped = clean ? await core.dropRetaggedRefunds(supa, connection, built.refundKeys) : 0;
  return { ...built, dropped };
};
const refunds = () => q(`select location_tag, sku, total_net_sales::float net from sales_by_day where total_orders = 0
  order by company_entity_id, location_tag, sku, id`);
const reset = () => db.exec('truncate sales_by_day; truncate shopify_orders; truncate silo_rollup_watermark;');

for (const [name, core] of Object.entries(cores)) {
  await test(`${name}: the database recomputes the sync's own refund hash`, async () => {
    const { salesRows } = await core.ordersToSalesRows({ orders: [orderWithRefund(77, { shipping: 6 }), orderWithRefund(78, { sku: '', title: 'Só | "x"' })],
      connection: conn(), locationMap: mapTo({ 900: 'old_name' }), skuMeta: new Map(), syncedAt: new Date().toISOString(), batchId: 'b' });
    const rows = salesRows.filter((r) => r.total_orders === 0);
    assert.equal(rows.length, 3);
    for (const r of rows) {
      const id = r.product_name.startsWith('Só') ? '78' : '77';
      const [{ h }] = await q('select public.shopify_refund_row_hash($1,$2,$3,$4,$5,$6,$7,$8) h',
        [CO, r.location_tag, r.day_date, r.sku, r.product_name, SHOP, id, r.source]);
      assert.equal(h, r.row_hash);
    }
    const [{ h }] = await q('select public.shopify_refund_row_hash($1,$2,$3,null,null,$4,$5,$6) h', [CO, 'l', DAY, SHOP, '5', 'shopify_api']);
    const bare = await core.buildRefundRow({ companyEntityId: CO, locationTag: 'l', shopDomain: SHOP, refundDate: DAY, orderId: 5 });
    assert.equal(h, bare.row_hash, 'a missing SKU or name must hash as an empty part, not vanish');
  });

  await test(`${name}: an order fetched again under a new location keeps one refund`, async () => {
    await reset();
    // 11 is fetched again. 12 returned the same product, on the same day, for
    // the same money, and is NOT: it is a different customer's refund.
    await sync(core, [orderWithRefund(11, { shipping: 6 }), orderWithRefund(12)], { 900: 'old_name' });
    await sync(core, [orderWithRefund(11)], { 900: 'old_name' }, { connection: conn({ company_entity_id: OTHER }) });
    await sync(core, [orderWithRefund(11)], { 900: 'old_name' }, { connection: conn({ shop_domain: 'two.myshopify.com' }) });
    assert.equal((await refunds()).length, 5);

    const again = await sync(core, [orderWithRefund(11, { shipping: 6 })], { 900: 'new_name' });
    assert.equal(again.dropped, 2, 'the line refund and the shipping refund each leave the old location');
    const left = await q(`select location_tag, count(*)::int n from sales_by_day where company_entity_id = $1 and shop_domain = $2 group by 1 order by 1`, [CO, SHOP]);
    assert.deepEqual(left, [{ location_tag: 'new_name', n: 2 }, { location_tag: 'old_name', n: 1 }], "the other customer's refund must stay");
    const [{ n }] = await q('select count(*)::int n from sales_by_day where company_entity_id = $1 or shop_domain <> $2', [OTHER, SHOP]);
    assert.equal(n, 2, "another company's and another shop's refunds must stay");
    assert.equal((await sync(core, [orderWithRefund(11, { shipping: 6 })], { 900: 'new_name' })).dropped, 0, 'nothing is left to drop');
  });

  await test(`${name}: one order returned from two locations keeps both`, async () => {
    await reset();
    const order = orderWithRefund(21, { lineLocations: [901, 902] });
    const first = await sync(core, [order], { 901: 'east', 902: 'west' });
    assert.equal(first.refundKeys[0].keep.length, 2);
    assert.equal(first.dropped, 0);
    assert.deepEqual((await refunds()).map((r) => r.location_tag), ['east', 'west']);
  });

  await test(`${name}: a refund is never removed unless its current row is there`, async () => {
    await reset();
    await sync(core, [orderWithRefund(31)], { 900: 'old_name' });
    const { refundKeys } = await core.ordersToSalesRows({ orders: [orderWithRefund(31)], connection: conn(),
      locationMap: mapTo({ 900: 'new_name' }), skuMeta: new Map(), syncedAt: new Date().toISOString(), batchId: 'b' });
    assert.equal(await core.dropRetaggedRefunds(supa, conn(), refundKeys), 0);
    assert.equal((await refunds()).length, 1);
  });

  await test(`${name}: two overlapping runs that disagree cannot lose half a split refund`, async () => {
    await reset();
    const order = orderWithRefund(32, { lineLocations: [901, 902] });
    // Both write before either cleans up: one still has 902 as west, one as shore.
    const a = await sync(core, [order], { 901: 'east', 902: 'west' }, { clean: false });
    const b = await sync(core, [order], { 901: 'east', 902: 'shore' }, { clean: false });
    await core.dropRetaggedRefunds(supa, conn(), a.refundKeys);
    await core.dropRetaggedRefunds(supa, conn(), b.refundKeys);
    assert.deepEqual((await refunds()).map((r) => r.location_tag), ['east', 'west'], 'both halves must still be subtracted');
    const next = await sync(core, [order], { 901: 'east', 902: 'shore' });
    assert.equal(next.dropped, 1);
    assert.deepEqual((await refunds()).map((r) => r.location_tag), ['east', 'shore'], 'and the next sync settles it');
  });

  await test(`${name}: a cleanup that failed is loud, one not installed yet is not`, async () => {
    const failing = (error) => ({ rpc: async () => ({ data: null, error }) });
    await assert.rejects(() => core.dropRetaggedRefunds(failing({ message: 'deadlock detected' }), conn(), [{}]), /refund cleanup failed: deadlock/);
    assert.equal(await core.dropRetaggedRefunds(failing({ code: 'PGRST202', message: 'not found' }), conn(), [{}]), 0);
  });
}

// The real write paths, with Shopify answering one order that has a refund.
const today = new Date().toISOString().slice(0, 10);
const withShopify = async (fn) => {
  const real = globalThis.fetch;
  const order = { ...orderWithRefund(41), created_at: `${today}T00:00:01Z`, updated_at: `${today}T00:00:01Z`, processed_at: `${today}T00:00:01Z` };
  globalThis.fetch = async (url) => {
    const u = String(url);
    const body = u.includes('/orders.json') ? { orders: [order] } : u.includes('/locations.json') ? { locations: [] }
      : u.includes('/variants.json') ? { variants: [] } : u.includes('/products.json') ? { products: [] } : {};
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try { return await fn(); } finally { globalThis.fetch = real; }
};
const recorder = () => {
  const fake = createFakeSupabase();
  const log = [];
  const client = new Proxy(fake, { get: (t, k) => {
    if (k === 'rpc') return async (name, args) => { log.push([name, args]); return { data: 0, error: null }; };
    if (k !== 'from') return t[k];
    return (table) => { const b = t.from(table); return new Proxy(b, { get: (x, m) => (m === 'upsert' && table === 'sales_by_day'
      ? (...a) => { log.push(['upsert', a[0]]); return x.upsert(...a); } : typeof x[m] === 'function' ? x[m].bind(x) : x[m]) }); };
  } });
  return { client, log };
};
const asksAfterWriting = (log, wrote) => {
  const at = log.findIndex(([n]) => n === 'shopify_drop_retagged_refunds');
  assert.ok(at >= 0, 'this write path never asks for the old copies to be dropped');
  assert.ok(log.findIndex(([n]) => n === wrote) >= 0 && log.findIndex(([n]) => n === wrote) < at, 'it must ask AFTER the rows are written');
  assert.equal(log[at][1].p_refunds[0].order_id, '41');
};
await test('the nightly and live day rebuild asks', async () => {
  const { client, log } = recorder();
  await withShopify(() => cores.node.rebuildSalesDays(client, conn(), { dates: [today], batchId: 'b', syncedAt: new Date().toISOString(),
    headers: {}, base: `https://${SHOP}/admin/api/2026-10`, locationContext: { dbLocationMap: new Map() }, skuMeta: new Map() }));
  asksAfterWriting(log, 'shopify_commit_sales_day_rebuild');
});
for (const [name, core] of Object.entries(cores)) {
  await test(`${name}: the history import asks`, async () => {
    const { client, log } = recorder();
    const back = new Date(Date.now() - 5 * 86400000).toISOString().slice(0, 10);
    const c = conn({ meta: { ...conn().meta, history_backfill: { status: 'running', cursor: back, range_start: back, range_end: today, chunk_days: 30 } } });
    await withShopify(() => core.runHistoryChunk(client, c, { batchId: 'b' }));
    asksAfterWriting(log, 'upsert');
  });
}
await test('edge: the incremental run asks', async () => {
  const { client, log } = recorder();
  await withShopify(() => cores.edge.runIncrementalSales(client, conn(), { batchId: 'b' }));
  asksAfterWriting(log, 'upsert');
});

await test('the migration removes the copies already there, and only those', async () => {
  await reset();
  const core = cores.node;
  const early = '2026-11-13T18:00:00Z'; const late = '2026-12-29T00:00:00Z';
  const label = core.storeNameLocation(conn()).location_tag;
  const old = { at: early, clean: false }; const now = { at: late, clean: false };
  // Nothing mapped, so the sync itself picks the store's label; then mapped.
  await sync(core, [orderWithRefund(51, { shipping: 6 }), orderWithRefund(52)], {}, old);   // 52 is not fetched again
  await sync(core, [orderWithRefund(51, { shipping: 6 })], { 900: 'gear' }, now);
  // Free of charge, and split over two locations once those are mapped.
  await sync(core, [orderWithRefund(53, { sku: 'CAP', amount: 0 }), orderWithRefund(54, { sku: 'HAT', lineLocations: [901, 902] })], {}, old);
  await sync(core, [orderWithRefund(53, { sku: 'CAP', amount: 0 }), orderWithRefund(54, { sku: 'HAT', lineLocations: [901, 902] })], { 900: 'gear', 901: 'east', 902: 'west' }, now);
  // The same, but the sync died before the batch holding west: the older row is the only whole one.
  await sync(core, [orderWithRefund(55, { sku: 'SOCK', lineLocations: [901, 902] })], {}, old);
  await sync(core, [orderWithRefund(55, { sku: 'SOCK', lineLocations: [901, 902] })], { 901: 'east', 902: 'west' }, now);
  await db.exec(`delete from sales_by_day where sku = 'SOCK' and location_tag = 'west'`);
  // Two customers, two locations.
  await sync(core, [orderWithRefund(56, { sku: 'BAT' })], {}, old);
  await sync(core, [orderWithRefund(57, { sku: 'BAT' })], { 900: 'gear' }, now);
  // A split refund whose west half was written again and east half was not.
  await sync(core, [orderWithRefund(58, { sku: 'BELT', lineLocations: [901, 902] })], { 901: 'east', 902: 'west' }, old);
  await q(`update sales_by_day set synced_at = $1 where sku = 'BELT' and location_tag = 'west'`, [late]);
  // The same once the label is itself a mapped location: it no longer means "the whole order".
  for (const [id, sku, co] of [[59, 'BAG', CO], [60, 'PIN', OTHER]]) {
    const c = { connection: conn({ company_entity_id: co }) };
    await sync(core, [orderWithRefund(id, { sku, lineLocations: [901, 902] })], { 901: label, 902: 'west' }, { ...c, at: '2026-12-10T00:00:00Z', clean: false });
    await q(`update sales_by_day set synced_at = $1 where sku = $2 and location_tag = 'west'`, [late, sku]);
  }
  await q('truncate shopify_location_mappings');
  await q(`insert into shopify_location_mappings values ($1, '901', 'Shopify One', '2026-11-16T21:00:00Z'), ($1, '900', 'gear', '2026-11-16T21:00:00Z')`, [CO]);
  await q(`insert into locations values ($1, $2, 'Online', '901', '2026-11-16T21:00:00Z')`, [OTHER, label]);
  // Read while its day was still open: a second return of it could be the newer row.
  await sync(core, [orderWithRefund(61, { sku: 'MUG' })], {}, { at: `${DAY}T20:00:00Z`, clean: false });
  await sync(core, [orderWithRefund(61, { sku: 'MUG' })], { 900: 'gear' }, now);
  for (let id = 51; id <= 61; id += 1) for (const co of [CO, OTHER]) await q('insert into shopify_orders values ($1,$2,$3)', [co, SHOP, String(id)]);
  const marks = async () => (await q('select rollup from silo_rollup_watermark order by 1')).map((r) => r.rollup);
  const allMarks = ['silo_orders_day', 'silo_product_day', 'silo_sales_day'];
  const setMarks = () => db.exec(`insert into silo_rollup_watermark(rollup) values ('silo_sales_day'), ('silo_orders_day'), ('silo_product_day') on conflict do nothing`);
  await setMarks();

  await db.exec(SQL);
  const kept = ['TEE-M@gear', '[Shipping]@gear', `TEE-M@${label}`, 'CAP@gear', 'HAT@east', 'HAT@west', 'SOCK@east', `SOCK@${label}`,
    'BAT@gear', `BAT@${label}`, 'BELT@east', 'BELT@west', `BAG@${label}`, 'BAG@west', `PIN@${label}`, 'PIN@west', 'MUG@gear', `MUG@${label}`];
  assert.deepEqual((await refunds()).map((r) => `${r.sku}@${r.location_tag}`).sort(), [...kept].sort());
  assert.deepEqual(await marks(), ['silo_orders_day'], 'the two rollups that sum refunds must rebuild once');

  await setMarks();
  await db.exec(SQL);
  assert.equal((await refunds()).length, kept.length, 'applying it again removes nothing');
  assert.deepEqual(await marks(), allMarks, 'and asks for no rebuild');
});

await test('only the sync can call it, and the drift check says so', async () => {
  const [p] = await q(`select has_function_privilege('authenticated','public.shopify_drop_retagged_refunds(uuid,text,text,jsonb)','EXECUTE') a,
    has_function_privilege('anon','public.shopify_drop_retagged_refunds(uuid,text,text,jsonb)','EXECUTE') b,
    has_function_privilege('service_role','public.shopify_drop_retagged_refunds(uuid,text,text,jsonb)','EXECUTE') c`);
  assert.deepEqual(p, { a: false, b: false, c: true });
  assert.equal((await q(VERIFY))[0].status, 'ok');
  await db.exec('drop function public.shopify_drop_retagged_refunds(uuid,text,text,jsonb)');
  assert.match((await q(VERIFY))[0].status, /^MISSING/);
});

console.log(`\n${passed} checks passed`);
process.exit(0);
