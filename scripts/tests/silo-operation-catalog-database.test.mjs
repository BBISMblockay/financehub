// 20261219010000_silo_operation_catalog.sql on real PostgreSQL (PGlite).
//
// What it is for: one row per SILO operation, and the rules that make it safe
// to generate the Beacon canvas, the MCP tool list and background prep from
// those rows -- above all, that a declared row can never be run by any path
// that exists today, and that money is always a person's press.
//
// Mutations (SILO_OPERATION_CATALOG_MUTATION=<name>, CI requires a FAIL each):
//   declaredactive   a declared (non-card) row may be switched active
//   agentmoney       a money row may be pressed by an agent
//   agentwrites      an agent may run a save on its own
//   broadgate        is_admin_user is accepted as a gate
//   gatetypo         a gate naming no function is accepted
//   moneynogate      a money row may name no gate
//   listnogrant      list_operations answers without a live grant
//   gateignored      the canvas read reports every row allowed, gate or not
//   safeguardactive  a row that still owes a safeguard may be switched on
//   safeguardrun     the canvas read calls a row with a safeguard owed runnable
//   readsnotrun      a read Beacon answers is reported as not runnable
//   viewerwrites     a read-only member is offered writes
//   switchignored    an action switched off for the caller is still offered
//   listswitchignored list_operations lists an action switched off for the connected person
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';
import { TOOLS } from '../../supabase/functions/mcp/handler.mjs';

const ROOT = new URL('../../', import.meta.url);
const MIGRATION = new URL('supabase/migrations/20261219010000_silo_operation_catalog.sql', ROOT);
const VERIFY = new URL('supabase/verify_v2_schema.d/silo_operation_catalog.sql', ROOT);

const MUT = process.env.SILO_OPERATION_CATALOG_MUTATION || '';
const MUTS = ['declaredactive', 'agentmoney', 'agentwrites', 'broadgate', 'gatetypo', 'moneynogate', 'listnogrant', 'gateignored', 'safeguardactive', 'safeguardrun', 'readsnotrun', 'viewerwrites', 'switchignored', 'listswitchignored'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);
function mutate(sql) {
  const swap = (from, to) => {
    if (!sql.includes(from)) throw new Error(`mutation ${MUT} could not find its target`);
    sql = sql.split(from).join(to);
  };
  if (MUT === 'declaredactive') swap("check (not active or catalog_state = 'card')", 'check (true)');
  if (MUT === 'agentmoney') swap("check (not (money or verb in ('approve', 'post', 'reverse')) or press = 'person_only')", 'check (true)');
  if (MUT === 'agentwrites') swap("check (press <> 'agent' or verb in ('read', 'prepare', 'monitor'))", 'check (true)');
  if (MUT === 'broadgate') swap("gate not in ('is_admin_user', 'is_admin', 'is_authenticated_user', 'is_active_user')", 'true');
  if (MUT === 'gatetypo') swap("  if v_fn is null then\n    raise exception 'gate % is not a function", "  if false then\n    raise exception 'gate % is not a function");
  if (MUT === 'moneynogate') swap('check (not money or gate is not null)', 'check (true)');
  if (MUT === 'listnogrant') swap("     and exists (select 1 from public.silo_api_grant())\n", '');
  if (MUT === 'safeguardactive') swap('check (not active or cardinality(safeguards) = 0)', 'check (true)');
  // The guard sits mid-expression -- `runnable := allowed and cardinality(...) = 0`
  // continues on the next line -- so the pattern must not expect a semicolon.
  if (MUT === 'safeguardrun') swap('allowed and cardinality(r.safeguards) = 0\n', 'allowed\n');
  if (MUT === 'readsnotrun') swap(" or (r.catalog_state = 'tool' and r.service_kind = 'read'))", ')');
  if (MUT === 'gateignored') swap("      execute format('select coalesce(public.%I(), false)', r.gate) into v_ok;", '      v_ok := true;');
  return sql;
}

