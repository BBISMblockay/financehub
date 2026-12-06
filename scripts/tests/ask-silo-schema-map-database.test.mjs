// 20261206043000_silo_chat_relation_use.sql on real PostgreSQL (PGlite),
// applied TWICE the way apply_all_post_merge.sql re-runs a file.
//
// WHY THIS FILE EXISTS. Review cycle 2 of #1561 found that an edit to that
// migration had deleted the `create table public.silo_chat_relation_use`
// block while leaving the backfill that inserts into it. Every source-level
// test still passed, every node suite was green, and the "Migration versions"
// check only reads file NAMES -- so the first thing that would have noticed
// was the merge itself, where the apply fails on an undefined table and rolls
// back. Nothing in CI applied a migration. Now something does: the test below
// cannot pass unless the file runs, end to end, on a database that has only
// what the file is entitled to assume.
//
// What this proves:
//   A  the file APPLIES, twice, and leaves both tables with row-level
//      security, a company-scoped read policy and the ranking index
//   B  the backfill counts what Ask SILO already logged, and skips a hidden
//      relation
//   C  a member records their own request, and records it ONCE -- a replay of
//      a real request_id counts nothing
//   D  a relation the request never queried is not recorded, whatever the
//      caller passes
//   E  somebody else's request, and another company's request, record nothing
//   F  neither table can be written directly by a member
//   G  another company's member reads none of it
//   H  the verify_v2_schema check answers ok here, and PARSES on a database
//      that has none of these objects
//
// Mutations (CI runs each and requires the suite to FAIL):
//   SCHEMA_MAP_MUTATION=anyrequest  the caller check goes, so a member can record against anyone's request
//   SCHEMA_MAP_MUTATION=anyname     the queried-name check goes, so any visible name can be recorded
//   SCHEMA_MAP_MUTATION=replayable  the one-count-per-request claim is ignored
//   SCHEMA_MAP_MUTATION=hiddenok    a hidden (credential) relation can be recorded, and would reach a prompt
//   SCHEMA_MAP_MUTATION=browserwrites  an insert policy is added, which is the boundary this map rests on
//   SCHEMA_MAP_MUTATION=nogrant     the select grant goes, so every read is permission denied and the saving silently never happens
//
// Run: node --test scripts/tests/ask-silo-schema-map-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.SCHEMA_MAP_MUTATION || '';
const MUTS = ['anyrequest', 'anyname', 'replayable', 'hiddenok', 'browserwrites', 'nogrant'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const UA = 'aaaaaaaa-0000-4000-8000-000000000001';   // member of A
const UB = 'aaaaaaaa-0000-4000-8000-000000000002';   // member of B
const UC = 'aaaaaaaa-0000-4000-8000-000000000003';   // a SECOND member of A
const R_SALES = 'dddddddd-0000-4000-8000-000000000001';   // UA asked, queried sales_by_day
const R_OTHER = 'dddddddd-0000-4000-8000-000000000002';   // UC asked, queried launch_calendar
const R_THEIRS = 'dddddddd-0000-4000-8000-000000000003';  // UB's, in company B
const R_FRESH = 'dddddddd-0000-4000-8000-000000000004';   // UA's, queried two relations

const asSuper = () => db.exec('reset role;');
const as = async (uid, company) => {
  await db.exec('reset role;');
  await db.query('select set_config($1, $2, false), set_config($3, $4, false)',
    ['test.uid', uid || '', 'test.company', company || '']);
  await db.exec('set role authenticated;');
};
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await rows(sql, params))[0];
const fails = async (sql, params = []) => {
  try { await db.query(sql, params); return null; } catch (error) { return String(error.message || error); }
};
const usesOf = async (company, relname) => {
  await asSuper();
  const row = await one('select uses from public.silo_chat_relation_use where company_entity_id = $1 and relname = $2',
    [company, relname]);
  return row ? Number(row.uses) : null;
};
const note = (requestId, names) => one(
  'select public.silo_chat_note_relation_use($1, $2) as recorded', [requestId, names]);

