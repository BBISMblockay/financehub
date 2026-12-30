// 20261222030000_silo_builds.sql on real PostgreSQL (PGlite).
//
// What it is for: a SILO build is the person's own (or shared read-only with
// their workspace), every change keeps the version before it, and the
// scheduled runner reads ONLY the build's own saved queries, ONLY as its
// owner, ONLY while the owner is still a live member, and never overwrites an
// edit the owner saved while it ran.
//
// Mutations (SILO_BUILDS_MUTATION=<name>, CI requires a FAIL each):
//   forgedclaim   a build claim names a workspace without checking whose build it is
//   anysql        the runner may run any statement, not only the build's own
//   readasrunner  the read never drops to the owner: it runs as the runner
//   nolive        a removed member's build still reads as them
//   sharedrows    a shared build's row (its owner-read rows) is readable by the workspace
//   sharedbrief   a shared build shows what its owner's brief says
//   sharedanyco   the shared list reaches past the active workspace
//   overwrite     a run stores its rows over an edit saved meanwhile
//   doubleclaim   a claimed build stays due, so two runs take one slot
//   noversion     a change keeps no earlier version
//   typing*       20261229020000: which saves are one sitting of typing
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';

const MIGRATION = new URL('../../supabase/migrations/20261222030000_silo_builds.sql', import.meta.url);
const NO_BRIEF = new URL('../../supabase/migrations/20261230050000_shared_build_without_brief.sql', import.meta.url);
const VERIFY = new URL('../../supabase/verify_v2_schema.d/silo_builds.sql', import.meta.url);

const MUT = process.env.SILO_BUILDS_MUTATION || '';
const MUTS = ['sharedrows', 'sharedbrief', 'sharedanyco', 'forgedclaim', 'anysql', 'readasrunner', 'nolive', 'overwrite', 'doubleclaim', 'noversion', 'typingalways', 'typingrows', 'typingdesign', 'typingbase', 'typingforever', 'typingpurge'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);
function mutate(sql) {
  const swap = (from, to) => {
    if (!sql.includes(from)) throw new Error(`mutation ${MUT} could not find its target`);
    sql = sql.split(from).join(to);
  };
  if (MUT === 'forgedclaim') swap("               and b.created_by = (select auth.uid())\n", '');
  if (MUT === 'anysql') swap("  if p_sql is null or not exists (", "  if p_sql is null or false and not exists (");
  if (MUT === 'readasrunner') swap("  perform set_config('role', 'authenticated', true);\n  return public.chat_run_readonly_query(p_sql, 0);", "  return public.chat_run_readonly_query(p_sql, 0);");
  if (MUT === 'nolive') {
    swap("  if not public.silo_build_owner_live(p_build) then\n    raise exception", "  if false then\n    raise exception");
    swap("               and public.silo_build_owner_live(b.id))\n", ")\n");
  }
  if (MUT === 'sharedrows') swap("         and created_by = (select auth.uid()));\ndrop policy if exists silo_builds_insert_own", "         and (created_by = (select auth.uid()) or shared));\ndrop policy if exists silo_builds_insert_own");
  if (MUT === 'sharedbrief') swap(" - 'lines' - 'of'", '');
  if (MUT === 'sharedanyco') swap("     and b.company_entity_id = public.active_company_id()\n", "\n");
  if (MUT === 'overwrite') swap("     where id = p_build and version = p_version;", "     where id = p_build;");
  if (MUT === 'doubleclaim') swap("       set next_run_at = public.silo_routine_next_run_at(public.silo_build_cadence(b.schedule),\n             public.silo_company_timezone(b.company_entity_id), now()),\n           last_run_at = now()", "       set last_run_at = now()");
  if (MUT === 'noversion') swap("    insert into public.silo_build_versions (build_id, company_entity_id, version, title, spec, rows, created_by)", "    insert into public.silo_build_versions (build_id, company_entity_id, version, title, spec, rows, created_by) select * from (");
  if (MUT === 'noversion') swap("    values (old.id, old.company_entity_id, old.version, old.title, old.spec, old.rows, auth.uid())\n    on conflict", "    values (old.id, old.company_entity_id, old.version, old.title, old.spec, old.rows, auth.uid())) v where false\n    on conflict");
  return sql;
}

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const U1 = 'aaaaaaaa-0000-4000-8000-000000000001'; // owner, member of A and B
const U2 = 'aaaaaaaa-0000-4000-8000-000000000002'; // member of A
const U3 = 'aaaaaaaa-0000-4000-8000-000000000003'; // member of B only
const T1 = 'eeeeeeee-0000-4000-8000-000000000001';

