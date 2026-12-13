// 20261213090000_silo_today_canvas.sql on real PostgreSQL (PGlite), applied
// twice, the way apply_all_post_merge.sql replays every file.
//
// WHY THIS FILE EXISTS. Two tables here hold SQL that runs on somebody's page
// (silo_today_checks, silo_record_types), and the safety argument is the same
// as the old board's: only a migration can put a row there, and every row is
// one self-scoping SELECT. The third table (silo_today_marks) is the first
// thing on Today a browser WRITES, so its policies are tested by trying the
// writes they must refuse.
//
// What this proves:
//   A  the migration applies, twice
//   B  checks and record types: RLS on, no write policy, no write grant to
//      authenticated, no read for anon, read scoped to the active company
//   C  the shape CHECKs refuse a semicolon, a write word, a query without
//      {{company}}, a card without {{keys}}, and accept created_at/updated_at
//   D  every shipped check and card satisfies its rule, ships to every
//      workspace, and answers with the header columns the page reads
//   E  marks: a person writes only their OWN mark in their OWN workspace,
//      cannot write one already cleared, clears only their own, can change
//      nothing but cleared_at, and never sees another workspace's marks
//   F  the verify fragment runs and reads no row of these tables
//
// Run: node --test scripts/tests/silo-today-canvas-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';

const MIGRATION = new URL('../../supabase/migrations/20261213090000_silo_today_canvas.sql', import.meta.url);
const VERIFY = new URL('../../supabase/verify_v2_schema.d/silo_today_canvas.sql', import.meta.url);

