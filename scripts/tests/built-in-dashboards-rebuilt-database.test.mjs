// The rebuilt built-in dashboards (20261223090000) on a REAL PostgreSQL
// (PGlite): every report query runs, every tile column exists, and the numbers
// are the ones a hand count of the fixture gives.
//
// Run:  npm ci --prefix scripts/tests/finance-db && node scripts/tests/built-in-dashboards-rebuilt-database.test.mjs
//
// Mutations (each must fail at least one assertion):
//   BOARDS_MUTATION=received    count received units as still to come
//   BOARDS_MUTATION=wholeline   miss a line received whole, which carries no quantity
//   BOARDS_MUTATION=otherhidden drop a small unexplained step from gross to net
//   BOARDS_MUTATION=closed      count closed orders as open
//   BOARDS_MUTATION=delivered   take the arrival date from a delivered shipment
//   BOARDS_MUTATION=lastyear    compare with the same dates, not the same weekdays
//   BOARDS_MUTATION=ga4         count Google Analytics as an ad platform
//   BOARDS_MUTATION=cancelled   count cancelled orders
//   BOARDS_MUTATION=nofactory   lose orders with no factory when that is picked
//   BOARDS_MUTATION=oldtiles    leave the tiles a board no longer has
//   BOARDS_MUTATION=staletie    fingerprint the wrong text in the tie-outs
//   BOARDS_MUTATION=definer     let the order view read past row security
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', e?.message || e); process.exit(1); });
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const read = (f) => readFileSync(new URL(`../../supabase/${f}`, import.meta.url), 'utf8');
const swap = (from, to) => (sql) => {
  assert.ok(sql.includes(from), `mutation could not find its target: ${from}`);
  return sql.replaceAll(from, to);
};
const MUTATIONS = {
  '': (s) => s,
  received: swap('- coalesce(r.units, 0)', '- 0'),
  wholeline: swap('coalesce(sl.qty, pl.qty, 0)', 'sl.qty'),
  otherhidden: swap('round(s.amount, 2) <> 0', 'abs(s.amount) >= 0.01 * abs(t.net)'),
  closed: swap('and o.is_open)', ')'),
  delivered: swap("where s.received_date is null and coalesce(s.shipment_status, '') not in ('Received', 'Delivered')", 'where true'),
  lastyear: swap('- 364', '- 365'),
  ga4: swap("platform <> 'ga4'", 'true'),
  cancelled: swap('not is_cancelled', 'true'),
  nofactory: swap("coalesce(factory_name, 'No factory') = {{factory}}", 'factory_name = {{factory}}'),
  oldtiles: swap('delete from public.dashboard_widgets where dashboard_id in', 'delete from public.dashboard_widgets where report_id in'),
  staletie: swap('quote_literal(mark)', "quote_literal('stale')"),
  definer: swap('open_po_lines_v with (security_invoker = true)', 'open_po_lines_v with (security_invoker = false)'),
};
const mutation = process.env.BOARDS_MUTATION || '';
assert.ok(mutation in MUTATIONS, `Unknown mutation ${mutation}`);
const migration = MUTATIONS[mutation](read('migrations/20261223090000_built_in_dashboards_rebuilt.sql'));

const db = new PGlite();
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };

const A = '00000000-0000-4000-a000-00000000000a';
const B = '00000000-0000-4000-a000-00000000000b';
const report = (n) => `b0a4d000-0000-4000-a000-${String(n).padStart(12, '0')}`;
const [OVERVIEW, SALES, MARKETING, STOCK, ORDERS] = [1, 2, 3, 4, 5].map(report);
const BOARDS = ['000000000001', '000000000011', '000000000012', '000000000013', '000000000014'].map((n) => `5110da5b-0000-4000-a000-${n}`);

