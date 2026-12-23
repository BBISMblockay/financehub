// scripts/tests/save-dashboard-mcp-database.test.mjs
//
// Saving a dashboard made in a person's own AI (20261222210000), on real
// PostgreSQL (PGlite). The migration runs twice, as a role that is not a
// superuser, beside the live substitute / refusal / cap functions taken from
// their own migrations.
//
//   Q  the query tool: filters are declared, typed and set; a kept query runs
//      again by id; it is still READ ONLY and still refuses what it refused
//   K  what is kept: only for a connection that may save, seven days, only for
//      that person in that company, unreachable by any client role
//   S  the save: private, the grant's person and company, all or nothing, one
//      write from the daily cap, one dashboard per idempotency key
//   R  record labels only where the values are this company's records
//   U  updating: in place while private and untouched, beside it otherwise
//
// Mutations (CI runs each and requires the suite to FAIL):
//   no-scope kept-by-anyone any-person expired not-readonly paused shared
//   edited-overwritten shared-overwritten charts-page unlabelled-check
//   any-company partial keep-reports no-kind
//
// Run:  npm ci --prefix scripts/tests/finance-db --ignore-scripts
//       node scripts/tests/save-dashboard-mcp-database.test.mjs
process.on('uncaughtException', (e) => { console.error('\nFAILED:', e?.message || e); process.exit(1); });
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', e?.message || e); process.exit(1); });
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.SAVE_DASHBOARD_MUTATION || '';
const DIR = new URL('../../supabase/migrations/', import.meta.url);
const db = new PGlite();
let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); } catch (e) { console.error(`FAIL ${name}\n  ${e?.message || e}`); throw e; }
};
const all = async (sql, p) => (await db.query(sql, p)).rows;
const one = async (sql, p) => (await all(sql, p))[0];

/** The newest statement of a function, from the migration that wrote it. */
const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
function liveFn(name, before = '20261222210000') {
  const start = new RegExp(`create or replace function public\\.${name}\\(`, 'i');
  for (const f of files.filter((x) => x < before).reverse()) {
    const text = readFileSync(new URL(f, DIR), 'utf8');
    const at = text.search(start);
    if (at < 0) continue;
    const tag = /\bas (\$\w*\$)/i.exec(text.slice(at))[1];
    const open = text.indexOf(tag, at);
    return text.slice(at, text.indexOf(tag, open + tag.length) + tag.length) + ';';
  }
  throw new Error(`no migration defines ${name}`);
}

const A = '00000000-0000-4000-a000-00000000000a';
const B = '00000000-0000-4000-a000-00000000000b';
const ME = '00000000-0000-4000-b000-000000000001';
const MATE = '00000000-0000-4000-b000-000000000002';
const G = { save: '30000000-0000-4000-a000-000000000001', second: '30000000-0000-4000-a000-000000000002',
  reads: '30000000-0000-4000-a000-000000000003', mate: '30000000-0000-4000-a000-000000000004',
  mineInB: '30000000-0000-4000-a000-000000000005', paused: '30000000-0000-4000-a000-000000000006' };

await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
create role silo_integration; create role silo_revoked; create role silo_api_exec;
grant authenticated to silo_api_exec;
-- Not a superuser, as on production: a definer function that only works for
-- one fails here.
create role app_owner bypassrls createrole;
grant silo_api_exec to app_owner;
create schema auth; create schema extensions;
grant usage on schema auth, extensions to public;
create table auth.users(id uuid primary key);
create table auth.oauth_clients(id uuid primary key, client_name text, deleted_at timestamptz);
grant select, references on auth.users, auth.oauth_clients to app_owner;
alter schema public owner to app_owner;
set role app_owner;

create function auth_uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create table entities(id uuid primary key, title text, meta jsonb not null default '{}');
create table profiles(id uuid primary key, name text, email text, active_company_id uuid);
create table entity_memberships(entity_id uuid, user_id uuid, role text);
create table silo_api_grants(id uuid primary key, client_id text, app_key text, slot int default 0, user_id uuid, company_entity_id uuid,
  auth_session_id uuid, generation int default 1, scopes text[], consented_aal text, consented_at timestamptz default now(),
  expires_at timestamptz default now() + interval '90 days', revoked_at timestamptz, last_used_at timestamptz,
  created_at timestamptz default now(), updated_at timestamptz default now(), writes_paused_at timestamptz);
create table silo_api_writes(id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, grant_id uuid, user_id uuid,
  via text not null, kind text not null, target_id uuid, idempotency_key text, created_at timestamptz not null default now(),
  constraint silo_api_writes_kind_check check (kind in ('task')));