const MUT = process.env.SILO_TODAY_MUTATION || '';
const MUTS = ['noshape', 'nokeys', 'writepolicy', 'writegrant', 'checkanycompany',
  'spoofmark', 'markanycompany', 'clearany', 'updateall', 'insertcleared', 'noboundary'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

function mutate(sql) {
  const swap = (from, to) => {
    if (!sql.includes(from)) throw new Error(`mutation ${MUT} could not find its target`);
    sql = sql.split(from).join(to);
  };
  if (MUT === 'noshape') swap("    and position('{{company}}' in query) > 0\n", '');
  if (MUT === 'nokeys') swap("    and position('{{keys}}' in card_query) > 0\n", '');
  if (MUT === 'writepolicy') {
    swap('revoke all on table public.silo_today_checks from anon;',
      'create policy silo_today_checks_write on public.silo_today_checks for insert to authenticated with check (true);\nrevoke all on table public.silo_today_checks from anon;');
  }
  if (MUT === 'writegrant') {
    swap('revoke insert, update, delete on table public.silo_today_checks from authenticated;',
      'grant insert on table public.silo_today_checks to authenticated;');
  }
  if (MUT === 'checkanycompany') {
    swap("  using (active and (company_entity_id is null or company_entity_id = public.active_company_id()));\nrevoke all on table public.silo_today_checks",
      '  using (active);\nrevoke all on table public.silo_today_checks');
  }
  if (MUT === 'spoofmark') swap("  with check (company_entity_id = public.active_company_id()\n              and created_by = auth.uid()\n",
    "  with check (company_entity_id = public.active_company_id()\n");
  if (MUT === 'markanycompany') swap("  with check (company_entity_id = public.active_company_id()\n              and created_by = auth.uid()\n",
    "  with check (true\n              and created_by = auth.uid()\n");
  if (MUT === 'clearany') {
    swap('  using (company_entity_id = public.active_company_id() and created_by = auth.uid() and cleared_at is null)\n  with check (company_entity_id = public.active_company_id() and created_by = auth.uid() and cleared_at is not null);',
      '  using (company_entity_id = public.active_company_id() and cleared_at is null)\n  with check (company_entity_id = public.active_company_id() and cleared_at is not null);');
  }
  if (MUT === 'updateall') swap('grant update (cleared_at) on table public.silo_today_marks to authenticated;',
    'grant update on table public.silo_today_marks to authenticated;');
  if (MUT === 'insertcleared') swap('              and created_by = auth.uid()\n              and cleared_at is null);',
    '              and created_by = auth.uid());');
  if (MUT === 'noboundary') {
    // Both tables carry the blacklist; drop the boundaries on the checks'.
    swap("    and query !~* '\\y(insert|update|delete|drop|alter|grant|revoke|create|truncate|copy|call|merge|vacuum|analyze|refresh|execute|prepare|listen|notify|lock|dblink|pg_sleep|pg_read_file|pg_write|lo_import|lo_export)\\y'",
      "    and query !~* '(insert|update|delete|drop|alter|grant|revoke|create|truncate|copy|call|merge|vacuum|analyze|refresh|execute|prepare|listen|notify|lock|dblink|pg_sleep|pg_read_file|pg_write|lo_import|lo_export)'");
  }
  return sql;
}

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const UA = 'aaaaaaaa-0000-4000-8000-000000000001';
const UB = 'aaaaaaaa-0000-4000-8000-000000000002';

const as = async (uid, company) => {
  await db.exec('reset role;');
  await db.query('select set_config($1,$2,false), set_config($3,$4,false)',
    ['test.uid', uid || '', 'test.company', company || '']);
  await db.exec(uid === 'anon' ? 'set role anon;' : 'set role authenticated;');
};
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await rows(sql, params))[0];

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
create table public.entities (id uuid primary key);
insert into public.entities (id) values ('${A}'), ('${B}');
create table public.silo_action_requests (id uuid primary key default gen_random_uuid());
`);

const migrationSql = mutate(await readFile(MIGRATION, 'utf8'));

test('A  the migration applies, twice', async () => {
  await db.exec('reset role;');
  await db.exec(migrationSql);
  await db.exec(migrationSql);
  const n = await one('select count(*)::int as n from public.silo_today_checks');
  assert.equal(n.n, 6, 'a replay re-ships the same six checks, not twelve');
  const t = await one('select count(*)::int as n from public.silo_record_types');
  assert.equal(t.n, 4, 'and the same four record types');
});

test('B  only a migration writes a check or a record type', async () => {
  await db.exec('reset role;');
  for (const table of ['silo_today_checks', 'silo_record_types']) {
    const t = await one(`select relrowsecurity as rls from pg_class where oid = $1::regclass`, [`public.${table}`]);
    assert.equal(t.rls, true, `${table}: RLS must be on`);
    for (const priv of ['insert', 'update', 'delete']) {
      const r = await one(`select has_table_privilege('authenticated', $1, $2) as ok`, [`public.${table}`, priv]);
      assert.equal(r.ok, false, `${table}: authenticated must not ${priv}`);
    }
    assert.equal((await one(`select has_table_privilege('anon', $1, 'select') as ok`, [`public.${table}`])).ok,
      false, `${table}: anon must not read`);
    const write = await rows(`select polcmd from pg_policy where polrelid = $1::regclass and polcmd <> 'r'`, [`public.${table}`]);
    assert.equal(write.length, 0, `${table}: a write policy would let a browser choose the SQL a page runs`);
  }
  // A workspace's own check is seen in that workspace and nowhere else.
  await db.exec(`insert into public.silo_today_checks (check_key, company_entity_id, title, query)
    values ('own.only_b', '${B}', 'B only', 'select 1 as headline from t where c = {{company}}')
    on conflict (check_key) do nothing`);
  await as(UA, A);
  assert.equal((await rows(`select 1 from public.silo_today_checks where check_key = 'own.only_b'`)).length, 0,
    "one workspace never reads another's check");
  assert.equal((await rows('select 1 from public.silo_today_checks')).length, 6, 'and reads every shipped one');
  await as(UB, B);
  assert.equal((await rows(`select 1 from public.silo_today_checks where check_key = 'own.only_b'`)).length, 1);
  await db.exec('reset role;');
  await db.exec(`delete from public.silo_today_checks where check_key = 'own.only_b'`);
});

test('C  the shape CHECKs refuse anything but one self-scoping SELECT', async () => {
  await db.exec('reset role;');
  const put = (query) => db.query(
    `insert into public.silo_today_checks (check_key, title, query) values ('test.' || substr(md5(random()::text), 1, 8), 'Test', $1)`, [query]);
  const refused = (query, why) => assert.rejects(() => put(query), /silo_today_checks_query_shape/, why);
  await refused("select 'a' as headline from t where c = {{company}}; drop table t", 'a second statement');
  await refused("select 'a' as headline from t where c = {{company}} and (delete from t)", 'a write word');
  await refused("select 'a' as headline from public.t where c = 'x'::uuid", 'a query that does not scope itself');
  await refused("explain select 'a' as headline from t where c = {{company}}", 'not a select');
  await put("select 'ok' as headline from public.t where c = {{company}} order by created_at, updated_at");

  const card = (q) => db.query(
    `insert into public.silo_record_types (record_type, company_entity_id, label, card_query) values ('t' || substr(md5(random()::text), 1, 6), '${A}', 'Test', $1)`, [q]);
  await assert.rejects(() => card("select k.key from t k where c = {{company}} and k.key = 'x'"),
    /silo_record_types_query_shape/, 'a card that does not take the keys it is asked about');
  await assert.rejects(() => card('select k.key from t k where k.key = any({{keys}})'),
    /silo_record_types_query_shape/, 'a card that does not scope itself');
  await card('select k.key from t k where c = {{company}} and k.key = any({{keys}})');
  await db.exec(`delete from public.silo_today_checks where check_key like 'test.%'`);
  await db.exec(`delete from public.silo_record_types where company_entity_id = '${A}'`);
});

test('D  every shipped check and card answers with the columns the page reads', async () => {
  await db.exec('reset role;');
  const checks = await rows('select * from public.silo_today_checks order by slot');
  assert.deepEqual(checks.map((c) => c.check_key).join(','),
    'stock.runway,launch.match,marketing.discount_depth,sales.online_pace,money.bills_due,sales.stores');
  // The page reads these by name (v2/today-canvas.js HEADER and story()); a
  // check that leaves one out is counted as broken on every load.
  for (const c of checks) {
    assert.equal(c.company_entity_id, null, `${c.check_key} must ship to every workspace`);
    assert.equal(c.origin, 'shipped');
    for (const col of ['headline', 'stake_usd', 'stake_label', 'forecast', 'as_of', 'records', 'watch', 'open_href']) {
      assert.match(c.query, new RegExp(`\\bas ${col}\\b`), `${c.check_key} answers with ${col}`);
    }
    // No company is named in code: no uuid literal, no channel id.
    assert.doesNotMatch(c.query, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i, `${c.check_key} names no workspace`);
    // The company's day, never the session's (silo-business-date-rule).
    assert.doesNotMatch(c.query, /current_date|now\(\)::date/i, `${c.check_key} uses the company's day`);
  }
  const types = await rows('select * from public.silo_record_types order by record_type');
  assert.equal(types.map((t) => t.record_type).join(','), 'launch,po,product,vendor');
  for (const t of types) {
    assert.equal(t.company_entity_id, null);
    for (const col of ['key', 'name', 'image_url', 'facts', 'as_of', 'open_href']) {
      assert.match(t.card_query, new RegExp(`\\b${col}\\b`), `${t.record_type} card answers with ${col}`);
    }
  }
  const page = await readFile(new URL('../../v2/today-canvas.js', import.meta.url), 'utf8');
  assert.match(page, /var HEADER = \['headline', 'watch'\];/, 'the page requires the two columns every check returns');
});

