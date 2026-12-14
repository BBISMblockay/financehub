// 20261214160000_silo_today_pulses.sql on real PostgreSQL (PGlite), applied
// twice, the way apply_all_post_merge.sql replays every file.
//
// WHY THIS FILE EXISTS. silo_today_pulses holds SQL that runs on everybody's
// Today page and re-runs each time an order lands, so the safety argument is
// the one the checks and loops carry: only a migration writes a row, and every
// row is one self-scoping SELECT. And the shipped sales pulse is a set of
// numbers people will act on, so it is RUN against a fixture with the cases a
// real day has: two locations, an order just before and just after midnight
// in the company's own timezone, a second workspace with bigger numbers, and
// a day with no rows yet (which is "not read yet", never $0).
//
// What this proves:
//   A  the migration applies, twice
//   B  RLS on, no write policy or grant, no anon read, read scoped to company
//   C  the shape CHECK refuses anything but one self-scoping SELECT
//   D  sales: net today over every location, orders in the company's own day,
//      the same WEEKDAY last year, yesterday, and the note against last year
//   E  a day with no rows yet is a missing figure, never zero
//   F  the verify fragment runs, says ok, and reads no row of the table
//   G  CI runs this suite and every mutation in it
//
// Run: node --test scripts/tests/silo-today-pulses-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';

const MIGRATION = new URL('../../supabase/migrations/20261214160000_silo_today_pulses.sql', import.meta.url);
// The shipped query as it stands: 20261214200000 re-ships it fast.
const MIGRATION_FAST = new URL('../../supabase/migrations/20261214200000_silo_today_pulses_fast.sql', import.meta.url);
const VERIFY = new URL('../../supabase/verify_v2_schema.d/silo_today_pulses.sql', import.meta.url);

