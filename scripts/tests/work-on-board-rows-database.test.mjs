// 20261223020000 on real PostgreSQL (PGlite), applied twice: what a board's
// row is and what it offers are data on silo_record_types, and the two writes
// a board adds (a bill's due date, who is on it) run as the caller, refuse a
// bill that changed since it was read, and leave an activity line -- under the
// log's own row security, as a finance member who is not an admin.
//
// Mutations (BOARD_ROWS_DB_MUTATION=<name>; CI requires each to FAIL): see MUTS.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.BOARD_ROWS_DB_MUTATION || '';
const MUTS = {
  duenocompare: ['     and p.due_date is not distinct from p_reviewed_due\n', ''],
  duepaid: ["     and coalesce(p.workflow_status, 'new') not in ('paid', 'cancelled', 'rejected')\n", ''],
  anycompany: ['p.id = p_id and p.company_entity_id = v_co', 'p.id = p_id'],
  nogate: ["     or not coalesce(public.current_user_can_manage_payment_requests(), false) then", '     then'],
  assignnocompare: ['     and p.assigned_to is not distinct from p_reviewed_to\n', ''],
  assignstranger: ['  if p_to is not null and not exists (', '  if false and not exists ('],
  aliastwo: [' having count(*) = 1', ''],
  aliasshape: ["        and position('{{company}}' in %1$s_query) > 0\n", ''],
  needsclosed: ['so.is_open and lower', 'lower'],
  needsapproved: [" and b.status in ('new', 'in_review', 'needs_info')", ''],
  needsother: ['   where p.company_entity_id = {{company}} and p.id::text = any({{keys}})', '   where p.id::text = any({{keys}}) and {{company}} is not null'],
  loggate: ['public.current_user_can_manage_payment_requests()\n              or public.is_admin_user()', 'public.is_admin_user()'],
  loganyone: ['(public.current_user_can_manage_payment_requests()\n', '(true\n'],
  logcompany: ['    company_entity_id = public.active_company_id()\n    and exists', '    exists'],
  anoncall: ['revoke all on function public.beacon_set_bill_due_date(uuid, date, date) from public, anon;\n', ''],
};
if (MUT && !MUTS[MUT]) throw new Error(`unknown mutation ${MUT}`);
let sql = await readFile(new URL('../../supabase/migrations/20261223020000_work_on_board_rows.sql', import.meta.url), 'utf8');
if (MUT) {
  if (!sql.includes(MUTS[MUT][0])) throw new Error(`mutation ${MUT} could not find its target`);
  sql = sql.split(MUTS[MUT][0]).join(MUTS[MUT][1]);
}

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const U = 'aaaaaaaa-0000-4000-8000-000000000001', N = 'aaaaaaaa-0000-4000-8000-000000000002', X = 'aaaaaaaa-0000-4000-8000-000000000003';
const P1 = 'dddddddd-0000-4000-8000-000000000001', P2 = 'dddddddd-0000-4000-8000-000000000002', P3 = 'dddddddd-0000-4000-8000-000000000003', PB = 'dddddddd-0000-4000-8000-000000000004';
const db = new PGlite();
const as = async (uid, off = '') => {
  await db.exec('reset role;');
  await db.query("select set_config('test.uid', $1, false), set_config('test.company', $2, false), set_config('test.off', $3, false)", [uid, A, off]);
  await db.exec('set role authenticated;');
};
const owner = async (q, p = []) => { await db.exec('reset role;'); return (await db.query(q, p)).rows; };
const fails = async (q, p = []) => { try { await db.query(q, p); return null; } catch (e) { return String(e.message || e); } };

