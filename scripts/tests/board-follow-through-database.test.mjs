// 20261223080000 on real PostgreSQL (PGlite), applied twice: what SILO is
// waiting on is read from the records, never stored; a PO is given to someone
// as the caller, never to a person who cannot open it, never over a change
// made since; and the two "next ones" watchers answer what Today reads.
//
// Mutations (BOARD_FOLLOW_DB_MUTATION=<name>; CI requires each to FAIL): see MUTS.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.BOARD_FOLLOW_DB_MUTATION || '';
const MUTS = {
  // The PO emails are read whole, which a signed-in person may not.
  allcolumns: [],
  shape: ["    and position('{{company}}' in waiting_query) > 0\n", ''],
  paidonly: ["   where b.is_open and b.status = 'approved'\n", '   where b.is_open\n'],
  answered: [" and z.created_by is distinct from y.created_by)", ' and false)'],
  selfanswer: [" and z.created_by is distinct from y.created_by)", ')'],
  givenmine: ['b.is_open and y.created_by = auth.uid() and b.assigned_to <> auth.uid()', 'b.is_open and b.assigned_to <> auth.uid()'],
  billother: ['   where p.company_entity_id = {{company}} and p.id::text = any({{keys}})', '   where {{company}} is not null and p.id::text = any({{keys}})'],
  poother: ['   where h.company_entity_id = {{company}} and h.po_name = any({{keys}})', '   where {{company}} is not null and h.po_name = any({{keys}})'],
  moved: ['(h.eta is null or h.moved < e.sent_at', '(true or h.moved < e.sent_at'],
  assignmoves: ['case when h.updated_at = h.assigned_at then coalesce(h.assigned_over, h.updated_at) else h.updated_at end as moved', 'h.updated_at as moved'],
  assigntwice: ['case when h.updated_at = h.assigned_at then h.assigned_over else h.updated_at end\n', 'h.updated_at\n'],
  unsent: ["and v.status = 'sent' and", 'and'],
  colleague: ["                                      where split_part(lower(btrim(x)), '@', 2) = split_part(lower(btrim(e.to_email)), '@', 2)), '[]'::jsonb),", "                                      where x is not null), '[]'::jsonb),"],
  closedpo: ['   where h.is_open and (h.eta', '   where (h.eta'],
  olddone: ["(y.created_at at time zone d.tz)::date >= d.today - 1 and", ''],
  stepdone: ["y.new_value in ('approved', 'paid', 'rejected', 'cancelled'))", 'true)'],
  olddonepo: [' and (y.changed_at at time zone d.tz)::date >= d.today - 1', ''],
  nogate: [' or not coalesce(public.po_builder_can_write(), false) then', ' then'],
  noswitch: ["not public.silo_operation_on_for_me('set_po_arrival') or", 'false or'],
  stranger: ['  if p_to is not null and not exists (\n    select 1 from public.entity_memberships m where m.entity_id = v_co and m.user_id = p_to) then', '  if false then'],
  cantopen: ["  if p_to is not null and not exists (\n    select 1 from public.entity_memberships m where m.entity_id = v_co and m.user_id = p_to and m.role", "  if false and not exists (\n    select 1 from public.entity_memberships m where m.entity_id = v_co and m.user_id = p_to and m.role"],
  nocompare: ['     and h.assigned_to is not distinct from p_reviewed_to\n', ''],
  anycompany: ['where h.id = p_id and h.company_entity_id = v_co\n     and h.assigned_to', 'where h.id = p_id\n     and h.assigned_to'],
  anoncall: ['revoke all on function public.beacon_assign_po(uuid, uuid, uuid) from public, anon;\n', ''],
  watchapproved: ["     and coalesce(p.workflow_status, 'new') in ('new', 'in_review', 'needs_info')\n),\nt as", '),\nt as'],
  watchdated: ['and h.expected_arrival_date is null and h.req_ship_date <= d.today + 7', 'and h.req_ship_date <= d.today + 7'],
  // A bill already sent is offered again; one with nowhere to go is offered.
  sentagain: ['case when f.at is null and exists', 'case when exists'],
  noinbox: ["and nullif(btrim(s.bill_pay_forward_email), '') is not null)", ')'],
  // The review shows an inbox that is not set up, a receipt as the bill's file, or another workspace's bill.
  factsinbox: [" and s.bill_pay_provider in ('melio', 'bill')", ''],
  factsreceipt: ["f.file_path not like '%/confirmation/%'", 'true'],
  factstenant: [' and p.company_entity_id = {{company}}', ''],
  factslink: [" || ' | ' || coalesce(b.file_url, '')", ''],
  factsnames: ['jsonb_agg(d.document)', 'jsonb_agg(d.file_name)'],
  watchtwice: ['o.offer_key = v.offer_key and o.company_entity_id is null', 'false'],
};
if (MUT && !MUTS[MUT]) throw new Error(`unknown mutation ${MUT}`);
let sql = await readFile(new URL('../../supabase/migrations/20261223080000_follow_through_on_boards.sql', import.meta.url), 'utf8');
const cols = await readFile(new URL('../../supabase/migrations/20261223180000_follow_up_reads_vendor_emails.sql', import.meta.url), 'utf8');
let pay = await readFile(new URL('../../supabase/migrations/20261223200000_send_a_bill_to_pay_from_a_board.sql', import.meta.url), 'utf8');
let factsSql = await readFile(new URL('../../supabase/migrations/20261224070000_a_bill_forward_shows_where_it_goes.sql', import.meta.url), 'utf8');
if (/^facts/.test(MUT)) {
  if (!factsSql.includes(MUTS[MUT][0])) throw new Error(`mutation ${MUT} could not find its target`);
  factsSql = factsSql.split(MUTS[MUT][0]).join(MUTS[MUT][1]);
} else if (['sentagain', 'noinbox'].includes(MUT)) {
  if (!pay.includes(MUTS[MUT][0])) throw new Error(`mutation ${MUT} could not find its target`);
  pay = pay.split(MUTS[MUT][0]).join(MUTS[MUT][1]);
} else if (MUT === 'allcolumns') { /* the later file is not run, below */ } else if (MUT) {
  if (!sql.includes(MUTS[MUT][0])) throw new Error(`mutation ${MUT} could not find its target`);
  sql = sql.split(MUTS[MUT][0]).join(MUTS[MUT][1]);
}

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const id = (n, c = 'a') => `${c.repeat(8)}-0000-4000-8000-00000000000${n}`;
const U = id(1), N = id(2), X = id(3), M = id(4);           // Ann (admin), Ned (admin, no PO gate), an outsider, Mia (member)
const [B1, B2, B3, B4, B5, BB, B6] = [1, 2, 3, 4, 5, 6, 7].map((n) => id(n, 'd'));
const [P1, P2, P3, P4, P5, PB] = [1, 2, 3, 4, 5, 6].map((n) => id(n, 'e'));
const db = new PGlite();
const as = async (uid, { off = '', role = 'authenticated' } = {}) => {
  await db.exec('reset role;');
  await db.query("select set_config('test.uid', $1, false), set_config('test.company', $2, false), set_config('test.off', $3, false)", [uid, A, off]);
  await db.exec(`set role ${role};`);
};
const owner = async (q, p = []) => { await db.exec('reset role;'); return (await db.query(q, p)).rows; };
const fails = async (q, p = []) => { try { await db.query(q, p); return null; } catch (e) { return String(e.message || e); } };