create unique index silo_api_writes_idempotent on silo_api_writes (grant_id, kind, idempotency_key)
  where idempotency_key is not null and grant_id is not null;

create function silo_api_is_integration() returns boolean language sql stable as $$ select coalesce(current_setting('test.grant', true), '') <> '' $$;
create function silo_api_grant() returns setof silo_api_grants language sql stable security definer as $$
  select * from public.silo_api_grants g where g.id = nullif(current_setting('test.grant', true), '')::uuid and g.revoked_at is null $$;
create function active_company_id() returns uuid language sql stable security definer as $$
  select coalesce((select company_entity_id from public.silo_api_grant()), nullif(current_setting('test.company', true), '')::uuid) $$;
create function silo_api_require_scope(p text) returns void language plpgsql security definer as $$
begin
  if public.silo_api_is_integration() and not exists (select 1 from public.silo_api_grant() g where p = any(g.scopes)) then
    raise exception 'insufficient_scope: This connection is not allowed to do that.' using errcode = 'insufficient_privilege';
  end if;
end $$;
create function silo_api_touch_grant() returns void language sql security definer as $$
  update public.silo_api_grants set last_used_at = now() where id = (select id from public.silo_api_grant()) $$;
create function silo_company_timezone(uuid) returns text language sql stable as $$ select 'America/Los_Angeles' $$;
create function silo_business_today() returns date language sql stable as $$ select date '2026-12-22' $$;
create function silo_api_app_key(p text) returns text language sql stable as $$ select lower(p) $$;
create function silo_api_app_connection_limit() returns integer language sql stable as $$ select 3 $$;
create function silo_api_claims() returns jsonb language sql stable as $$ select '{"aal":"aal2"}'::jsonb $$;
create table switched_off(user_id uuid, capability text);
create function silo_operation_switched_off(p_user uuid, p_company uuid, p_cap text) returns boolean language sql stable security definer as $$
  select exists (select 1 from public.switched_off s where s.user_id = p_user and s.capability = p_cap) $$;
create function silo_api_write_cap() returns integer language sql stable as $$ select coalesce(nullif(current_setting('test.cap', true), '')::integer, 50) $$;
create function set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at := now(); return new; end $$;
create function attach_stamp_company_entity_id_triggers() returns void language sql as $$ select $$;

create table silo_chat_saved_reports(id uuid primary key default gen_random_uuid(), company_entity_id uuid references entities(id), created_by uuid,
  title text not null, question text, answer text, queries_run text[] not null default '{}', created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(), visibility text not null default 'company', source text not null default 'ask_silo', description text,
  columns_metadata jsonb, parameters jsonb, builder_config jsonb, row_estimate bigint, row_estimate_at timestamptz, archived_at timestamptz,
  check (source in ('ask_silo', 'system', 'manual')), check (parameters is null or jsonb_typeof(parameters) = 'array'));
create table dashboards(id uuid primary key default gen_random_uuid(), company_entity_id uuid, created_by uuid, name text not null, description text,
  visibility text not null default 'company', created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  filter_state jsonb not null default '{}', source text not null default 'user');
create table dashboard_widgets(id uuid primary key default gen_random_uuid(), dashboard_id uuid not null references dashboards(id) on delete cascade,
  company_entity_id uuid, created_by uuid, report_id uuid references silo_chat_saved_reports(id) on delete set null, query_index int not null default 0,
  title text, visual_type text not null default 'table', visual_config jsonb not null default '{}', layout jsonb not null default '{}',
  sort_order int not null default 0, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check (visual_type <> 'answer' or report_id is not null));
create trigger u1 before update on silo_chat_saved_reports for each row execute function set_updated_at();
create trigger u2 before update on dashboards for each row execute function set_updated_at();
create trigger u3 before update on dashboard_widgets for each row execute function set_updated_at();
create table report_email_schedules(id uuid primary key default gen_random_uuid(), report_id uuid);
create table silo_today_kept(id uuid primary key default gen_random_uuid(), report_id uuid);
create table silo_record_types(record_type text, company_entity_id uuid, active boolean default true);
insert into silo_record_types(record_type) values ('po'), ('product'), ('vendor'), ('launch'), ('bill');
create table po_headers(company_entity_id uuid, po_name text);
create table products_master(company_entity_id uuid, product_title text);
create table payment_requests(id uuid default gen_random_uuid(), company_entity_id uuid, vendor_name text);
create table launch_calendar(company_entity_id uuid, title text);

