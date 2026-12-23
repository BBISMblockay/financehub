// The built-in dashboards' wrong and blank numbers (20261223060000), applied to
// a REAL PostgreSQL (PGlite) over the report text the earlier migrations wrote.
//
// Run:  npm ci --prefix scripts/tests/finance-db && node scripts/tests/built-in-dashboard-numbers-database.test.mjs
//
// Mutations (each must fail at least one assertion):
//   BUILTIN_MUTATION=utc         leave current_date in Overdue Purchase Orders
//   BUILTIN_MUTATION=appids      leave app numbers as channel names
//   BUILTIN_MUTATION=earlysend   rate a message sent before the window
//   BUILTIN_MUTATION=resend      rate a campaign also sent before the window
//   BUILTIN_MUTATION=over100     drop the "never above 100%" half of the rates
//   BUILTIN_MUTATION=staletie    leave the tie-out fingerprints behind
//   BUILTIN_MUTATION=tilecolumn  leave the inventory tiles' column names
//   BUILTIN_MUTATION=cover       leave the cover tiles on the blank total
//   BUILTIN_MUTATION=eta         leave Open Purchase Orders without its arrival columns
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
  utc: swap("'(select public.silo_business_today())'", "'(current_date + 0)'"),
  appids: swap("then 'Other apps' else", 'then resolved_channel_name else'),
  earlysend: swap('sum(delivered) <= 2 * sum(sends) and ', ''),
  resend: swap("(kind <> 'campaign' or min(first_sent) >= min(day_date)) and ", ''),
  over100: swap('and sum(orders) <= sum(delivered) ', ''),
  staletie: swap('set check_sql = replace(check_sql, old_mark, new_mark)', 'set check_sql = check_sql'),
  tilecolumn: swap("(2, 'sku_units_365d', 'units_365d')", "(2, 'no_such_column', 'units_365d')"),
  cover: swap("= 'weeks_of_cover';", "= 'no_such_field';"),
  eta: swap("       current_eta,\n       upper(left(arrival_state, 1)) || replace(substr(arrival_state, 2), '_', ' ') as arrival_state,\n       total_units", '       total_units'),
};
const mutation = process.env.BUILTIN_MUTATION || '';
assert.ok(mutation in MUTATIONS, `Unknown mutation ${mutation}`);
const migration = MUTATIONS[mutation](read('migrations/20261223060000_built_in_dashboard_numbers.sql'));
const verify = read('verify_v2_schema.d/built_in_dashboard_numbers.sql');

const db = new PGlite();
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };

const OPEN = '5110de50-0000-4000-a000-000000000004';
const INV = 'c1000000-0000-4000-a000-000000000001';
const LATE = 'c1000000-0000-4000-a000-000000000002';
const CHANNEL = 'c3000000-0000-4000-a000-000000000003';
const EMAIL = 'c3000000-0000-4000-a000-000000000008';

// The deployed text, taken from the migration that last wrote each report, so a
// later edit there fails here rather than on production.
const between = (text, from, to) => {
  const start = text.indexOf(from); assert.ok(start >= 0, `not found: ${from}`);
  const end = text.indexOf(to, start); assert.ok(end >= 0, `not found: ${to}`);
  return text.slice(start, end);
};
const channelSql = between(read('migrations/20261204215000_silo_reports_on_daily_rollups.sql'),
  'select resolved_channel_name as channel', '$q$');
const emailSql = between(read('migrations/20260925140000_redo_silo_reports.sql'),
  'select kind, coalesce(name, redo_id) as message', '$q$');
const arrivals = read('migrations/20261028220000_shipment_bookings_and_po_arrival.sql');
const lateAt = arrivals.indexOf('(current_date - effective_arrival_date) as days_late');
assert.ok(lateAt > 0, 'the overdue report is no longer written where this test reads it');
const lateSql = between(arrivals.slice(arrivals.lastIndexOf('select po_name', lateAt)), 'select po_name', '$q$');

const WINDOW = { date_from: "date '2026-12-01'", date_to: "date '2026-12-21'", channel: "'all'" };
const fill = (sql) => sql.replace(/\{\{(\w+)\}\}/g, (_, k) => WINDOW[k]);