await db.exec(`
create role anon; create role authenticated;
create schema auth; grant usage on schema auth, public to anon, authenticated;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.po_builder_can_write() returns boolean language sql stable as $$ select auth.uid() <> '${N}'::uuid $$;
create function public.silo_operation_on_for_me(p text) returns boolean language sql stable as $$ select p <> coalesce(current_setting('test.off', true), '') $$;
create function public.silo_business_today() returns date language sql stable as $$ select '2026-12-23'::date $$;
create function public.silo_business_timezone() returns text language sql stable as $$ select 'America/Los_Angeles' $$;
create function public.silo_day_count(n integer) returns text language sql immutable as $$ select n || case when n = 1 then ' day' else ' days' end $$;
create table public.profiles (id uuid primary key, name text);
insert into public.profiles values ('${U}', 'Ann'), ('${N}', 'Ned'), ('${X}', 'Outsider'), ('${M}', 'Mia');
create table public.entity_memberships (entity_id uuid, user_id uuid, role text);
insert into public.entity_memberships values ('${A}', '${U}', 'admin'), ('${A}', '${N}', 'owner_admin'), ('${A}', '${M}', 'member'), ('${B}', '${X}', 'admin');
create table public.silo_record_types (id uuid primary key default gen_random_uuid(), record_type text, company_entity_id uuid, row_actions text[] default '{}');
insert into public.silo_record_types (record_type, company_entity_id) values ('bill', null), ('po', null), ('po', '${A}');
create table public.payment_requests (id uuid primary key, company_entity_id uuid not null, invoice_number text, vendor_name text,
  amount_due numeric, due_date date, assigned_to uuid, workflow_status text default 'new', completed boolean default false);
insert into public.payment_requests values
  ('${B1}', '${A}', 'INV-1', 'Harbor Mill', 125, '2026-12-20', null, 'approved', false),
  ('${B2}', '${A}', 'INV-2', 'Dye House', 80, '2026-12-30', null, 'new', false),
  ('${B3}', '${A}', 'INV-3', null, 40, '2026-12-10', '${N}', 'in_review', false),
  ('${B4}', '${A}', 'INV-4', 'Cartons', 10, '2026-12-01', null, 'paid', false),
  ('${B5}', '${A}', 'INV-5', 'Thread Co', 60, '2026-12-01', null, 'new', false),
  ('${B6}', '${A}', 'INV-6', 'Old Co', 60, '2026-12-01', null, 'paid', false),
  ('${BB}', '${B}', 'INV-1', 'Other', 9, '2026-12-01', null, 'approved', false);
create table public.payment_request_activity (id uuid primary key default gen_random_uuid(), company_entity_id uuid, payment_request_id uuid,
  activity_type text, new_value text, message text, created_by uuid, created_at timestamptz);
insert into public.payment_request_activity (company_entity_id, payment_request_id, activity_type, new_value, message, created_by, created_at) values
  ('${A}', '${B1}', 'status_changed', 'approved', null, '${U}', '2026-12-22 18:00+00'),
  ('${A}', '${B2}', 'status_changed', 'approved', null, '${U}', '2026-12-10 18:00+00'),
  ('${A}', '${B2}', 'status_changed', 'new', null, '${U}', '2026-12-11 18:00+00'),
  ('${A}', '${B2}', 'note_added', null, 'What was it for?', '${U}', '2026-12-20 18:00+00'),
  ('${A}', '${B2}', 'note_added', null, 'Is it the dye lot?', '${U}', '2026-12-20 19:00+00'),
  ('${A}', '${B3}', 'assignment_changed', 'Ned', null, '${U}', '2026-12-22 18:00+00'),
  ('${A}', '${B5}', 'note_added', null, 'Which PO is this?', '${U}', '2026-12-20 18:00+00'),
  ('${A}', '${B5}', 'status_changed', 'new', null, '${N}', '2026-12-22 18:00+00'),
  ('${A}', '${B4}', 'status_changed', 'paid', null, '${N}', '2026-12-22 18:00+00'),
  ('${A}', '${B6}', 'status_changed', 'paid', null, '${N}', '2026-12-20 18:00+00'),
  ('${A}', '${B2}', 'assignment_changed', 'Unassigned', null, '${U}', '2026-12-20 20:00+00'),
  ('${A}', '${BB}', 'status_changed', 'approved', null, '${X}', '2026-12-22 18:00+00');
create table public.company_settings (company_entity_id uuid, bill_pay_provider text, bill_pay_forward_email text);
insert into public.company_settings values ('${A}', 'melio', ' '), ('${B}', 'bill', 'ap@b.example');
create table public.factories (id uuid primary key, factory_name text);
insert into public.factories values ('${id(1, 'f')}', 'Harbor Mill');
create table public.po_status_options (company_entity_id uuid, name text, is_open boolean);
insert into public.po_status_options values ('${A}', 'Confirmed', true), ('${A}', 'Received', false), ('${B}', 'Confirmed', true);
create table public.po_headers (id uuid primary key, company_entity_id uuid, po_name text, status text, req_ship_date date, expected_arrival_date date,
  factory_id uuid, created_by uuid, updated_at timestamptz);
insert into public.po_headers values
  ('${P1}', '${A}', 'PO-1', 'confirmed', '2026-12-28', null, '${id(1, 'f')}', '${U}', '2026-12-22 18:00+00'),
  ('${P2}', '${A}', 'PO-2', 'Confirmed', '2026-12-28', '2027-01-05', '${id(1, 'f')}', '${U}', '2026-12-17 18:00+00'),
  ('${P3}', '${A}', 'PO-3', 'Confirmed', '2026-12-28', '2027-01-09', null, '${M}', '2026-12-20 18:00+00'),
  ('${P4}', '${A}', 'PO-4', 'Confirmed', '2027-02-28', null, null, '${U}', '2026-12-20 18:00+00'),
  ('${P5}', '${A}', 'PO-5', 'Received', '2026-12-01', null, null, '${U}', '2026-12-20 18:00+00'),
  ('${PB}', '${B}', 'PO-9', 'Confirmed', '2026-12-28', null, null, '${X}', '2026-12-20 18:00+00');
create table public.po_vendor_emails (id uuid primary key default gen_random_uuid(), company_entity_id uuid, po_header_id uuid, to_email text, cc_emails text[],
  subject text, status text, sent_at timestamptz, queued_by uuid, doc_token_hash text);
insert into public.po_vendor_emails (company_entity_id, po_header_id, to_email, cc_emails, subject, status, sent_at, queued_by) values
  ('${A}', '${P1}', 'Mia@Harbor.example', array['ops@harbor.example', 'ann@us.example'], 'PO-1', 'sent', '2026-12-22 18:00+00', '${U}'),
  ('${A}', '${P2}', 'mia@harbor.example', null, 'PO-2', 'sent', '2026-12-17 18:00+00', '${N}'),
  ('${A}', '${P3}', 'x@y.example', null, 'PO-3', 'sent', '2026-12-17 18:00+00', '${U}'),
  ('${A}', '${P5}', 'x@y.example', null, 'PO-5', 'sent', '2026-12-17 18:00+00', '${U}'),
  ('${A}', '${P4}', 'x@y.example', null, 'PO-4', 'cancelled', '2026-12-17 18:00+00', '${U}'),
  ('${A}', '${PB}', 'x@y.example', null, 'PO-9', 'sent', '2026-12-17 18:00+00', '${X}');
create table public.po_status_history (po_header_id uuid, old_status text, new_status text, changed_by uuid, changed_at timestamptz);
insert into public.po_status_history values ('${P3}', 'Draft', 'Confirmed', '${N}', '2026-12-22 18:00+00'), ('${P4}', 'Draft', 'Confirmed', '${N}', '2026-12-20 18:00+00'),
  ('${P5}', 'Shipped', 'Received', '${U}', '2026-12-22 18:00+00'), ('${P2}', null, 'Confirmed', '${U}', '2026-12-22 18:00+00');
create function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
create trigger po_u before update on public.po_headers for each row execute function public.set_updated_at();
create table public.silo_today_watch_offers (offer_key text, company_entity_id uuid, area_key text, rule text, cadence text, check_title text,
  check_query text not null, backtest_query text not null, ready_query text, connect_href text, connect_label text, active boolean default true);
grant select, update on public.po_headers to authenticated;
grant select on all tables in schema public to authenticated;
-- As production has it: a person reads some of an email's columns.
revoke select on public.po_vendor_emails from authenticated;
grant select (id, company_entity_id, po_header_id, to_email, cc_emails, subject, status, sent_at, queued_by) on public.po_vendor_emails to authenticated;
`);
await db.exec(sql); await db.exec(sql);
if (MUT !== 'allcolumns') { await db.exec(cols); await db.exec(cols); }
if (MUT !== 'paidonly') { await db.exec(pay); await db.exec(pay); }