const as = async (uid) => {
  await db.exec('reset role;');
  await db.query("select set_config('request.jwt.claims', $1, false)", [uid ? JSON.stringify({ sub: uid, role: 'authenticated' }) : '']);
  await db.exec(uid ? 'set role authenticated;' : 'set role anon;');
};
const asRunner = async () => {
  await db.exec('reset role;');
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ role: 'service_role' })]);
  await db.exec('set role service_role;');
};
const asOwner = async () => { await db.exec('reset role;'); await db.query("select set_config('request.jwt.claims', '', false)"); };
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const all = async (sql, params = []) => (await db.query(sql, params)).rows;
const refused = async (sql, params = []) => { try { await db.query(sql, params); return false; } catch (e) { return e.message; } };
// A runner call runs in its own transaction, as on the server, so the role
// and claim it sets inside are gone afterwards.
const runner = async (sql, params = []) => {
  await asRunner();
  await db.exec('begin;');
  try { const r = (await db.query(sql, params)).rows; await db.exec('commit;'); return r; }
  catch (e) { await db.exec('rollback;'); throw e; }
};

await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth;
create table auth.users (id uuid primary key);
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
insert into auth.users values ('${U1}'), ('${U2}'), ('${U3}');
create function public.silo_api_claims() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(public.silo_api_claims() ->> 'sub', '')::uuid $$;
create function public.silo_api_is_integration() returns boolean language sql stable as $$ select coalesce(public.silo_api_claims() ->> 'client_id', '') <> '' $$;
create function public.silo_api_grant() returns table (company_entity_id uuid) language sql stable as $$ select null::uuid where false $$;
create table public.silo_delegate_grants (id uuid, company_entity_id uuid, user_id uuid);
create function public.silo_delegate_grant_live(p uuid) returns boolean language sql stable as $$ select false $$;
create function public.silo_company_timezone(p uuid) returns text language sql stable as $$ select 'UTC' $$;
create function public.silo_routine_next_run_at(c text, tz text, f timestamptz) returns timestamptz language sql stable as $$ select date_trunc('day', f) + interval '1 day' + interval '7 hours' $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as $$ begin return; end $$;
create table public.silo_cron_defined (job_key text, cmd text);
create table public.silo_cron_jobs (job_key text, timeout_ms int, updated_at timestamptz);
create function public.silo_cron_define(k text, p text, s text, c text, m int) returns void language sql as $$ insert into public.silo_cron_defined values (k, c); insert into public.silo_cron_jobs values (k, null, now()) $$;
create table public.entities (id uuid primary key);
insert into public.entities values ('${A}'), ('${B}');
create table public.profiles (id uuid primary key, active_company_id uuid, is_active boolean default true);
insert into public.profiles values ('${U1}', '${A}', true), ('${U2}', '${A}', true), ('${U3}', '${B}', true);
create function public.active_company_id() returns uuid language sql stable security definer set search_path = '' as $$ select p.active_company_id from public.profiles p where p.id = auth.uid() $$;
create table public.entity_memberships (entity_id uuid, user_id uuid, role text);
insert into public.entity_memberships values ('${A}', '${U1}', 'admin'), ('${B}', '${U1}', 'admin'), ('${A}', '${U2}', 'member'), ('${B}', '${U3}', 'admin');
create table public.sales (company_entity_id uuid, amount int);
insert into public.sales values ('${A}', 10), ('${A}', 5), ('${B}', 99);
alter table public.sales enable row level security;
create policy co on public.sales for select to authenticated using (company_entity_id = public.active_company_id());
grant select on public.sales to authenticated;
create table public.silo_mcp_connections_v (id uuid, label text, company_entity_id uuid, catalog_slug text, server_url text, tool_allowlist text[], write_allowlist text[], enabled boolean, owner_user_id uuid);
insert into public.silo_mcp_connections_v values
  ('c0000000-0000-4000-8000-000000000001', 'Gmail', '${A}', 'gmail', 'https://g', '{search_threads}', '{}', true, '${U1}'),
  ('c0000000-0000-4000-8000-000000000002', 'Gmail', '${A}', 'gmail', 'https://g', '{search_threads}', '{}', true, '${U2}');
