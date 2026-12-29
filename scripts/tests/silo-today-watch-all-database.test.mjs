// 20261216090000_silo_today_watch_all.sql on real PostgreSQL (PGlite), applied
// twice, the way apply_all_post_merge.sql replays every file.
//
// Every area offers a watcher. For each of the eight shipped offers it is
// proved, on fixture data, that: it is offered only where the reader's
// workspace has the data (ready_query, run as the reader under RLS); its
// check fires on the case it names and stays quiet on the near miss; its
// backtest says the same thing the check says. A ready query is held to the
// same read-only shape as the check it gates.
//
// Run: node --test scripts/tests/silo-today-watch-all-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';

const CANVAS = new URL('../../supabase/migrations/20261213090000_silo_today_canvas.sql', import.meta.url);
const WATCH = new URL('../../supabase/migrations/20261215120000_silo_today_watch.sql', import.meta.url);
const MIGRATION = new URL('../../supabase/migrations/20261216090000_silo_today_watch_all.sql', import.meta.url);
const FAST = new URL('../../supabase/migrations/20261216120000_silo_today_watch_customers_fast.sql', import.meta.url);
const SIGN = new URL('../../supabase/migrations/20261229184000_silo_today_bank_balance_sign.sql', import.meta.url);
const SIGN_VERIFY = new URL('../../supabase/verify_v2_schema.d/silo_today_bank_balance_sign.sql', import.meta.url);
const VERIFY = new URL('../../supabase/verify_v2_schema.d/silo_today_watch_all.sql', import.meta.url);