const types = Object.fromEntries((await owner('select * from public.silo_record_types where company_entity_id is null')).map((t) => [t.record_type, t]));
assert.ok(types.po.row_actions.includes('assign_po'));
assert.equal((await owner('select waiting_query from public.silo_record_types where company_entity_id is not null'))[0].waiting_query, null, "a workspace's own type is left alone");
assert.match(await fails("update public.silo_record_types set waiting_query = 'select x as key from t where k = any({{keys}})' where record_type = 'po'") || '', /waiting_shape/);

const fill = (q, keys) => q.split('{{company}}').join(`'${A}'::uuid`).split('{{keys}}').join(`array[${keys.map((k) => `'${k}'`)}]::text[]`);
const waits = async (t, keys) => (await db.query(fill(types[t].waiting_query, keys))).rows;
const brief = (rows) => rows.map((r) => [r.kind, r.headline, r.detail, r.action, r.overdue]);

// Bills: approved and not paid; a question nobody else answered; given away.
await as(U);
assert.deepEqual(brief(await waits('bill', [B1, B2, B3, B4, B5, B6, BB])), [
  ['paid', 'Harbor Mill: $125.00 to be paid', 'You approved it Dec 22', 'create_silo_task', true],
  ['answer', 'Dye House: Is it the dye lot?', 'You asked Dec 20, no answer yet', 'note_payment_request', true],
  ['given', 'Ned has INV-3', 'You gave it Dec 22', 'assign_bill', false],
  ['done', 'Cartons is paid', 'Ned, Dec 22', '', false],
], 'what was finished since yesterday, and nothing older; asking twice is not an answer; a teammate touching it is; a bill sent back is not waiting to be paid');
await as(N);
assert.deepEqual(brief(await waits('bill', [B1, B2, B3])).map((r) => r[1] + ' / ' + r[2]), ['Harbor Mill: $125.00 to be paid / Ann approved it Dec 22', 'Dye House: Is it the dye lot? / Ann asked Dec 20, no answer yet', 'INV-3 is with Ned / Ann, Dec 22'], 'what I gave away is mine to follow, not everyone\'s');