const db = new PGlite();
const U1 = 'aaaaaaaa-0000-4000-8000-000000000001'; // holds the money gates
const U2 = 'aaaaaaaa-0000-4000-8000-000000000002'; // holds none

const as = async (uid, extra = {}) => {
  await db.exec('reset role;');
  await db.query("select set_config('request.jwt.claims', $1, false)", [uid ? JSON.stringify({ sub: uid, role: 'authenticated', ...extra }) : '']);
  await db.exec(uid ? 'set role authenticated;' : 'set role anon;');
};
const asOwner = async () => { await db.exec('reset role;'); await db.query("select set_config('request.jwt.claims', '', false)"); };
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const all = async (sql, params = []) => (await db.query(sql, params)).rows;
const refused = async (sql, params = []) => { try { await db.query(sql, params); return false; } catch (e) { return e.message; } };

const GATES = ['po_builder_can_write', 'can_manage_journal_entries', 'is_exec_or_owner', 'is_owner_admin_of_active_company', 'can_approve_seo_tasks',
  'current_user_can_manage_payment_requests', 'can_approve_affiliate_commissions', 'current_user_can_manage_comp_requests',
  'can_manage_client_invoices', 'can_manage_affiliate_programs'];

// The 19 card capabilities production holds (read live 2026-12-18), with the
// columns and constraints the migration builds on.
const CARDS = [
  ['call_connected_tool', 'connection_write', null, 'record', true, false],
  ['create_silo_task', 'local_only', null, 'record', false, false],
  ['create_tracker_issue', 'task_edit', 'launch_tasks', 'record', true, false],
  ['file_invoice_as_payment_request', 'local_only', null, 'none', false, false],
  ['send_affiliate_message', 'affiliate_message', 'affiliate_messages', 'send', true, false],
  ['send_affiliate_outreach', 'affiliate_outreach', 'affiliate_outreach_drafts', 'send', true, false],
  ['send_po_email', 'po_status', 'po_headers', 'send', true, false],
  ['set_ad_idea_status', 'work_record_edit', 'ad_ideas', 'none', false, true],
  ['set_booking_status', 'work_record_edit', 'shipment_bookings', 'none', false, true],
  ['set_concept_status', 'work_record_edit', 'product_concepts', 'none', false, true],
  ['set_launch_priority', 'work_record_edit', 'launch_calendar', 'none', false, true],
  ['set_launch_status', 'work_record_edit', 'launch_calendar', 'none', false, true],
  ['set_marketing_item_priority', 'work_record_edit', 'launch_channel_items', 'none', false, true],
  ['set_marketing_test_status', 'work_record_edit', 'marketing_tests', 'none', false, true],
  ['set_payment_request_state', 'payment_request_edit', 'payment_requests', 'none', false, true],
  ['set_po_status', 'po_status', 'po_headers', 'none', false, true],
  ['set_request_status', 'work_record_edit', 'mail_items', 'none', false, true],
  ['set_task_priority', 'task_edit', 'launch_tasks', 'none', false, true],
  ['set_task_stage', 'task_edit', 'launch_tasks', 'none', false, true],
];

await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls; create role silo_integration;
create schema auth;
grant usage on schema auth to anon, authenticated, service_role, silo_integration;
grant usage on schema public to anon, authenticated, service_role, silo_integration;
create function public.silo_api_claims() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(public.silo_api_claims() ->> 'sub', '')::uuid $$;
create function public.silo_api_grant() returns table (company_entity_id uuid, scopes text[]) language sql stable as $$
  select null::uuid, '{}'::text[] where coalesce(public.silo_api_claims() ->> 'client_id', '') <> '' $$;