await db.exec(`
create role authenticated; create role anon; create role service_role;
create function public.active_company_id() returns uuid language sql stable as $$ select current_setting('test.company')::uuid $$;
create function public.silo_business_today() returns date language sql stable as $$ select date '2026-12-22' $$;
create function public.silo_business_timezone() returns text language sql stable as $$ select 'America/Los_Angeles'::text $$;
create function public.silo_channel_location_tags(p text) returns text[] language sql stable as $$ select array['online'] $$;
create function public.refresh_chat_schema_catalog() returns void language sql as $$ select $$;
select set_config('test.company', '${A}', false);

create table public.silo_chat_saved_reports (id uuid primary key default gen_random_uuid(), company_entity_id uuid, created_by uuid,
  title text, description text, queries_run text[], parameters jsonb, columns_metadata jsonb, source text, visibility text);
create table public.silo_report_tieouts (id uuid primary key default gen_random_uuid(), report_id uuid not null references public.silo_chat_saved_reports(id),
  name text not null, kind text not null, check_sql text not null, tolerance numeric not null default 0, enabled boolean not null default true, note text, unique (report_id, name));
create table public.dashboards (id uuid primary key, company_entity_id uuid, created_by uuid, name text, description text, visibility text, filter_state jsonb, source text);
create table public.dashboard_widgets (id uuid primary key, dashboard_id uuid references public.dashboards(id), company_entity_id uuid, created_by uuid,
  report_id uuid references public.silo_chat_saved_reports(id), query_index int, title text, visual_type text, visual_config jsonb, layout jsonb, sort_order int);

create table public.silo_sales_day_v (day_date date, location_tag text, total_gross_sales numeric, total_discounts numeric, total_refunds numeric, total_net_sales numeric);
create view public.sales_by_day_verification_v as select * from public.silo_sales_day_v;
create table public.silo_orders_day_v (day_date date, resolved_channel_name text, is_cancelled boolean, orders int, subtotal_price numeric);
create table public.shopify_orders (company_entity_id uuid, order_id text, cancelled_at timestamptz, shopify_processed_at timestamptz);
create table public.silo_product_day_v (day_date date, location_tag text, product_title text, net_sales numeric, units_sold numeric);
create table public.inventory_on_hand_current_v (company_entity_id uuid, product_title text, product_type text, location_tag text, total_available_quantity numeric);
create table public.marketing_kpis_daily (company_entity_id uuid, day_date date, platform text, spend numeric, conversion_value numeric);
create view public.v_marketing_mer_daily as select day_date, sum(spend) as ad_spend from public.marketing_kpis_daily where platform <> 'ga4' group by 1;
create table public.shopify_sessions_daily (day_date date, sessions int, sessions_that_completed_checkout int);
create table public.ad_product_performance_v (day_date date, platform text, product_title text, spend numeric, conversion_value numeric);
create table public.silo_report_locations_v (company_entity_id uuid, location_tag text, label text);
create table public.product_lead_time_v (product_title text, lead_days_used int, company_median_lead_days int);
create table public.product_type_profile (company_entity_id uuid, product_type text, is_forecastable boolean);
create table public.demand_coverage_by_type_v (product_type text, units_on_hand numeric, units_12m numeric);

create table public.factories (id uuid primary key default gen_random_uuid(), factory_name text);
create table public.po_status_options (company_entity_id uuid, name text, is_open boolean);
create table public.po_headers (id uuid primary key default gen_random_uuid(), company_entity_id uuid, factory_id uuid, po_name text, status text, order_date date, expected_arrival_date date);
create table public.po_lines (id uuid primary key default gen_random_uuid(), po_header_id uuid, title_snapshot text, product_type_snapshot text, sku_snapshot text, qty int, unit_cost numeric);
create table public.shipment_bookings (id uuid primary key default gen_random_uuid(), eta date, ata date);
create table public.incoming_shipments (id uuid primary key default gen_random_uuid(), po_header_id uuid, booking_id uuid, shipment_status text, eta date, received_date date);
create table public.incoming_shipment_lines (shipment_id uuid, po_line_id uuid, qty numeric);
alter table public.po_headers enable row level security;
create policy own on public.po_headers for select using (company_entity_id = public.active_company_id());
grant select on all tables in schema public to authenticated;
`);