await as(M);
assert.equal((await waits('bill', [B3])).filter((r) => r.kind === 'given').length, 0, 'nor a bystander\'s');

// Where bills are paid through an inbox, an approved one is sent there once.
const paid = async () => { await as(U); return (await waits('bill', [B1]))[0]; };
await owner(`update public.company_settings set bill_pay_forward_email = 'pay@a.example' where company_entity_id = '${A}'`);
assert.deepEqual([(await paid()).action, (await paid()).detail], ['forward_bills', 'You approved it Dec 22']);
await owner(`insert into public.payment_request_activity (company_entity_id, payment_request_id, activity_type, created_by, created_at) values ('${A}', '${B1}', 'forwarded_to_bill_pay', '${U}', '2026-12-23 18:00+00')`);
assert.deepEqual([(await paid()).action, (await paid()).detail], ['create_silo_task', 'You approved it Dec 22, sent to bill pay Dec 23']);

// Before the press, the review shows the inbox and the files that will go.
await owner('create table public.silo_action_capabilities (capability text, inputs jsonb)');
await owner(`insert into public.silo_action_capabilities values ('forward_bills', '{"x-silo-edge": true}'), ('send_review', '{"x-silo-edge": true}')`);
await db.exec(`alter table public.payment_requests add column file_name text, add column file_path text, add column file_url text;
create table public.payment_request_files (id uuid primary key default gen_random_uuid(), payment_request_id uuid, file_name text, file_path text, file_url text, created_at timestamptz);
insert into public.payment_request_files (payment_request_id, file_name, file_path, created_at) values
  ('${B1}', 'invoice.pdf', '${B1}/1.pdf', '2026-12-20'), ('${B1}', 'page 2.pdf', '${B1}/2.pdf', '2026-12-21'), ('${B1}', 'receipt.pdf', '${B1}/confirmation/r.pdf', '2026-12-22'),
  ('${BB}', 'theirs.pdf', '${BB}/1.pdf', '2026-12-20');
update public.payment_requests set file_name = 'old.pdf', file_path = 'x/old.pdf', file_url = 'https://old.example/1' where id = '${B2}';
grant select on public.payment_request_files to authenticated;`);
await db.exec(factsSql); await db.exec(factsSql);
const carried = await owner(`select capability, inputs ->> 'x-facts' as q from public.silo_action_capabilities order by 1`);
assert.equal(carried[1].q, null, 'only the bill forward carries it');
const shows = async (bill) => { await as(U); return (await db.query(carried[0].q.split('{{company}}').join(`'${A}'::uuid`).split('{{record}}').join(`'${bill}'::uuid`))).rows.map((r) => r.label + ' ' + r.value); };
assert.deepEqual(await shows(B1), ['To pay@a.example', 'File invoice.pdf, page 2.pdf'], 'a payment confirmation is not the bill');
assert.deepEqual(await shows(B2), ['To pay@a.example', 'File old.pdf'], 'an older bill keeps its file on itself');
assert.deepEqual(await shows(B3), ['To pay@a.example', 'File None']);
assert.deepEqual(await shows(BB), [], "another workspace's bill shows nothing");
const sends = async (bill) => { await as(U); return Object.assign({}, ...(await db.query(carried[0].q.split('{{company}}').join(`'${A}'::uuid`).split('{{record}}').join(`'${bill}'::uuid`))).rows.map((r) => r.expected)); };
assert.deepEqual([await sends(B1), await sends(B2), await sends(B3)], [{ to: 'pay@a.example', files: [`${B1}/1.pdf | `, `${B1}/2.pdf | `] }, { to: 'pay@a.example', files: ['x/old.pdf | https://old.example/1'] }, { to: 'pay@a.example', files: [] }], 'the documents themselves, not their names');
await owner(`update public.company_settings set bill_pay_provider = null where company_entity_id = '${A}'`);
assert.equal((await shows(B1))[0], 'To Not set', 'an address with no provider is not an inbox');

