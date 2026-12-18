// The operation runner (20261219020000), applied on PGlite over the catalog
// (20261219010000) and a stub of the production tables it builds on.
//
// What it is for:
//   1. A catalog row is approved by ITS gate, for the signed-in person, in their
//      active workspace, only while it is on and owes nothing.
//   2. Nobody but the database can ask that question for someone else.
//   3. A row cannot be switched on unless the service it names is real, callable
//      by a signed-in person, not a runner internal, and takes its arguments.
//
// Mutations (SILO_OPERATION_RUNNER_MUTATION):
//   anyuser        the may-run question answers for a user who is not signed in
//   nomember       membership of the workspace is not checked
//   anycompany     the active workspace is not checked
//   gateskipped    the row's gate is not run
//   owedruns       a row that owes a safeguard is approved
//   fakeservice    a function that does not exist is accepted
//   internalok     a runner internal is accepted as a service
//   argunchecked   an input the function does not take is accepted
//   fixedwins      a fixed edge argument may collide with a card input
//   nocatalogarm   silo_action_authority_ok does not know catalog_gate
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';
import { readSharedText } from '../lib/shared-file-fragments.mjs';

const ROOT = new URL('../../', import.meta.url);
const CATALOG = new URL('supabase/migrations/20261219010000_silo_operation_catalog.sql', ROOT);
const RUNNER = new URL('supabase/migrations/20261219020000_silo_operation_runner.sql', ROOT);

const MUT = process.env.SILO_OPERATION_RUNNER_MUTATION || '';
const MUTS = ['anyuser', 'nomember', 'anycompany', 'gateskipped', 'owedruns', 'fakeservice', 'internalok', 'argunchecked', 'fixedwins', 'nocatalogarm'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);
function mutate(sql) {
  const swap = (from, to) => {
    if (!sql.includes(from)) throw new Error(`mutation ${MUT} could not find its target`);
    sql = sql.replace(from, to);
  };
  if (MUT === 'anyuser') swap('or p_user is distinct from auth.uid() then', 'then');
  if (MUT === 'nomember') swap('  if not exists (select 1 from public.entity_memberships m\n', '  if false and not exists (select 1 from public.entity_memberships m\n');
  if (MUT === 'anycompany') swap('  if p_company is distinct from public.active_company_id() then\n    return false;', '  if false then\n    return false;');
  if (MUT === 'gateskipped') swap("  execute format('select coalesce(public.%I(), false)', r.gate) into v_ok;\n  return coalesce(v_ok, false);", '  return true;');
  if (MUT === 'owedruns') swap("\n     or cardinality(r.safeguards) > 0 then", ' then');
  if (MUT === 'fakeservice') swap('    if v_fn is null or (select count(*)', '    if false and (select count(*)');
  if (MUT === 'internalok') swap("\n       or new.service_ref ~ '^(silo_action_|silo_operation_|silo_bg_|silo_delegate_|silo_api_)' then", ' then');
  if (MUT === 'argunchecked') swap("      if not (v_key = any (coalesce(v_args, '{}'::text[]))) then", '      if false then');
  if (MUT === 'fixedwins') swap('    if new.service_args ? v_key then', '    if false then');
  if (MUT === 'nocatalogarm') swap("           when 'catalog_gate'         then public.silo_operation_may_run(p_user, p_company, p_capability)\n", '');
  return sql;
}

const db = new PGlite();
const CO = 'cccccccc-0000-4000-8000-000000000001';
const OTHER = 'cccccccc-0000-4000-8000-000000000002';
const U1 = 'aaaaaaaa-0000-4000-8000-000000000001'; // member, holds the gates
const U2 = 'aaaaaaaa-0000-4000-8000-000000000002'; // member, holds none
const U3 = 'aaaaaaaa-0000-4000-8000-000000000003'; // holds the gates, not a member
const REC = 'dddddddd-0000-4000-8000-000000000001';