const MUT = process.env.SILO_TODAY_PULSES_MUTATION || '';
const MUTS = ['noshape', 'writegrant', 'anycompany', 'nullzero', 'utcday', 'otherco', 'lycalendar', 'importtime', 'cancelled', 'ctejoin'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

function mutate(sql) {
  const swap = (from, to) => {
    if (!sql.includes(from)) throw new Error(`mutation ${MUT} could not find its target`);
    sql = sql.split(from).join(to);
  };
  if (MUT === 'noshape') swap("    and position('{{company}}' in query) > 0\n", '');
  if (MUT === 'writegrant') {
    swap('revoke insert, update, delete on table public.silo_today_pulses from authenticated;',
      'grant insert on table public.silo_today_pulses to authenticated;');
  }
  if (MUT === 'anycompany') {
    swap('  using (active and (company_entity_id is null or company_entity_id = public.active_company_id()));', '  using (active);');
  }
  if (MUT === 'nullzero') swap('t as (select (select net from s, d where s.day_date = d.today) as now_net,',
    't as (select coalesce((select net from s, d where s.day_date = d.today), 0) as now_net,');
  if (MUT === 'utcday') {
    swap("     and o.shopify_processed_at >= ((select public.silo_business_today())::timestamp at time zone (select public.silo_business_timezone()))\n     and o.shopify_processed_at < (((select public.silo_business_today()) + 1)::timestamp at time zone (select public.silo_business_timezone()))",
      '     and o.shopify_processed_at::date = (select public.silo_business_today())');
  }
  if (MUT === 'importtime') {
    swap("     and o.shopify_processed_at >= ((select public.silo_business_today())::timestamp at time zone (select public.silo_business_timezone()))\n     and o.shopify_processed_at < (((select public.silo_business_today()) + 1)::timestamp at time zone (select public.silo_business_timezone()))",
      "     and o.created_at >= ((select public.silo_business_today())::timestamp at time zone (select public.silo_business_timezone()))\n     and o.created_at < (((select public.silo_business_today()) + 1)::timestamp at time zone (select public.silo_business_timezone()))");
  }
  if (MUT === 'cancelled') swap('     and o.cancelled_at is null\n', '');
  if (MUT === 'otherco') swap('   where x.company_entity_id = {{company}}\n     and x.day_date in', '   where true\n     and x.day_date in');
  // The 8.5 s shape that never drew on production: the day joined in from a CTE.
  if (MUT === 'ctejoin') swap('    from public.sales_by_day x\n   where', '    from public.sales_by_day x cross join d\n   where');
  if (MUT === 'lycalendar') { swap('d.today - 364', 'd.today - 365'); swap('(select public.silo_business_today()) - 364', '(select public.silo_business_today()) - 365'); }
  return sql;
}

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const UA = 'aaaaaaaa-0000-4000-8000-000000000001';
const UB = 'aaaaaaaa-0000-4000-8000-000000000002';
const TODAY = '2026-12-13';   // a Sunday; 364 days back is Sunday 2025-12-14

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
create function public.silo_business_timezone() returns text language sql stable as $$ select 'America/Los_Angeles'::text $$;
create table public.entities (id uuid primary key);
insert into public.entities (id) values ('${A}'), ('${B}');
create table public.sales_by_day (company_entity_id uuid, day_date date, location_tag text, total_net_sales numeric, synced_at timestamptz);
create table public.shopify_orders (company_entity_id uuid, shopify_processed_at timestamptz, cancelled_at timestamptz,
  created_at timestamptz not null default now());
grant select on all tables in schema public to authenticated;

insert into public.sales_by_day values
  ('${A}', '${TODAY}', 'web',   100000.40, '2026-12-14 05:56:00+00'),
  ('${A}', '${TODAY}', 'store',  30968.88, '2026-12-14 05:50:00+00'),
  ('${A}', '2026-12-12', 'web', 117378.75, now()),
  ('${A}', '2025-12-14', 'web', 113912.91, now()),   -- the same weekday last year
  ('${A}', '2025-12-13', 'web', 999999.00, now()),   -- the same DATE last year: a Saturday, never the comparison
  ('${B}', '${TODAY}', 'web',  5000000.00, now());
insert into public.shopify_orders (company_entity_id, shopify_processed_at, cancelled_at, created_at) values
  ('${A}', '2026-12-13 08:30:00+00', null, '2026-12-13 08:31:00+00'),   -- 00:30 Pacific on the 13th: today
  ('${A}', '2026-12-14 07:30:00+00', null, '2026-12-14 07:31:00+00'),   -- 23:30 Pacific on the 13th: today, though tomorrow in UTC
  ('${A}', '2026-12-13 07:30:00+00', null, '2026-12-13 07:31:00+00'),   -- 23:30 Pacific on the 12th: yesterday, though today in UTC
  ('${A}', '2026-12-13 20:00:00+00', null, '2026-12-13 20:01:00+00'),
  ('${A}', '2026-12-14 06:00:00+00', null, '2026-12-14 06:01:00+00'),   -- 22:00 Pacific on the 13th: today
  ('${A}', '2026-12-13 21:00:00+00', '2026-12-13 22:00:00+00', '2026-12-13 21:01:00+00'),   -- cancelled: not an order today
  ('${A}', '2026-11-02 18:00:00+00', null, '2026-12-13 20:30:00+00'),   -- a backfill imported today: November's order
  ('${A}', '2025-06-01 18:00:00+00', null, '2026-12-13 20:31:00+00'),   -- and last June's, in the same backfill
  ('${A}', '2026-12-13 19:00:00+00', null, '2026-12-15 03:00:00+00'),   -- today's order, imported late
  ('${B}', '2026-12-13 20:00:00+00', null, '2026-12-13 20:01:00+00');
`);

// Both files, in order, mutated together: the second re-ships the query.
const migrationSql = mutate((await readFile(MIGRATION, 'utf8')) + '\n' + (await readFile(MIGRATION_FAST, 'utf8')));
const pulse = async () => (await one(`select query from public.silo_today_pulses where area_key = 'sales' and company_entity_id is null`)).query;
const figures = async (company = A) => {
  await db.exec('reset role;');
  const r = await rows(fill(await pulse(), company));
  return Object.fromEntries(r.map((x) => [x.label, x]));
};

test('A  the migration applies, twice', async () => {
  await db.exec('reset role;');
  await db.exec(migrationSql);
  await db.exec(migrationSql);
  const n = await rows('select area_key from public.silo_today_pulses');
  assert.equal(n.map((r) => r.area_key).join(','), 'sales', 'a replay re-ships the same one pulse');
});

test('B  only a migration writes a pulse, and a workspace reads only its own', async () => {
  await db.exec('reset role;');
  assert.equal((await one(`select relrowsecurity as rls from pg_class where oid = 'public.silo_today_pulses'::regclass`)).rls, true);
  for (const priv of ['insert', 'update', 'delete']) {
    const r = await one(`select has_table_privilege('authenticated', 'public.silo_today_pulses', $1) as ok`, [priv]);
    assert.equal(r.ok, false, `authenticated must not ${priv}: a pulse runs on every reader's page`);
  }
  assert.equal((await one(`select has_table_privilege('anon', 'public.silo_today_pulses', 'select') as ok`)).ok, false);
  assert.equal((await rows(`select 1 from pg_policy where polrelid = 'public.silo_today_pulses'::regclass and polcmd <> 'r'`)).length, 0);
  await db.exec(`insert into public.silo_today_pulses (area_key, company_entity_id, query) values ('sales', '${B}', 'select 1 as n from t where c = {{company}}')`);
  await as(UA, A);
  assert.equal((await rows('select 1 from public.silo_today_pulses where company_entity_id is not null')).length, 0, "never another workspace's pulse");
  assert.equal((await rows('select 1 from public.silo_today_pulses')).length, 1, 'and the shipped one');
  await as(UB, B);
  assert.equal((await rows(`select 1 from public.silo_today_pulses where company_entity_id = '${B}'`)).length, 1);
  await db.exec('reset role;');
  await db.exec('delete from public.silo_today_pulses where company_entity_id is not null');
});