// POs: emailed, and nothing has moved since.
const G = 'select public.beacon_assign_po($1, $2, $3) as r';
await as(U);
const po = await waits('po', ['PO-1', 'PO-2', 'PO-3', 'PO-4', 'PO-5', 'PO-9']);
assert.deepEqual(brief(po), [
  ['reply', 'Harbor Mill to answer about PO-1', 'You emailed Dec 22, no arrival date since', 'send_po_email', false],
  ['reply', 'Harbor Mill to answer about PO-2', 'Ned emailed Dec 17, nothing has moved since', 'send_po_email', true],
  ['done', 'PO-3 is Confirmed', 'Ned, Dec 22', '', false],
  ['done', 'PO-5 is Received', 'You, Dec 22', '', false],
], 'PO-3 moved after its email, PO-4 was never sent, PO-5 is closed, PO-9 is another workspace');
assert.deepEqual(po[0].reply, { from: ['mia@harbor.example', 'ops@harbor.example'], names: ['PO-1'], subject: 'PO-1', who: 'Harbor Mill', action: 'set_po_arrival' }, 'a colleague on copy is not the vendor');

// Giving a PO to someone: as the caller, and only to someone who can open it.
await as(U);
assert.equal((await db.query(G, [P2, null, N])).rows[0].r.assigned_to, N);
assert.match(await fails(G, [P2, null, U]) || '', /changed since you opened it/, 'someone else was given it first');
assert.match(await fails(G, [P2, N, X]) || '', /not in this workspace/);
assert.match(await fails(G, [P2, N, M]) || '', /cannot open this purchase order/, 'a member who cannot see it is not given it');
await db.query(G, [P3, null, M]);
assert.match(await fails(G, [PB, null, U]) || '', /changed since/, "another workspace's PO");
await db.query(G, [P2, N, null]); await db.query(G, [P2, null, N]);
await as(U);
assert.deepEqual(brief(await waits('po', ['PO-2', 'PO-3'])).map((r) => [r[0], r[1]]), [['reply', 'Harbor Mill to answer about PO-2'], ['given', 'Mia has PO-3']],
  'handing a PO over, even twice, is not the PO moving');