const as = async (uid, company = CO) => {
  await db.exec('reset role;');
  await db.query("select set_config('request.jwt.claims', $1, false)", [uid ? JSON.stringify({ sub: uid, role: 'authenticated', co: company }) : '']);
  await db.exec(uid ? 'set role authenticated;' : 'set role anon;');
};
const asOwner = async () => { await db.exec('reset role;'); await db.query("select set_config('request.jwt.claims', '', false)"); };
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const refused = async (sql, params = []) => { try { await db.query(sql, params); return false; } catch (e) { return e.message; } };

const GATES = ['can_manage_journal_entries', 'is_exec_or_owner', 'is_owner_admin_of_active_company', 'can_approve_seo_tasks',
  'current_user_can_manage_payment_requests', 'can_approve_affiliate_commissions', 'current_user_can_manage_comp_requests',
  'can_manage_client_invoices', 'can_manage_affiliate_programs'];
const AUTH_FNS = ['silo_api_may_set_po_status', 'silo_action_may_create_tracker_issue', 'silo_action_may_edit_payment_request',
  'silo_action_may_call_connection_tool', 'silo_action_may_send_affiliate_outreach', 'silo_action_may_send_affiliate_message'];

await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls; create role silo_integration;
create schema auth;
grant usage on schema auth to anon, authenticated, service_role, silo_integration;
grant usage on schema public to anon, authenticated, service_role, silo_integration;
create function public.silo_api_claims() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(public.silo_api_claims() ->> 'sub', '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as $$ select nullif(public.silo_api_claims() ->> 'co', '')::uuid $$;
create function public.silo_api_grant() returns table (company_entity_id uuid, scopes text[]) language sql stable as $$
  select null::uuid, '{}'::text[] where false $$;
create function public.silo_api_path_allowed() returns boolean language sql stable as $$ select false $$;
${GATES.map((g) => `create function public.${g}() returns boolean language sql stable security definer set search_path = '' as $$ select auth.uid() in ('${U1}'::uuid, '${U3}'::uuid) $$;`).join('\n')}
create function public.is_admin_user() returns boolean language sql stable as $$ select true $$;
${AUTH_FNS.map((f) => `create function public.${f}(uuid, uuid, uuid) returns boolean language sql stable as $$ select true $$;`).join('\n')}
create function public.silo_action_may_edit_work_record(uuid, uuid, uuid, text) returns boolean language sql stable as $$ select true $$;
create table public.entity_memberships (id uuid primary key default gen_random_uuid(), entity_id uuid not null, user_id uuid not null, role text);
insert into public.entity_memberships (entity_id, user_id, role) values ('${CO}', '${U1}', 'admin'), ('${CO}', '${U2}', 'member'), ('${OTHER}', '${U3}', 'admin');
create table public.silo_action_capabilities (
  capability text primary key, noun text not null, authority text not null, target_table text,
  proof_kind text not null, needs_connection boolean not null default true, active boolean not null default true,
  created_at timestamptz not null default now(), follow_up jsonb, record_write jsonb,
  constraint silo_action_capabilities_authority_check check (authority = any (array['po_status','task_edit','local_only','payment_request_edit','connection_write','work_record_edit','affiliate_outreach','affiliate_message'])),
  constraint silo_action_capabilities_proof_check check (proof_kind = any (array['send','record','none'])));
alter table public.silo_action_capabilities enable row level security;
create policy read_all on public.silo_action_capabilities for select to authenticated using (true);
grant select on public.silo_action_capabilities to authenticated;
insert into public.silo_action_capabilities (capability, noun, authority, proof_kind, needs_connection, active)
  values ('create_silo_task', 'task', 'local_only', 'record', false, true);
-- Services an operation may name, and one it may not.
create table public.demo_tags (id uuid primary key, tag text);
create function public.demo_tag(p_product uuid, p_tag text, p_note text default null) returns int language sql as $$ select 1 $$;
grant execute on function public.demo_tag(uuid, text, text) to authenticated;
create function public.demo_private(p_tag text) returns int language sql as $$ select 1 $$;
revoke all on function public.demo_private(text) from public, authenticated;
create function public.silo_action_demo(p_tag text) returns int language sql as $$ select 1 $$;
grant execute on function public.silo_action_demo(text) to authenticated;
`);

const run = async (file) => {
  const sql = file === RUNNER ? mutate(await readFile(file, 'utf8')) : await readFile(file, 'utf8');
  await asOwner();
  for (const s of splitSqlStatements(sql)) if (s.text.trim()) await db.exec(s.text);
};

// A row switched on as an operation, by the same update an admin migration
// would run. Returns the refusal message, or false when it was accepted.
const OP = {
  suite: 'Inventory', label: 'Tag a product', verb: 'save', press: 'person', catalog_state: 'card',
  service_kind: 'rpc', service_ref: 'demo_tag', service_args: {}, target_table: 'demo_tags', gate: 'is_owner_admin_of_active_company',
  inputs: { type: 'object', properties: { p_tag: { type: 'string', title: 'Tag' }, p_note: { type: 'string' } }, required: ['p_tag'], target_arg: 'p_product' },
};
const switchOn = async (capability, over = {}) => {
  await asOwner();
  const r = { ...OP, ...over };
  return refused(`insert into public.silo_action_capabilities
      (capability, noun, authority, target_table, proof_kind, needs_connection, active, suite, label, verb, press,
       catalog_state, service_kind, service_ref, service_args, inputs, gate, safeguards)
    values ($1, 'product', $2, $3, 'none', false, true, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13, $14)
    on conflict (capability) do update set active = true, authority = excluded.authority, target_table = excluded.target_table,
      service_kind = excluded.service_kind, service_ref = excluded.service_ref, service_args = excluded.service_args,
      inputs = excluded.inputs, gate = excluded.gate, safeguards = excluded.safeguards, catalog_state = 'card'`,
  [capability, r.authority || 'catalog_gate', r.target_table, r.suite, r.label, r.verb, r.press, r.catalog_state,
    r.service_kind, r.service_ref, JSON.stringify(r.service_args), JSON.stringify(r.inputs), r.gate, r.safeguards || []]);
};
const mayRun = async (uid, capability, company = CO, asked = uid) => {
  await as(asked, company);
  await db.exec('reset role;'); // the definer's own question, as approval asks it
  return (await one('select public.silo_action_authority_ok($1, $2, $3, $4, null) ok', [uid, company, capability, REC])).ok;
};

test('applies over the catalog cleanly, and again', async () => {
  await run(CATALOG);
  await run(RUNNER);
  await run(RUNNER);
  const { n } = await one("select count(*)::int n from public.silo_action_capabilities where active and service_kind in ('rpc','edge')");
  assert.equal(n, 0, 'nothing is switched on by the migration');
});

test('a real service with the arguments it declares can be switched on', async () => {
  assert.equal(await switchOn('tag_demo'), false);
  assert.equal(await switchOn('ping_demo', { service_kind: 'edge', service_ref: 'demo-ping', service_args: { action: 'ping' },
    target_table: null, inputs: { type: 'object', properties: { note: { type: 'string' } } } }), false);
});

test('a row is only switched on with a real, callable, non-internal service', async () => {
  assert.match(await switchOn('x1', { service_ref: 'demo_tagg' }), /not one function/, 'a typo');
  assert.match(await switchOn('x2', { service_ref: 'demo_private', inputs: { type: 'object', properties: { p_tag: { type: 'string' } } }, target_table: null }), /cannot call/, 'not callable by a person');
  assert.match(await switchOn('x3', { service_ref: 'silo_action_demo', inputs: { type: 'object', properties: { p_tag: { type: 'string' } } }, target_table: null }), /not a service/, 'a runner internal');
  assert.match(await switchOn('x4', { inputs: { ...OP.inputs, properties: { ...OP.inputs.properties, p_amount: { type: 'number' } } } }), /no argument p_amount/, 'an argument the function does not take');
  assert.match(await switchOn('x5', { service_args: { action: 'void' } }), /no fixed arguments/, 'rpc takes no fixed arguments');
  assert.match(await switchOn('x6', { service_kind: 'edge', service_ref: 'silo-action-run', target_table: null, inputs: { type: 'object' } }), /not an edge function/, 'the runner itself');
  assert.match(await switchOn('x7', { service_kind: 'edge', service_ref: 'demo-ping', service_args: { note: 'x' }, target_table: null,
    inputs: { type: 'object', properties: { note: { type: 'string' } } } }), /overridden/, 'a fixed argument shadowing an input');
  assert.match(await switchOn('x8', { authority: 'local_only' }), /catalog gate/, 'not judged by its gate');
  assert.match(await switchOn('x9', { inputs: { ...OP.inputs, required: ['p_who'] } }), /required input/, 'undeclared required');
  assert.match(await switchOn('x10', { inputs: { ...OP.inputs, properties: { p_tag: { type: 'object' } } } }), /type SILO cannot check/);
  assert.ok(await switchOn('x11', { safeguards: ['owed'] }), 'a row that owes a safeguard stays off (catalog rule)');
});

test('approval asks the row\'s gate, for the signed-in member, in their workspace', async () => {
  assert.equal(await mayRun(U1, 'tag_demo'), true, 'member who holds the gate');
  assert.equal(await mayRun(U2, 'tag_demo'), false, 'member without the gate');
  assert.equal(await mayRun(U3, 'tag_demo'), false, 'holds the gate, not a member here');
  assert.equal(await mayRun(U1, 'tag_demo', CO, U2), false, 'asked about someone other than the signed-in person');
  assert.equal(await mayRun(U2, 'tag_demo', CO, U1), false, 'a gate-holder signed in cannot vouch for another member');
  assert.equal(await mayRun(U1, 'tag_demo', CO, null), false, 'asked with nobody signed in (the background runner)');
  await as(U1, OTHER); await db.exec('reset role;');
  assert.equal((await one('select public.silo_action_authority_ok($1, $2, $3, $4, null) ok', [U1, CO, 'tag_demo', REC])).ok, false, 'a workspace that is not their active one');
  assert.equal(await mayRun(U2, 'ping_demo'), false, 'gate still judged on a gateless-looking row');
  await asOwner();
  await db.query("update public.silo_action_capabilities set gate = null where capability = 'ping_demo'");
  assert.equal(await mayRun(U2, 'ping_demo'), true, 'no gate: any member, and the service decides');
  assert.equal(await mayRun(U3, 'ping_demo'), false, 'no gate still needs a member of this workspace');
});

test('a switched-off or owing row is never approved', async () => {
  await asOwner();
  await db.query("update public.silo_action_capabilities set active = false where capability = 'tag_demo'");
  assert.equal(await mayRun(U1, 'tag_demo'), false, 'off');
  await db.query("update public.silo_action_capabilities set active = true where capability = 'tag_demo'");
  // The catalog forbids an active row with a safeguard owed; the question
  // refuses one on its own too, so the two rules do not lean on each other.
  await db.exec('alter table public.silo_action_capabilities drop constraint silo_operation_safeguards_first');
  await db.query("update public.silo_action_capabilities set safeguards = '{owed}' where capability = 'tag_demo'");
  assert.equal(await mayRun(U1, 'tag_demo'), false, 'owes a safeguard');
  await db.query("update public.silo_action_capabilities set safeguards = '{}' where capability = 'tag_demo'");
  await db.exec("alter table public.silo_action_capabilities add constraint silo_operation_safeguards_first check (not active or cardinality(safeguards) = 0)");
  assert.equal(await mayRun(U1, 'tag_demo'), true);
});

test('only the database can ask the question; older arms are unchanged', async () => {
  await asOwner();
  for (const role of ['anon', 'authenticated']) {
    const { ok } = await one("select has_function_privilege($1, 'public.silo_operation_may_run(uuid,uuid,text)', 'execute') ok", [role]);
    assert.equal(ok, false, `${role} cannot call it`);
  }
  assert.equal((await one("select public.silo_action_authority_ok($1, $2, 'create_silo_task', null, null) ok", [U2, CO])).ok, true);
});

test('the verify fragment reads OK', async () => {
  const verify = await readSharedText('verify');
  const at = verify.indexOf('-- ── The operation runner (20261219020000) ──');
  assert.ok(at >= 0, 'fragment present');
  const sql = verify.slice(at).split(/;\s*\n/)[0];
  await asOwner();
  const row = await one(sql);
  assert.equal(row.silo_operation_runner, 'OK');
});