test('E  a mark is a person\'s own, in their own workspace, and only clearable', async () => {
  await as(UA, A);
  await db.query(`insert into public.silo_today_marks (company_entity_id, check_key, kind, watch_value, note)
    values ($1, 'stock.runway', 'decision', '43', 'leave it')`, [A]);
  const mine = await one(`select id, created_by from public.silo_today_marks where check_key = 'stock.runway'`);
  assert.equal(mine.created_by, UA, 'stamped with who wrote it');

  await assert.rejects(() => db.query(`insert into public.silo_today_marks (company_entity_id, check_key, kind, watch_value, created_by)
    values ($1, 'stock.runway', 'decision', '43', $2)`, [A, UB]), /row-level security/, 'never in somebody else\'s name');
  await assert.rejects(() => db.query(`insert into public.silo_today_marks (company_entity_id, check_key, kind, watch_value)
    values ($1, 'stock.runway', 'decision', '43')`, [B]), /row-level security/, 'never in another workspace');
  await assert.rejects(() => db.query(`insert into public.silo_today_marks (company_entity_id, check_key, kind, watch_value, cleared_at)
    values ($1, 'stock.runway', 'decision', '43', now())`, [A]), /row-level security/, 'never born cleared');
  await assert.rejects(() => db.query(`update public.silo_today_marks set watch_value = '0' where id = $1`, [mine.id]),
    /permission denied/, 'what a decision was made against cannot be rewritten');

  // A teammate in the same workspace sees it, and cannot clear it.
  await db.exec('reset role;');
  await db.query(`select set_config('test.uid', $1, false)`, [UB]);
  await db.exec('set role authenticated;');
  await db.query(`select set_config('test.company', $1, false)`, [A]);
  assert.equal((await rows('select 1 from public.silo_today_marks')).length, 1, 'the team shares what was decided');
  const r = await db.query('update public.silo_today_marks set cleared_at = now() where id = $1', [mine.id]);
  assert.equal(r.affectedRows, 0, 'only the person who left it can bring it back');

  // Another workspace sees none of it.
  await as(UB, B);
  assert.equal((await rows('select 1 from public.silo_today_marks')).length, 0, "another workspace's marks are invisible");

  await as(UA, A);
  const c = await db.query('update public.silo_today_marks set cleared_at = now() where id = $1', [mine.id]);
  assert.equal(c.affectedRows, 1, 'its writer clears it');

  await as('anon', '');
  await assert.rejects(() => db.query('select 1 from public.silo_today_marks'), /permission denied/, 'anon reads nothing');
});

test('F  the verify fragment runs and reads no row of these tables', async () => {
  await db.exec('reset role;');
  const text = await readFile(VERIFY, 'utf8');
  assert.doesNotMatch(text, /from\s+public\.silo_(today_checks|record_types|today_marks)\b/i,
    'a plain reference to a table this migration creates aborts the whole verify file before it applies');
  for (const stmt of splitSqlStatements(text)) {
    if (!stmt.text.trim()) continue;
    const out = await rows(stmt.text);
    for (const row of out) assert.equal(row.silo_today_canvas, 'ok', row.silo_today_canvas);
  }
});