// The reports that stay in the library and still have tiles, and a tile each
// board is about to lose.
for (const id of ['c3000000-0000-4000-a000-000000000008', 'c3000000-0000-4000-a000-000000000009', 'c3000000-0000-4000-a000-00000000000b',
  'c9000000-0000-4000-a000-000000000001', 'c9000000-0000-4000-a000-000000000002', 'c9000000-0000-4000-a000-000000000004']) {
  await q(`insert into public.silo_chat_saved_reports (id, title, source, queries_run) values ($1, 'kept', 'system', array['select 1', 'select 2'])`, [id]);
}
await q(`insert into public.dashboards (id, name, source, visibility) values ($1, 'Overview', 'system', 'company'), ('99999999-0000-4000-a000-000000000001', 'My copy', 'user', 'company')`, [BOARDS[0]]);
await q(`insert into public.dashboard_widgets (id, dashboard_id, title, visual_type) values
  ('5110da5b-0000-4000-a001-0000000000ff', $1, 'Old tile', 'section'), ('99999999-0000-4000-a001-000000000001', '99999999-0000-4000-a000-000000000001', 'Mine', 'section')`, [BOARDS[0]]);

await db.exec(migration);
await db.exec(migration);   // the second run changes nothing

const queryOf = async (id, index) => (await q('select queries_run[$2::int + 1] as sql from public.silo_chat_saved_reports where id = $1', [id, index]))[0].sql;
const DATES = { date_from: "date '2026-11-24'", date_to: "date '2026-12-21'" };
// As a signed-in person: row security is what keeps another company's rows out.
const asPerson = async (sql) => {
  await db.exec('set role authenticated');
  try { return await q(sql); } finally { await db.exec('reset role'); }
};
const run = async (id, index, params = {}) => asPerson((await queryOf(id, index)).replace(/\{\{(\w+)\}\}/g, (_, k) => params[k] || DATES[k] || "'all'"));
const num = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v !== null && v !== '' && !(v instanceof Date) && !Number.isNaN(Number(v)) ? Number(v) : v]));

await test('a company with nothing yet: every query runs and returns no rows', async () => {
  for (const r of await q("select id, title, queries_run from public.silo_chat_saved_reports where title <> 'kept'")) {
    for (let i = 0; i < r.queries_run.length; i += 1) assert.deepEqual(await run(r.id, i), [], `${r.title} query ${i}`);
  }
});