alter table public.silo_mcp_connections_v enable row level security;
create policy own on public.silo_mcp_connections_v for select to authenticated using (company_entity_id = public.active_company_id() and owner_user_id = auth.uid());
grant select on public.silo_mcp_connections_v to authenticated;
create table public.beacon_private_trackers (id uuid primary key, company_entity_id uuid, created_by uuid, title text, items jsonb, updated_at timestamptz default now());
insert into public.beacon_private_trackers values ('${T1}', '${A}', '${U1}', 'Launch handoff', '[{"item":"Photos","status":"Done","notes":"in Drive"},{"item":"Copy"}]');
create function public.chat_run_readonly_query(query text, p_offset integer default 0) returns json language plpgsql volatile set search_path to 'public' as $f$
declare result json; begin
  if query ~* 'set_config' then raise exception 'refused' using errcode = '42501'; end if;
  execute 'set transaction read only';
  execute format('select coalesce(json_agg(t), ''[]''::json) from (select * from (%s) q limit 1000 offset %s) t', query, p_offset) into result;
  return result;
end $f$;
revoke all on function public.chat_run_readonly_query(text, integer) from public;
grant execute on function public.chat_run_readonly_query(text, integer) to authenticated;
`);

const raw = mutate(await readFile(MIGRATION, 'utf8') + '\n' + await readFile(NO_BRIEF, 'utf8'));
const apply = async () => { await asOwner(); for (const s of splitSqlStatements(raw)) if (s.text.trim()) await db.exec(s.text); };
await apply();
await apply();
await db.exec(`grant all on all tables in schema public to service_role;`);

const SUM = "select sum(amount)::int as total from public.sales";
const SPEC = JSON.stringify({ sources: [{ id: 'S1', kind: 'sql', sql: SUM }], blocks: [{ type: 'kpi', source: 'S1', title: 'Sales', value: 'total' }] });
let b1;

test('A  applies twice; RLS on; runner calls closed to people; the clock is defined; trackers copied once', async () => {
  await asOwner();
  for (const t of ['silo_builds', 'silo_build_versions'])
    assert.equal((await one('select relrowsecurity r from pg_class where oid = $1::regclass', ['public.' + t])).r, true, t);
  for (const f of ['public.silo_build_claim(integer)', 'public.silo_build_read_as_owner(uuid, text)', 'public.silo_build_owner_connections(uuid)', 'public.silo_build_store_run(uuid, integer, jsonb, text, text, integer)', 'public.silo_build_owner_live(uuid)'])
    for (const r of ['authenticated', 'anon'])
      assert.equal((await one('select has_function_privilege($1, $2, $3) h', [r, f, 'execute'])).h, false, `${r} ${f}`);
  assert.equal((await one("select has_table_privilege('authenticated', 'public.silo_build_versions', 'insert') h")).h, false);
  assert.equal((await one("select has_column_privilege('authenticated', 'public.silo_builds', 'next_run_at', 'update') h")).h, false, 'a person cannot move the slot');
  assert.equal((await one("select count(*)::int n from public.silo_cron_defined where job_key = 'silo_build_run'")).n, 2);
  const copied = await all("select title, rows, spec, legacy_tracker_id from public.silo_builds where legacy_tracker_id is not null");
  assert.equal(copied.length, 1, 'copied once across two applies');
  assert.equal(copied[0].rows.length, 2);
  assert.equal(copied[0].rows[1].Status, 'Not started');
  assert.equal(copied[0].spec.blocks[0].type, 'grid');
});

test('B  a build is its owner\'s; shared reads but never writes; versions kept and private', async () => {
  await as(U1);
  b1 = (await one("insert into public.silo_builds (company_entity_id, title, spec, schedule) values ($1, 'Sales board', $2::jsonb, $3::jsonb) returning id, version, next_run_at",
    [A, SPEC, JSON.stringify({ cadence: 'daily', at: '07:00', mode: 'refresh' })]));
  assert.equal(b1.version, 1);
  assert.ok(b1.next_run_at, 'a schedule gets a slot');
  await as(U2);
  assert.equal((await all('select id from public.silo_builds where id = $1', [b1.id])).length, 0, 'private until shared');
  await as(U1);
  await db.query('update public.silo_builds set shared = true where id = $1', [b1.id]);
  await as(U2);
  assert.equal((await all('select id from public.silo_builds where id = $1', [b1.id])).length, 0, 'shared: the row itself (its owner-read rows) stays the owner\'s');
  const seen = await all('select * from public.silo_builds_shared($1)', [b1.id]);
  assert.equal(seen.length, 1, 'shared: the workspace reads its design');
  assert.equal(seen[0].title, 'Sales board');
  assert.ok(!('rows' in seen[0]), 'never the rows its owner\'s reads produced');
  assert.equal(JSON.stringify(seen[0].spec), JSON.stringify((await (async () => { await asOwner(); const r = await one('select spec from public.silo_builds where id = $1', [b1.id]); await as(U2); return r; })()).spec), 'a design with no brief is the same');
  // A brief says what those rows say.
  await as(U1);
  const told = { sources: [], blocks: [{ id: 'b1', type: 'brief', title: 'Today', view: { open: true }, lines: [{ t: 'Private words.', rows: ['k'] }], of: '1-a' }, { id: 'b2', type: 'notes', text: 'Kept' }] };
  const bb = await one('insert into public.silo_builds (company_entity_id, created_by, title, spec, shared) values ($1, $2, $3, $4, true) returning id', [A, U1, 'With a brief', JSON.stringify(told)]);
  await as(U2);
  assert.deepEqual((await one('select spec from public.silo_builds_shared($1)', [bb.id])).spec.blocks, [{ id: 'b1', type: 'brief', title: 'Today', view: { open: true } }, { id: 'b2', type: 'notes', text: 'Kept' }], 'the brief goes without its sentences');
  await as(U1); await db.query('delete from public.silo_builds where id = $1', [bb.id]); await as(U2);
  assert.equal((await all('select * from public.silo_builds_shared()')).length, 1, 'listed for the workspace');
  await db.query("update public.silo_builds set title = 'mine now' where id = $1", [b1.id]);
  await asOwner();
  assert.equal((await one('select title from public.silo_builds where id = $1', [b1.id])).title, 'Sales board', 'a reader cannot change it');
  await as(U3);
  assert.equal((await all('select id from public.silo_builds where id = $1', [b1.id])).length, 0, 'never another workspace');
  assert.equal((await all('select id from public.silo_builds_shared($1)', [b1.id])).length, 0, 'nor its shared list');
  await as(U1);
  assert.equal((await all('select id from public.silo_builds_shared()')).length, 0, 'the owner reads their own row, not the shared list');
  await as(U1);
  await db.query("update public.silo_builds set title = 'Sales board v2' where id = $1", [b1.id]);
  await db.query("update public.silo_builds set shared = false where id = $1", [b1.id]);
  const now = await one('select version from public.silo_builds where id = $1', [b1.id]);
  assert.equal(now.version, 2, 'a content change is a new version; sharing is not');
  const versions = await all('select version, title from public.silo_build_versions where build_id = $1 order by version', [b1.id]);
  assert.deepEqual(versions.map(v => [v.version, v.title]), [[1, 'Sales board']]);
  await as(U2);
  assert.equal((await all('select 1 from public.silo_build_versions where build_id = $1', [b1.id])).length, 0, 'versions are the owner\'s');
  assert.ok(await refused("insert into public.silo_builds (company_entity_id, created_by, title) values ($1, $2, 'x')", [A, U1]), 'cannot write a build as somebody else');
});

test('C  the runner reads the build\'s own query as the owner, in its workspace, and nothing else', async () => {
  const [{ r }] = await runner('select public.silo_build_read_as_owner($1, $2) r', [b1.id, SUM]);
  assert.deepEqual(r, [{ total: 15 }], 'owner\'s workspace only (B\'s 99 is not counted)');
  for (const sql of ['select * from public.profiles', SUM + ' where true']) {
    let msg = false;
    try { await runner('select public.silo_build_read_as_owner($1, $2) r', [b1.id, sql]); } catch (e) { msg = e.message; }
    assert.match(String(msg), /own queries/, 'not its own query: ' + sql);
  }
  // A forged claim: U3 names U1's build.
  await asOwner();
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: U3, role: 'authenticated', silo_build: b1.id })]);
  await db.exec('set role authenticated;');
  assert.equal((await one('select public.active_company_id() c')).c, null, 'a claim on somebody else\'s build names nothing');
  // The owner's own connections only, under the owner's RLS.
  const [{ c }] = await runner('select public.silo_build_owner_connections($1) c', [b1.id]);
  assert.deepEqual(c.map(x => x.id), ['c0000000-0000-4000-8000-000000000001']);
});

test('D  a removed member\'s build reads nothing', async () => {
  await asOwner();
  await db.query("delete from public.entity_memberships where entity_id = $1 and user_id = $2", [A, U1]);
  let msg = false;
  try { await runner('select public.silo_build_read_as_owner($1, $2) r', [b1.id, SUM]); } catch (e) { msg = e.message; }
  assert.ok(msg && /no longer a live member/.test(msg), String(msg));
  const [{ c }] = await runner('select public.silo_build_owner_connections($1) c', [b1.id]);
  assert.deepEqual(c, []);
  await asOwner();
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: U1, role: 'authenticated', silo_build: b1.id })]);
  assert.equal((await one('select public.active_company_id() c')).c, null, 'the claim names nothing once the owner left');
  await asOwner();
  await db.query("insert into public.entity_memberships values ($1, $2, 'admin')", [A, U1]);
});

test('E  a slot is claimed once; a run never overwrites an edit saved meanwhile', async () => {
  await asOwner();
  await db.query("update public.silo_builds set next_run_at = now() - interval '1 minute' where id = $1", [b1.id]);
  const first = await runner('select id, version, owner_live from public.silo_build_claim(5)');
  assert.deepEqual(first.map(r => r.id), [b1.id]);
  assert.equal(first[0].owner_live, true);
  const second = await runner('select id from public.silo_build_claim(5)');
  assert.equal(second.length, 0, 'the slot moved with the claim');
  const v = first[0].version;
  await as(U1);
  await db.query(`update public.silo_builds set rows = '[{"_key":"a","Mine":"edited"}]'::jsonb where id = $1`, [b1.id]);
  const [{ ok }] = await runner(`select public.silo_build_store_run($1, $2, '[{"_key":"x"}]'::jsonb, 'ok', 'added 1', 1) ok`, [b1.id, v]);
  assert.equal(ok, false, 'stale run is refused');
  await asOwner();
  const row = await one('select rows, last_run_outcome from public.silo_builds where id = $1', [b1.id]);
  assert.equal(row.rows[0].Mine, 'edited', 'the owner\'s edit stands');
  const cur = (await one('select version from public.silo_builds where id = $1', [b1.id])).version;
  const [{ ok: ok2 }] = await runner(`select public.silo_build_store_run($1, $2, '[{"_key":"a","Mine":"edited"},{"_key":"x"}]'::jsonb, 'ok', 'added 1', 1) ok`, [b1.id, cur]);
  assert.equal(ok2, true);
  await asOwner();
  const after = await one('select rows, last_run_outcome, last_run_added from public.silo_builds where id = $1', [b1.id]);
  assert.equal(after.rows.length, 2); assert.equal(after.last_run_outcome, 'ok'); assert.equal(after.last_run_added, 1);
});

test('F  a fork names only a build the person can read; bad schedules are refused', async () => {
  await as(U3);
  await db.exec(`select 1`);
  const f = await one("insert into public.silo_builds (company_entity_id, title, forked_from) values ($1, 'copy', $2) returning forked_from", [B, b1.id]);
  assert.equal(f.forked_from, null, 'another workspace\'s build is not a parent');
  await as(U1);
  const g = await one("insert into public.silo_builds (company_entity_id, title, forked_from) values ($1, 'copy', $2) returning forked_from", [A, b1.id]);
  assert.equal(g.forked_from, b1.id);
  assert.ok(await refused(`insert into public.silo_builds (company_entity_id, title, schedule) values ($1, 'x', '{"cadence":"hourly","at":"07:00"}')`, [A]));
});

test('G  the verify fragment reads ok', async () => {
  await asOwner();
  const sql = await readFile(VERIFY, 'utf8');
  const r = await one(sql.replace(/;\s*$/, ''));
  assert.equal(Object.values(r)[0], 'OK');
});

test('H  the v2 runner works for the production-shaped non-superuser definer, while old and forged callers remain closed', async () => {
  await asOwner();
  await db.exec(`
    create role build_definer bypassrls;
    grant usage on schema public to build_definer;
    grant all on all tables in schema public to build_definer;
    grant execute on function public.silo_build_owner_live(uuid) to build_definer;
    alter function public.silo_build_claim(integer) owner to build_definer;
    alter function public.silo_build_store_run(uuid, integer, jsonb, text, text, integer) owner to build_definer;
  `);
  await asRunner();
  assert.match(String(await refused('select public.silo_build_claim(5)')), /Not the runner/);
  await asOwner();
  const migration = await readFile(new URL('../../supabase/migrations/20261222163014_silo_build_runner_safe_refresh.sql', import.meta.url), 'utf8');
  for(let i=0;i<2;i++) for (const s of splitSqlStatements(migration)) if(s.text.trim()) await db.exec(s.text);
  await db.exec(`
    alter function public.silo_build_claim_v2(integer) owner to build_definer;
    alter function public.silo_build_store_run_v2(uuid, integer, jsonb, text, text, integer) owner to build_definer;
  `);
  for (const [oldName,newName] of [['silo_build_claim(integer)','silo_build_claim_v2(integer)'],['silo_build_store_run(uuid, integer, jsonb, text, text, integer)','silo_build_store_run_v2(uuid, integer, jsonb, text, text, integer)']]) {
    for(const r of ['authenticated','anon','service_role']) assert.equal((await one("select has_function_privilege($1,$2,'execute') ok",[r,'public.'+oldName])).ok,false);
    for(const r of ['authenticated','anon']) assert.equal((await one("select has_function_privilege($1,$2,'execute') ok",[r,'public.'+newName])).ok,false);
    assert.equal((await one("select has_function_privilege('service_role',$1,'execute') ok",['public.'+newName])).ok,true);
    assert.equal((await one("select r.rolsuper from pg_proc p join pg_roles r on r.oid=p.proowner where p.oid=$1::regprocedure",['public.'+newName])).rolsuper,false);
  }
  await asOwner();
  await db.query("update public.silo_builds set next_run_at=now()-interval '1 minute' where id=$1",[b1.id]);
  const [claim] = await runner('select id, version from public.silo_build_claim_v2(5)');
  assert.equal(claim.id,b1.id);
  assert.equal((await runner('select id from public.silo_build_claim_v2(5)')).length,0);
  await asOwner();
  const before=await one('select rows from public.silo_builds where id=$1',[b1.id]);
  const [failure]=await runner("select public.silo_build_store_run_v2($1,$2,null,'failed','unreadable',0) ok",[b1.id,claim.version]);
  assert.equal(failure.ok,true);
  await asOwner();
  assert.deepEqual((await one('select rows from public.silo_builds where id=$1',[b1.id])).rows,before.rows);
  const [saved]=await runner("select public.silo_build_store_run_v2($1,$2,$3::jsonb,'ok','replay',0) ok",[b1.id,claim.version,JSON.stringify(before.rows)]);
  assert.equal(saved.ok,true);
  // Even if a later migration accidentally grants authenticated EXECUTE,
  // an editable JWT claim is not the database role and cannot run the job.
  await asOwner();
  await db.exec('grant execute on function public.silo_build_claim_v2(integer) to authenticated;');
  await as(U1);
  await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:U1,role:'service_role'})]);
  assert.match(String(await refused('select public.silo_build_claim_v2(5)')), /Not the runner/);
  await asOwner();
  await db.exec('revoke execute on function public.silo_build_claim_v2(integer) from authenticated;');
  const verification = await readFile(new URL('../../supabase/verify_v2_schema.d/silo_build_runner_safe_refresh.sql', import.meta.url), 'utf8');
  assert.equal(Object.values(await one(verification.replace(/;\s*$/, '')))[0], 'OK');
});

test('typing that saves itself is one version a sitting; a design change, a row that goes and a run each keep the one before', async () => {
  const TYPING = new URL('../../supabase/migrations/20261229020000_builds_typing_keeps_versions_useful.sql', import.meta.url);
  let sql = await readFile(TYPING, 'utf8');
  const swap = (a, b) => { if (!sql.includes(a)) throw new Error('mutation: pattern missing'); sql = sql.replace(a, b); };
  if (MUT === 'typingalways') swap('if not v_typing then', 'if true then');
  if (MUT === 'typingrows') { swap('      and not exists (', '      and (true or not exists ('); swap('n(r));', 'n(r)));'); }
  if (MUT === 'typingdesign') swap('      and (new.title, new.spec) is not distinct from (old.title, old.spec)\n', '');
  if (MUT === 'typingbase') swap('      and (v_last.title, v_last.spec) is not distinct from (old.title, old.spec)\n', '');
  if (MUT === 'typingforever') swap("      and v_last.created_at > pg_catalog.now() - interval '10 minutes'\n", '');
  if (MUT === 'typingpurge') swap('desc limit 50)', 'desc limit 500)');
  await asOwner();
  for (let i = 0; i < 2; i++) for (const x of splitSqlStatements(sql)) if (x.text.trim()) await db.exec(x.text);
  await as(U1);
  const spec = (n) => JSON.stringify({ blocks: [{ type: 'grid', title: n }], sources: [] });
  const { id } = await one("insert into public.silo_builds (company_entity_id, title, spec, rows) values ($1, 'Typed', $2::jsonb, $3::jsonb) returning id", [A, spec('a'), JSON.stringify([{ _key: 'r1', N: '' }, { _key: 'r2', N: '' }])]);
  const rows = (...r) => db.query('update public.silo_builds set rows = $2::jsonb where id = $1', [id, JSON.stringify(r.map(([k, N]) => ({ _key: k, N })))]);
  const kept = async () => (await all('select version from public.silo_build_versions where build_id = $1 order by version', [id])).map((v) => v.version);
  const version = async () => (await one('select version from public.silo_builds where id = $1', [id])).version;
  await rows(['r1', 'a'], ['r2', '']); await rows(['r1', 'ab'], ['r2', '']); await rows(['r1', 'ab'], ['r2', 'c'], ['r3', 'd']);
  assert.deepEqual([await kept(), await version()], [[1], 4], 'a sitting is one version, and every save still moves the number');
  await db.query('update public.silo_builds set spec = $2::jsonb where id = $1', [id, spec('b')]);
  assert.deepEqual(await kept(), [1, 4], 'a changed design keeps the one before it');
  await rows(['r1', 'x'], ['r2', 'c'], ['r3', 'd']);
  assert.deepEqual(await kept(), [1, 4, 5], 'the first typing on a new design keeps that design');
  await rows(['r1', 'y'], ['r2', 'c'], ['r3', 'd']);
  await rows(['r1', 'y'], ['r3', 'd']);
  assert.deepEqual(await kept(), [1, 4, 5, 7], 'a row that goes can be got back');
  await asOwner(); await db.query("update public.silo_build_versions set created_at = now() - interval '11 minutes' where build_id = $1", [id]); await as(U1);
  await rows(['r1', 'z'], ['r3', 'd']);
  assert.deepEqual(await kept(), [1, 4, 5, 7, 8], 'a later sitting is its own version');
  await asRunner(); await rows(['r1', 'z'], ['r3', 'e']);
  await as(U1); await rows(['r1', 'zz'], ['r3', 'e']);
  assert.deepEqual(await kept(), [1, 4, 5, 7, 8, 9, 10], 'a run keeps the one before it, and the first typing after keeps the run');
  for (let i = 0; i < 55; i++) await db.query('update public.silo_builds set spec = $2::jsonb where id = $1', [id, spec('n' + i)]);
  const all50 = await kept();
  assert.equal(all50.length, 50); assert.equal(all50.at(-1), await version() - 1, 'the newest fifty stay');
  await asOwner();
  const check = await readFile(new URL('../../supabase/verify_v2_schema.d/silo_builds_typing_versions.sql', import.meta.url), 'utf8');
  assert.equal(Object.values(await one(check.replace(/;\s*$/, '')))[0], 'OK');
});
