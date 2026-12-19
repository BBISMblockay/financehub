// 20261219060000_silo_operation_switches.sql on real PostgreSQL (PGlite).
//
// What it is for: a workspace can turn any SILO action OFF for a role or a
// department, as data, and that holds where it matters -- no card raised or
// approved, no canvas field save kept, and the caller's own off list for the
// catalog -- without ever turning anything on or reaching another workspace.
//
// Mutations (SILO_OPERATION_SWITCHES_MUTATION=<name>, CI requires a FAIL each):
//   noinsertcheck   a card for an off action may be raised
//   noapprovecheck  a card for an off action may be approved
//   noreceiptcheck  a canvas field save for an off action is kept
//   anydepartment   a department switch matches every department
//   anyrole         a role switch matches every role
//   anycompany      a switch in one workspace reaches another
//   anyonesets      any member may add a switch
//   noapicheck      a connected app's write for an off action is kept
//   noonforme       the browser save's re-check says on for an off action
//   nopocheck       a canvas PO draft is kept for an off action
//   noarrivalcheck  the canvas arrival save writes for an off action
//   noarchivecheck  the canvas launch archive writes for an off action
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';

const ROOT = new URL('../../', import.meta.url);
const MUT = process.env.SILO_OPERATION_SWITCHES_MUTATION || '';
const MUTS = ['noinsertcheck', 'noapprovecheck', 'noreceiptcheck', 'anydepartment', 'anyrole', 'anycompany', 'anyonesets', 'noapicheck', 'noonforme', 'nopocheck', 'noarrivalcheck', 'noarchivecheck'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

let sql = await readFile(new URL('supabase/migrations/20261219060000_silo_operation_switches.sql', ROOT), 'utf8');
const swap = (from, to) => {
  if (!sql.includes(from)) throw new Error(`mutation ${MUT} could not find its target`);
  sql = sql.split(from).join(to);
};
if (MUT === 'noinsertcheck') swap("  if tg_op = 'INSERT' then\n    if public.silo_operation_switched_off", "  if tg_op = 'INSERT' then\n    if false and public.silo_operation_switched_off");
if (MUT === 'noapprovecheck') swap("    if public.silo_operation_switched_off(coalesce(new.approved_by", "    if false and public.silo_operation_switched_off(coalesce(new.approved_by");
if (MUT === 'noreceiptcheck') swap("  if public.silo_operation_switched_off(coalesce(auth.uid(), new.actor_id)", "  if false and public.silo_operation_switched_off(coalesce(auth.uid(), new.actor_id)");
if (MUT === 'anydepartment') swap('lower(btrim(s.department)) = (', 'true or lower(btrim(s.department)) = (');
if (MUT === 'anyrole') swap('s.membership_role = (', 'true or s.membership_role = (');
if (MUT === 'anycompany') swap('     where s.company_entity_id = p_company\n', '     where true\n');
if (MUT === 'noapicheck') swap('  if v_cap is not null and public.silo_operation_switched_off(new.user_id', '  if false and public.silo_operation_switched_off(new.user_id');
if (MUT === 'noonforme') swap('     and not public.silo_operation_switched_off(auth.uid(), public.active_company_id(), p_capability)', '');
if (MUT === 'nopocheck') swap("  if public.silo_operation_switched_off(new.actor_id, new.company_entity_id, 'draft_po') then", '  if false then');
if (MUT === 'noarrivalcheck') swap("  if not public.silo_operation_on_for_me('set_po_arrival') then", '  if false then');
if (MUT === 'noarchivecheck') swap("  if not public.silo_operation_on_for_me('archive_launch') then", '  if false then');
if (MUT === 'anyonesets') swap('with check (company_entity_id = public.active_company_id() and public.is_owner_admin_of_active_company());',
  'with check (company_entity_id = public.active_company_id());');

const db = new PGlite();
const CO = 'cccccccc-0000-4000-8000-000000000001';
const CO2 = 'cccccccc-0000-4000-8000-000000000002';
const OWNER = 'aaaaaaaa-0000-4000-8000-000000000001';
const OPS = 'aaaaaaaa-0000-4000-8000-000000000002';   // member, Operations
const MKT = 'aaaaaaaa-0000-4000-8000-000000000003';   // member, Marketing
const ADM = 'aaaaaaaa-0000-4000-8000-000000000004';   // admin, Operations

const as = async (uid, co = CO) => {
  await db.exec('reset role;');
  await db.query("select set_config('request.jwt.claims', $1, false)", [uid ? JSON.stringify({ sub: uid, role: 'authenticated', co }) : '']);
  await db.exec(uid ? 'set role authenticated;' : 'set role anon;');
};
const asOwner = async () => { await db.exec('reset role;'); await db.query("select set_config('request.jwt.claims', '', false)"); };
const all = async (q, p = []) => (await db.query(q, p)).rows;
const refused = async (q, p = []) => { try { await db.query(q, p); return false; } catch (e) { return e.message; } };

await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth;
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
create function auth.uid() returns uuid language sql stable as $$ select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub', '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as $$ select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'co', '')::uuid $$;
create table public.entities (id uuid primary key);
create table public.profiles (id uuid primary key, department text);
create table public.entity_memberships (id uuid primary key default gen_random_uuid(), entity_id uuid not null, user_id uuid not null, role text not null);
create function public.is_owner_admin_of_active_company() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.entity_memberships m where m.user_id = auth.uid() and m.entity_id = public.active_company_id() and m.role = 'owner_admin') $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language sql as $$ select $$;
create table public.silo_action_capabilities (capability text primary key, suite text);
create table public.silo_action_requests (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  capability text not null, status text not null default 'proposed', requested_by uuid, approved_by uuid);
grant select, insert, update on public.silo_action_requests to authenticated;
create table public.silo_api_writes (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  grant_id uuid, user_id uuid not null, via text, kind text not null, target_id uuid, idempotency_key text);
create table public.beacon_catalog_po_requests (request_id uuid primary key, company_entity_id uuid not null, actor_id uuid not null, fingerprint text);
grant insert on public.beacon_catalog_po_requests to authenticated;
create table public.po_headers (id uuid primary key, company_entity_id uuid not null, po_name text, expected_arrival_date date);
grant select, update on public.po_headers to authenticated;
create table public.launch_calendar (id uuid primary key, company_entity_id uuid not null, title text, launch_date date, status text, archived_at timestamptz, archived_by uuid);
grant select, update on public.launch_calendar to authenticated;
create function public.po_builder_can_write() returns boolean language sql stable as $$ select true $$;
create table public.beacon_field_receipts (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  actor_id uuid not null, operation text not null);
grant select, insert on public.beacon_field_receipts to authenticated;
insert into public.entities values ('${CO}'), ('${CO2}');
insert into public.profiles values ('${OWNER}', null), ('${OPS}', 'Operations'), ('${MKT}', 'Marketing'), ('${ADM}', ' operations ');
insert into public.entity_memberships (entity_id, user_id, role) values
  ('${CO}', '${OWNER}', 'owner_admin'), ('${CO}', '${OPS}', 'member'), ('${CO}', '${MKT}', 'member'), ('${CO}', '${ADM}', 'admin'),
  ('${CO2}', '${OPS}', 'owner_admin');