// ── A small company ─────────────────────────────────────────────────────────
await db.exec(`
insert into silo_sales_day_v values
  ('2026-12-01', 'online', 1000, 100, 50, 850), ('2026-12-21', 'online', 500, 0, 0, 500), ('2026-12-01', 'store_one', 200, 0, 0, 200), ('2026-12-22', 'online', 9999, 0, 0, 9999),
  ('2025-12-02', 'online', 2000, 0, 0, 2000), ('2025-11-25', 'store_one', 100, 0, 0, 100), ('2025-11-24', 'online', 7777, 0, 0, 7777);
insert into silo_report_locations_v values ('${A}', 'store_one', 'Store One');
insert into silo_orders_day_v values ('2026-12-01', 'Web', false, 10, 900), ('2026-12-01', 'Web', true, 90, 9000), ('2026-12-21', 'POS', false, 5, 700), ('2025-12-02', 'Web', false, 20, 2000);
insert into shopify_orders select '${A}', g::text, null, '2026-12-01 20:00+00' from generate_series(1, 15) g;
insert into marketing_kpis_daily values
  ('${A}', '2026-12-01', 'meta_ads', 300, 900), ('${A}', '2026-12-01', 'tiktok_ads', 100, 500), ('${A}', '2026-12-01', 'ga4', 5000, 0),
  ('${A}', '2026-11-10', 'meta_ads', 150, 1), ('${A}', '2025-12-02', 'meta_ads', 200, 1);
insert into shopify_sessions_daily values ('2026-12-01', 1000, 20), ('2025-12-02', 1000, 40);
insert into silo_product_day_v values
  ('2026-12-10', 'online', 'Fast Tee', 900, 30), ('2026-12-10', 'online', 'Fine Hat', 300, 3), ('2026-12-10', 'online', 'x-redo', 5000, 500), ('2026-10-01', 'online', 'Slow Bag', 10, 1);
insert into inventory_on_hand_current_v values
  ('${A}', 'Fast Tee', 'Tees', 'online', 10), ('${A}', 'Fine Hat', 'Hats', 'online', 100), ('${A}', 'Slow Bag', 'Bags', 'online', 500), ('${A}', 'Never Sold', 'Bags', 'online', 40),
  ('${A}', 'Shipping', '', 'online', 7000), ('${A}', 'x-redo', '', 'online', 9);
insert into product_lead_time_v values ('Fast Tee', 70, 70);
insert into demand_coverage_by_type_v values ('Tees', 10, 520), ('Hats', 100, 52), ('Bags', 540, 0);
insert into ad_product_performance_v values ('2026-12-01', 'meta_ads', 'Fast Tee', 200, 700);
insert into factories values ('00000000-0000-4000-a000-0000000000f1', 'North');
insert into po_status_options values ('${A}', 'Confirmed', true), ('${A}', 'confirmed ', true), ('${A}', 'Partially Received', true), ('${A}', 'Closed', false), ('${B}', 'Confirmed', true);
insert into po_headers (id, company_entity_id, factory_id, po_name, status, expected_arrival_date) values
  ('00000000-0000-4000-a000-0000000000c1', '${A}', '00000000-0000-4000-a000-0000000000f1', 'LATE-1', 'Partially Received', '2026-12-12'),
  ('00000000-0000-4000-a000-0000000000c2', '${A}', '00000000-0000-4000-a000-0000000000f1', 'SOON-1', 'confirmed', '2026-11-01'),
  ('00000000-0000-4000-a000-0000000000c3', '${A}', null, 'UNDATED-1', 'Confirmed', null),
  ('00000000-0000-4000-a000-0000000000c4', '${A}', null, 'DONE-1', 'Closed', '2026-12-01'),
  ('00000000-0000-4000-a000-0000000000c5', '${B}', null, 'OTHER-1', 'Confirmed', '2026-12-01');
insert into po_lines (id, po_header_id, title_snapshot, product_type_snapshot, qty, unit_cost) values
  ('00000000-0000-4000-a000-0000000000d1', '00000000-0000-4000-a000-0000000000c1', 'Old Thing', 'Bags', 100, 2),
  ('00000000-0000-4000-a000-0000000000d6', '00000000-0000-4000-a000-0000000000c1', 'Old Thing', 'Bags', 30, 2),
  ('00000000-0000-4000-a000-0000000000d2', '00000000-0000-4000-a000-0000000000c2', 'Fine Hat', 'Hats', 50, 4),
  ('00000000-0000-4000-a000-0000000000d3', '00000000-0000-4000-a000-0000000000c3', 'Fine Hat', 'Hats', 7, 0),
  ('00000000-0000-4000-a000-0000000000d4', '00000000-0000-4000-a000-0000000000c4', 'Fast Tee', 'Tees', 900, 1),
  ('00000000-0000-4000-a000-0000000000d5', '00000000-0000-4000-a000-0000000000c5', 'Fast Tee', 'Tees', 800, 1);
insert into shipment_bookings values ('00000000-0000-4000-a000-0000000000b1', '2027-01-05', null);
insert into incoming_shipments (id, po_header_id, booking_id, shipment_status, eta, received_date) values
  ('00000000-0000-4000-a000-0000000000e1', '00000000-0000-4000-a000-0000000000c1', null, 'Received', '2027-03-01', '2026-12-15'),
  ('00000000-0000-4000-a000-0000000000e2', '00000000-0000-4000-a000-0000000000c2', '00000000-0000-4000-a000-0000000000b1', 'In Transit', '2026-12-01', null);
insert into incoming_shipment_lines values ('00000000-0000-4000-a000-0000000000e1', '00000000-0000-4000-a000-0000000000d1', 60),
  ('00000000-0000-4000-a000-0000000000e1', '00000000-0000-4000-a000-0000000000d6', null);
`);