await db.exec(`
create role anon; create role authenticated;
create schema auth; grant usage on schema auth, public to anon, authenticated;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.current_user_can_manage_payment_requests() returns boolean language sql stable as $$ select auth.uid() <> '${N}'::uuid $$;
create function public.is_admin_user() returns boolean language sql stable as $$ select false $$;
create function public.silo_operation_on_for_me(p text) returns boolean language sql stable as $$ select p <> coalesce(current_setting('test.off', true), '') $$;
create table public.entities (id uuid primary key);
insert into public.entities values ('${A}'), ('${B}');
create table public.profiles (id uuid primary key, name text);
insert into public.profiles values ('${U}', 'Ann'), ('${N}', 'Ned'), ('${X}', 'Outsider');
create table public.entity_memberships (entity_id uuid, user_id uuid);
insert into public.entity_memberships values ('${A}', '${U}'), ('${A}', '${N}'), ('${B}', '${X}');
create table public.silo_record_types (id uuid primary key default gen_random_uuid(), record_type text, company_entity_id uuid, label text, target_table text, card_query text, active boolean default true);
insert into public.silo_record_types (record_type) values ('bill'), ('po'), ('product'), ('vendor'), ('launch');
insert into public.silo_record_types (record_type, company_entity_id) values ('po', '${A}');
create table public.payment_requests (id uuid primary key, company_entity_id uuid not null, invoice_number text, vendor_name text,
  amount_due numeric, due_date date, created_by uuid, assigned_to uuid, workflow_status text default 'new', completed boolean default false, updated_by uuid);
insert into public.payment_requests (id, company_entity_id, invoice_number, vendor_name, due_date, workflow_status) values
  ('${P1}', '${A}', 'INV-1', 'Mill', null, 'new'), ('${P2}', '${A}', 'INV-2', 'Mill', '2026-12-01', 'paid'),
  ('${P3}', '${A}', 'INV-2', 'Dye', '2026-12-05', 'new'), ('${PB}', '${B}', 'INV-1', 'Other', null, 'new');
create function public.silo_business_today() returns date language sql stable as $$ select '2026-12-23'::date $$;
create function public.silo_day_count(n integer) returns text language sql immutable as $$ select n || case when n = 1 then ' day' else ' days' end $$;
create table public.factories (id uuid primary key, factory_name text);
create table public.po_status_options (company_entity_id uuid, name text, is_open boolean);
insert into public.po_status_options values ('${A}', 'Confirmed', true), ('${A}', 'Received', false), ('${B}', 'Received', true);
create table public.po_headers (id uuid primary key default gen_random_uuid(), company_entity_id uuid, po_name text, status text, expected_arrival_date date, factory_id uuid, updated_at timestamptz default now());
insert into public.po_headers (company_entity_id, po_name, status, expected_arrival_date) values
  ('${A}', 'PO-1', 'confirmed', null), ('${A}', 'PO-2', 'Confirmed', '2026-12-22'), ('${A}', 'PO-3', 'Confirmed', '2027-01-05'), ('${A}', 'PO-4', 'Received', null), ('${B}', 'PO-5', 'Confirmed', null);
create table public.payment_request_activity (id uuid primary key default gen_random_uuid(), company_entity_id uuid, payment_request_id uuid,
  activity_type text, field_name text, old_value text, new_value text, message text, created_by uuid);
alter table public.payment_request_activity enable row level security;
create policy payment_request_activity_active_insert on public.payment_request_activity for insert with check (
  company_entity_id = active_company_id() and exists (select 1 from payment_requests pr where pr.id = payment_request_activity.payment_request_id
    and (is_admin_user() or pr.created_by = auth.uid() or pr.assigned_to = auth.uid())));
grant select, insert, update on public.payment_requests, public.payment_request_activity to authenticated;
grant select on public.profiles, public.entity_memberships, public.silo_record_types to authenticated;
`);
await db.exec(sql); await db.exec(sql);

// The types carry what a row needs; a workspace's own type is left alone.
const types = Object.fromEntries((await owner('select * from public.silo_record_types where company_entity_id is null')).map((t) => [t.record_type, t]));
assert.ok(types.po.key_columns.includes('po_name') && types.bill.alias_columns.includes('invoice_number'));
assert.equal(types.bill.row_actions[0], 'approve_payment_request', 'the main action leads');
assert.deepEqual((await owner('select key_columns from public.silo_record_types where company_entity_id is not null'))[0].key_columns, []);

// An invoice number stands for a bill only when it names one, here.
const alias = (await owner(types.bill.alias_query.replace('{{company}}', `'${A}'::uuid`).replace('{{keys}}', "array['INV-1','INV-2']::text[]")));
assert.deepEqual(alias, [{ label: 'INV-1', key: P1 }], 'two bills on one number answer neither, and another workspace is not read');
assert.match(await fails("update public.silo_record_types set alias_query = 'select x as label, y as key from t where k = any({{keys}})' where record_type = 'po'") || '',
  /silo_record_types_alias_shape/, 'an alias query scopes itself');