const MUT = process.env.SILO_TODAY_WATCH_ALL_MUTATION || '';
const MUTS = ['readyshape', 'seopartial', 'teamall', 'cashnobank', 'customersfloor', 'polateonly', 'closelocked', 'costall', 'nofast', 'nosign', 'nosigncopy'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

function mutate(sql) {
  const swap = (from, to) => {
    if (!sql.includes(from)) throw new Error(`mutation ${MUT} could not find its target`);
    sql = sql.split(from).join(to);
  };
  if (MUT === 'readyshape') swap('    and ready_query !~* ', '    and ready_query is not null or ready_query !~* ');
  if (MUT === 'seopartial') swap('x.days = 7 and x.avg4 >= 100', 'x.avg4 >= 100');
  if (MUT === 'teamall') swap('     and v.due_date < d.today and v.due_date >= d.today - 7\n', '     and v.due_date < d.today\n');
  if (MUT === 'cashnobank') swap('a.accounts > 0 and a.unstated = 0 and t.n > 0 and a.bank < t.bills', 't.n > 0 and coalesce(a.bank, 0) < t.bills');
  if (MUT === 'customersfloor') swap('coalesce(l.n, 0) >= 50 and coalesce(t.n, 0) <= 0.75 * l.n', 'coalesce(t.n, 0) <= 0.75 * coalesce(l.n, 0)');
  if (MUT === 'polateonly') swap(' where t.n > 0 and t.n * 4 >= t.open\n', ' where t.n > 0\n');
  if (MUT === 'closelocked') swap('m.dom >= 10 and (l.thru is null or l.thru < m.last_month_end)', 'm.dom >= 10');
  if (MUT === 'costall') swap(' where t.rev > 0 and t.rev_costed < 0.8 * t.rev\n', ' where t.rev > 0\n');
  return sql;
}

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const U1 = 'aaaaaaaa-0000-4000-8000-000000000001';
// Today is Wed 2026-12-16: the last full week starts Mon Dec 7.
const TODAY = '2026-12-16';

const as = async (uid, company, bank) => {
  await db.exec('reset role;');
  await db.query('select set_config($1,$2,false), set_config($3,$4,false), set_config($5,$6,false)',
    ['test.uid', uid || '', 'test.company', company || '', 'test.bank', bank ? 'on' : '']);
  await db.exec('set role authenticated;');
};
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const refused = async (sql, params = []) => { try { await db.query(sql, params); return false; } catch (e) { return true; } };
const fill = (q, co) => q.split('{{company}}').join(`'${co}'::uuid`);

// Every fixture table is readable only for the active company; bank rows only
// for a reader who can see the bank (test.bank).
const T = {
  po_status_options: 'name text, is_active boolean, is_open boolean',
  po_headers: 'po_name text, status text, expected_arrival_date date',
  search_console_site_daily: 'day_date date, clicks int',
  affiliate_attributions: 'order_day date, commissionable_cents int',
  shopify_customers: 'shopify_created_at timestamptz',
  plaid_accounts: 'type text, current_balance numeric',
  payment_requests: 'workflow_status text, completed boolean, due_date date, amount_due numeric',
  sales_by_day: 'day_date date, sku text, total_net_sales numeric',
  v_product_cost: 'sku text, cost_unit numeric',
  accounting_period_locks: 'locked_through date',
  accounting_journal_register: 'id int',
  tasks_v: 'task_title text, assigned_to_name text, due_date date, completed_at timestamptz, created_at timestamptz',
};
let setup = `
create role anon; create role authenticated; create role service_role;
create schema auth;
grant usage on schema auth to anon, authenticated;
grant usage on schema public to anon, authenticated;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.is_entity_admin(p uuid) returns boolean language sql stable as $$ select false $$;
create function public.silo_business_today() returns date language sql stable as $$ select date '${TODAY}' $$;
create function public.silo_day_count(n integer) returns text language sql immutable as $$ select abs(n) || case when abs(n) = 1 then ' day' else ' days' end $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as $$ begin return; end $$;
create table public.entities (id uuid primary key);
insert into public.entities (id) values ('${A}'), ('${B}');
create table public.silo_action_requests (id uuid primary key default gen_random_uuid());
grant execute on function public.silo_business_today() to authenticated;
grant execute on function public.silo_day_count(integer) to authenticated;
`;
for (const [t, cols] of Object.entries(T)) {
  setup += `create table public.${t} (company_entity_id uuid, ${cols});
alter table public.${t} enable row level security;
create policy r on public.${t} for select to authenticated using (company_entity_id = public.active_company_id()${t === 'plaid_accounts' ? " and current_setting('test.bank', true) = 'on'" : ''});
grant select on public.${t} to authenticated;
`;
}
await db.exec(setup);

// Workspace A has every kind of data, each set to FIRE; workspace B has none.
await db.exec(`
insert into public.po_status_options values ('${A}', 'Sent to Factory', true, true), ('${A}', 'Received', true, false);
insert into public.po_headers values ('${A}', 'P-1', 'Sent to Factory', date '2026-11-01'), ('${A}', 'P-2', 'sent to factory', date '2026-12-01'),
  ('${A}', 'P-3', 'Sent to Factory', date '2027-01-10'), ('${A}', 'P-4', 'Sent to Factory', date '2027-02-01'),
  ('${A}', 'P-5', 'Received', date '2026-10-01');
insert into public.search_console_site_daily
  select '${A}', d::date, case when d >= date '2026-12-07' then 100 else 150 end
    from generate_series(date '2026-08-01', date '2026-12-13', interval '1 day') d;
insert into public.affiliate_attributions
  select '${A}', d::date, 100 from generate_series(date '2026-08-01', date '2026-12-06', interval '1 day') d, generate_series(1, 3) k;
insert into public.affiliate_attributions
  select '${A}', d::date, 100 from generate_series(date '2026-12-07', date '2026-12-13', interval '1 day') d;
insert into public.shopify_customers
  select '${A}', d + interval '3 hours' from generate_series(date '2025-09-01', date '2025-12-21', interval '1 day') d, generate_series(1, 20) k;
insert into public.shopify_customers
  select '${A}', d + interval '3 hours' from generate_series(date '2026-09-14', date '2026-12-13', interval '1 day') d,
         generate_series(1, case when d >= date '2026-12-07' then 10 else 20 end) k;
insert into public.plaid_accounts values ('${A}', 'depository', 1000), ('${A}', 'credit', -500);
insert into public.payment_requests values ('${A}', 'approved', false, date '2026-12-20', 4000), ('${A}', 'paid', true, date '2026-12-18', 99999),
  ('${A}', 'new', false, date '2027-01-30', 5000);
insert into public.sales_by_day values ('${A}', date '2026-12-12', 'SKU-COSTED', 100), ('${A}', date '2026-12-12', 'SKU-BARE', 900);
insert into public.v_product_cost values ('${A}', 'SKU-COSTED', 4), ('${A}', 'SKU-BARE', 0);
insert into public.accounting_journal_register values ('${A}', 1);
insert into public.tasks_v values ('${A}', 'Fresh late', 'Ann', date '2026-12-12', null, timestamptz '2026-12-01'),
  ('${A}', 'Old late', null, date '2026-10-01', null, timestamptz '2026-09-01'),
  ('${A}', 'Done', 'Bo', date '2026-12-10', timestamptz '2026-12-09', timestamptz '2026-12-01');
`);

const offers = {};
test('A  applies twice; nine shipped offers, one per area; a ready query keeps the read-only shape', async () => {
  await db.exec('reset role;');
  await db.exec(await readFile(CANVAS, 'utf8'));
  for (const s of splitSqlStatements(await readFile(WATCH, 'utf8'))) if (s.text.trim()) await db.exec(s.text);
  const sql = mutate(await readFile(MIGRATION, 'utf8'));
  for (let i = 0; i < 2; i++) for (const s of splitSqlStatements(sql)) if (s.text.trim()) await db.exec(s.text);
  if (MUT !== 'nofast') for (let i = 0; i < 2; i++) for (const s of splitSqlStatements(await readFile(FAST, 'utf8'))) if (s.text.trim()) await db.exec(s.text);
  await db.exec(`insert into public.silo_today_checks (check_key, company_entity_id, area_key, title, origin, query)
    select 'cash.below_bills.wtest', '${A}', area_key, check_title, 'person', check_query from public.silo_today_watch_offers where offer_key = 'cash.below_bills'`);
  const sign = splitSqlStatements(await readFile(SIGN, 'utf8')).filter((s) => s.text.trim() && !(MUT === 'nosigncopy' && /update public\.silo_today_checks/.test(s.text)));
  if (MUT !== 'nosign') for (let i = 0; i < 2; i++) for (const s of sign) await db.exec(s.text);
  const o = await rows('select * from public.silo_today_watch_offers where company_entity_id is null order by area_key');
  assert.equal(o.length, 9);
  assert.deepEqual(o.map((x) => x.area_key), ['affiliates', 'cash', 'close', 'cost', 'customers', 'purchasing', 'returns', 'seo', 'team']);
  for (const x of o) offers[x.area_key] = x;
  // A DATE bound on a timestamptz column is not an index range: every row of the company is read.
  for (const q of [offers.customers.check_query, offers.customers.backtest_query]) {
    assert.ok(!/\(select last_wk [-+] \d+ from b\)/.test(q), 'customers bounds are timestamptz');
    assert.equal((q.match(/::timestamptz from b\)/g) || []).length, 4);
  }
  for (const x of o.filter((y) => y.area_key !== 'returns')) {
    assert.ok(x.ready_query && x.connect_label && /^\/v2\//.test(x.connect_href), x.offer_key + ' says what it needs');
  }
  assert.ok(await refused(`update public.silo_today_watch_offers set ready_query = 'select 1 from t where c = {{company}} and 1 = (select 1 from x) union select 1 from (delete from po_headers returning 1) d' where offer_key = 'team.tasks_overdue'`),
    'a ready query that writes is refused');
  assert.ok(await refused("update public.silo_today_watch_offers set connect_href = 'https://evil.example/x.html' where offer_key = 'team.tasks_overdue'"), 'a connect link stays in SILO');
});

test('B  offered only where the reader has the data', async () => {
  for (const [area, o] of Object.entries(offers)) {
    if (area === 'returns') continue;
    await as(U1, A, true);
    assert.equal((await rows(fill(o.ready_query, A))).length, 1, area + ': A has the data');
    await as(U1, B, true);
    assert.equal((await rows(fill(o.ready_query, B))).length, 0, area + ': B is told what it needs');
  }
  await as(U1, A, false);
  assert.equal((await rows(fill(offers.cash.ready_query, A))).length, 0, 'cash is not offered to a reader who cannot see the bank');
});

const check = async (area, co = A, bank = true) => { await as(U1, co, bank); return rows(fill(offers[area].query || offers[area].check_query, co)); };
const back = async (area, co = A, bank = true) => { await as(U1, co, bank); return rows(fill(offers[area].backtest_query, co)); };

test('C  purchasing: a quarter or more of OPEN POs past their date', async () => {
  const r = await check('purchasing');
  assert.equal(r.length, 2, 'the two late open POs, never the received one');
  assert.equal(r[0].headline, '2 of 4 open purchase orders are past their expected date, the oldest by 45 days.');
  assert.deepEqual(r[0].records, [{ type: 'po', key: 'P-1' }, { type: 'po', key: 'P-2' }]);
  const b = await back('purchasing');
  assert.deepEqual([b.length, b[0].fired, b[0].note], [1, true, '2 of 4']);
  await db.exec('reset role;');
  await db.exec(`insert into public.po_headers select '${A}', 'F-' || g, 'Sent to Factory', date '2027-03-01' from generate_series(1, 6) g`);
  assert.equal((await check('purchasing')).length, 0, '2 of 10 late is under a quarter');
  await db.exec('reset role;');
  await db.exec(`delete from public.po_headers where po_name like 'F-%'`);
});

test('D  search: a FULL week 20% under its 4-week average', async () => {
  const r = await check('seo');
  assert.ok(r.length === 12 && /^Search clicks ran 700 last week, 33% under their 4-week average of 1,050\.$/.test(r[0].headline), r[0] && r[0].headline);
  const b = await back('seo');
  assert.deepEqual(b.filter((x) => x.fired).map((x) => x.label), ['Dec 7']);
  await db.exec('reset role;');
  await db.exec(`delete from public.search_console_site_daily where day_date = date '2026-12-13'`);
  assert.equal((await check('seo')).length, 0, 'a week with a day missing is never read as a drop');
  await db.exec('reset role;');
  await db.exec(`insert into public.search_console_site_daily values ('${A}', date '2026-12-13', 100)`);
});

test('E  affiliates: a week 30% under the 8-week average', async () => {
  const r = await check('affiliates');
  assert.equal(r.length, 12);
  assert.match(r[0].headline, /^Affiliates brought 7 orders last week, 67% under their 8-week average of 21\.$/);
  assert.equal((await check('affiliates', B)).length, 0);
});

test('F  customers: 25% under the same week last year, never on a thin last year', async () => {
  const r = await check('customers');
  assert.equal(r.length, 12);
  assert.match(r[0].headline, /^70 new customers last week, 50% under the same week last year\.$/);
  await db.exec('reset role;');
  await db.exec(`delete from public.shopify_customers where shopify_created_at < '2026-01-01'`);
  await db.exec(`insert into public.shopify_customers select '${A}', d + interval '3 hours' from generate_series(date '2025-12-08', date '2025-12-14', interval '1 day') d, generate_series(1, 6) k`);
  await db.exec(`delete from public.shopify_customers where shopify_created_at >= '2026-12-07' and ctid in (select ctid from public.shopify_customers where shopify_created_at >= '2026-12-07' limit 50)`);
  assert.equal((await check('customers')).length, 0, '20 against 42 last year: too few last year to call it a drop');
});

test('G  cash: the bank below the bills due in 14 days, never without a bank', async () => {
  const r = await check('cash');
  assert.equal(r.length, 14);
  assert.equal(r[0].headline, 'The bank holds $1,000 and $4,000 of bills fall due in the next 14 days.');
  assert.equal(r[0].stake_label, '$3,000 short');
  assert.equal((await check('cash', A, false)).length, 0, 'a reader who cannot see the bank is never told it is short');
  const b = await back('cash');
  assert.deepEqual([b.length, b[0].fired], [1, true]);
  // Below zero: the sign goes before the dollar sign.
  await db.exec('reset role;');
  await db.exec(`update public.plaid_accounts set current_balance = -2500 where type = 'depository'`);
  const low = await check('cash');
  assert.equal(low[0].headline, 'The bank balance is -$2,500 and $4,000 of bills fall due in the next 14 days.');
  assert.equal(low[0].stake_label, '$6,500 short', 'what fires and what is short do not change');
  assert.equal((await back('cash'))[0].note, '-$2,500 vs $4,000');
  await db.exec('reset role;');
  await db.exec(`update public.plaid_accounts set current_balance = 1000 where type = 'depository'`);
  const copies = await rows(`select check_key, query = (select check_query from public.silo_today_watch_offers where offer_key = 'cash.below_bills') as same from public.silo_today_checks where check_key like 'cash.below%'`);
  assert.deepEqual(copies, [{ check_key: 'cash.below_bills.wtest', same: true }], 'a watch already started reads the same words');
  for (const s of splitSqlStatements(await readFile(SIGN_VERIFY, 'utf8'))) if (s.text.trim()) assert.deepEqual(await rows(s.text), [{ bank_balance_sign: 'ok' }]);
});

test('H  cost: under 80% of last week\'s sales carry a cost', async () => {
  const r = await check('cost');
  assert.deepEqual(r.map((x) => x.sku), ['SKU-BARE']);
  assert.equal(r[0].headline, "SILO has a cost for 10% of last week's $1,000 of sales, and 1 product sold without one.");
  await db.exec('reset role;');
  await db.exec(`update public.v_product_cost set cost_unit = 30 where sku = 'SKU-BARE'`);
  await db.exec(`insert into public.sales_by_day values ('${A}', date '2026-12-12', 'SKU-TINY', 50)`);
  assert.equal((await check('cost')).length, 0, '95% costed: quiet, though one product still has no cost');
  await db.exec('reset role;');
  await db.exec(`update public.v_product_cost set cost_unit = 0 where sku = 'SKU-BARE'`);
  await db.exec(`delete from public.sales_by_day where sku = 'SKU-TINY'`);
});

test('I  close: last month still open on the 10th', async () => {
  const r = await check('close');
  assert.equal(r.length, 1);
  assert.equal(r[0].headline, 'November is still open on the 16th, and no month has been locked yet.');
  await db.exec('reset role;');
  await db.exec(`insert into public.accounting_period_locks values ('${A}', date '2026-11-30')`);
  assert.equal((await check('close')).length, 0, 'locked through November: quiet');
  await db.exec('reset role;');
  await db.exec(`update public.accounting_period_locks set locked_through = date '2026-10-31'`);
  assert.match((await check('close'))[0].headline, /locked only through Oct 31\.$/);
});

test('J  team: a task that went past due this week, not the long-late ones', async () => {
  const r = await check('team');
  assert.deepEqual(r.map((x) => x.task), ['Fresh late']);
  assert.equal(r[0].headline, '1 task went past due this week, 2 past due in all.');
  const b = await back('team');
  assert.equal(b.length, 12);
  assert.deepEqual(b.filter((x) => x.fired).map((x) => x.label), ['Sep 28', 'Dec 7']);
});

test('K  verify fragment says ok', async () => {
  await db.exec('reset role;');
  const v = await readFile(VERIFY, 'utf8');
  for (const s of splitSqlStatements(v)) {
    if (!s.text.trim()) continue;
    for (const row of await rows(s.text)) assert.equal(row.silo_today_watch_all, 'ok', row.silo_today_watch_all);
  }
});