await test('sales compare the same weekdays last year, and leave today out', async () => {
  const [r] = (await run(OVERVIEW, 0)).map(num);
  assert.deepEqual(r, { net_sales: 1550, net_sales_ly: 2100, orders: 15, orders_ly: 20, average_order: 103.33, average_order_ly: 105 });
  const [s] = (await run(SALES, 0)).map(num);
  assert.equal(s.gross_sales, 1700); assert.equal(s.discount_share, '5.9% of gross, 0.0% last year');
  assert.deepEqual((await run(SALES, 3)).map((x) => [x.step, Number(x.amount)]), [['Gross', 1700], ['Discounts', -100], ['Refunds', -50], ['Net', 1550]]);
  // Whatever the three steps do not explain is on the chart, however small.
  await db.exec('update silo_sales_day_v set total_net_sales = total_net_sales - 0.5 where total_net_sales = 850');
  const odd = (await run(SALES, 3)).map((x) => [x.step, Number(x.amount)]);
  await db.exec('update silo_sales_day_v set total_net_sales = total_net_sales + 0.5 where total_net_sales = 849.5');
  assert.deepEqual(odd.slice(3), [['Other', -0.5], ['Net', 1549.5]]);
});

await test('the day line puts last year on the matching day', async () => {
  const days = Object.fromEntries((await run(OVERVIEW, 1)).map((r) => [r.day_date.toISOString().slice(0, 10), num(r)]));
  assert.deepEqual([days['2026-12-01'].net_sales, days['2026-12-01'].net_sales_ly], [1050, 2000]);
  assert.equal(days['2026-11-24'].net_sales_ly, 100);
  assert.deepEqual(await run(SALES, 2), await run(OVERVIEW, 1));
});

await test('stores drop the online store only while a store sells', async () => {
  assert.deepEqual((await run(SALES, 4)).map(num), [{ store: 'Store One', net_sales: 200, net_sales_ly: 100, change_pct: 1 }]);
  assert.deepEqual((await run(SALES, 4, { location: "'online'" })).map((r) => [r.store, Number(r.net_sales)]), [['Online', 1350]]);
});

await test('ad spend is the ad platforms alone', async () => {
  const [r] = (await run(MARKETING, 0)).map(num);
  assert.deepEqual([r.ad_spend, r.ad_spend_ly, r.online_net_sales, r.sales_per_ad_dollar], [400, 200, 1350, 3.38]);
  assert.deepEqual((await run(MARKETING, 3)).map(num), [
    { platform: 'Meta', spend: 300, spend_before: 150, credited: 900, ad_return: 3 },
    { platform: 'TikTok', spend: 100, spend_before: null, credited: 500, ad_return: 5 }]);
  const [c] = (await run(MARKETING, 1)).map(num);
  assert.deepEqual([c.site_conversion, c.site_conversion_ly], [0.02, 0.04]);
  const [p] = (await run(MARKETING, 4)).map(num);
  assert.deepEqual([p.product_title, p.ad_return, p.units_on_hand, p.weeks_left], ['Fast Tee', 3.5, 10, 1]);
});