create table orders(company_entity_id uuid, day date, po_name text, product text, amount numeric);
alter table orders enable row level security;
create policy o on orders for select using (company_entity_id = active_company_id());
create table writes(v int);
create function write_something() returns int language sql volatile as $$ insert into public.writes values (1) returning v $$;
create table silo_chat_schema_catalog(relname text primary key, is_hidden boolean default false);
insert into silo_chat_schema_catalog values ('orders'), ('writes'), ('silo_api_kept_queries');
`);
for (const f of ['silo_api_period_sql', 'silo_api_substitute', 'silo_sql_refused_function', 'silo_api_refused_name', 'silo_api_writes_cap_guard']) {
  await db.exec(liveFn(f));
}
await db.exec(`
create trigger silo_api_writes_cap_guard before insert on silo_api_writes for each row execute function silo_api_writes_cap_guard();
create function silo_api_write_switch_check() returns trigger language plpgsql as $$ begin return new; end $$;
create trigger silo_api_write_switch_check before insert on silo_api_writes for each row execute function silo_api_write_switch_check();
-- The two-argument tool this migration replaces, owned as it is live.
create function silo_api_query(p_sql text, p_offset integer default 0) returns json language sql security definer as $$ select '{}'::json $$;
grant create on schema public to silo_api_exec;
alter function silo_api_query(text, integer) owner to silo_api_exec;
grant usage on schema public to anon, authenticated, silo_integration, silo_revoked, silo_api_exec;
grant select on orders to authenticated;
grant insert, select on writes to authenticated;
insert into entities values ('${A}', 'A'), ('${B}', 'B');
insert into profiles values ('${ME}', 'Me', 'me@a.test', '${A}'), ('${MATE}', 'Mate', 'mate@a.test', '${A}');
insert into entity_memberships values ('${A}', '${ME}', 'admin'), ('${B}', '${ME}', 'admin'), ('${A}', '${MATE}', 'member');
insert into orders select '${A}', date '2026-12-22' - (g % 90), 'A-' || (g % 5), 'Tee ' || (g % 7), g from generate_series(1, 1500) g;
insert into orders values ('${B}', '2026-12-20', 'B-1', 'Secret', 999999);
insert into po_headers select '${A}', 'A-' || g from generate_series(0, 4) g;
insert into po_headers values ('${B}', 'A-0'), ('${B}', 'Tee 1'), ('${B}', 'Tee 2');
insert into payment_requests(company_entity_id, vendor_name) values ('${B}', 'Tee 1');
insert into silo_api_grants(id, client_id, app_key, user_id, company_entity_id, scopes, writes_paused_at) values
  ('${G.save}', '90000000-0000-4000-a000-000000000001', 'claude', '${ME}', '${A}', '{reports:read,data:read,reports:write}', null),
  ('${G.second}', 'other', 'chatgpt|x', '${ME}', '${A}', '{reports:read,data:read,reports:write}', null),
  ('${G.reads}', 'reader', 'reader', '${ME}', '${A}', '{reports:read,data:read}', null),
  ('${G.mate}', 'mate', 'mate', '${MATE}', '${A}', '{reports:read,data:read,reports:write}', null),
  ('${G.mineInB}', 'inb', 'inb', '${ME}', '${B}', '{reports:read,data:read,reports:write}', null),
  ('${G.paused}', 'paused', 'paused', '${ME}', '${A}', '{reports:read,data:read,reports:write}', now());