// ---------------------------------------------------------------------------
// Only what the migration is entitled to assume exists.
await db.exec(`
create role anon;
create role authenticated;
create role service_role bypassrls;
alter default privileges in schema public grant execute on functions to anon, authenticated;
create schema auth;
create table auth.users (id uuid primary key);
insert into auth.users (id) values ('${UA}'), ('${UB}'), ('${UC}');
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as
  $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as $$ begin return; end $$;

create table public.entities (id uuid primary key, meta jsonb);
insert into public.entities (id, meta) values ('${A}', '{}'::jsonb), ('${B}', '{}'::jsonb);

-- Ask SILO's map of the database. is_hidden is the credential/internal flag:
-- a hidden relation must never be recorded, because the record is rendered
-- into a prompt.
create table public.silo_chat_schema_catalog (
  relname text primary key,
  relkind text,
  columns jsonb,
  description text,
  keywords text[],
  is_hidden boolean not null default false
);
insert into public.silo_chat_schema_catalog (relname, relkind, is_hidden) values
  ('sales_by_day', 'table', false),
  ('launch_calendar', 'table', false),
  ('products_master', 'table', false),
  ('inventory_on_hand', 'table', false),
  ('silo_mcp_connections', 'table', true);

-- The log the recorder reads as its evidence. queries_run holds the SQL each
-- request ACTUALLY ran; diagnostics is what the backfill reads.
create table public.silo_chat_audit_log (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid,
  created_by uuid,
  request_id uuid,
  question text not null,
  queries_run text[] not null default '{}',
  status text not null default 'ok',
  diagnostics jsonb,
  created_at timestamptz not null default now()
);
insert into public.silo_chat_audit_log
  (company_entity_id, created_by, request_id, question, queries_run, diagnostics) values
  ('${A}', '${UA}', '${R_SALES}', 'what did we sell?',
   array['select day_date, net_sales from sales_by_day limit 10'],
   '{"queries":[{"scope":{"relations":["sales_by_day"]}}]}'::jsonb),
  ('${A}', '${UC}', '${R_OTHER}', 'what is launching?',
   array['select title from launch_calendar'],
   '{"queries":[{"scope":{"relations":["launch_calendar"]}}]}'::jsonb),
  ('${B}', '${UB}', '${R_THEIRS}', 'our sales?',
   array['select net_sales from sales_by_day'],
   '{"queries":[{"scope":{"relations":["sales_by_day"]}}]}'::jsonb),
  ('${A}', '${UA}', '${R_FRESH}', 'products and stock?',
   array['select p.sku from products_master p join inventory_on_hand i on i.sku = p.sku',
         'select * from silo_mcp_connections'],
   '{"queries":[{"scope":{"relations":["products_master","inventory_on_hand"]}}]}'::jsonb);
`);

let sql = await readFile(new URL('../../supabase/migrations/20261206043000_silo_chat_relation_use.sql', import.meta.url), 'utf8');
if (MUT === 'anyrequest') {
  // The request no longer has to be the caller's own, so a member can point
  // the recorder at anybody's question.
  sql = sql.replace('and l.created_by = auth.uid()', 'and l.created_by is not null');
}
if (MUT === 'anyname') {
  // The name no longer has to appear in the SQL that request ran: any visible
  // relation can be recorded, which is the count-inflation defect cycle 1
  // found.
  sql = sql.replace('where position(c.relname in v_queries) > 0', '');
}
if (MUT === 'replayable') {
  // The claim is ignored, so one real request_id can be replayed to inflate a
  // count as far as the caller likes.
  sql = sql.replace('v_claimed := found;', 'v_claimed := true;');
}
if (MUT === 'hiddenok') {
  // A hidden relation can be recorded, and the index renders what is recorded,
  // so a credential table's columns would reach a prompt.
  // Only the RPC's own check, not the backfill's: the question is whether a
  // member can record a hidden relation their question really read.
  const before = sql;
  sql = sql.replace("     and c.is_hidden = false\n    where position(c.relname in v_queries) > 0",
    '    where position(c.relname in v_queries) > 0');
  if (sql === before) throw new Error('the hiddenok mutation matched nothing: it would prove nothing');
}
if (MUT === 'nogrant') {
  // The grant removed: RLS still says yes and PostgREST still says permission
  // denied, which reads as "this workspace has no record" and costs the whole
  // saving without any error anywhere.
  sql = sql.replace(/grant select on table public\.silo_chat_relation_use to authenticated;/, '');
}
if (MUT === 'browserwrites') {
  sql += `
create policy silo_chat_relation_use_write on public.silo_chat_relation_use
  for all to authenticated using (true) with check (true);`;
}
await db.exec(sql);
await db.exec(sql);