await test('stock: what runs out before a reorder, what is not moving, what is not merchandise', async () => {
  const [r] = (await run(STOCK, 0)).map(num);
  assert.equal(r.units_on_hand, 650);
  assert.deepEqual([r.running_short, r.running_short_note], [1, 'of 2 best sellers, 1 with nothing on order']);
  assert.deepEqual([r.units_not_selling, r.units_not_selling_note], [40, '1 products, no sale in 90 days']);
  assert.deepEqual((await run(STOCK, 1)).map((x) => [x.product_title, Number(x.weeks_left)]), [['Fast Tee', 1]]);
  assert.deepEqual((await run(STOCK, 2)).map((x) => x.product_title), ['Slow Bag', 'Fine Hat', 'Never Sold']);
  assert.deepEqual((await run(STOCK, 3)).map(num), [
    { product_type: 'Tees', weekly_units: 10, units_on_hand: 10, units_on_order: null, weeks_on_hand: 1, weeks_with_incoming: 1 },
    { product_type: 'Hats', weekly_units: 1, units_on_hand: 100, units_on_order: 57, weeks_on_hand: 100, weeks_with_incoming: 157 },
    { product_type: 'Bags', weekly_units: null, units_on_hand: 540, units_on_order: 40, weeks_on_hand: null, weeks_with_incoming: null }]);
  assert.deepEqual((await run(STOCK, 4)).map(num), [{ weeks_of_cover: 15.2, weeks_of_cover_note: '10.0 without what is on order' }]);
});

await test('open orders: the company\'s own open steps, less what has arrived', async () => {
  const [r] = (await run(ORDERS, 0)).map(num);
  assert.deepEqual([r.open_orders, r.units_open, r.cost_open, r.cost_open_note], [3, 97, 280, '1 orders have no cost']);
  assert.deepEqual([r.late_orders, r.late_note, r.due_soon, r.due_soon_note], [1, '40 units, $80', 1, '50 units, $200']);
  assert.deepEqual((await run(ORDERS, 1)).map(num), [
    { arrival: 'Late', late_units: 40, upcoming_units: null }, { arrival: 'Jan 2027', late_units: null, upcoming_units: 50 }, { arrival: 'No date', late_units: null, upcoming_units: 7 }]);
  assert.deepEqual((await run(ORDERS, 3)).map((x) => [x.po_name, x.days_late, Number(x.units)]), [['LATE-1', 10, 40]]);
  assert.deepEqual((await run(ORDERS, 4)).map((x) => [x.po_name, x.arrives.toISOString().slice(0, 10)]), [['SOON-1', '2027-01-05']]);
  assert.deepEqual(await run(OVERVIEW, 4), await run(ORDERS, 4));
});

await test('every picker choice filters to rows that exist', async () => {
  const options = await asPerson('select source, value, label from public.silo_report_options_v order by source, value');
  assert.deepEqual(options.map((o) => `${o.source}:${o.value}:${o.label}`), ['factory:No factory:No factory', 'factory:North:North', 'platform:meta_ads:Meta', 'platform:tiktok_ads:TikTok',
    'product_type:Bags:Bags', 'product_type:Hats:Hats', 'product_type:Tees:Tees']);
  for (const { source, value } of options) {
    const [id, index] = { factory: [ORDERS, 0], platform: [MARKETING, 3], product_type: [STOCK, 3] }[source];
    assert.equal((await run(id, index, { [source]: `'${value}'` })).length, 1, `${source} ${value}`);
  }
});

await test('needs attention names what is wrong and opens the board that shows it', async () => {
  const rows = await run(OVERVIEW, 2);
  assert.deepEqual(rows.map((r) => r.headline), ['1 order is late', '1 best seller has nothing on order', 'Site conversion is down', 'Ads return less', '40 units sold nothing in 90 days']);
  assert.equal(rows[0].detail, '40 units, oldest 10 days'); assert.equal(rows[0].figure, '$80');
  for (const r of rows) assert.ok(BOARDS.includes(r.board_id));
});