await owner(`update public.po_headers set expected_arrival_date = '2027-01-20' where id = '${P2}'`);
await as(U);
assert.deepEqual((await waits('po', ['PO-2'])).map((r) => r.headline), ['Ned has PO-2'], 'a new date is');
await as(N);
assert.match(await fails(G, [P4, null, U]) || '', /not available to you/, 'without PO editing');
await as(U, { off: 'set_po_arrival' });
assert.match(await fails(G, [P4, null, N]) || '', /not available to you/, 'the workspace switch closes it');
assert.equal((await owner("select has_function_privilege('anon', 'public.beacon_assign_po(uuid,uuid,uuid)', 'execute') as x"))[0].x, false);

// The next ones: each names its records, so the review opens from Today too.
const offers = Object.fromEntries((await owner('select * from public.silo_today_watch_offers')).map((o) => [o.offer_key, o]));
assert.equal((await owner('select count(*)::int as n from public.silo_today_watch_offers'))[0].n, 2, 'applied twice, offered once');
for (const t of Object.values(types)) assert.ok(offers[t.next_offer], `${t.record_type} names a real offer`);
const run = async (o, col) => (await owner(fill(offers[o][col], []))) ;
const due = await run('ap.past_due_unapproved', 'check_query');
assert.equal(due[0].headline, '2 bills are past due and not approved, the oldest by 22 days.');
assert.deepEqual(due[0].records, [{ type: 'bill', key: B5 }, { type: 'bill', key: B3 }]);
const late = await run('purchasing.no_arrival', 'check_query');
assert.deepEqual([late.length, late[0].headline, late[0].records], [1, 'PO-1 ships Dec 28 and has no arrival date.', [{ type: 'po', key: 'PO-1' }]]);
for (const o of Object.keys(offers)) {
  assert.deepEqual(Object.keys((await run(o, 'backtest_query'))[0]), ['label', 'value', 'last_year', 'base_label', 'fired']);
  assert.equal((await run(o, 'ready_query')).length, 1);
}
await owner("update public.payment_requests set workflow_status = 'approved'");
assert.equal((await run('ap.past_due_unapproved', 'check_query')).length, 0, 'nothing to say says nothing');

const verify = await readFile(new URL('../../supabase/verify_v2_schema.d/follow_through_on_boards.sql', import.meta.url), 'utf8');
assert.equal((await owner(verify))[0].follow_through_on_boards, 'ok');
const reads = await readFile(new URL('../../supabase/verify_v2_schema.d/follow_up_reads_vendor_emails.sql', import.meta.url), 'utf8');
assert.equal((await owner(reads))[0].follow_up_reads_vendor_emails, 'ok');
await db.exec(sql);
assert.match((await owner(reads))[0].follow_up_reads_vendor_emails, /^BROKEN/, 'the old question is named');
console.log('board-follow-through: ok');