// What needs a person, over the records a board holds and nothing else.
const needs = async (t, keys) => (await owner(types[t].needs_query.split('{{company}}').join(`'${A}'::uuid`).replace('{{keys}}', `array[${keys.map((k) => `'${k}'`)}]::text[]`))).map((r) => [r.key, r.headline, r.action]);
await owner(`update public.payment_requests set amount_due = 80, workflow_status = 'approved' where id = '${P2}'`);
assert.deepEqual(await needs('bill', [P1, P2, P3, PB]), [[P3, 'Dye is 18 days past due and not approved.', 'approve_payment_request'], [P1, 'Mill has no due date.', 'set_bill_due_date']],
  'an approved bill waits on nobody here, and another workspace is not read');
assert.deepEqual(await needs('bill', [P3]), [[P3, 'Dye is 18 days past due and not approved.', 'approve_payment_request']], 'only what is on the board');
await owner(`update public.payment_requests set workflow_status = 'paid' where id = '${P2}'`);
assert.deepEqual(await needs('po', ['PO-1', 'PO-2', 'PO-3', 'PO-4', 'PO-5']), [['PO-2', 'PO-2 is 1 day past its arrival date.', 'set_po_arrival'], ['PO-1', 'PO-1 has no arrival date.', 'set_po_arrival']]);
for (const t of Object.values(types)) assert.ok(!t.needs_query || (await owner(t.needs_query.split('{{company}}').join(`'${A}'::uuid`).replace('{{keys}}', "'{}'::text[]"))).length === 0);

const DUE = 'select public.beacon_set_bill_due_date($1, $2, $3) as r';
await as(U);
assert.equal((await db.query(DUE, [P1, null, '2027-01-15'])).rows[0].r.due_date, '2027-01-15');
assert.match(await fails(DUE, [P1, null, '2027-02-01']) || '', /changed since you opened it/, 'the date the person saw is gone');
await db.query(DUE, [P1, '2027-01-15', null]);
assert.match(await fails(DUE, [P2, '2026-12-01', '2027-01-01']) || '', /changed since/, 'a paid bill keeps its date');
assert.match(await fails(DUE, [PB, null, '2027-01-01']) || '', /changed since/, "another workspace's bill");
const log = await owner('select field_name, old_value, new_value, created_by from public.payment_request_activity order by old_value nulls first');
assert.deepEqual(log, [{ field_name: 'due_date', old_value: null, new_value: '2027-01-15', created_by: U }, { field_name: 'due_date', old_value: '2027-01-15', new_value: null, created_by: U }]);

const TO = 'select public.beacon_assign_bill($1, $2, $3) as r';
await as(U);
await db.query(TO, [P1, null, N]);
assert.match(await fails(TO, [P1, null, U]) || '', /changed since/, 'someone else was given it first');
assert.match(await fails(TO, [P1, N, X]) || '', /not in this workspace/);
await db.query(TO, [P1, N, null]);
assert.equal((await owner("select message from public.payment_request_activity where field_name = 'assigned_to' and old_value = 'Unassigned'"))[0].message, 'Assignment changed from Unassigned to Ned');

// The log takes a line from whoever may change the bill, and from nobody else.
const LOG = 'insert into public.payment_request_activity (company_entity_id, payment_request_id, activity_type) values ($1, $2, $3)';
await as(U);
assert.equal(await fails(LOG, [A, P3, 'note_added']), null, "a finance member notes someone else's bill");
assert.match(await fails(LOG, [B, P3, 'note_added']) || '', /row-level security/, 'never under another workspace');
await as(N);
assert.match(await fails(LOG, [A, P3, 'note_added']) || '', /row-level security/, 'not someone who may not change bills');
assert.match(await fails(DUE, [P1, null, '2027-01-01']) || '', /not available to you/);
assert.match(await fails(TO, [P1, null, N]) || '', /not available to you/);
await as(U, 'edit_payment_request');
assert.match(await fails(DUE, [P1, null, '2027-01-01']) || '', /not available to you/, 'the workspace switch closes it');
await db.exec('reset role;');
for (const f of ['beacon_set_bill_due_date(uuid,date,date)', 'beacon_assign_bill(uuid,uuid,uuid)']) {
  assert.equal((await owner(`select has_function_privilege('anon', 'public.${f}', 'execute') as x`))[0].x, false, 'anon cannot call ' + f);
}
const verify = await readFile(new URL('../../supabase/verify_v2_schema.d/work_on_board_rows.sql', import.meta.url), 'utf8');
assert.equal((await owner(verify))[0].work_on_board_rows, 'ok');
console.log('work-on-board-rows: ok');