// ---------------------------------------------------------------------------
await test('A: the file applies and leaves both tables governed', async () => {
  await asSuper();
  for (const t of ['silo_chat_relation_use', 'silo_chat_relation_use_requests']) {
    const rel = await one('select relrowsecurity from pg_class where oid = to_regclass($1)', [`public.${t}`]);
    assert.ok(rel, `${t} was not created -- the file did not apply`);
    assert.equal(rel.relrowsecurity, true, `${t} has no row-level security`);
    const policies = await rows(`select polcmd, pg_get_expr(polqual, polrelid) as qual
      from pg_policy where polrelid = to_regclass($1)`, [`public.${t}`]);
    assert.ok(policies.length >= 1, `${t} has no policy, so nobody can read it`);
    const reads = policies.filter((p) => p.polcmd === 'r');
    assert.equal(reads.length, 1, `${t} should have exactly one read policy`);
    assert.match(reads[0].qual, /active_company_id/, `${t} is readable without a company filter`);
    if (!MUT) {
      assert.equal(policies.length, 1, `${t} has a write policy: the map is only as safe as that absence`);
    }
  }
  // A POLICY IS NOT A PRIVILEGE: silo-chat reads this with the caller's token
  // through PostgREST, so a missing grant makes every read permission denied
  // -- and the handler then sends the complete index forever while looking
  // exactly like success.
  for (const t2 of ['silo_chat_relation_use', 'silo_chat_relation_use_requests']) {
    assert.equal(await one(`select has_table_privilege('authenticated', $1, 'select') as ok`, [`public.${t2}`])
      .then((r) => r.ok), true, `authenticated cannot select ${t2}: the record would always read as empty`);
    for (const priv of ['insert', 'update', 'delete']) {
      if (MUT === 'browserwrites') continue;
      assert.equal(await one(`select has_table_privilege('authenticated', $1, $2) as ok`, [`public.${t2}`, priv])
        .then((r) => r.ok), false, `authenticated holds ${priv} on ${t2}`);
      assert.equal(await one(`select has_table_privilege('anon', $1, $2) as ok`, [`public.${t2}`, priv])
        .then((r) => r.ok), false, `anon holds ${priv} on ${t2}`);
    }
  }

  const idx = await rows(`select indexdef from pg_indexes
    where schemaname = 'public' and tablename = 'silo_chat_relation_use'`);
  assert.ok(idx.some((i) => /uses DESC/.test(i.indexdef)),
    'the ranking index is missing, so the prompt build reads the table unordered');
});

await test('B: the backfill counts what Ask SILO already logged, and skips the hidden relation', async () => {
  assert.equal(await usesOf(A, 'sales_by_day'), 1, 'company A should carry its logged sales read');
  assert.equal(await usesOf(A, 'launch_calendar'), 1, 'a second member of A counts for A');
  assert.equal(await usesOf(A, 'products_master'), 1, 'the joined relations were logged');
  assert.equal(await usesOf(A, 'inventory_on_hand'), 1, 'both sides of the join were logged');
  assert.equal(await usesOf(B, 'sales_by_day'), 1, "company B's own read is B's");
  assert.equal(await usesOf(A, 'silo_mcp_connections'), null,
    'a hidden relation must never be recorded: the index renders what is recorded');
  // Applied twice, as apply_all_post_merge.sql re-runs the file: the backfill
  // must not double-count.
  await asSuper();
  const total = await one('select sum(uses)::int as n from public.silo_chat_relation_use');
  assert.equal(total.n, 5, `re-running the file double-counted: ${total.n}`);
});

await test('C: a member records their own request, once', async () => {
  await as(UA, A);
  const first = await note(R_FRESH, ['products_master', 'inventory_on_hand']);
  assert.equal(Number(first.recorded), 2, 'the two relations the request queried were not recorded');
  assert.equal(await usesOf(A, 'products_master'), 2, 'the count did not move');

  // The same real request again: nothing. This is what stops a member
  // inflating the map by replaying one question's id.
  await as(UA, A);
  const again = await note(R_FRESH, ['products_master', 'inventory_on_hand']);
  assert.equal(Number(again.recorded), 0, 'a request was counted twice');
  assert.equal(await usesOf(A, 'products_master'), 2, 'a replay moved the count');
});

await test('D: a relation the request never queried is not recorded', async () => {
  await as(UA, A);
  // R_SALES ran only `select ... from sales_by_day`. launch_calendar is a real,
  // visible relation -- the question is whether the caller's claim is checked.
  const out = await note(R_SALES, ['launch_calendar', 'sales_by_day']);
  assert.equal(Number(out.recorded), 1, 'only the relation that was queried should count');
  assert.equal(await usesOf(A, 'sales_by_day'), 2, 'the queried relation was not counted');
  assert.equal(await usesOf(A, 'launch_calendar'), 1,
    'a relation the request never queried was recorded: a member can displace the map');
});

