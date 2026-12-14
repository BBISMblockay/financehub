// 20261214235000_silo_today_cycle.sql on real PostgreSQL (PGlite), applied
// twice, the way apply_all_post_merge.sql replays every file.
//
// WHY THIS FILE EXISTS. silo_area_handoffs holds SQL that runs on everybody's
// Today page, so the safety argument is the one the checks and pulses carry:
// only a migration writes a row, and every row is one self-scoping SELECT. And
// the shipped hand-offs draw a BREAK in the business on the page, so each is
// RUN against a fixture with both answers it can give and with a second
// workspace whose rows must never count.
//
// What this proves:
//   A  the migration applies, twice
//   B  RLS on, no write policy or grant, no anon read, read scoped to company
//   C  the shape CHECK refuses anything but one self-scoping SELECT
//   D  the shipped areas are in cycle order, a workspace's own area untouched
//   E  each shipped hand-off breaks on its own evidence and flows without it
//   F  the verify fragment runs, says ok, and reads no row of the table
//   G  CI runs this suite and every mutation in it
//
// Run: node --test scripts/tests/silo-area-handoffs-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';

const MIGRATION = new URL('../../supabase/migrations/20261214235000_silo_today_cycle.sql', import.meta.url);
const VERIFY = new URL('../../supabase/verify_v2_schema.d/silo_area_handoffs.sql', import.meta.url);

const MUT = process.env.SILO_AREA_HANDOFFS_MUTATION || '';
const MUTS = ['noshape', 'writegrant', 'anycompany', 'otherlaunch', 'pastlaunch', 'closedpo', 'zerobalance', 'costall', 'reorderall', 'ctejoin'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

function mutate(sql) {
  const swap = (from, to) => {
    if (!sql.includes(from)) throw new Error(`mutation ${MUT} could not find its target`);
    sql = sql.split(from).join(to);
  };
  if (MUT === 'noshape') swap("    and position('{{company}}' in query) > 0\n", '');
  if (MUT === 'writegrant') {
    swap('revoke insert, update, delete on table public.silo_area_handoffs from authenticated;',
      'grant insert on table public.silo_area_handoffs to authenticated;');
  }
  if (MUT === 'anycompany') {
    swap('  using (active and (company_entity_id is null or company_entity_id = public.active_company_id()));', '  using (active);');
  }
  // A launch in another workspace counted as ours.
  if (MUT === 'otherlaunch') swap('   where c.company_entity_id = {{company}} and c.archived_at is null', '   where c.archived_at is null');
  // A launch that already happened counted as one still to come.
  if (MUT === 'pastlaunch') swap('     and c.launch_date between (select public.silo_business_today()) and (select public.silo_business_today()) + 60',
    '     and c.launch_date <= (select public.silo_business_today()) + 60');
  // A received (closed) PO counted as late.
  if (MUT === 'closedpo') swap('   where so.company_entity_id = {{company}} and so.is_active and coalesce(so.is_open, false)',
    '   where so.company_entity_id = {{company}} and so.is_active');
  // A balance nobody reported read as $0, and cash called stated.
  if (MUT === 'zerobalance') swap("  select a.id, a.current_balance as balance\n", "  select a.id, coalesce(a.current_balance, 0) as balance\n");
  // Every catalogue product read as costed.
  if (MUT === 'costall') swap('(count(*) filter (where coalesce(pm.unit_cost, 0) > 0))::int as priced', 'count(*)::int as priced');
  // A workspace's own area order overwritten.
  if (MUT === 'reorderall') swap(' where a.area_key = v.area_key and a.company_entity_id is null and', ' where a.area_key = v.area_key and');
  // The slow shape: a day bound joined in from a CTE.
  if (MUT === 'ctejoin') swap('    from public.launch_calendar c\n   where', '    from public.launch_calendar c cross join (select (select public.silo_business_today()) as today) d\n   where');
  return sql;
}

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const UA = 'aaaaaaaa-0000-4000-8000-000000000001';
const UB = 'aaaaaaaa-0000-4000-8000-000000000002';
const TODAY = '2026-12-13';

const as = async (uid, company) => {
  await db.exec('reset role;');
  await db.query('select set_config($1,$2,false), set_config($3,$4,false)', ['test.uid', uid || '', 'test.company', company || '']);
  await db.exec(uid === 'anon' ? 'set role anon;' : 'set role authenticated;');
};
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await rows(sql, params))[0];
const fill = (q, company) => q.split('{{company}}').join(`'${company}'::uuid`);