test('C  the shape CHECK refuses anything but one self-scoping SELECT', async () => {
  await db.exec('reset role;');
  const ok = 'select 1 as n from t where c = {{company}}';
  const put = (q) => db.query(`insert into public.silo_today_pulses (area_key, company_entity_id, query) values ('t' || substr(md5(random()::text), 1, 6), '${A}', $1)`, [q]);
  await assert.rejects(() => put(ok + '; drop table t'), /silo_today_pulses_query_shape/, 'a second statement');
  await assert.rejects(() => put("select 1 from t where c = 'x'::uuid"), /silo_today_pulses_query_shape/, 'a query that does not scope itself');
  await assert.rejects(() => put(ok + ' and (delete from t)'), /silo_today_pulses_query_shape/, 'a write word');
  await put(ok);
  await db.exec(`delete from public.silo_today_pulses where company_entity_id = '${A}'`);
});

test('D  sales: today over every location, in the company\'s own day, against the same weekday', async () => {
  const f = await figures();
  assert.deepEqual(Object.keys(f), ['Net sales today', 'Orders', 'Same day last year', 'Yesterday'], 'four figures, in order');
  assert.equal(Number(f['Net sales today'].value).toFixed(2), '130969.28', 'every location, and none of the other workspace');
  assert.equal(Number(f.Orders.value), 5, "orders by Shopify's own time in the company's day: not UTC's, not when SILO imported them, never a cancelled one");
  assert.equal(Number(f['Same day last year'].value).toFixed(2), '113912.91', 'the same weekday a year back, not the same date');
  assert.equal(f['Same day last year'].note, 'Sun Dec 14, 2025 · whole day', 'and says it is a whole day');
  assert.equal(Number(f.Yesterday.value).toFixed(2), '117378.75');
  assert.equal(f['Net sales today'].note, '15% past all of the same day last year', 'compared with the WHOLE of that day, said so');
  assert.equal(f['Net sales today'].banner_word, 'net sales');
  assert.equal(f.Orders.banner_word, 'orders');
  assert.equal(f['Same day last year'].banner_word, null, 'a fixed figure is never announced');
  assert.equal(new Date(f['Net sales today'].at).toISOString(), '2026-12-14T05:56:00.000Z', 'how fresh: the newest rebuild');
});

test('E  a day with no rows yet is a missing figure, never zero', async () => {
  await db.exec(`reset role; delete from public.sales_by_day where company_entity_id = '${A}' and day_date = '${TODAY}'`);
  const f = await figures();
  assert.equal(f['Net sales today'].value, null, 'not read yet is not $0');
  assert.equal(f['Net sales today'].note, 'Not read yet today');
  const fb = await figures('33333333-3333-3333-3333-333333333333');
  assert.equal(fb['Same day last year'].value, null, 'a workspace with no history has no last year, not $0');
  assert.equal(Number(fb.Orders.value), 0, 'zero orders is a real count');
});

test('F  the verify fragment runs, says ok, and reads no row of the table', async () => {
  await db.exec('reset role;');
  const text = await readFile(VERIFY, 'utf8');
  assert.doesNotMatch(text, /from\s+public\.silo_today_pulses\b/i, 'a plain table reference aborts the verify file before apply');
  for (const stmt of splitSqlStatements(text)) {
    if (!stmt.text.trim()) continue;
    for (const row of await rows(stmt.text)) assert.equal(row.silo_today_pulses, 'ok', row.silo_today_pulses);
  }
  const q = await pulse();
  assert.doesNotMatch(q, /current_date|now\(\)::date/i, "the company's day, never the session's");
  // 8.5 s as a reader on production, past the API's 8 s cancel: the planner
  // cannot use a value from a CTE joined into the scan as an index bound.
  assert.doesNotMatch(q, /from\s+public\.(sales_by_day|shopify_orders)\s+\w+\s+(cross\s+)?join\b/i,
    'a big table takes its day from a scalar subquery, never a joined CTE');
  assert.doesNotMatch(q, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i, 'no workspace named in a shipped pulse');
});

test('G  CI runs this suite and every mutation in it', async () => {
  const wf = await readFile(new URL('../../.github/workflows/sync-tests.yml', import.meta.url), 'utf8');
  assert.match(wf, /node --test scripts\/tests\/silo-today-pulses-database\.test\.mjs/);
  assert.match(wf, /silo-today-pulses-database\.test\.mjs','utf8'\);const b=s\.split\('const MUTS = \['\)/,
    'the mutation loop reads its names out of this file');
  assert.match(wf, /- 'supabase\/migrations\/20261214160000_silo_today_pulses\.sql'/, 'and runs when the migration changes');
  assert.match(wf, /- 'supabase\/migrations\/20261214200000_silo_today_pulses_fast\.sql'/, 'and when the re-shipped query changes');
});
