/* What save_dashboard refuses, and what it hands the database.
 *
 *   node --test scripts/tests/mcp-save-dashboard.test.mjs
 *
 * The saved dashboard is drawn here by the page's own chart code, so a tile
 * this server accepts is one the page can draw.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { build, TARGET } from '../build-mcp-dashboard-lib.mjs';
import { buildDashboard, checkRequest, otherDate, otherWindow, readSql, relationsIn, SAVE_TOOL, typedColumns, typedDates, typedYears,
  VISUALS, windowEvidence } from '../../supabase/functions/mcp/save-dashboard.mjs';
import { createMcpHandler, TOOLS } from '../../supabase/functions/mcp/handler.mjs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const Q = (n) => `00000000-0000-4000-8000-00000000000${n}`;

const run = (params, hash, more = {}) => ({ params, rows_hash: hash, row_count: 28, has_more: false, ms: 400, ...more });
const kept = (n, over = {}) => ({
  id: Q(n), today: '2026-12-22',
  sql: 'select day, channel, sales, last_year, orders, sessions from sales_v join traffic_v using (day) where day between {{from}} and {{to}}',
  parameters: [{ key: 'from', type: 'date', default: 'today-27d' }, { key: 'to', type: 'date', default: 'today' }],
  columns: ['day:date', 'channel:string', 'sales:number', 'last_year:number', 'orders:number', 'sessions:number', 'conversion_rate:number']
    .map((c) => ({ name: c.split(':')[0], type: c.split(':')[1], repeated: false })),
  runs: [run({ from: 'today-27d', to: 'today' }, 'a'), run({ from: 'today-62d', to: 'today-35d' }, 'b')],
  ...over,
});
const query = (n, over = {}) => ({ query_id: Q(n), title: 'Sales by day', ...over });
const args = (tiles, queries = [query(1)], over = {}) => ({ name: 'Trading', queries, tiles, ...over });
const made = (tiles, spec = {}, over = {}) => buildDashboard(args(tiles, [query(1, spec)]), [kept(1, over)]);
const refused = (tiles, re, spec, over) => {
  const { problems } = made(tiles, spec, over);
  assert.ok(problems.some((p) => re.test(p)), `${re} not in ${JSON.stringify(problems)}`);
};
const tile = (over) => ({ type: 'bar', title: 'T', query_id: Q(1), across: 'channel', values: ['sales'], ...over });

test('the copy of the dashboard code is the dashboard code', () => {
  assert.equal(read(TARGET), build(), 'run node scripts/build-mcp-dashboard-lib.mjs');
});

test('reading a query: strings, comments and lists are told apart', () => {
  const r = readSql(`with tags(ad, tag) as (values ('a','2026-01-01'), ('b','x)')), t as materialized (select 1)
    select '2026-05-01' as d, 'it''s from orders_v' as s -- from hidden_v '2020-01-01'
    /* join nested /* '2021-01-01' */ x */
    from tags join public.sales_v s on true left join lateral (select extract(day from s.day) from "ads_v") q on true
    cross join generate_series(1, 3) g where s.day is distinct from date '2026-06-01' and s.x = $a$2019-01-01$a$`);
  assert.deepEqual(relationsIn(r).sort(), ['ads_v', 'sales_v']);
  assert.deepEqual(typedDates(r), ['2019-01-01', '2026-05-01', '2026-06-01'], 'a date in a typed list is part of the list');
  assert.equal(r.lists[0].rows, 2);
  assert.deepEqual(relationsIn(readSql("select * from (values (1),(2)) v(n)")), []);
  assert.deepEqual(relationsIn(readSql('with a as(select 1), b as not materialized(select 2) select * from a join b on true')), []);
  assert.deepEqual(relationsIn(readSql("with r as (select public.weekly_report(public.silo_business_today()) as j) select j ->> 'x' from r")), ['weekly_report']);
  assert.deepEqual(typedYears(readSql('select 1 from t where extract(year from day) = 2026 and qty > 2050 and n = 20261')), ['2026']);
  assert.deepEqual(typedDates(readSql('select make_date(2026, 3, 1)')), ['2026-03-01']);
});

test('the second set of dates is a different window', () => {
  assert.equal(otherDate('today-27d'), 'today-62d');
  assert.equal(otherDate('month_start'), 'prior_month_start');
  assert.equal(otherDate('2026-03-10'), '2026-02-03');
  assert.match(otherDate('prior_month_start', '2026-12-22'), /^2025-10-/);
  assert.deepEqual(otherWindow(kept(1)), { from: 'today-62d', to: 'today-35d' });
  assert.equal(otherWindow(kept(1, { sql: 'select 1 from x' })), null, 'a declared filter the SQL never uses');
  assert.equal(windowEvidence(kept(1)), 'moves');
  assert.equal(windowEvidence(kept(1, { runs: [run({ from: 'a', to: 'b' }, 'x')] })), 'untried');
  assert.equal(windowEvidence(kept(1, { runs: [run({ from: 'a' }, 'x'), run({ from: 'b' }, 'x')] })), 'still');
});

test('a full board saves: every visual, joined, measured, filtered', () => {
  const m = [{ name: 'Conversion', formula: 'orders / sessions', format: 'fraction' }];
  const all = [
    { type: 'section', title: 'Headlines', note: 'Against last year' },
    tile({ type: 'kpi', title: 'Sales', across: undefined, values: ['sales'], compare_to: 'last_year', compare_label: 'last year', trend: true }),
    tile({ type: 'kpi', title: 'Conversion', across: undefined, values: ['Conversion'] }),
    tile({ type: 'line', title: 'Trend', across: 'day', values: ['sales', 'last_year'] }),
    tile({ type: 'bar', title: 'Channels', split: 'day', target: 'last_year' }),
    tile({ type: 'combo', title: 'Sales and conversion', across: 'day', values: ['sales', 'Conversion'] }),
    tile({ type: 'donut', title: 'Mix' }),
    tile({ type: 'treemap', title: 'Boxes' }),
    tile({ type: 'waterfall', title: 'Steps' }),
    tile({ type: 'matrix', title: 'Grid', down: 'channel', across: 'day', totals: true }),
    tile({ type: 'heatmap', title: 'Heat', down: 'channel', across: 'day' }),
    tile({ type: 'bubble', title: 'Bubbles', values: ['sales', 'orders', 'sessions'] }),
    tile({ type: 'range', title: 'Then and now', values: ['last_year', 'sales'] }),
    { type: 'table', title: 'Detail', query_id: Q(1), columns: ['channel', 'sales', 'Conversion'], sort_by: 'sales', totals: true,
      bars_in: ['sales'], highlight: [{ column: 'sales', when: 'lt', value: 10, as: 'bad' }] },
    { type: 'snapshot', title: 'What to act on', text: 'Move budget to retail.' },
  ];
  assert.deepEqual([...new Set(all.map((t) => t.type))].sort(), [...VISUALS].sort());
  assert.deepEqual(checkRequest(args(all)), []);
  const { problems, dashboard, suggestions } = made(all, { measures: m, columns: { sales: { label: 'Net sales', format: 'currency' }, last_year: { format: 'currency' }, channel: 'Channel' } });
  assert.deepEqual(problems, []);
  assert.deepEqual(suggestions, []);
  assert.equal(dashboard.tiles.length, all.length);
  assert.deepEqual(dashboard.reports[0].columns.conversion, { source: 'measure', label: 'Conversion', formula: 'orders / sessions', semantic: 'fraction' });
  assert.deepEqual(dashboard.reports[0].columns.sales, { source: 'report', semantic: 'currency', label: 'Net sales' });
  const [, , conv, line, , combo] = dashboard.tiles;
  assert.equal(conv.visual_config.y_field, 'conversion', 'a measure is found by the name it was given');
  assert.equal(line.visual_config.sort, 'x_asc', 'time runs left to right');
  assert.deepEqual(combo.visual_config.line_measures, ['conversion']);
  assert.deepEqual(dashboard.tiles.at(-1).visual_config.basis, { snapshot: '2026-12-22' });
  assert.equal(dashboard.reports.at(-1).answer, 'Move budget to retail.');
  assert.ok(dashboard.tiles.every((t) => t.visual_config.arranged === 'lead' && t.layout.x + t.layout.w <= 12));

  // Drawn by the page's own code.
  globalThis.window = globalThis;
  const require = createRequire(import.meta.url);
  for (const f of ['v2/beacon-chart-theme.js', 'v3/js/field-semantics.js', 'v3/js/formula.js', 'v3/js/metrics.js', 'v3/js/chart-adapter.js']) require(`../../${f}`);
  const C = globalThis.SiloChart;
  const rows = [];
  for (let d = 1; d <= 5; d++) for (const channel of ['Online', 'Retail']) rows.push({ day: `2026-12-0${d}`, channel, sales: 100 * d, last_year: 90 * d, orders: 10 + d, sessions: 200, conversion_rate: 0.05 });
  const meta = dashboard.reports[0].columns;
  const measured = globalThis.SiloMetrics.withMeasures(rows, Object.fromEntries(Object.entries(meta).filter(([, m]) => m.source === 'measure')), {});
  for (const t of dashboard.tiles.filter((x) => !['section', 'answer'].includes(x.visual_type))) {
    const v = C.validateVisual(t.visual_type, measured, t.visual_config, Object.fromEntries(Object.entries(meta).filter(([, m]) => m.semantic).map(([k, m]) => [k, m.semantic])));
    assert.ok(v.ok, `${t.title}: ${JSON.stringify(v)}`);
  }
});

test('what cannot be drawn is refused, by name', () => {
  refused([tile({ values: ['revenue'] })], /no column revenue\. Sales by day returns day, channel/);
  refused([tile({ values: ['channel'] })], /channel is not a number/);
  refused([tile({ across: 'orders' })], /orders is a number, so it cannot be grouped by/);
  refused([tile({ across: undefined })], /needs across/);
  refused([tile({ type: 'kpi', values: ['sales', 'orders'] })], /shows one number/);
  refused([tile({ type: 'donut', values: ['conversion_rate'] })], /is a rate, and donut adds/);
  refused([tile({ type: 'range', values: ['orders', 'sales'] })], /orders is number and sales is currency/);
  refused([tile({ type: 'bubble', values: ['orders', 'orders'] })], /needs two numbers/);
  refused([tile({ type: 'matrix' })], /needs down and across/);
  refused([tile({ type: 'bubble' })], /needs two numbers/);
  refused([tile({ type: 'table', values: undefined, columns: undefined, across: undefined, sort: 'desc' })], /sort needs sort_by/);
  refused([tile({})], /measure X does not work/, { measures: [{ name: 'X', formula: 'orders / visits' }] });
  refused([tile({})], /two columns are called sales/, {}, { columns: [{ name: 'sales', type: 'number', repeated: true }, { name: 'channel', type: 'string' }] });
  refused([tile({})], /1,000 rows or more/, {}, { runs: [run({}, 'x', { has_more: true })] });
  refused([tile({ position: { x: 8, y: 0, w: 6, h: 4 } })], /position is x/);
  refused([tile({}), tile({ position: { x: 0, y: 0, w: 6, h: 4 } })], /1 tile of 2 has a position/);
  assert.deepEqual(made([{ type: 'table', title: 'T', query_id: Q(1) }], {}, { runs: [run({ from: 'today-27d', to: 'today' }, 'x', { has_more: true })] }).problems, [], 'a table pages');
  assert.match(buildDashboard(args([tile({})]), []).problems[0], /no query with that id/);
});

test('a rate over many rows is not added up on a headline', () => {
  // conversion_rate has both its parts here, so SILO pools it.
  assert.deepEqual(made([tile({ type: 'kpi', across: undefined, values: ['conversion_rate'] })], {},
    { columns: ['x_rate:number', 'conversion_rate:number', 'orders:number', 'sessions:number'].map((c) => ({ name: c.split(':')[0], type: 'number' })) }).problems, []);
  refused([tile({ type: 'kpi', across: undefined, values: ['repeat_rate'] })], /rates do not add up/, {},
    { columns: [{ name: 'repeat_rate', type: 'number' }] });
  assert.equal(made([tile({ values: ['repeat_rate'] })], {}, { columns: [{ name: 'channel', type: 'string' }, { name: 'repeat_rate', type: 'number' }] })
    .dashboard.tiles[0].visual_config.aggregate, 'none');
});

test('typed numbers are never shown as live', () => {
  const typed = "select channel, sales from (values ('Online', 5), ('Retail', 6)) v(channel, sales)";
  refused([tile({})], /reads nothing in SILO/, {}, { sql: typed, parameters: [] });
  // A typed list joined to SILO data is a list, dated.
  const mixed = "with tags(ad, tag) as (values ('a', 'UGC')) select tag as channel, sum(sales) as sales from ads_v join tags using (ad) where day >= {{from}} group by 1";
  const ok = made([tile({})], { typed_list: 'Tags' }, { sql: mixed });
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.dashboard.tiles[0].visual_config.basis, { lists: [{ name: 'Tags', as_of: '2026-12-22' }] });
  // A date in the SQL needs saying so.
  const fixed = "select channel, sales from sales_v where day between '2026-11-27' and '2026-11-30'";
  refused([tile({})], /2026-11-27, 2026-11-30 are typed into the SQL/, {}, { sql: fixed, parameters: [] });
  refused([tile({})], /2026-11-30 is typed/, { fixed_dates: { label: 'x', dates: ['2026-11-27'] } }, { sql: fixed, parameters: [] });
  const said = made([tile({})], { fixed_dates: { label: 'Nov 27–30', dates: ['2026-11-27', '2026-11-30'] } }, { sql: fixed, parameters: [] });
  assert.deepEqual(said.problems, []);
  assert.deepEqual(said.dashboard.tiles[0].visual_config.basis.fixed, { label: 'Nov 27–30', dates: ['2026-11-27', '2026-11-30'] });
});

test('a number typed beside a SILO table is still typed', () => {
  const cols = (...c) => ({ parameters: [], columns: c.map((x) => ({ name: x.split(':')[0], type: x.split(':')[1] })) });
  const kpi = (v, over = {}) => tile({ type: 'kpi', across: undefined, values: [v], ...over });
  // The review's own case: every value in it is typed.
  refused([kpi('revenue')], /every value it returns is typed/, {}, { sql: 'SELECT 1000000::numeric AS revenue FROM public.po_headers LIMIT 1', ...cols('revenue:number') });
  const sql = 'with g as (select 1000000 as revenue, count(*) as pos from po_headers) select revenue, pos from g';
  refused([kpi('revenue')], /values: revenue is a number typed into the query/, {}, { sql, ...cols('revenue:number', 'pos:number') });
  refused([kpi('pos', { compare_to: 'revenue' })], /compare_to: revenue is a number typed/, {}, { sql, ...cols('revenue:number', 'pos:number') });
  refused([kpi('Doubled')], /values: doubled is a number typed/, { measures: [{ name: 'Doubled', formula: 'revenue * 2' }] }, { sql, ...cols('revenue:number', 'pos:number') });
  refused([kpi('Flat')], /values: flat is a number typed/, { measures: [{ name: 'Flat', formula: '1000000' }] }, { sql, ...cols('revenue:number', 'pos:number') });
  assert.deepEqual(made([kpi('pos')], {}, { sql, ...cols('revenue:number', 'pos:number') }).problems, []);
  // A constant beside real columns in a table is a label, such as a contract's rate.
  assert.deepEqual(made([{ type: 'table', title: 'T', query_id: Q(1) }], {}, { sql, ...cols('revenue:number', 'pos:number') }).problems, []);
  // A goal is dated on the tile.
  const goal = made([tile({ values: ['pos'], across: 'day', target: 'goal' })], {}, { sql: 'select day, count(*) as pos, 50 as goal from po_headers group by 1', ...cols('day:date', 'pos:number', 'goal:number') });
  assert.deepEqual(goal.problems, []);
  assert.deepEqual(goal.dashboard.tiles[0].visual_config.basis.typed, [{ column: 'goal', name: 'Goal', as_of: '2026-12-22' }]);
});

test('where a column comes from is followed through the query', () => {
  const typed = (sql, ...names) => [...typedColumns(readSql(sql), names)];
  assert.deepEqual(typed("with x as (select '5'::numeric(10,2) as revenue, day from t) select * from x", 'revenue', 'day'), ['revenue']);
  assert.deepEqual(typed("select 'Jan' as m, 100 as revenue from t union all select 'Feb', 200 from t", 'm', 'revenue'), ['m', 'revenue']);
  assert.deepEqual(typed('with m(k, v) as (select day, 7 from t) select k, round(max(v) * 2, 1) as v2 from m group by 1', 'k', 'v2'), ['v2']);
  assert.deepEqual(typed('select 12.5 "Return Rate", cast(9 as numeric) nine, sum(5) s from t', 'Return Rate', 'nine', 's'), ['Return Rate', 'nine', 's']);
  // Every way out is the same typed number.
  assert.deepEqual(typed('SELECT CASE WHEN id IS NOT NULL THEN 1000000::numeric ELSE 1000000::numeric END AS revenue FROM public.po_headers LIMIT 1', 'revenue'), ['revenue']);
  assert.deepEqual(typed("select case when a then 5 when b then '5.0' end x, max(case when a then case when b then 7 else 7 end else 7 end) y, coalesce(9, a) z, (select 8 from t limit 1) w, case when a then -3 else null end v from t", 'x', 'y', 'z', 'w', 'v'), ['x', 'y', 'z', 'w', 'v']);
  // Which one, or how many, is SILO's answer.
  assert.deepEqual(typed('select case when a then 1 end flag, case when a then 5 else -5 end pick, sum(case when a then 5 else 5 end) worth, case when a then b else 5 end c, coalesce(a, 9) d, coalesce(null, a) e, (select max(a) from t) f from t', 'flag', 'pick', 'worth', 'c', 'd', 'e', 'f'), []);
  // None of these is typed.
  assert.deepEqual(typed("select 'Total' as k, 0 as revenue union all select k, sum(revenue) from t group by 1", 'k', 'revenue'), []);
  assert.deepEqual(typed('with a as (select net_sales from t), b as (select 0 as net_sales from u) select sum(net_sales) net_sales from a', 'net_sales'), []);
  assert.deepEqual(typed('select sum(1) n, count(*) c, {{w}} as w, now() as at, case when a then 1 else 0 end f, (select max(x) from u) m from t', 'n', 'c', 'w', 'at', 'f', 'm'), []);
  assert.deepEqual(typed('with v(day, x) as (values (1, 2)), a as (select 0 as x), b as (select x from v) select x from b', 'x'), [], 'a typed list is dated instead');
  assert.deepEqual(typed('select (1 as a from t', 'a'), [], 'never throws');
});

test('it opens on the numbers the person was shown', () => {
  const shown = { from: '2026-11-01', to: '2026-11-30' };
  const only = { runs: [run(shown, 'a')] };
  refused([tile({})], /has not run with what the dashboard opens on: from = today-27d, to = today\. Run its query_id.*such as from = 2026-11-01, to = 2026-11-30/, {}, only);
  const at = (values, k = [kept(1, only)]) => buildDashboard(args([tile({})], undefined, { filter_values: values }), k);
  const ok = at(shown);
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.dashboard.filter_state, shown);
  assert.match(ok.suggestions.join(), /always opens on from 2026-11-01, to 2026-11-30/);
  assert.deepEqual(otherWindow(kept(1, only), shown), { from: '2026-09-27', to: '2026-10-26' }, 'the second window is moved from the opening one');
  assert.match(at({ from: '2026-11-02', to: '2026-11-30' }).problems.join(), /has not run with/);
  assert.match(at({ ...shown, store: 'x' }).problems.join(), /no query on the board has a filter store/);
  assert.deepEqual(made([tile({})]).dashboard.filter_state, {}, 'nothing to keep when it opens on the defaults');
  assert.match(checkRequest(args([tile({})], undefined, { filter_values: { from: null } })).join(), /filter_values must be/);
  // One default wins on the page, so the other query has to have run with it.
  const two = args([tile({}), tile({ query_id: Q(2) })], [query(2, { title: 'Ads' }), query(1)]);
  const other = kept(2, { parameters: [{ key: 'from', type: 'date', default: 'month_start' }, { key: 'to', type: 'date', default: 'today' }], runs: [run({ from: 'month_start', to: 'today' }, 'z')] });
  assert.match(buildDashboard(two, [kept(1), other]).problems.join(), /"Ads" has not run with what the dashboard opens on: from = today-27d/);
});

test('one control per filter across the board', () => {
  const three = args([1, 2, 3].map((n) => tile({ query_id: Q(n) })), [1, 2, 3].map((n) => query(n, { title: `Q${n}` })));
  const store = (n, options) => kept(n, { sql: 'select channel, sales from t where store = {{store}}', parameters: [{ key: 'store', type: 'enum', default: options[0], options }], runs: [run({ store: 'B' }, 'a')] });
  assert.match(buildDashboard(three, [store(1, ['A', 'B']), store(2, ['B', 'C']), store(3, ['C', 'A'])]).problems.join(), /Filter store has no option its queries share/);
  const shared = [store(1, ['A', 'B']), store(2, ['B', 'C']), store(3, ['B', 'A'])];
  assert.match(buildDashboard(three, shared).problems.join(), /Filter store opens on A, which not every query can take\. Pass filter_values with one of B/);
  const ok = buildDashboard({ ...three, filter_values: { store: 'B' } }, shared);
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.dashboard.filter_state, { store: 'B' });

  const two = args([tile({}), tile({ query_id: Q(2) })], [query(1), query(2, { title: 'Ads' })]);
  assert.match(buildDashboard(two, [kept(1), kept(2, { parameters: [{ key: 'from', type: 'text', default: 'a' }] })]).problems[0], /Filter from is a date in one query and a text/);
  assert.match(buildDashboard(args([tile({})], [query(1), query(2, { title: 'Ads' })]), [kept(1), kept(2)]).problems[0], /"Ads" is listed but no tile uses it/);
});

test('a thin board saves and says what would make it better', () => {
  const thin = made([1, 2].map((n) => ({ type: 'table', title: `T${n}`, query_id: Q(1) })), {}, { parameters: [], sql: 'select 1 from sales_v where extract(year from day) = 2026' });
  assert.deepEqual(thin.problems, []);
  assert.match(thin.suggestions.join('\n'), /no headline numbers[\s\S]*all tables[\s\S]*no date filter[\s\S]*2026 typed as a number/);
  assert.match(made([tile({ type: 'kpi', across: undefined })]).suggestions[0], /compared with anything/);
});

test('an id column is off the table unless asked for, and still there to act on', () => {
  const cols = { columns: [{ name: 'vendor', type: 'string' }, { name: 'payment_request_id', type: 'string' }, { name: 'amount', type: 'number' }] };
  assert.deepEqual(made([{ type: 'table', title: 'Bills', query_id: Q(1) }], {}, cols).dashboard.tiles[0].visual_config.columns, ['vendor', 'amount']);
});

test('shapes are refused before anything is read', () => {
  assert.match(checkRequest({ name: '', queries: [], tiles: [] }).join(), /name must be.*1 to 40 tiles/);
  assert.match(checkRequest(args([tile({ query_id: Q(9) })])).join(), /must be one listed in queries/);
  assert.match(checkRequest(args([{ type: 'snapshot', title: 'x' }])).join(), /snapshot needs text/);
  assert.match(checkRequest(args([tile({ type: 'pie' })])).join(), /type must be one of/);
  assert.match(checkRequest(args(Array.from({ length: 41 }, () => tile({})))).join(), /1 to 40 tiles/);
  assert.match(checkRequest(args([tile({})], [query(1), query(1)])).join(), /listed twice/);
  assert.deepEqual(checkRequest(args([null, 3])).length, 2, 'never throws');
});

// ── Through the server ─────────────────────────────────────────────────────

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const TOKEN = `${b64({ alg: 'HS256' })}.${b64({ sub: Q(7), role: 'silo_integration', client_id: 'c', exp: Math.floor(Date.now() / 1000) + 900 })}.x`;
function server(answer) {
  const calls = [];
  const handle = createMcpHandler({ env: { SUPABASE_URL: 'https://x.test', SUPABASE_ANON_KEY: 'k' }, fetchImpl: async (url, init) => {
    const fn = String(url).split('/rpc/')[1];
    const body = JSON.parse(init.body);
    calls.push({ fn, body });
    const [status, data] = answer(fn, body, calls);
    return new Response(JSON.stringify(data), { status });
  } });
  const call = async (name, a) => (await (await handle(new Request('https://x.test/functions/v1/mcp', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: a } }) }))).json()).result;
  return { call, calls };
}

test('query passes filters, values and an earlier id, and never both ways at once', async () => {
  const { call, calls } = server(() => [200, { rows: [{ a: 1 }], row_count: 1, query_id: null }]);
  const out = await call('query', { sql: 'select {{n}}', filters: [{ key: 'n', type: 'number', default: '1' }], filter_values: { n: 2 } });
  assert.deepEqual(calls[0].body, { p_sql: 'select {{n}}', p_offset: 0, p_parameters: [{ key: 'n', type: 'number', default: '1' }], p_params: { n: 2 } });
  assert.ok(!('query_id' in out.structuredContent), 'no id where this connection cannot save');
  await call('query', { query_id: Q(1), filter_values: { n: 3 } });
  assert.deepEqual(calls[1].body, { p_query_id: Q(1), p_offset: 0, p_params: { n: 3 } });
  for (const bad of [{}, { sql: 'select 1', query_id: Q(1) }, { query_id: 'x' }, { sql: 'x', filters: {} }, { sql: 'x', filter_values: [] }]) {
    assert.equal((await call('query', bad)).isError, true);
  }
  assert.equal(calls.length, 2);
});

test('a save tries the other dates first, then sends one dashboard', async () => {
  const seen = [run({ from: 'today-27d', to: 'today' }, 'a')];
  const { call, calls } = server((fn, body) => {
    if (fn === 'silo_api_kept_queries') return [200, [kept(1, { runs: [...seen] })]];
    if (fn === 'silo_api_query') { seen.push(run(body.p_params, 'a')); return [200, { rows: [] }]; }
    return [200, { saved: true, dashboard_id: Q(5), url: 'u' }];
  });
  const out = await call('save_dashboard', args([tile({})], undefined, { idempotency_key: ' k ', dashboard_id: Q(5) }));
  assert.deepEqual(calls.map((c) => c.fn), ['silo_api_kept_queries', 'silo_api_query', 'silo_api_kept_queries', 'silo_api_save_dashboard']);
  assert.deepEqual(calls[1].body, { p_query_id: Q(1), p_offset: 0, p_params: { from: 'today-62d', to: 'today-35d' } });
  assert.equal(calls[3].body.p_idempotency_key, 'k');
  assert.equal(calls[3].body.p_dashboard_id, Q(5));
  assert.equal(calls[3].body.p_dashboard.reports[0].sql, undefined, 'SQL never travels back');
  assert.match(out.structuredContent.check[0], /"Sales by day" gives the same rows/);
});

test('a number blank on the other dates does not stop the save', async () => {
  const blankOn = (type) => kept(1).columns.map((c) => (c.name === 'last_year' ? { ...c, type, blank: true } : c));
  // Never seen with a value: its format says what it is.
  assert.deepEqual(made([tile({ values: ['last_year'] })], { columns: { last_year: { format: 'currency' } } }, { columns: blankOn('string') }).problems, []);
  assert.deepEqual(made([tile({ values: ['Growth'] })], { columns: { last_year: { format: 'currency' } }, measures: [{ name: 'Growth', formula: 'sales / last_year' }] }, { columns: blankOn('string') }).problems, []);
  refused([tile({ values: ['last_year'] })], /last_year was blank in every row.*Give it a format/, {}, { columns: blankOn('string') });
  refused([tile({ values: ['last_year'] })], /last_year was blank in every row/, { columns: { last_year: { format: 'category' } } }, { columns: blankOn('string') });
  refused([tile({ values: ['channel'] })], /channel is not a number/, { columns: { channel: { format: 'currency' } } });
});

test('a wide table gets the whole row, and too many headlines are said', () => {
  const detail = (n) => ({ type: 'table', title: 'Detail', query_id: Q(1), ...(n ? { columns: kept(1).columns.slice(0, n).map((c) => c.name) } : {}) });
  const line = tile({ type: 'line', title: 'Trend', across: 'day' });
  const w = (tiles, over = {}) => buildDashboard(args(tiles, undefined, over), [kept(1)]).dashboard.tiles.map((t) => t.layout.w);
  assert.deepEqual(w([line, detail(4)]), [5, 7]);
  assert.deepEqual(w([line, detail(6)]), [12, 12]);
  assert.deepEqual(w([line, detail(0)]), [12, 12], 'every column of a seven-column query');
  assert.deepEqual(w([line, detail(6), tile({}), tile({})], { layout: 'grid' }), [12, 12, 6, 6]);
  const kpi = (n) => tile({ type: 'kpi', title: `K${n}`, across: undefined, compare_to: 'last_year' });
  const said = (tiles) => made(tiles).suggestions.filter((s) => /headline numbers together/.test(s));
  assert.match(said([1, 2, 3, 4, 5].map(kpi).concat(line))[0], /^5 headline/);
  assert.deepEqual(said([1, 2, 3, 4].map(kpi).concat(line, { type: 'section', title: 'Ads' }, [5, 6].map(kpi))), []);
});

test('nothing is sent when a tile is wrong, or grows past a page on other dates', async () => {
  let s = server(() => [200, [kept(1)]]);
  let out = await s.call('save_dashboard', args([tile({ values: ['nope'] }), tile({ across: 'nope' })]));
  assert.equal(out.isError, true);
  assert.match(out.content[0].text, /^Nothing was saved\. Fix these[\s\S]*Tile 1[\s\S]*Tile 2/);
  assert.deepEqual(s.calls.map((c) => c.fn), ['silo_api_kept_queries']);

  const seen = [run({ from: 'today-27d', to: 'today' }, 'a')];
  s = server((fn) => {
    if (fn === 'silo_api_query') { seen.push(run({ from: 'x', to: 'y' }, 'b', { has_more: true })); return [200, { rows: [] }]; }
    return [200, [kept(1, { runs: [...seen] })]];
  });
  out = await s.call('save_dashboard', args([tile({})]));
  assert.match(out.content[0].text, /1,000 rows or more/);
  assert.ok(!s.calls.some((c) => c.fn === 'silo_api_save_dashboard'));
});

test('a snapshot-only board needs no query', async () => {
  const { call, calls } = server(() => [200, { saved: true }]);
  const out = await call('save_dashboard', args([{ type: 'snapshot', title: 'Notes', text: 'x' }], []));
  assert.equal(out.isError, false);
  assert.deepEqual(calls.map((c) => c.fn), ['silo_api_save_dashboard']);
});

test('an older connection is told which box to tick', async () => {
  const { call } = server(() => [403, { code: 'PGRST', message: JSON.stringify({ code: 'insufficient_scope', message: 'This connection is not allowed to do that.' }) }]);
  const out = await call('save_dashboard', args([tile({})]));
  assert.match(out.content[0].text, /tick "Save dashboards"/);
});

test('the tool says what it is, and every key it takes is one it reads', () => {
  assert.ok(TOOLS.includes(SAVE_TOOL));
  const src = read('supabase/functions/mcp/save-dashboard.mjs').split('export const SAVE_TOOL')[0];
  const props = SAVE_TOOL.inputSchema.properties;
  for (const k of Object.keys(props.tiles.items.properties)) assert.match(src, new RegExp(`\\b(tile|t)\\.${k}\\b`), k);
  for (const k of Object.keys(props.queries.items.properties)) assert.match(src, new RegExp(`\\b(spec|q)\\.${k}\\b`), k);
  assert.ok(JSON.stringify(SAVE_TOOL).length < 9000, `${JSON.stringify(SAVE_TOOL).length} characters in every tool list`);
});