insert into public.silo_action_capabilities values ('set_po_status', 'Purchasing'), ('draft_po', 'Purchasing'), ('set_po_arrival', 'Purchasing'), ('archive_launch', 'Launch'),
  ('field_task_due_date', 'Tasks'), ('set_task_stage', 'Tasks');
`);

const apply = async () => { await asOwner(); for (const s of splitSqlStatements(sql)) if (s.text.trim()) await db.exec(s.text); };
const offFor = async (uid, co = CO) => { await as(uid, co); return (await all('select * from public.silo_operation_off_for_me() order by 1')).map((r) => Object.values(r)[0]); };
const raise = async (uid, capability, co = CO) => { await as(uid, co);
  return refused('insert into public.silo_action_requests (company_entity_id, capability, requested_by) values ($1, $2, $3)', [co, capability, uid]); };
const reset = async () => { await asOwner(); await db.exec('delete from public.silo_operation_switches; delete from public.silo_action_requests; delete from public.beacon_field_receipts; delete from public.silo_api_writes; delete from public.beacon_catalog_po_requests;'); };
const addSwitch = async (cols) => { await as(OWNER);
  const keys = Object.keys(cols); await db.query(`insert into public.silo_operation_switches (company_entity_id, ${keys.join(', ')}) values ($1, ${keys.map((_, i) => '$' + (i + 2)).join(', ')})`, [CO, ...Object.values(cols)]); };

test('applies cleanly, and again', async () => { await apply(); await apply(); });

test('nothing is off until a switch says so', async () => {
  await reset();
  assert.deepEqual(await offFor(OPS), []);
  assert.equal(await raise(OPS, 'set_po_status'), false, 'a card is raised as before');
});

test('a department switch turns one action off for that department only, case and spaces ignored', async () => {
  await reset();
  await addSwitch({ capability: 'set_po_status', department: 'operations' });
  assert.deepEqual(await offFor(OPS), ['set_po_status']);
  assert.deepEqual(await offFor(ADM), ['set_po_status'], "' operations ' is Operations");
  assert.deepEqual(await offFor(MKT), [], 'Marketing keeps it');
  assert.match(await raise(OPS, 'set_po_status'), /turned off for you/);
  assert.equal(await raise(MKT, 'set_po_status'), false);
});

test('a role switch over a whole area turns every action in it off for that role', async () => {
  await reset();
  await addSwitch({ suite: 'Purchasing', membership_role: 'member' });
  assert.deepEqual(await offFor(OPS), ['draft_po', 'set_po_arrival', 'set_po_status']);
  assert.deepEqual(await offFor(ADM), [], 'an admin keeps them');
  assert.deepEqual(await offFor(OWNER), []);
});

test('a card raised before the switch cannot then be approved by someone it is off for', async () => {
  await reset();
  await as(OPS);
  const [{ id }] = await all('insert into public.silo_action_requests (company_entity_id, capability, requested_by) values ($1, $2, $3) returning id', [CO, 'set_task_stage', OPS]);
  await addSwitch({ capability: 'set_task_stage', department: 'Operations' });
  await as(OPS);
  assert.match(await refused("update public.silo_action_requests set status = 'approved', approved_by = $2 where id = $1", [id, OPS]), /turned off for you/);
  await as(MKT);
  assert.equal(await refused("update public.silo_action_requests set status = 'approved', approved_by = $2 where id = $1", [id, MKT]), false, 'someone it is on for may');
});

test('a canvas field save for an off action keeps no receipt (so the save rolls back)', async () => {
  await reset();
  await addSwitch({ capability: 'field_task_due_date', membership_role: 'member' });
  await as(OPS);
  assert.match(await refused('insert into public.beacon_field_receipts (company_entity_id, actor_id, operation) values ($1, $2, $3)', [CO, OPS, 'task_due_date']), /turned off for you/);
  await as(ADM);
  assert.equal(await refused('insert into public.beacon_field_receipts (company_entity_id, actor_id, operation) values ($1, $2, $3)', [CO, ADM, 'task_due_date']), false);
});

test("a connected app's write for an off action is refused for that person, as the grant names them", async () => {
  await reset();
  await addSwitch({ capability: 'set_po_status', membership_role: 'member' });
  await asOwner();
  const write = (uid, kind) => refused('insert into public.silo_api_writes (company_entity_id, user_id, via, kind) values ($1, $2, $3, $4)', [CO, uid, 'app', kind]);
  assert.match(await write(OPS, 'po_status'), /turned off for you/, 'a member with a PO-status grant may not');
  assert.equal(await write(ADM, 'po_status'), false, 'an admin still may');
  assert.equal(await write(OPS, 'task'), false, 'other writes are untouched');
});

test('the browser save re-checks one action for the caller', async () => {
  await reset();
  await addSwitch({ capability: 'set_po_arrival', department: 'Operations' });
  await as(OPS);
  assert.equal((await all("select public.silo_operation_on_for_me('set_po_arrival') ok"))[0].ok, false);
  assert.equal((await all("select public.silo_operation_on_for_me('draft_po') ok"))[0].ok, true);
  await as(MKT);
  assert.equal((await all("select public.silo_operation_on_for_me('set_po_arrival') ok"))[0].ok, true);
});

test("the canvas's own saves are refused in the transaction that writes", async () => {
  await reset();
  await asOwner();
  const PO = 'dddddddd-0000-4000-8000-000000000001';
  const LA = 'dddddddd-0000-4000-8000-000000000002';
  await db.exec("delete from public.po_headers; delete from public.launch_calendar");
  await db.query("insert into public.po_headers values ($1, $2, 'PO-1', '2027-01-08')", [PO, CO]);
  await db.query("insert into public.launch_calendar (id, company_entity_id, title, status) values ($1, $2, 'Drop', 'planned')", [LA, CO]);
  await addSwitch({ suite: 'Purchasing', department: 'Operations' });
  await addSwitch({ capability: 'archive_launch', department: 'Operations' });
  await as(OPS);
  assert.match(await refused("insert into public.beacon_catalog_po_requests values (gen_random_uuid(), $1, $2, 'x')", [CO, OPS]), /turned off for you/, 'PO draft');
  assert.match(await refused("select public.beacon_save_po_arrival($1, '2027-01-08', '2027-01-12')", [PO]), /turned off for you/, 'arrival');
  assert.match(await refused("select public.beacon_save_launch_archive($1, true, now(), 'Drop', null, 'planned', null)", [LA]), /turned off for you/, 'archive');
  await as(MKT);
  assert.equal(await refused("insert into public.beacon_catalog_po_requests values (gen_random_uuid(), $1, $2, 'x')", [CO, MKT]), false);
  assert.equal((await all("select public.beacon_save_po_arrival($1, '2027-01-08', '2027-01-12') r", [PO]))[0].r.expected_arrival_date, '2027-01-12');
  assert.equal((await all("select public.beacon_save_po_arrival($1, '2027-01-08', '2027-01-20') r", [PO]))[0].r, null, 'a stale reviewed date writes nothing');
  assert.equal((await all("select public.beacon_save_launch_archive($1, true, now(), 'Drop', null, 'planned', null) r", [LA]))[0].r.id, LA);
  assert.equal((await all("select public.beacon_save_launch_archive($1, false, null, 'Other', null, 'planned', now()) r", [LA]))[0].r, null, 'a changed launch writes nothing');
});

test('a switch stays in its own workspace', async () => {
  await reset();
  await addSwitch({ capability: 'set_po_status' });
  assert.deepEqual(await offFor(OPS, CO2), [], 'the same person elsewhere keeps it');
  assert.equal(await raise(OPS, 'set_po_status', CO2), false);
  await as(OPS, CO2);
  assert.equal((await all('select * from public.silo_operation_switches')).length, 0, 'another workspace cannot read it');
});

test('only an owner admin of the workspace sets or removes a switch', async () => {
  await reset();
  await as(ADM);
  assert.ok(await refused('insert into public.silo_operation_switches (company_entity_id, capability) values ($1, $2)', [CO, 'set_po_status']), 'an admin may not');
  await as(OPS, CO2);
  assert.ok(await refused('insert into public.silo_operation_switches (company_entity_id, capability) values ($1, $2)', [CO, 'set_po_status']), 'an owner elsewhere may not');
  await addSwitch({ capability: 'set_po_status' });
  await as(ADM);
  await db.query('delete from public.silo_operation_switches');
  await as(OWNER);
  assert.equal((await all('select * from public.silo_operation_switches')).length, 1, 'an admin removed nothing');
  await db.query('delete from public.silo_operation_switches');
  assert.equal((await all('select * from public.silo_operation_switches')).length, 0);
});

test('nobody can ask whether an action is off for someone else', async () => {
  await as(OPS);
  assert.ok(await refused('select public.silo_operation_switched_off($1, $2, $3)', [MKT, CO, 'set_po_status']));
  await as(null);
  assert.ok(await refused('select * from public.silo_operation_off_for_me()'));
});

test('its verify fragment reads OK on the applied schema', async () => {
  await asOwner();
  const frag = await readFile(new URL('supabase/verify_v2_schema.d/silo_operation_switches.sql', ROOT), 'utf8');
  assert.equal((await all(frag))[0].silo_operation_switches, 'OK');
});