create function public.silo_api_path_allowed() returns boolean language sql stable as $$ select false $$;
${GATES.map((g) => `create function public.${g}() returns boolean language sql stable security definer set search_path = '' as $$ select auth.uid() = '${U1}'::uuid $$;`).join('\n')}
create function public.is_admin_user() returns boolean language sql stable as $$ select true $$;
create table public.entity_memberships (id uuid primary key default gen_random_uuid(), entity_id uuid not null, user_id uuid not null, role text not null);
alter table public.entity_memberships enable row level security;
create policy own_rows on public.entity_memberships for select to authenticated using (user_id = auth.uid());
grant select on public.entity_memberships to authenticated;
create function public.active_company_id() returns uuid language sql stable as $$ select nullif(public.silo_api_claims() ->> 'co', '')::uuid $$;
create table public.test_switched_off (user_id uuid not null, capability text not null);
grant select on public.test_switched_off to authenticated;
create function public.silo_operation_switched_off(p_user uuid, p_company uuid, p_capability text) returns boolean language sql stable security definer set search_path = '' as $$ select exists (select 1 from public.test_switched_off t where t.user_id = p_user and t.capability = p_capability) $$;
create function public.silo_operation_off_for_me() returns setof text language sql stable as $$ select capability from public.test_switched_off where user_id = auth.uid() $$;
create function public.not_boolean_gate() returns text language sql stable as $$ select 'x' $$;
create table public.silo_action_capabilities (
  capability text primary key, noun text not null, authority text not null, target_table text,
  proof_kind text not null, needs_connection boolean not null default true, active boolean not null default true,
  created_at timestamptz not null default now(), follow_up jsonb, record_write jsonb,
  constraint silo_action_capabilities_authority_check check (authority = any (array['po_status','task_edit','local_only','payment_request_edit','connection_write','work_record_edit','affiliate_outreach','affiliate_message'])),
  constraint silo_action_capabilities_proof_check check (proof_kind = any (array['send','record','none'])));