await test('another company sees its own orders only', async () => {
  await db.exec(`select set_config('test.company', '${B}', false)`);
  const rows = await asPerson('select po_name from public.open_po_lines_v');
  await db.exec(`select set_config('test.company', '${A}', false)`);
  assert.deepEqual(rows.map((r) => r.po_name), ['OTHER-1']);
});

await test('every tile column is in its query, and every column has a label', async () => {
  const tiles = await q(`select d.name as board, w.title, w.visual_config as cfg, w.report_id, w.query_index, r.title as report, r.columns_metadata as meta
    from public.dashboard_widgets w join public.dashboards d on d.id = w.dashboard_id join public.silo_chat_saved_reports r on r.id = w.report_id where d.source = 'system' and r.title <> 'kept'`);
  assert.ok(tiles.length > 30);
  for (const t of tiles) {
    const sql = (await queryOf(t.report_id, t.query_index)).replace(/\{\{(\w+)\}\}/g, (_, k) => DATES[k] || "'all'");
    const columns = (await db.query(sql)).fields.map((f) => f.name);
    const c = t.cfg;
    const named = [...(c.columns || []), ...(c.measures || []), ...(c.bar_columns || []), ...(c.rules || []).map((r) => r.col), ...Object.values(c.detail_fields || {}),
      ...Object.keys(c.series_tones || {}), c.bubble_x, c.bubble_y, c.bubble_size, ...Object.entries(c).filter(([k]) => /_field$/.test(k)).map(([, v]) => v)].filter(Boolean);
    assert.ok(named.length, `${t.board} / ${t.title} names no column`);
    for (const n of named) {
      assert.ok(columns.includes(n), `${t.board} / ${t.title} names ${n}`);
      assert.ok(t.meta[n]?.label, `${t.report} has no label for ${n}`);
    }
    for (const m of Object.values(t.meta)) if (m.record_key) assert.ok(Object.keys(t.meta).includes(m.record_key));
  }
});

await test('boards: the old tiles are gone, copies people made are not, and no tile overlaps another', async () => {
  assert.equal((await q("select 1 from public.dashboard_widgets where title = 'Old tile'")).length, 0);
  assert.equal((await q("select 1 from public.dashboard_widgets where title = 'Mine'")).length, 1);
  for (const id of BOARDS) {
    const tiles = await q('select title, layout from public.dashboard_widgets where dashboard_id = $1 order by sort_order', [id]);
    const cells = new Set();
    for (const { title, layout: l } of tiles) {
      assert.ok(l.x + l.w <= 12, title);
      for (let x = l.x; x < l.x + l.w; x += 1) for (let y = l.y; y < l.y + l.h; y += 1) {
        assert.ok(!cells.has(`${x},${y}`), `${title} overlaps`); cells.add(`${x},${y}`);
      }
    }
    assert.equal(cells.size, 12 * Math.max(...tiles.map((t) => t.layout.y + t.layout.h)), `${id} has a gap`);
  }
});

await test('the reconciliations agree, and go quiet when the report changes', async () => {
  const checks = await q('select report_id, name, check_sql, tolerance from public.silo_report_tieouts');
  assert.equal(checks.length, 8);
  for (const c of checks) {
    const [{ left_value: l, right_value: r }] = await asPerson(c.check_sql);
    assert.ok(l !== null && r !== null && Math.abs(l - r) <= Number(c.tolerance), `${c.name}: ${l} against ${r}`);
  }
  await q("update public.silo_chat_saved_reports set queries_run = queries_run || array['select 1'] where id = $1", [ORDERS]);
  const [{ left_value: gone }] = await q(checks.find((c) => c.report_id === ORDERS).check_sql);
  assert.equal(gone, null);
});

console.log(`\n${passed} checks passed${mutation ? ` with mutation ${mutation}` : ''}`);