await db.exec(`
create function active_company_id() returns uuid language sql as $$ select '00000000-0000-4000-a000-000000000001'::uuid $$;
create function silo_business_today() returns date language sql stable as $$ select current_date - 1 $$;
create table silo_chat_saved_reports(id uuid primary key, title text, queries_run text[], parameters jsonb, columns_metadata jsonb,
  source text default 'system', company_entity_id uuid);
create table silo_report_tieouts(id uuid default gen_random_uuid(), report_id uuid, name text, check_sql text, tolerance numeric default 0);
create table dashboards(id int primary key, name text, source text);
create table dashboard_widgets(id serial, dashboard_id int, report_id uuid, query_index int default 0, title text, visual_type text, visual_config jsonb);

create table v_po_header_summary(po_name text, factory_name text, status text, order_date date, expected_arrival_date date, current_eta date,
  effective_arrival_date date, arrival_state text, total_units int, total_estimated_cost numeric);
insert into v_po_header_summary values
 ('A','F','Sent to Factory','2026-10-01','2026-12-01','2027-01-05','2027-01-05','not_shipped',10,5),
 ('B','F','In Transit','2026-10-01','2026-12-20',null,'2026-12-20','No shipment',20,6),
 ('C','F','Received','2026-10-01','2026-11-01',null,'2026-11-01','Arrived',30,7);

create table v_po_incoming_summary(po_name text, factory_name text, status text, arrival_state text, expected_arrival_date date, current_eta date,
  effective_arrival_date date, arrival_variance_days int, total_units int, style_count int);
insert into v_po_incoming_summary
  select n, 'F', 'In Transit', 'partially_received', current_date - ago, null, current_date - ago, 0, 1, 1 from (values ('due today', 1), ('ten late', 11)) v(n, ago);

create table silo_orders_day_v(resolved_channel_name text, day_date date, is_cancelled boolean, orders int, units int, subtotal_price numeric);
insert into silo_orders_day_v values
 ('Online Store','2026-12-02',false,3,6,300), ('294412976129','2026-12-02',false,1,1,40), ('413168730113','2026-12-02',false,3,3,20),
 ('Channel 9','2026-12-02',false,1,1,5);

create table redo_marketing_daily_v(kind text, name text, redo_id text, channel text, revenue_currency text, day_date date,
  sends int, delivered int, unique_opens int, unique_clicks int, orders int, unsubscribes int, revenue numeric, spend numeric);
insert into redo_marketing_daily_v values
 ('campaign','Sent in window','1','EMAIL','USD','2026-12-05',1000,990,300,20,5,1,500,3),
 ('campaign','Sent before','2','EMAIL','USD','2026-12-01',0,22,20,1,1,0,90,0),
 ('campaign','Stragglers','3','SMS','USD','2026-12-01',13,105,0,40,195,0,80,0),
 ('automation','Edge of window','4','EMAIL','USD','2026-12-01',100,101,50,5,2,0,70,1),
 ('campaign','Sent twice','6','EMAIL','USD','2026-11-29',90,0,0,0,0,0,0,0),
 ('campaign','Sent twice','6','EMAIL','USD','2026-12-01',100,100,80,4,2,0,50,1),
 ('automation','Every day','7','EMAIL','USD','2026-11-30',50,50,20,2,1,0,30,1),
 ('automation','Every day','7','EMAIL','USD','2026-12-01',50,50,20,2,1,0,30,1),
 ('automation','Mostly earlier','8','EMAIL','USD','2026-11-30',90,0,0,0,0,0,0,1),
 ('automation','Mostly earlier','8','EMAIL','USD','2026-12-01',10,90,80,2,1,0,20,1),
 ('campaign','Late orders','5','EMAIL','USD','2026-12-01',10,10,12,3,11,0,60,1);
`);

const addReport = (id, title, sql, params = '[]') => q(
  `insert into silo_chat_saved_reports(id, title, queries_run, parameters, columns_metadata) values ($1,$2,$3,$4,'{}')`, [id, title, sql, params]);
await addReport(OPEN, 'Open Purchase Orders', ['select po_name, factory_name, status, total_units from v_po_header_summary'], null);
await addReport(LATE, 'Overdue Purchase Orders', [lateSql], null);
await addReport(CHANNEL, 'Sales by Channel', [channelSql]);
await addReport(EMAIL, 'Email & SMS Performance', [emailSql]);
await addReport(INV, 'Inventory Summary', [
  'select sum(1) units_on_hand, null::int weeks_of_cover, 32.1 weeks_of_cover_measured',
  "select 'Tees' product_type, 10 units_12m",
  "select 'S' sku, 4 units_365d"]);

const guarded = (id, sql, measure, truth) => `with report as materialized (${fill(sql)}) select case when (select md5(queries_run::text || parameters::text) = '%MARK%' from public.silo_chat_saved_reports where id = '${id}') then sum(${measure}) end as left_value, (${truth}) as right_value from report`;
const addCheck = async (id, name, sql) => {
  const [{ mark }] = await q('select md5(queries_run::text || parameters::text) mark from silo_chat_saved_reports where id = $1', [id]);
  await q('insert into silo_report_tieouts(report_id, name, check_sql) values ($1,$2,$3)', [id, name, sql.replace('%MARK%', mark ?? '')]);
};
await addCheck(CHANNEL, 'orders', guarded(CHANNEL, channelSql, 'orders', 'select sum(orders) from silo_orders_day_v'));
await addCheck(EMAIL, 'revenue', guarded(EMAIL, emailSql, 'attributed_revenue', "select sum(revenue) from redo_marketing_daily_v where day_date between date '2026-12-01' and date '2026-12-21'"));
await addCheck(CHANNEL, 'not fingerprinted', "select 1, length('select resolved_channel_name as channel')");