await test("D2: a hidden relation is not recorded even when the request really read it", async () => {
  // R_FRESH's second statement names silo_mcp_connections, so the evidence is
  // there and only the catalog's is_hidden flag stands in the way.
  await asSuper();
  await db.query('delete from public.silo_chat_relation_use_requests where request_id = $1', [R_FRESH]);
  await as(UA, A);
  await note(R_FRESH, ['silo_mcp_connections']);
  assert.equal(await usesOf(A, 'silo_mcp_connections'), null,
    'a credential table was recorded, and the index renders what is recorded');
});

await test("E: somebody else's request, and another company's, record nothing", async () => {
  await as(UA, A);
  const other = await note(R_OTHER, ['launch_calendar']);
  assert.equal(Number(other.recorded), 0, "a member recorded against a colleague's request");

  await as(UB, B);
  const across = await note(R_SALES, ['sales_by_day']);
  assert.equal(Number(across.recorded), 0, "another company's member recorded against A's request");
  assert.equal(await usesOf(B, 'sales_by_day'), 1, "B's own map moved on A's evidence");

  // And with no company active at all.
  await as(UA, '');
  const nowhere = await note(R_SALES, ['sales_by_day']);
  assert.equal(Number(nowhere.recorded), 0, 'a session with no active company recorded a use');
});

await test('F: neither table can be written directly by a member', async () => {
  await as(UA, A);
  for (const stmt of [
    `insert into public.silo_chat_relation_use (company_entity_id, relname, uses) values ('${A}', 'launch_calendar', 999)`,
    `update public.silo_chat_relation_use set uses = 999 where relname = 'sales_by_day'`,
    `delete from public.silo_chat_relation_use where relname = 'sales_by_day'`,
    `insert into public.silo_chat_relation_use_requests (company_entity_id, request_id) values ('${A}', '${R_SALES}')`,
    `delete from public.silo_chat_relation_use_requests where request_id = '${R_FRESH}'`,
  ]) {
    assert.ok(await fails(stmt), `a member was allowed to run: ${stmt}`);
  }
  assert.equal(await usesOf(A, 'launch_calendar'), 1, 'a direct write landed');
});

await test('G: another company reads none of it', async () => {
  await as(UB, B);
  const seen = await rows('select relname from public.silo_chat_relation_use');
  assert.deepEqual(seen.map((r) => r.relname), ['sales_by_day'], "B saw A's map");
  const claims = await rows('select request_id from public.silo_chat_relation_use_requests');
  assert.ok(!claims.some((c) => c.request_id === R_FRESH), "B saw A's claimed requests");
});

await test('H: the verify_v2_schema check answers ok, and parses where absent', async () => {
  const verify = await readFile(new URL('../../supabase/verify_v2_schema.sql', import.meta.url), 'utf8');
  const marker = "-- ── Ask SILO's per-workspace schema map (20261206043000)";
  assert.ok(verify.includes(marker), 'the check is in verify_v2_schema.sql');
  const from = verify.slice(verify.indexOf(marker));
  const end = '\n  end as silo_chat_relation_use;';
  const sqlBlock = from.slice(0, from.indexOf(end) + end.length);
  // A `'public.x'::regclass` literal resolves when the statement is PARSED, so
  // a branch that never runs still aborts the whole file on a database without
  // these objects. That is a real defect this project has shipped before.
  // Checked against the CODE: the block's own comments name the trap.
  const code = sqlBlock.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.ok(!/::regclass|::regprocedure/.test(code),
    'no plan-time regclass literal: it would abort the whole verify file before the migration applies');

  await asSuper();
  const here = await one(sqlBlock);
  if (!MUT) {
    assert.equal(here.silo_chat_relation_use, 'ok',
      `the applied schema should pass its own check, got: ${here.silo_chat_relation_use}`);
  }

  const bare = new PGlite();
  await bare.exec(`create schema if not exists public;
    create or replace function public.active_company_id() returns uuid language sql stable as $$ select null::uuid $$;`);
  const away = await bare.query(sqlBlock);
  assert.match(String(away.rows[0].silo_chat_relation_use), /^MISSING/,
    'a database without these objects should report MISSING, not error');
});