await db.exec(`
create role anon;
create role authenticated;
create schema auth;
grant usage on schema auth to anon, authenticated;
grant usage on schema public to anon, authenticated;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(nullif(current_setting('test.uid', true), ''), 'anon')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as
  $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as $$ begin return; end $$;
create function public.silo_business_today() returns date language sql stable as $$ select '${TODAY}'::date $$;
create table public.entities (id uuid primary key);
insert into public.entities (id) values ('${A}'), ('${B}');
create table public.silo_board_areas (area_key text, company_entity_id uuid, label text, slot int, open_href text, active boolean default true);
insert into public.silo_board_areas (area_key, company_entity_id, label, slot) values
  ('launches', null, 'Launches', 10), ('stock', null, 'Stock', 20), ('purchasing', null, 'Purchasing', 30),
  ('sales', null, 'Sales', 40), ('seo', null, 'Search', 110), ('customers', null, 'Customers', 120),
  ('purchasing', '${A}', 'Our buying', 5);
create table public.launch_calendar (id uuid primary key, company_entity_id uuid, title text, launch_date date, archived_at timestamptz);
create table public.launch_readiness (launch_id uuid, readiness_id uuid);
create view public.launch_stock_readiness_v as select launch_id, readiness_id from public.launch_readiness;
create table public.po_status_options (company_entity_id uuid, name text, is_active boolean, is_open boolean);
create table public.po_headers (company_entity_id uuid, po_name text, status text, expected_arrival_date date);
create table public.plaid_accounts (id uuid primary key, company_entity_id uuid, type text, current_balance numeric);
create table public.card_transactions (company_entity_id uuid, plaid_account_id uuid, provider_status text, amount numeric);
create table public.products_master (company_entity_id uuid, product_title text, unit_cost numeric);
grant select on all tables in schema public to authenticated;
`);

const MIG = mutate(await readFile(MIGRATION, 'utf8'));
const handoff = async (from) => (await one(`select query from public.silo_area_handoffs where from_area = $1 and company_entity_id is null`, [from])).query;
const answer = async (from, company = A) => {
  await db.exec('reset role;');
  const r = await rows(fill(await handoff(from), company));
  assert.equal(r.length, 1, `${from}: one row, always`);
  return r[0];
};
const reset = (sql) => db.exec(`reset role; ${sql}`);

test('A  the migration applies, twice', async () => {
  await db.exec('reset role;');
  await db.exec(MIG);
  await db.exec(MIG);
  const n = await rows('select from_area || \'>\' || to_area as k from public.silo_area_handoffs order by 1');
  assert.deepEqual(n.map((r) => r.k), ['cash>ap', 'cost>close', 'launches>purchasing', 'purchasing>stock'], 'a replay re-ships the same four');
});

test('B  only a migration writes a hand-off, and a workspace reads only its own', async () => {
  await db.exec('reset role;');
  assert.equal((await one(`select relrowsecurity as rls from pg_class where oid = 'public.silo_area_handoffs'::regclass`)).rls, true);
  for (const priv of ['insert', 'update', 'delete']) {
    const r = await one(`select has_table_privilege('authenticated', 'public.silo_area_handoffs', $1) as ok`, [priv]);
    assert.equal(r.ok, false, `authenticated must not ${priv}: a hand-off runs on every reader's page`);
  }
  assert.equal((await one(`select has_table_privilege('anon', 'public.silo_area_handoffs', 'select') as ok`)).ok, false);
  assert.equal((await rows(`select 1 from pg_policy where polrelid = 'public.silo_area_handoffs'::regclass and polcmd <> 'r'`)).length, 0);
  await db.exec(`insert into public.silo_area_handoffs (from_area, to_area, company_entity_id, query) values ('sales', 'customers', '${B}', 'select 1 as n from t where c = {{company}}')`);
  await as(UA, A);
  assert.equal((await rows('select 1 from public.silo_area_handoffs where company_entity_id is not null')).length, 0, "never another workspace's hand-off");
  assert.equal((await rows('select 1 from public.silo_area_handoffs')).length, 4, 'and the shipped four');
  await as(UB, B);
  assert.equal((await rows(`select 1 from public.silo_area_handoffs where company_entity_id = '${B}'`)).length, 1);
  await db.exec('reset role;');
  await db.exec('delete from public.silo_area_handoffs where company_entity_id is not null');
});