reset role;
insert into auth.users values ('${ME}'), ('${MATE}');
insert into auth.oauth_clients values ('90000000-0000-4000-a000-000000000001', 'Claude', null);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
`);

let sql = ['20261222210000_save_dashboard_from_ai.sql', '20261223003000_kept_query_blank_columns.sql']
  .map((f) => readFileSync(new URL(f, DIR), 'utf8')).join('\n');
const swap = (from, to) => {
  assert.ok(sql.includes(from), `mutation ${MUT} matches nothing: ${from.slice(0, 60)}`);
  sql = sql.split(from).join(to);
};
if (MUT === 'no-scope') swap("perform public.silo_api_require_scope('reports:write');", '');
if (MUT === 'kept-by-anyone') swap("     or not ('reports:write' = any(v_grant.scopes))\n", '');
if (MUT === 'any-person') swap(' and g.user_id = k.user_id', '');
if (MUT === 'any-company') swap('g.company_entity_id = k.company_entity_id and ', '');
if (MUT === 'expired') swap('     and k.expires_at > now()\n', '');
if (MUT === 'not-readonly') swap("    execute 'set transaction read only';\n", '');
if (MUT === 'paused') swap('  if v_grant.writes_paused_at is not null then', '  if false then');
if (MUT === 'shared') swap("''), 'private', 'user')", "''), 'company', 'user')");
if (MUT === 'edited-overwritten') swap("then 'someone edited it in SILO'", 'then null');
if (MUT === 'shared-overwritten') swap("when v_old.visibility <> 'private' then 'it is shared'", 'when false then null');
if (MUT === 'charts-page') swap("if v_type not in ('table', 'answer') and exists (", 'if false and exists (');
if (MUT === 'unlabelled-check') swap('if v_found * 3 >= array_length(v_vals, 1) * 2 then', 'if true then');
if (MUT === 'partial') swap("raise exception 'invalid_tile: tile % has no visual SILO draws', v_n using errcode = 'check_violation';", 'continue;');
if (MUT === 'keep-reports') swap("     where v_old.made_in -> 'report_ids' ? r.id::text\n       and", '     where false and');
if (MUT === 'opens-on-defaults') swap('         filter_state = v_state,', "         filter_state = '{}'::jsonb,");
if (MUT === 'no-kind') swap("'po_email_claim', 'dashboard'));", "'po_email_claim'));");
if (MUT === 'blank-forgets') swap("when n.c ? 'blank' and w.c is not null", 'when false');
if (MUT === 'blank-unsaid') swap("then '{\"blank\": true}'::jsonb", "then '{}'::jsonb");
for (let i = 0; i < 2; i += 1) { await db.exec('set role app_owner'); await db.exec(sql); await db.exec('reset role'); }

/** One request, as PostgREST makes it: its own transaction, as the role. */
async function call(grant, statement, params, { role = 'silo_integration', settings = {} } = {}) {
  const uid = grant ? (await one('select user_id from silo_api_grants where id = $1', [grant])).user_id : (settings.uid || '');
  const set = { 'test.grant': grant || '', 'test.uid': uid, 'test.cap': settings.cap || '', 'test.company': settings.company || '' };
  await db.exec(`begin; ${Object.entries(set).map(([k, v]) => `select set_config('${k}', '${v}', true);`).join(' ')} set local role ${role}`);
  try { const r = await db.query(statement, params); await db.exec('commit'); return r.rows[0]?.j; } catch (e) { await db.exec('rollback'); throw e; }
}
const query = (args, grant = G.save) => call(grant,
  'select public.silo_api_query(p_sql => $1, p_offset => $2, p_parameters => $3, p_params => $4, p_query_id => $5) as j',
  [args.sql ?? null, args.offset ?? 0, args.filters ? JSON.stringify(args.filters) : null, args.values ? JSON.stringify(args.values) : null, args.id ?? null]);
const save = (board, { grant = G.save, key = null, id = null, ...o } = {}) => call(grant,
  'select public.silo_api_save_dashboard($1, $2, $3) as j', [JSON.stringify(board), key, id], o);

const DAILY = 'select day, sum(amount) as amount from orders where day between {{from}} and {{to}} group by day order by day';
const FILTERS = [{ key: 'from', type: 'date', default: 'today-27d' }, { key: 'to', type: 'date', label: 'To', default: 'today' }];

// ── Q ────────────────────────────────────────────────────────────────────
await check('the query tool the MCP server called before still answers the same call', async () => {
  const j = await call(G.save, 'select public.silo_api_query(p_sql => $1, p_offset => $2) as j', ['select count(*)::int as n from orders', 0]);
  assert.deepEqual(j.rows, [{ n: 1500 }], 'the grant company\'s rows only');
  assert.equal((await all("select 1 from pg_proc where proname = 'silo_api_query'")).length, 1, 'one tool, not two overloads');
  assert.equal((await one("select proowner::regrole::text as o from pg_proc where proname = 'silo_api_query'")).o, 'silo_api_exec');
});
let daily;
await check('a filter runs with its default, then with a value, over the same query', async () => {
  daily = await query({ sql: DAILY, filters: FILTERS });
  assert.equal(daily.row_count, 28);
  const again = await query({ id: daily.query_id, values: { from: '2026-12-01', to: '2026-12-10' } });
  assert.equal(again.row_count, 10);
  assert.equal(again.query_id, daily.query_id);
  const k = await one('select * from silo_api_kept_queries where id = $1', [daily.query_id]);
  assert.equal(k.query_sql, DAILY, 'kept as written, tokens and all');
  assert.equal(k.runs.length, 2);
  assert.notEqual(k.runs[0].rows_hash, k.runs[1].rows_hash);
  assert.deepEqual(k.runs[1].params, { from: '2026-12-01', to: '2026-12-10' });
  assert.ok(k.parameters.every((p) => p.date_basis === 'company'), 'a relative date works because the calendar is the company\'s');
  await query({ id: daily.query_id, values: { from: '2026-12-01', to: '2026-12-10' } });
  assert.equal((await one('select jsonb_array_length(runs) as n from silo_api_kept_queries where id = $1', [daily.query_id])).n, 2, 'the same settings are one run');
});
await check('a filter that cannot work is refused in words, not dropped', async () => {
  const bad = (f, why) => assert.rejects(query({ sql: 'select 1 as n where 1 = {{x}}', filters: [f] }), why);
  await bad({ key: 'x', type: 'money', default: '1' }, /must be a date, number, enum or text/);
  await bad({ key: 'x', type: 'number' }, /needs a default/);
  await bad({ key: 'x', type: 'enum', default: 'a', options: ['b'] }, /must be one of its options/);
  await bad({ key: 'X y', type: 'number', default: '1' }, /is not a filter key/);
  await assert.rejects(query({ sql: 'select 1 as n where 1 = {{y}}' }), /y.*is not a declared parameter/s);
  await assert.rejects(query({ sql: "select 1 as n where 'a' = '{{x}}'", filters: [{ key: 'x', type: 'text', default: 'a' }] }), /without quotes/);
  await assert.rejects(query({ id: daily.query_id, values: { nope: '1' } }), /nope is not a filter/);
  await assert.rejects(query({ id: daily.query_id, sql: 'select 1' }), /not both/);
});
await check('a value is a value: it cannot become SQL', async () => {
  const j = await query({ sql: 'select {{x}} as v', filters: [{ key: 'x', type: 'text', default: 'a' }], values: { x: "'||(select 1)||'" } });
  assert.deepEqual(j.rows, [{ v: "'||(select 1)||'" }]);
  await assert.rejects(query({ sql: 'select {{x}} as v', filters: [{ key: 'x', type: 'number', default: '1' }], values: { x: '1 or true' } }), /must be a number/);
});
await check('it is still read only, and still refuses what it refused', async () => {
  await assert.rejects(query({ sql: 'select write_something() as v' }), /read-only transaction/);
  assert.equal((await one('select count(*)::int as n from writes')).n, 0);
  await assert.rejects(query({ sql: 'select * from silo_api_kept_queries' }), /silo_api_kept_queries is not available/);
  await assert.rejects(query({ sql: 'select * from silo_api_grants' }), /not available/);
  await assert.rejects(query({ sql: "select set_config('a','b',true)" }), /set_config/);
  await assert.rejects(query({ sql: 'select 1; select 2' }), /no semicolon/);
  await assert.rejects(query({ sql: 'select nope from orders' }), /nope/);
});

// ── K ────────────────────────────────────────────────────────────────────
await check('nothing is kept for a connection that may not save, or whose writing is paused', async () => {
  const n = async () => (await one('select count(*)::int as n from silo_api_kept_queries')).n;
  const before = await n();
  assert.equal((await query({ sql: 'select 41 as n from orders limit 1' }, G.reads)).query_id, null);
  assert.equal((await query({ sql: 'select 42 as n from orders limit 1' }, G.paused)).query_id, null);
  assert.equal(await n(), before);
});
await check('a kept query is that person\'s, in that company, for seven days', async () => {
  const get = (grant) => call(grant, 'select public.silo_api_kept_queries($1) as j', [[daily.query_id]]);
  assert.equal((await get(G.save)).length, 1);
  assert.equal((await get(G.second)).length, 1, 'their other AI app too');
  assert.equal((await get(G.mate)).length, 0, 'a colleague');
  assert.equal((await get(G.mineInB)).length, 0, 'the same person in another company');
  await assert.rejects(get(G.reads), /insufficient_scope/);
  await assert.rejects(query({ id: daily.query_id }, G.mate), /unknown_query/);
  assert.ok(!('samples' in (await get(G.save))[0].columns[0]));
  await db.query("update silo_api_kept_queries set expires_at = now() - interval '1 minute' where id = $1", [daily.query_id]);
  assert.equal((await get(G.save)).length, 0);
  await query({ sql: DAILY, filters: FILTERS });
  assert.equal((await get(G.save)).length, 1, 'running it again brings it back under the same id');
  await db.query("insert into silo_api_kept_queries(company_entity_id, user_id, query_sql, sql_hash, expires_at) values ($1, $2, 'old', 'old', now() - interval '1 day')", [A, MATE]);
  await query({ sql: 'select 43 as n from orders limit 1' });
  assert.equal((await all("select 1 from silo_api_kept_queries where sql_hash = 'old'")).length, 0, 'old ones go');
});
await check('no client role reaches the kept SQL or the inner functions', async () => {
  for (const role of ['anon', 'authenticated', 'silo_integration', 'silo_revoked', 'silo_api_exec']) {
    assert.equal((await one("select has_table_privilege($1, 'public.silo_api_kept_queries', 'select,insert,update,delete') as p", [role])).p, false, role);
  }
  const may = async (role, fn) => (await one('select has_function_privilege($1, $2, $3) as p', [role, fn, 'execute'])).p;
  for (const role of ['anon', 'authenticated', 'silo_integration', 'silo_revoked']) {
    for (const fn of ['silo_api_keep_query(text,jsonb,jsonb,json,integer,integer)', 'silo_api_my_kept_queries(uuid[])',
      'silo_api_clean_parameters(jsonb)', 'silo_api_profile_rows(json)', 'silo_api_merge_columns(jsonb,jsonb)', 'silo_api_record_columns(uuid,jsonb,jsonb)']) {
      assert.equal(await may(role, `public.${fn}`), false, `${role} ${fn}`);
    }
  }
  for (const role of ['anon', 'authenticated', 'silo_revoked']) {
    assert.equal(await may(role, 'public.silo_api_save_dashboard(jsonb,text,uuid)'), false, role);
    assert.equal(await may(role, 'public.silo_api_kept_queries(uuid[])'), false, role);
  }
  assert.equal(await may('silo_integration', 'public.silo_api_save_dashboard(jsonb,text,uuid)'), true);
  assert.equal((await one("select is_hidden from silo_chat_schema_catalog where relname = 'silo_api_kept_queries'")).is_hidden, true);
});

await check('the columns are typed the way the dashboard types them', async () => {
  globalThis.window = globalThis;
  for (const f of ['v2/beacon-chart-theme.js', 'v3/js/chart-adapter.js']) (0, eval)(readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8'));
  const q = `select day, amount, product, amount > 3 as big, null::text as blank, '{"a":1}'::jsonb as j, 'https://x.test/a.png' as img,
      'https://x.test/a' as link, '12' as digits, '12a' as code, '2026-01-02 10:00' as at, '1.5e3' as sci, ' ' as space from orders order by amount limit 50`;
  const j = await query({ sql: q });
  const mine = (await one('select columns from silo_api_kept_queries where id = $1', [j.query_id])).columns;
  const theirs = globalThis.SiloChart.profileColumns(j.rows);
  assert.deepEqual(mine.map((c) => [c.name, c.type]), theirs.map((c) => [c.name, c.type]));
});

await check('a number that is blank on other dates is still a number', async () => {
  // Recorded from one day on, like a cost somebody started tracking.
  const q = "select day, sum(amount) as amount, case when day >= '2026-12-01' then sum(amount) end as late, null::numeric as never from orders where day between {{from}} and {{to}} group by day order by day";
  const j = await query({ sql: q, filters: FILTERS, values: { from: '2026-12-01', to: '2026-12-10' } });
  const columns = async () => (await call(G.save, 'select public.silo_api_kept_queries($1) as j', [[j.query_id]]))[0].columns;
  const before = await columns();
  assert.deepEqual(before.map((c) => [c.name, c.type, !!c.blank]), [['day', 'date', false], ['amount', 'number', false], ['late', 'number', false], ['never', 'string', true]]);
  const older = await query({ id: j.query_id, values: { from: '2026-11-25', to: '2026-11-30' } });
  assert.ok(older.rows.length && older.rows.every((r) => r.late === null), 'the older window has rows and none of this');
  assert.deepEqual(await columns(), before);
  // Blank first, then seen.
  const k = await query({ sql: `${q} limit 99`, filters: FILTERS, values: { from: '2026-11-25', to: '2026-11-30' } });
  await query({ id: k.query_id, values: { from: '2026-12-01', to: '2026-12-10' } });
  const late = (await one('select columns from silo_api_kept_queries where id = $1', [k.query_id])).columns.find((c) => c.name === 'late');
  assert.equal(late.type, 'number');
  assert.ok(!('blank' in late));
});

// ── S ────────────────────────────────────────────────────────────────────
const byPo = await query({ sql: 'select po_name, product, sum(amount) as amount from orders group by 1, 2' });
const board = (extra = {}) => ({
  name: 'Orders', description: 'By day and PO',
  reports: [
    { query_id: daily.query_id, title: 'Orders by day', columns: { amount: { semantic: 'currency', label: 'Net sales' } } },
    { query_id: byPo.query_id, title: 'Orders by PO', records: { product: 'vendor' } },
    { title: 'What to do', answer: 'Reorder **Tee 1**.' }],
  tiles: [
    { report: null, title: 'Trend', visual_type: 'section', visual_config: {}, layout: { x: 0, y: 0, w: 12, h: 1 } },
    { report: 0, title: 'By day', visual_type: 'line', visual_config: { x_field: 'day', y_field: 'amount' }, layout: { x: 0, y: 1, w: 7, h: 5 } },
    { report: 1, title: 'By PO', visual_type: 'table', visual_config: {}, layout: { x: 7, y: 1, w: 50, h: 5 } },
    { report: 2, title: 'What to do', visual_type: 'answer', visual_config: {}, layout: { x: 0, y: 6, w: 12, h: 3 } }],
  ...extra });
const count = async (t) => (await one(`select count(*)::int as n from ${t}`)).n;

let saved;
await check('it lands private, as the person and company of the grant, with everything in place', async () => {
  saved = await save(board({ filter_state: { from: '2026-12-01' } }), { key: 'k1' });
  assert.equal(saved.saved, true);
  assert.equal(saved.url, `https://get-silo.com/v3/dashboard.html?id=${saved.dashboard_id}`);
  const d = await one('select * from dashboards_v where id = $1', [saved.dashboard_id]);
  assert.deepEqual([d.visibility, d.source, d.created_by, d.company_entity_id, d.made_in.app, d.made_in.tiles], ['private', 'user', ME, A, 'Claude', 4]);
  assert.deepEqual(d.filter_state, { from: '2026-12-01' }, 'it opens on what the person was shown');
  for (const filter_state of [[], { from: { a: 1 } }]) await assert.rejects(save(board({ filter_state })), /the filters it opens on/);
  const w = await all('select w.*, r.title as rt, r.visibility, r.queries_run, r.parameters, r.columns_metadata, r.answer, r.source, r.created_by as rb from dashboard_widgets w left join silo_chat_saved_reports r on r.id = w.report_id where dashboard_id = $1 order by sort_order', [saved.dashboard_id]);
  assert.deepEqual(w.map((x) => x.visual_type), ['section', 'line', 'table', 'answer']);
  assert.deepEqual(w[1].queries_run, [DAILY]);
  assert.equal(w[1].parameters.length, 2);
  assert.equal(w[1].columns_metadata.amount.label, 'Net sales');
  assert.ok(w.slice(1).every((x) => x.visibility === 'private' && x.rb === ME && x.source === 'manual'));
  assert.deepEqual(w[2].layout, { x: 7, y: 1, w: 12, h: 5 }, 'a size is kept inside the page');
  assert.equal(w[3].answer, 'Reorder **Tee 1**.');
});
await check('a column is labelled as a record only when its values are this company\'s', async () => {
  const r = await one("select columns_metadata as m from silo_chat_saved_reports where title = 'Orders by PO'");
  assert.deepEqual(r.m, { po_name: { record: 'po' } }, 'the PO column is; the claimed vendor column is another company\'s and is not');
  assert.deepEqual(saved.record_columns, { po_name: 'po' });
});
await check('a retry with the same key gives back the first dashboard', async () => {
  const before = await count('dashboards');
  const again = await save(board(), { key: 'k1' });
  assert.deepEqual([again.replayed, again.dashboard_id], [true, saved.dashboard_id]);
  assert.equal(await count('dashboards'), before);
  assert.equal((await one("select count(*)::int as n from silo_api_writes where kind = 'dashboard'")).n, 1);
});
await check('one bad part and nothing is saved, not even the write', async () => {
  const before = [await count('dashboards'), await count('silo_chat_saved_reports'), await count('dashboard_widgets'), await count('silo_api_writes')];
  const wide = await query({ sql: 'select product, po_name, amount from orders' });
  const none = await query({ sql: 'select product from orders where amount < 0' });
  const twice = await query({ sql: 'select product, amount, amount from orders limit 3' });
  const matesOwn = await query({ sql: 'select amount from orders limit 2' }, G.mate);
  const b = board();
  const rep = (q) => ({ reports: [b.reports[0], { query_id: q, title: 'Second' }], tiles: [b.tiles[1], { ...b.tiles[2], report: 1 }] });
  await assert.rejects(save(board({ tiles: [...b.tiles, { report: 0, title: 'x', visual_type: 'pie' }] })), /tile 5 has no visual/);
  await assert.rejects(save(board({ tiles: [...b.tiles, { report: 9, title: 'x', visual_type: 'bar' }] })), /names no query/);
  await assert.rejects(save(board({ tiles: [{ ...b.tiles[1], visual_type: 'answer' }] })), /snapshot over a query/);
  await assert.rejects(save(board(rep(none.query_id))), /has not returned any rows/);
  await assert.rejects(save(board(rep(twice.query_id))), /two columns with the same name/);
  await assert.rejects(save(board(rep(matesOwn.query_id))), /unknown_query/);
  await assert.rejects(save(board({ ...rep(wide.query_id), tiles: [{ ...b.tiles[2], report: 1, visual_type: 'bar' }] })), /1000 rows or more/);
  await assert.rejects(save(board({ name: ' ' })), /the name must be/);
  assert.deepEqual([await count('dashboards'), await count('silo_chat_saved_reports'), await count('dashboard_widgets'), await count('silo_api_writes')], before);
  const paged = await save(board(rep(wide.query_id)));
  assert.equal(paged.saved, true, 'a table pages, so it may hold more');
});
await check('who may save: the permission, an open connection, a member, inside the cap', async () => {
  await assert.rejects(save(board(), { grant: G.reads }), /insufficient_scope/);
  await assert.rejects(save(board(), { grant: G.paused }), /writes_paused/);
  await assert.rejects(save(board(), { grant: G.mate }), /unknown_query/);
  await assert.rejects(save(board(), { settings: { cap: 1 } }), /write_cap_reached/);
  await db.query("insert into switched_off values ($1, 'edit_dashboard')", [ME]);
  await assert.rejects(save(board()), /turned off for you/);
  await db.exec('delete from switched_off');
  await db.query('delete from entity_memberships where user_id = $1 and entity_id = $2', [ME, A]);
  await assert.rejects(save(board()), /not_a_member/);
  await db.query("insert into entity_memberships values ($1, $2, 'admin')", [A, ME]);
});