alter table public.silo_action_capabilities enable row level security;
create policy read_all on public.silo_action_capabilities for select to authenticated using (true);
grant select on public.silo_action_capabilities to authenticated;
`);
for (const [cap, auth, table, proof, conn, rw] of CARDS) {
  await db.query(`insert into public.silo_action_capabilities (capability, noun, authority, target_table, proof_kind, needs_connection, active, record_write)
    values ($1, $1, $2, $3, $4, $5, true, $6::jsonb)`, [cap, auth, table, proof, conn, rw ? JSON.stringify({ ask: 'Change it?', column: 'status', options: ['a'] }) : null]);
}

const raw = mutate(await readFile(MIGRATION, 'utf8'));
// 20261219043000 (Beacon tool-up): the page actions the catalog lacked, the
// rows whose service named a table, the canvas field edits. Mutations
// (SILO_CATALOG_GAPS_MUTATION=<name>, CI requires a FAIL each):
//   tablerpc     a row names a table as the function it calls
//   gapsactive   a gap row arrives switched on
//   fieldspage   a field edit the canvas runs stays marked as page-only
const GAPS_MUT = process.env.SILO_CATALOG_GAPS_MUTATION || '';
let gaps = await readFile(new URL('supabase/migrations/20261219043000_beacon_catalog_gaps.sql', ROOT), 'utf8');
const gapSwap = (from, to) => { if (!gaps.includes(from)) throw new Error(`mutation ${GAPS_MUT} is stale`); gaps = gaps.split(from).join(to); };
if (GAPS_MUT === 'tablerpc') gapSwap("('book_shipment', 'record_write', 'shipment_bookings', null)", "('book_shipment', 'rpc', 'shipment_bookings', null)");
else if (GAPS_MUT === 'gapsactive') gapSwap("'none', v.conn, false,", "'none', v.conn, v.k = 'create_ad_idea',");
else if (GAPS_MUT === 'fieldspage') gapSwap("update public.silo_action_capabilities set catalog_state = 'canvas'\nwhere service_kind = 'reviewed_field'", "update public.silo_action_capabilities set catalog_state = 'page'\nwhere service_kind = 'reviewed_field'");
else if (GAPS_MUT) throw new Error(`unknown mutation ${GAPS_MUT}`);
// 20261219050000: a read-only member is offered reads only.
let viewer = await readFile(new URL('supabase/migrations/20261219050000_catalog_viewer_reads_only.sql', ROOT), 'utf8');
// 20261219050000 replaces the catalog read, so a mutation of that read must
// reach this copy too, or it tests a function that no longer runs.
const VIEWER_COPIES = {
  safeguardrun: ['allowed and cardinality(r.safeguards) = 0\n', 'allowed\n'],
  readsnotrun: [" or (r.catalog_state = 'tool' and r.service_kind = 'read'))", ')'],
  gateignored: ["      execute format('select coalesce(public.%I(), false)', r.gate) into v_ok;", '      v_ok := true;'],
};
// 20261219061000 replaces it again (switched-off actions), so every mutation of
// the read reaches that copy too -- it is the one that runs.
let switches = await readFile(new URL('supabase/migrations/20261219061000_catalog_honours_switches.sql', ROOT), 'utf8');
const copyMut = (text, from, to, where) => {
  if (!text.includes(from)) throw new Error(`mutation ${MUT} could not find its target in ${where}`);
  return text.split(from).join(to);
};
if (VIEWER_COPIES[MUT]) {
  const [from, to] = VIEWER_COPIES[MUT];
  viewer = copyMut(viewer, from, to, '20261219050000');
  switches = copyMut(switches, from, to, '20261219061000');
}
if (MUT === 'viewerwrites') {
  const from = "and not (v_viewer and r.service_kind <> 'read')";
  viewer = copyMut(viewer, from, '', '20261219050000');
  switches = copyMut(switches, from, '', '20261219061000');
}
if (MUT === 'listnogrant') switches = copyMut(switches, 'cross join lateral (select g.company_entity_id from public.silo_api_grant() g limit 1) g', 'cross join lateral (select null::uuid as company_entity_id) g', '20261219061000');
if (MUT === 'listswitchignored') switches = copyMut(switches, "     and not public.silo_operation_switched_off(auth.uid(), g.company_entity_id, c.capability)\n", '', '20261219061000');
if (MUT === 'switchignored') switches = copyMut(switches, '\n      and not (r.capability = any(v_off))', '', '20261219061000');
// 20261219070000: the PO arrival and launch archive reviews run on the canvas,
// and the arrival offer carries the purchasing gate its save checks.
const onCanvas = await readFile(new URL('supabase/migrations/20261219070000_beacon_arrival_archive_on_canvas.sql', ROOT), 'utf8');
// 20261222210100: the connector's save_dashboard is an alias of edit_dashboard.
const saveAlias = await readFile(new URL('supabase/migrations/20261222210100_save_dashboard_catalog_alias.sql', ROOT), 'utf8');
const apply = async () => {
  await asOwner();
  for (const s of splitSqlStatements(raw)) if (s.text.trim()) await db.exec(s.text);
  for (const s of splitSqlStatements(gaps)) if (s.text.trim()) await db.exec(s.text);
  for (const s of splitSqlStatements(viewer)) if (s.text.trim()) await db.exec(s.text);
  for (const s of splitSqlStatements(switches)) if (s.text.trim()) await db.exec(s.text);
  for (const s of splitSqlStatements(onCanvas)) if (s.text.trim()) await db.exec(s.text);
  for (const s of splitSqlStatements(saveAlias)) if (s.text.trim()) await db.exec(s.text);
};

test('applies cleanly, and again (the rebuild re-runs it)', async () => {
  await apply();
  await apply();
  const { n } = await one('select count(*)::int n from public.silo_action_capabilities');
  assert.ok(n >= 70, `the whole catalog is declared (${n} rows)`);
});

test('the existing cards keep working exactly as before', async () => {
  await asOwner();
  const rows = await all('select capability, authority, active, catalog_state, press from public.silo_action_capabilities where capability = any($1)', [CARDS.map((c) => c[0])]);
  assert.equal(rows.length, CARDS.length);
  for (const r of rows) {
    assert.equal(r.active, true, `${r.capability} still active`);
    assert.equal(r.catalog_state, 'card');
    assert.equal(r.press, 'person', `${r.capability} still waits for a press`);
    assert.equal(r.authority, CARDS.find((c) => c[0] === r.capability)[1], 'authority untouched');
  }
});

test('no declared row is active, so no existing path can propose or run it', async () => {
  await asOwner();
  const { n } = await one("select count(*)::int n from public.silo_action_capabilities where catalog_state <> 'card' and active");
  assert.equal(n, 0);
  const err = await refused("update public.silo_action_capabilities set active = true where capability = 'tag_products'");
  assert.ok(err, 'switching a declared row on is refused');
});

test('money, approve, post and reverse are always a person\'s press', async () => {
  await asOwner();
  const bad = await all("select capability from public.silo_action_capabilities where (money or verb in ('approve','post','reverse')) and press <> 'person_only'");
  assert.deepEqual(bad, []);
  assert.ok(await refused("update public.silo_action_capabilities set press = 'agent' where capability = 'post_journal'"), 'an agent may not post');
  assert.ok(await refused("update public.silo_action_capabilities set press = 'person' where capability = 'approve_payment_request'"), 'money stays person_only');
  assert.ok(await refused("update public.silo_action_capabilities set press = 'agent' where capability = 'tag_products'"), 'an agent may not save on its own');
  assert.ok(await refused("update public.silo_action_capabilities set gate = null where capability = 'forward_bills'"), 'money names its gate');
});

test('a gate is a real, narrow, zero-argument boolean function', async () => {
  await asOwner();
  assert.ok(await refused("update public.silo_action_capabilities set gate = 'is_admin_user' where capability = 'post_journal'"), 'broad gate refused');
  assert.ok(await refused("update public.silo_action_capabilities set gate = 'can_manage_journal_entires' where capability = 'post_journal'"), 'typo refused');
  assert.ok(await refused("update public.silo_action_capabilities set gate = 'not_boolean_gate' where capability = 'post_journal'"), 'non-boolean refused');
  const bad = await all("select capability, gate from public.silo_action_capabilities where gate is not null and to_regprocedure('public.' || gate || '()') is null");
  assert.deepEqual(bad, []);
});

test('the canvas read judges each gate as the caller', async () => {
  await as(U1);
  const mine = Object.fromEntries((await all("select capability, allowed from public.silo_operation_catalog('canvas')")).map((r) => [r.capability, r.allowed]));
  await as(U2);
  const theirs = Object.fromEntries((await all("select capability, allowed from public.silo_operation_catalog('canvas')")).map((r) => [r.capability, r.allowed]));
  assert.equal(mine.approve_payment_request, true, 'the AP gate holder may');
  assert.equal(theirs.approve_payment_request, false, 'someone without it may not');
  assert.equal(theirs.post_journal, false);
  assert.equal(theirs.read_stock, true, 'a row with no gate is judged on its record');
  await as(U2);
  const reads = Object.fromEntries((await all("select capability, runnable from public.silo_operation_catalog('canvas')")).map((r) => [r.capability, r.runnable]));
  assert.equal(reads.read_stock, true, 'a read Beacon answers runs in place (review of #1850)');
  assert.equal(reads.ask_question, true);
  assert.equal(reads.draft_shipment_receipt, false, 'an MCP-only tool does not run on the canvas');
  assert.equal(reads.approve_payment_request, false);
  assert.equal(theirs.set_po_status, true);
  assert.ok(await refused("select * from public.silo_operation_catalog('everywhere')"), 'unknown surface refused');
  await as(null);
  assert.ok(await refused("select * from public.silo_operation_catalog('canvas')"), 'anon may not read it');
});

test('the arrival review is offered only to someone its save accepts; both reviews run in place', async () => {
  await as(U1);
  const buyer = Object.fromEntries((await all("select capability, allowed, runnable, catalog_state from public.silo_operation_catalog('canvas')")).map((r) => [r.capability, r]));
  await as(U2);
  const other = Object.fromEntries((await all("select capability, allowed, runnable from public.silo_operation_catalog('canvas')")).map((r) => [r.capability, r]));
  assert.equal(buyer.set_po_arrival.catalog_state, 'canvas');
  assert.equal(buyer.set_po_arrival.runnable, true, 'purchasing may');
  assert.equal(other.set_po_arrival.allowed, false, 'someone without PO Builder write is not offered it');
  assert.equal(buyer.archive_launch.catalog_state, 'canvas');
  assert.equal(other.archive_launch.runnable, true);
});

test('a read-only member is offered reads only, whatever the gate', async () => {
  const CO = 'cccccccc-0000-4000-8000-000000000001';
  const U3 = 'aaaaaaaa-0000-4000-8000-000000000003';
  await asOwner();
  await db.query('delete from public.entity_memberships');
  await db.query("insert into public.entity_memberships (entity_id, user_id, role) values ($1, $2, 'viewer'), ($1, $3, 'member')", [CO, U3, U2]);
  await as(U3, { co: CO });
  const v = await all("select capability, service_kind, allowed from public.silo_operation_catalog('canvas')");
  const writes = v.filter((r) => r.service_kind !== 'read');
  assert.ok(writes.length > 20 && writes.every((r) => r.allowed === false), 'a viewer is offered no write');
  assert.ok(v.some((r) => r.service_kind === 'read' && r.allowed), 'a viewer still reads');
  await as(U2, { co: CO });
  const m = Object.fromEntries((await all("select capability, allowed from public.silo_operation_catalog('canvas')")).map((r) => [r.capability, r.allowed]));
  assert.equal(m.set_po_status, true, 'a member keeps the writes');
  assert.equal(m.field_task_due_date, true);
  await as(U3, { co: 'cccccccc-0000-4000-8000-000000000002' });
  const elsewhere = Object.fromEntries((await all("select capability, allowed from public.silo_operation_catalog('canvas')")).map((r) => [r.capability, r.allowed]));
  assert.equal(elsewhere.set_po_status, true, 'viewer in one workspace is judged by the ACTIVE one');
  await asOwner();
  const frag = await readFile(new URL('supabase/verify_v2_schema.d/catalog_viewer_reads_only.sql', ROOT), 'utf8');
  assert.equal((await one(frag)).catalog_viewer_reads_only, 'OK', 'its verify fragment reads OK');
});

test('an action the workspace switched off for the caller is not offered, to them only', async () => {
  await asOwner();
  await db.query("insert into public.test_switched_off values ($1, 'set_po_status'), ($1, 'field_task_due_date')", [U2]);
  await as(U2);
  const off = Object.fromEntries((await all("select capability, allowed, runnable from public.silo_operation_catalog('canvas')")).map((r) => [r.capability, r]));
  await as(U1);
  const on = Object.fromEntries((await all("select capability, allowed from public.silo_operation_catalog('canvas')")).map((r) => [r.capability, r.allowed]));
  await asOwner();
  await db.query('delete from public.test_switched_off');
  assert.equal(off.set_po_status.allowed, false, 'switched off: not offered');
  assert.equal(off.set_po_status.runnable, false);
  assert.equal(off.field_task_due_date.allowed, false);
  assert.equal(on.field_task_due_date, true, 'someone else keeps it');
});

test('list_operations answers a live connection only, and lists no person\'s data', async () => {
  await as(U2);
  assert.equal((await all('select * from public.silo_api_list_operations()')).length, 0, 'no grant, nothing');
  await as(U2, { client_id: 'agent' });
  const rows = await all('select * from public.silo_api_list_operations()');
  assert.ok(rows.length >= 70);
  assert.ok(!Object.keys(rows[0]).includes('gate'), 'gate names are not handed out');
});

test('list_operations leaves out what is switched off for the connected person', async () => {
  await asOwner();
  await db.query("insert into public.test_switched_off values ($1, 'set_po_status')", [U2]);
  await as(U2, { client_id: 'agent' });
  const mine = (await all('select capability from public.silo_api_list_operations()')).map((r) => r.capability);
  await as(U1, { client_id: 'agent' });
  const theirs = (await all('select capability from public.silo_api_list_operations()')).map((r) => r.capability);
  await asOwner();
  await db.query('delete from public.test_switched_off');
  assert.ok(!mine.includes('set_po_status'), 'off for them: not listed');
  assert.ok(theirs.includes('set_po_status'), 'someone else still sees it');
});

test('every MCP tool is an alias of exactly one row', async () => {
  await asOwner();
  const rows = await all('select capability, mcp_aliases from public.silo_action_capabilities');
  for (const tool of TOOLS.map((t) => t.name).filter((n) => n !== 'list_operations')) {
    const owners = rows.filter((r) => (r.mcp_aliases || []).includes(tool)).map((r) => r.capability);
    assert.equal(owners.length, 1, `${tool} belongs to exactly one operation (found ${owners.join(', ') || 'none'})`);
  }
});

test('every page an operation names exists', async () => {
  await asOwner();
  for (const { capability, page_href } of await all('select capability, page_href from public.silo_action_capabilities where page_href is not null')) {
    const file = page_href.split('?')[0].replace(/^\//, '');
    assert.ok(existsSync(new URL(file, ROOT)), `${capability}: ${page_href}`);
  }
});

test('the verify fragment reads OK on the applied schema', async () => {
  await asOwner();
  // The test's stub path gate stands in for the real one, so give it the line.
  await db.exec("create or replace function public.silo_api_path_allowed() returns boolean language sql stable as $$ select current_setting('request.path', true) in ('/rpc/silo_api_list_operations') $$;");
  const sql = await readFile(VERIFY, 'utf8');
  const out = (await db.query(sql)).rows[0];
  assert.equal(Object.values(out)[0], 'OK');
});

test('mapped is not working: a row that owes a safeguard runs nowhere', async () => {
  await asOwner();
  const owed = await all("select capability from public.silo_action_capabilities where cardinality(safeguards) > 0");
  for (const k of ['confirm_receiving', 'send_customer_invoice', 'approve_payment_request']) {
    assert.ok(owed.some((r) => r.capability === k), `${k} carries its safeguard`);
  }
  // Even made a card, a row with a safeguard left cannot be switched on.
  assert.ok(await refused("update public.silo_action_capabilities set catalog_state = 'card', active = true where capability = 'confirm_receiving'"));
  // And the canvas never offers it in place, even to someone who passes its gate.
  await asOwner();
  await db.exec("update public.silo_action_capabilities set catalog_state = 'canvas' where capability = 'confirm_receiving'");
  await as(U1);
  const r = await one("select runnable, safeguards from public.silo_operation_catalog('canvas') where capability = 'confirm_receiving'");
  assert.equal(r.runnable, false);
  assert.ok(r.safeguards.length > 0);
  const live = await one("select runnable from public.silo_operation_catalog('canvas') where capability = 'field_task_due_date'");
  assert.equal(live.runnable, true, 'an in-place handler with nothing owed runs');
  await asOwner();
  await db.exec("update public.silo_action_capabilities set catalog_state = 'page' where capability = 'confirm_receiving'");
});

test('every Beacon in-place field handler is a catalog row', async () => {
  await asOwner();
  const src = await readFile(new URL('v2/beacon-reviewed-fields.mjs', ROOT), 'utf8');
  const body = src.split('const RULES = Object.freeze({')[1].split('\n});')[0];
  const rules = [...body.matchAll(/^  ([a-z_]+): Object\.freeze/gm)].map((m) => m[1]);
  assert.ok(rules.length >= 2, 'found the rules');
  const rows = await all("select service_ref from public.silo_action_capabilities where service_kind = 'reviewed_field'");
  for (const rule of rules) assert.ok(rows.some((r) => r.service_ref === rule), `${rule} has a catalog row`);
});

test('a card inserted the old way (another branch\'s migration) still applies', async () => {
  await asOwner();
  await db.exec(`insert into public.silo_action_capabilities (capability, noun, authority, target_table, proof_kind, needs_connection, active)
    values ('set_later_status', 'later thing status', 'work_record_edit', 'launch_tasks', 'none', false, true)`);
  const r = await one("select label, verb, press, catalog_state, active from public.silo_action_capabilities where capability = 'set_later_status'");
  assert.deepEqual(r, { label: 'later thing status', verb: 'save', press: 'person', catalog_state: 'card', active: true });
  await db.exec("delete from public.silo_action_capabilities where capability = 'set_later_status'");
});

test('only active card rows are runnable, even with no safeguards', async () => {
  await asOwner();
  await db.exec("update public.silo_action_capabilities set active = false where capability = 'create_silo_task'");
  try {
    await as(U1);
    assert.equal((await one("select runnable from public.silo_operation_catalog('canvas') where capability = 'create_silo_task'")).runnable, false);
  } finally {
    await asOwner();
    await db.exec("update public.silo_action_capabilities set active = true where capability = 'create_silo_task'");
  }
  await as(U1);
  assert.equal((await one("select runnable from public.silo_operation_catalog('canvas') where capability = 'create_silo_task'")).runnable, true);
});

test('the tool-up rows: every page action is listed, all off, each naming a service that exists', async () => {
  await asOwner();
  const { n } = await one("select count(*)::int n from public.silo_action_capabilities");
  assert.ok(n >= 220, `the catalog lists the page actions too (${n} rows)`);
  const on = await all("select capability from public.silo_action_capabilities where active and catalog_state <> 'card'");
  assert.deepEqual(on, []);
  const migrations = (await Promise.all((await import('node:fs')).readdirSync(new URL('supabase/migrations/', ROOT))
    .filter((f) => f.endsWith('.sql')).map((f) => readFile(new URL(`supabase/migrations/${f}`, ROOT), 'utf8')))).join('\n').toLowerCase();
  for (const r of await all("select capability, service_kind, service_ref from public.silo_action_capabilities where service_kind in ('rpc','edge','record_write')")) {
    if (r.service_kind === 'rpc') assert.ok(new RegExp(`function (public\\.)?${r.service_ref}\\s*\\(`).test(migrations), `${r.capability}: ${r.service_ref} is a function a migration defines`);
    if (r.service_kind === 'edge') assert.ok(existsSync(new URL(`supabase/functions/${r.service_ref}/`, ROOT)) || r.service_ref === 'integrations' || r.service_ref === 'payment-request-forward-melio' || r.service_ref === 'quickbooks-post-journal' || r.service_ref === 'affiliate-invite' || r.service_ref === 'report-email-deliver', `${r.capability}: ${r.service_ref} is an edge function here`);
    if (r.service_kind === 'record_write') assert.match(r.service_ref, /^[a-z_]+$/, `${r.capability}: a table name`);
  }
});

test('the rows that named a table or a helper now name what really saves', async () => {
  await asOwner();
  const rows = Object.fromEntries((await all("select capability, service_kind k, service_ref r, catalog_state s from public.silo_action_capabilities where capability = any($1)",
    [['book_shipment', 'edit_vendor', 'draft_po', 'draft_pos_from_demand', 'fill_landed_cost', 'monitor_orders', 'mark_bill_paid']])).map((x) => [x.capability, x]));
  assert.deepEqual([rows.book_shipment.k, rows.book_shipment.r], ['record_write', 'shipment_bookings']);
  assert.deepEqual([rows.edit_vendor.k, rows.edit_vendor.r], ['record_write', 'factories']);
  assert.deepEqual([rows.draft_po.k, rows.draft_po.r, rows.draft_po.s], ['rpc', 'beacon_save_po_draft_lines', 'canvas']);
  assert.equal(rows.draft_pos_from_demand.r, 'beacon_save_po_draft_lines');
  assert.equal(rows.monitor_orders.k, 'read');
  assert.equal(rows.mark_bill_paid.k, 'record_write');
});

test('every field edit the canvas runs is marked as run in place', async () => {
  await asOwner();
  const page = await all("select capability from public.silo_action_capabilities where service_kind = 'reviewed_field' and catalog_state <> 'canvas'");
  assert.deepEqual(page, []);
  await as(U1);
  const r = await one("select runnable from public.silo_operation_catalog('canvas') where capability = 'field_booking_eta'");
  assert.equal(r.runnable, true);
});