test('C  the shape CHECK refuses anything but one self-scoping SELECT', async () => {
  await db.exec('reset role;');
  const ok = 'select 1 as n from t where c = {{company}}';
  const put = (q, a = 'x' + Math.random().toString(16).slice(2, 8)) =>
    db.query(`insert into public.silo_area_handoffs (from_area, to_area, company_entity_id, query) values ($2, 'yy', '${A}', $1)`, [q, a]);
  await assert.rejects(() => put(ok + '; drop table t'), /silo_area_handoffs_query_shape/, 'a second statement');
  await assert.rejects(() => put("select 1 from t where c = 'x'::uuid"), /silo_area_handoffs_query_shape/, 'a query that does not scope itself');
  await assert.rejects(() => put(ok + ' and (delete from t)'), /silo_area_handoffs_query_shape/, 'a write word');
  await assert.rejects(() => put(ok, 'yy'), /silo_area_handoffs_not_self/, 'an area handing off to itself');
  await put(ok);
  await db.exec(`delete from public.silo_area_handoffs where company_entity_id = '${A}'`);
});

test('D  the shipped areas are in cycle order; a workspace\'s own area is untouched', async () => {
  await db.exec('reset role;');
  const r = await rows(`select area_key from public.silo_board_areas where company_entity_id is null order by slot`);
  assert.deepEqual(r.map((x) => x.area_key), ['launches', 'purchasing', 'stock', 'seo', 'sales', 'customers'],
    'purchasing before stock, search before sales');
  assert.equal((await one(`select slot from public.silo_board_areas where company_entity_id = '${A}'`)).slot, 5, "a workspace's own order is its own");
});

test('E  launches -> purchasing: a launch still to come with nothing linked breaks it', async () => {
  const L1 = 'c0000000-0000-4000-8000-000000000001', L2 = 'c0000000-0000-4000-8000-000000000002';
  const L3 = 'c0000000-0000-4000-8000-000000000003', L4 = 'c0000000-0000-4000-8000-000000000004';
  await reset(`insert into public.launch_calendar values
    ('${L1}', '${A}', 'Linked', '2026-12-20', null),
    ('${L2}', '${A}', 'Nothing linked', '2026-12-28', null),
    ('${L3}', '${A}', 'Already launched, nothing linked', '2026-12-01', null),
    ('${L4}', '${B}', 'Other workspace, nothing linked', '2026-12-20', null);
    insert into public.launch_readiness values ('${L1}', gen_random_uuid());`);
  const r = await answer('launches');
  assert.equal(r.state, 'break');
  assert.equal(r.n, 1, 'only the launch still to come, and only ours');
  assert.equal(r.label, '1 launch, nothing linked');
  assert.match(r.headline, /^One launch in the next 60 days has nothing linked/);
  await reset(`insert into public.launch_readiness values ('${L2}', gen_random_uuid())`);
  const ok = await answer('launches');
  assert.equal(ok.state, 'flow');
  assert.equal(ok.label, null, 'a hand-off that flows draws no words');
});

test('E  purchasing -> stock: an OPEN PO past its date breaks it; a closed one never does', async () => {
  await reset(`insert into public.po_status_options values
    ('${A}', 'Sent to factory', true, true), ('${A}', 'Received', true, false), ('${B}', 'Sent to factory', true, true);
    insert into public.po_headers values
    ('${A}', 'PO 1', 'Sent to factory', '2026-12-01'),
    ('${A}', 'PO 2', ' sent to FACTORY ', '2026-12-10'),
    ('${A}', 'PO 3', 'Received', '2026-11-01'),
    ('${A}', 'PO 4', 'Sent to factory', '2026-12-30'),
    ('${B}', 'PO 5', 'Sent to factory', '2026-11-01');`);
  const r = await answer('purchasing');
  assert.equal(r.state, 'break');
  assert.equal(r.n, 2, 'two open and late, whatever the case or spacing of the status; not the received one, not the other workspace\'s');
  assert.equal(r.label, '2 POs past their date');
  await reset(`update public.po_headers set expected_arrival_date = '2026-12-31' where company_entity_id = '${A}' and status <> 'Received'`);
  assert.equal((await answer('purchasing')).state, 'flow');
});