// ── U ────────────────────────────────────────────────────────────────────
await check('its own untouched dashboard is updated in place, and the old reports go', async () => {
  const before = [await count('dashboards'), await count('silo_chat_saved_reports')];
  const u = await save(board({ name: 'Orders v2' }), { id: saved.dashboard_id });
  assert.deepEqual([u.dashboard_id, u.updated, u.saved_beside], [saved.dashboard_id, true, null]);
  assert.deepEqual([await count('dashboards'), await count('silo_chat_saved_reports')], before);
  assert.equal((await one('select name from dashboards where id = $1', [saved.dashboard_id])).name, 'Orders v2');
  assert.equal((await one('select count(*)::int as n from dashboard_widgets where dashboard_id = $1', [saved.dashboard_id])).n, 4);
});
await check('a report used somewhere else stays when the dashboard is updated', async () => {
  const s = await save(board({ name: 'Emailed' }));
  const r = (await one("select report_id as id from dashboard_widgets where dashboard_id = $1 and visual_type = 'line'", [s.dashboard_id])).id;
  await db.query('insert into report_email_schedules(report_id) values ($1)', [r]);
  assert.equal((await save(board({ name: 'Emailed' }), { id: s.dashboard_id })).updated, true);
  assert.equal((await all('select 1 from silo_chat_saved_reports where id = $1', [r])).length, 1);
});
await check('one a person edited or shared is left alone and the new one saved beside it', async () => {
  const beside = async (change, why) => {
    const s = await save(board({ name: 'Mine' }));
    await db.query(change, [s.dashboard_id]);
    const u = await save(board({ name: 'New' }), { id: s.dashboard_id });
    assert.match(u.saved_beside || '', why, change);
    assert.notEqual(u.dashboard_id, s.dashboard_id);
    assert.equal((await one('select name from dashboards where id = $1', [s.dashboard_id])).name, 'Mine');
  };
  await beside("update dashboards set description = 'mine now' where id = $1", /edited/);
  await beside("update dashboard_widgets set title = 'Mine' where dashboard_id = $1 and visual_type = 'line'", /edited/);
  await beside("delete from dashboard_widgets where dashboard_id = $1 and visual_type = 'answer'", /edited/);
  await beside("update silo_chat_saved_reports set title = 'Mine' where id in (select report_id from dashboard_widgets where dashboard_id = $1)", /edited/);
  await beside("update dashboards set visibility = 'company', updated_at = updated_at where id = $1", /shared/);
  await assert.rejects(save(board(), { grant: G.mate, id: saved.dashboard_id }), /not one of your dashboards|unknown_query/);
});

await check('consent offers the permission and both paths are open', async () => {
  const consent = (await one("select pg_get_functiondef('public.silo_api_consent(text,text[])'::regprocedure) as d")).d;
  assert.ok(consent.includes("'reports:write'"));
  for (const p of ['silo_api_save_dashboard', 'silo_api_kept_queries', 'silo_api_query', 'silo_api_list_operations', 'silo_api_mark_po_email_sent']) {
    await db.query("select set_config('request.path', $1, false)", [`/rpc/${p}`]);
    assert.equal((await one('select public.silo_api_path_allowed() as p')).p, true, p);
  }
});
console.log(`\n${passed} checks passed`);
await db.close();