await q("insert into dashboards values (1,'Inventory','system'),(2,'A copy','user')");
for (const board of [1, 2]) {
  await q(`insert into dashboard_widgets(dashboard_id, report_id, query_index, title, visual_type, visual_config) values
    (${board},'${INV}',0,'Weeks of cover','kpi','{"y_field":"weeks_of_cover"}'),
    (${board},'${INV}',1,'By type','table','{"columns":["product_type","units_365d"]}'),
    (${board},'${INV}',2,'By SKU','table','{"columns":["sku","sku_units_365d"],"limit":15}'),
    (${board},'${OPEN}',0,'Open POs','table','{"columns":["po_name","current_eta","arrival_state"],"limit":8}')`);
}
const run = async (id) => q(fill((await q('select queries_run[1] s from silo_chat_saved_reports where id = $1', [id]))[0].s));
const state = async () => ({
  reports: await q('select * from silo_chat_saved_reports order by id'),
  checks: await q('select * from silo_report_tieouts order by report_id, name'),
  tiles: await q('select * from dashboard_widgets order by id'),
});

await test('verify reports the broken boards before the fix', async () => {
  const [row] = await q(verify);
  assert.match(row.status, /^BROKEN/);
  assert.match(row.status, /Inventory \/ By SKU \/ sku_units_365d/);
  assert.doesNotMatch(row.status, /A copy/);
});

const before = await state();
await db.exec(migration);
const after = await state();

await test('open orders return the arrival columns their tiles list, soonest first', async () => {
  const rows = await run(OPEN);
  assert.deepEqual(rows.map((r) => r.po_name), ['B', 'A']);
  assert.equal(rows[1].arrival_state, 'Not shipped');
  assert.ok(rows[1].current_eta);
});

await test('days late count from the company date', async () => {
  const rows = await run(LATE);
  assert.deepEqual(rows.map((r) => [r.po_name, r.days_late, r.arrival_state]), [['ten late', 10, 'Partially received']]);
});

await test('app numbers read as one channel, a named channel keeps its name', async () => {
  const rows = await run(CHANNEL);
  assert.deepEqual(rows.map((r) => [r.channel, Number(r.orders), Number(r.aov)]),
    [['Online Store', 3, 100], ['Other apps', 4, 15], ['Channel 9', 1, 5]]);
});

await test('a rate is blank without its own deliveries, and never above 100%', async () => {
  const by = Object.fromEntries((await run(EMAIL)).map((r) =>
    [r.message, [r.delivery_rate, r.open_rate, r.click_rate, r.order_rate].map((v) => (v === null ? null : Number(v)))]));
  assert.deepEqual(by['Sent in window'], [99, 30.3, 2, 0.51]);
  assert.deepEqual(by['Sent before'], [null, null, null, null]);
  assert.deepEqual(by.Stragglers, [null, null, null, null]);
  assert.deepEqual(by['Edge of window'], [null, 49.5, 5, 1.98]);
  assert.deepEqual(by['Sent twice'], [null, null, null, null]);
  assert.deepEqual(by['Every day'], [100, 40, 4, 2]);
  assert.deepEqual(by['Mostly earlier'], [null, null, null, null]);
  assert.deepEqual(by['Late orders'], [100, null, 30, null]);
});

await test('the checks that embed the edited SQL still test the deployed text', async () => {
  for (const c of after.checks.filter((x) => x.name !== 'not fingerprinted')) {
    const [r] = await q(c.check_sql);
    assert.notEqual(r.left_value, null, `${c.name} reads NO DATA`);
    assert.equal(Number(r.left_value), Number(r.right_value), c.name);
  }
  assert.ok(after.checks.find((c) => c.name === 'orders').check_sql.includes('Other apps'));
  const plain = (s) => s.checks.find((c) => c.name === 'not fingerprinted');
  assert.deepEqual(plain(after), plain(before));
});

await test('the tiles read columns their query returns, and a copy is left alone', async () => {
  const mine = after.tiles.filter((t) => t.dashboard_id === 1).map((t) => t.visual_config);
  assert.deepEqual(mine[0], { y_field: 'weeks_of_cover_measured' });
  assert.deepEqual(mine[1], { columns: ['product_type', 'units_12m'] });
  assert.deepEqual(mine[2], { columns: ['sku', 'units_365d'], limit: 15 });
  assert.deepEqual(after.tiles.filter((t) => t.dashboard_id === 2), before.tiles.filter((t) => t.dashboard_id === 2));
  assert.equal((await q(verify))[0].status, 'ok');
});

await test('running it again changes nothing', async () => {
  await db.exec(migration);
  assert.deepEqual(await state(), after);
});

await test('a report whose text moved on is refused, not half edited', async () => {
  await q("update silo_chat_saved_reports set queries_run = array['select 1 as channel'] where id = $1", [CHANNEL]);
  await assert.rejects(() => db.exec(`begin; ${migration} commit;`), /no longer holds the text/);
  await db.exec('rollback');
});

console.log(`\n${passed} passed`);