test('E  cash -> money owed: a balance nobody reported is not stated, never $0', async () => {
  const P1 = 'd0000000-0000-4000-8000-000000000001', P2 = 'd0000000-0000-4000-8000-000000000002';
  assert.equal((await answer('cash')).label, 'no bank connected', 'no account at all is said, not hidden');
  await reset(`insert into public.plaid_accounts values ('${P1}', '${A}', 'depository', 5000), ('${P2}', '${A}', 'depository', null)`);
  const r = await answer('cash');
  assert.equal(r.state, 'weak');
  assert.equal(r.label, 'cash not stated');
  assert.match(r.headline, /^1 of 2 connected accounts have not reported a balance/);
  await reset(`update public.plaid_accounts set current_balance = -120 where id = '${P2}';
    insert into public.card_transactions values ('${A}', '${P2}', 'pending', 120)`);
  assert.equal((await answer('cash')).state, 'weak', 'a balance that mirrors its own pending rows is not cash either');
  await reset(`delete from public.card_transactions; update public.plaid_accounts set current_balance = 200 where id = '${P2}'`);
  assert.equal((await answer('cash')).state, 'flow');
});

test('E  product cost -> close: half the catalogue uncosted breaks it, a few weakens it', async () => {
  await reset(`insert into public.products_master values ('${A}', 'a', 10), ('${A}', 'b', null), ('${A}', 'c', 0), ('${B}', 'z', null)`);
  const r = await answer('cost');
  assert.equal(r.state, 'break');
  assert.equal(r.label, 'cost on 1 of 3', 'a cost of 0 is no cost; the other workspace is not in the count');
  await reset(`update public.products_master set unit_cost = 4 where product_title = 'b'`);
  assert.equal((await answer('cost')).state, 'weak');
  await reset(`update public.products_master set unit_cost = 4 where product_title = 'c'`);
  assert.equal((await answer('cost')).state, 'flow');
});

test('F  the verify fragment runs, says ok, and reads no row of the table', async () => {
  await db.exec('reset role;');
  const text = await readFile(VERIFY, 'utf8');
  assert.doesNotMatch(text, /from\s+public\.silo_area_handoffs\b/i, 'a plain table reference aborts the verify file before apply');
  for (const stmt of splitSqlStatements(text)) {
    if (!stmt.text.trim()) continue;
    for (const row of await rows(stmt.text)) assert.equal(row.silo_area_handoffs, 'ok', row.silo_area_handoffs);
  }
  for (const r of await rows('select from_area, query from public.silo_area_handoffs')) {
    assert.doesNotMatch(r.query, /current_date|now\(\)::date/i, `${r.from_area}: the company's day, never the session's`);
    // A CTE joined into a scan cannot bound an index under RLS (8.5 s on
    // production for the sales pulse, past the API's 8 s cancel).
    assert.doesNotMatch(r.query, /from\s+public\.\w+\s+\w+\s+cross\s+join\b/i, `${r.from_area}: bounds come from scalar subqueries`);
    assert.doesNotMatch(r.query, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i, 'no workspace named in a shipped hand-off');
  }
});

test('G  CI runs this suite and every mutation in it', async () => {
  const wf = await readFile(new URL('../../.github/workflows/sync-tests.yml', import.meta.url), 'utf8');
  assert.match(wf, /node --test scripts\/tests\/silo-area-handoffs-database\.test\.mjs/);
  assert.match(wf, /silo-area-handoffs-database\.test\.mjs','utf8'\);const b=s\.split\('const MUTS = \['\)/,
    'the mutation loop reads its names out of this file');
  assert.match(wf, /- 'supabase\/migrations\/20261214235000_silo_today_cycle\.sql'/, 'and runs when the migration changes');
});
