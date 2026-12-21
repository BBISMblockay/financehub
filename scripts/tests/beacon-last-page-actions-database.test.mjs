// 20261221020000 on real PostgreSQL (PGlite): the last page actions join the
// canvas (Blake 2026-12-21, "Yes, 51 move, 7 stay"). Record saves are declared
// from each page's own save; saves with rules of their own run one shared
// function as the person, compared with what they reviewed; the three rows
// held on a safeguard get it; everything stays behind the Test Company pilot.
//
// Mutations (BEACON_LAST_MUTATION=<name>; CI requires each to FAIL):
//   compnostatus  a comp request decided after its status moved since review
//   compnogate    someone without comp authority decides a request
//   paynocompare  a payment request whose amount changed since review is edited
//   paidnolog     marking a bill paid leaves no activity line
//   recvnocompare a delivery that changed since review is confirmed
//   stripeolder   an older Stripe status overwrites a newer one
//   nopilot       a declared row is not behind the pilot gate
//   nofind        a record is named by its id, not the column the person knows
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.BEACON_LAST_MUTATION || '';
const MUTS = {
  compnostatus: ['     and r.status = p_reviewed_status and r.status <> \'draft\'\n', "     and r.status <> 'draft'\n"],
  compnogate: ["  if not public.silo_operation_on_for_me('decide_comp_request') or not coalesce(public.current_user_can_manage_comp_requests(), false) then",
    "  if not public.silo_operation_on_for_me('decide_comp_request') then"],
  paynocompare: ["  if v_old.id is null or v_old.amount_due is distinct from p_reviewed_amount_due then\n    raise exception 'This request changed since you reviewed it.' using errcode = '40001';\n  end if;\n  update public.payment_requests r\n     set amount_due",
    "  if v_old.id is null then\n    raise exception 'This request changed since you reviewed it.' using errcode = '40001';\n  end if;\n  update public.payment_requests r\n     set amount_due"],
  paidnolog: ["      ('completed_changed', 'completed', v_old.completed::text, 'true', 'Marked paid')\n    ) a(t, f, o, n, m)\n   where a.o is distinct from a.n;",
    "      ('completed_changed', 'completed', v_old.completed::text, 'true', 'Marked paid')\n    ) a(t, f, o, n, m)\n   where false;"],
  recvnocompare: ['  if v_now is distinct from v_seen or v_d.received_date is distinct from p_reviewed_received_date then', '  if false then'],
  stripeolder: ["  if v_id is not null and (\n       select array_position", "  if false and (\n       select array_position"],
  nopilot: ["   where c.capability = p_cap and coalesce(c.gate, '') not like 'beacon_create_pilot_%';", '   where false;'],
  nofind: ["    if v_d ? 'find' then v_target := v_target || jsonb_build_object('find_by', v_d -> 'find'); end if;\n", '\n'],
};
if (MUT && !MUTS[MUT]) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const U = 'aaaaaaaa-0000-4000-8000-000000000001';   // finance and purchasing
const N = 'aaaaaaaa-0000-4000-8000-000000000002';   // no money or people authority
const L1 = 'bbbbbbbb-0000-4000-8000-000000000001';
const E1 = 'cccccccc-0000-4000-8000-000000000001';
const PR = 'dddddddd-0000-4000-8000-000000000001';
const D1 = 'eeeeeeee-0000-4000-8000-000000000001';
const PL1 = 'eeeeeeee-0000-4000-8000-0000000000a1';
const PL2 = 'eeeeeeee-0000-4000-8000-0000000000a2';
const T1 = 'ffffffff-0000-4000-8000-000000000001';

const as = async (uid, company, off = '') => {
  await db.exec('reset role;');
  await db.query('select set_config($1, $2, false), set_config($3, $4, false), set_config($5, $6, false)',
    ['test.uid', uid, 'test.company', company, 'test.off', off]);
  await db.exec('set role authenticated;');
};
const owner = async (sql, params = []) => { await db.exec('reset role;'); return (await db.query(sql, params)).rows; };
const fails = async (sql, params = []) => { try { await db.query(sql, params); return null; } catch (e) { return String(e.message || e); } };
const CALL = 'select public.beacon_call($1, $2::jsonb, $3::uuid) as r';
const call = async (cap, args) => (await db.query(CALL, [cap, JSON.stringify(args), crypto.randomUUID()])).rows[0].r.result;

await db.exec(`
create role anon; create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create table public.entities (id uuid primary key);
insert into public.entities values ('${A}'), ('${B}');
create function public.active_company_id() returns uuid language sql stable as $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.po_builder_can_write() returns boolean language sql stable as $$ select auth.uid() is not null $$;
create function public.current_user_can_manage_payment_requests() returns boolean language sql stable as $$ select auth.uid() <> '${N}'::uuid $$;
create function public.current_user_can_manage_comp_requests() returns boolean language sql stable as $$ select auth.uid() <> '${N}'::uuid $$;
create function public.silo_operation_on_for_me(p text) returns boolean language sql stable as $$
  select not (p = any (string_to_array(coalesce(current_setting('test.off', true), ''), ','))) $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language sql as $$ select $$;
create table public.silo_action_capabilities (capability text primary key, suite text, label text, service_kind text, service_ref text,
  catalog_state text, active boolean not null default false, mcp_aliases text[] not null default '{}', safeguards text[] not null default '{}',
  inputs jsonb not null default '{"type":"object"}', service_args jsonb not null default '{}', gate text, page_href text,
  exposure jsonb not null default '{"canvas":true,"mcp":true,"background":true}');
-- As production (20261219010000): a row may only name a gate that exists.
create function public.silo_operation_gate_valid() returns trigger language plpgsql as $$
begin
  if new.gate is not null and to_regprocedure('public.' || new.gate || '()') is null then
    raise exception 'gate % is not a function public.%()', new.gate, new.gate;
  end if;
  return new;
end $$;
create trigger silo_operation_gate_valid before insert or update of gate, label on public.silo_action_capabilities
  for each row execute function public.silo_operation_gate_valid();
create function public.silo_operation_catalog(p_surface text) returns table (capability text, runnable boolean)
language plpgsql stable as $$
declare r record; ok boolean;
begin
  for r in select * from public.silo_action_capabilities loop
    ok := true;
    if r.gate is not null then execute format('select coalesce(public.%I(), false)', r.gate) into ok; end if;
    capability := r.capability;
    runnable := ok and r.catalog_state = 'canvas' and cardinality(r.safeguards) = 0;
    return next;
  end loop;
end $$;

create table public.launch_calendar (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, title text);
insert into public.launch_calendar values ('${L1}', '${A}', 'Spring drop');
create table public.launch_assets (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  launch_id uuid not null references public.launch_calendar(id), asset_name text, asset_type text, asset_url text, file_path text,
  uploaded_by uuid, notes text, created_at timestamptz not null default now());
create table public.seo_tasks (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, title text not null);
insert into public.seo_tasks values ('${T1}', '${A}', 'Hats page title');
create table public.seo_task_publications (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  task_id uuid not null, published_at timestamptz not null, published_by uuid, method text not null, note text);
create table public.po_headers (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, po_name text);
create table public.po_vendor_emails (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  po_header_id uuid not null references public.po_headers(id), to_email text not null, subject text not null, body text not null,
  cc_emails text[] not null default '{}', status text not null default 'queued', queued_by uuid);
create table public.payment_request_files (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, file_name text);
create table public.employees (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, name text not null);
insert into public.employees values ('${E1}', '${A}', 'Jo');
create table public.comp_adjustment_requests (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  employee_id uuid not null references public.employees(id), adjustment_type text not null, current_compensation text,
  proposed_compensation text, current_title text, proposed_title text, effective_date date, justification text not null,
  status text not null default 'draft', finance_notes text, reviewed_by uuid, decided_at timestamptz, submitted_at timestamptz);
create table public.comp_adjustment_request_activity (id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  request_id uuid not null, activity_type text not null, message text);
create table public.payment_requests (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  invoice_number text, amount_due numeric not null, priority text default 'normal', payment_type text, payment_detail text,
  internal_notes text, workflow_status text default 'new', completed boolean default false, date_completed date, updated_by uuid);
insert into public.payment_requests (id, company_entity_id, invoice_number, amount_due) values ('${PR}', '${A}', 'INV-9', 120);
create table public.payment_request_activity (id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  payment_request_id uuid not null, activity_type text not null, field_name text, old_value text, new_value text, message text, created_by uuid);
create table public.incoming_shipment_drafts (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  received_date date, state text not null default 'pending');
insert into public.incoming_shipment_drafts values ('${D1}', '${A}', '2026-12-20', 'pending');
create table public.incoming_shipment_draft_lines (id uuid primary key default gen_random_uuid(), draft_id uuid not null,
  po_line_id uuid not null, qty numeric);
insert into public.incoming_shipment_draft_lines (draft_id, po_line_id, qty) values ('${D1}', '${PL1}', 10), ('${D1}', '${PL2}', 4);
create function public.silo_receiving_confirm_draft(p_draft_id uuid) returns json language plpgsql as $$
begin
  update public.incoming_shipment_drafts set state = 'applied' where id = p_draft_id;
  return json_build_object('draft_id', p_draft_id, 'state', 'applied', 'changed', true);
end $$;
create table public.stripe_connect_accounts (company_entity_id uuid, stripe_account_id text);
insert into public.stripe_connect_accounts values ('${A}', 'acct_1');
create table public.stripe_invoices (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, stripe_account_id text,
  stripe_invoice_id text, stripe_customer_id text, customer_name text, customer_email text, number text, status text, currency text,
  subtotal_cents bigint, tax_cents bigint, total_cents bigint, amount_due_cents bigint, amount_paid_cents bigint, amount_remaining_cents bigint,
  collection_method text, description text, footer text, due_date timestamptz, finalized_at timestamptz, paid_at timestamptz,
  voided_at timestamptz, marked_uncollectible_at timestamptz, hosted_invoice_url text, invoice_pdf_url text, stripe_synced_at timestamptz,
  raw jsonb, updated_at timestamptz, unique (company_entity_id, stripe_invoice_id));
create table public.stripe_invoice_lines (company_entity_id uuid, invoice_id uuid, stripe_line_id text, description text, quantity numeric,
  unit_amount_cents bigint, amount_cents bigint, currency text, period_start timestamptz, period_end timestamptz, metadata jsonb);
create table public.stripe_invoice_customers (company_entity_id uuid, stripe_customer_id text, name text, email text);
create function public.stripe_cents(p jsonb, k text) returns bigint language sql immutable as $$ select (p ->> k)::bigint $$;
create function public.stripe_decimal_cents(p jsonb, k text) returns bigint language sql immutable as $$ select null::bigint $$;
create function public.stripe_epoch(p bigint) returns timestamptz language sql immutable as $$ select to_timestamp(p) $$;

do $t$ declare t text; begin
  foreach t in array array['launch_assets', 'seo_task_publications', 'po_vendor_emails', 'comp_adjustment_requests',
                           'payment_requests', 'incoming_shipment_drafts'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy co on public.%I for all to authenticated using (company_entity_id = public.active_company_id()) with check (company_entity_id = public.active_company_id())', t);
  end loop; end $t$;

insert into public.silo_action_capabilities (capability, suite, label, service_kind, service_ref, catalog_state, gate, safeguards) values
  ('edit_launch_asset', 'Launch', 'Attach or edit a launch asset', 'record_write', 'launch_assets', 'page', null, '{}'),
  ('approve_seo_fix', 'SEO', 'Approve and publish an SEO fix', 'record_write', 'seo_task_publications', 'page', null, '{}'),
  ('queue_po_email', 'Purchasing', 'Draft, queue or take back a PO email', 'record_write', 'po_vendor_emails', 'page', null, '{}'),
  ('attach_payment_request_file', 'AP', 'Attach a file', 'record_write', 'payment_request_files', 'page', null, '{}'),
  ('file_comp_request', 'People', 'File a comp request', 'record_write', 'comp_adjustment_requests', 'page', null, '{}'),
  ('decide_comp_request', 'People', 'Decide a comp request', 'record_write', 'comp_adjustment_requests', 'page', null, '{}'),
  ('edit_payment_request', 'AP', 'Edit a payment request', 'record_write', 'payment_requests', 'page', 'current_user_can_manage_payment_requests', '{}'),
  ('mark_bill_paid', 'AP', 'Mark a bill paid', 'record_write', 'payment_requests', 'page', 'current_user_can_manage_payment_requests', '{}'),
  ('confirm_receiving', 'Purchasing', 'Confirm a delivery', 'rpc', 'silo_receiving_confirm_draft', 'page', null, '{refuse a changed draft}'),
  ('send_customer_invoice', 'AR', 'Send an invoice', 'edge', 'stripe-invoice', 'page', null, '{the Stripe refresh must refuse a status older than the one stored}'),
  ('void_customer_invoice', 'AR', 'Void an invoice', 'edge', 'stripe-invoice', 'page', null, '{the Stripe refresh must refuse a status older than the one stored}'),
  ('work_while_away', 'Today', 'Work while away', 'rpc', 'silo_delegate_grant_start', 'page', null, '{}');
grant usage on schema public, auth to authenticated;
grant select on public.silo_action_capabilities, public.launch_calendar, public.seo_tasks, public.employees, public.po_headers,
  public.incoming_shipment_draft_lines, public.stripe_invoices to authenticated;
grant select, insert, update, delete on public.launch_assets, public.seo_task_publications, public.po_vendor_emails, public.payment_request_files,
  public.comp_adjustment_requests, public.comp_adjustment_request_activity, public.payment_requests, public.payment_request_activity,
  public.incoming_shipment_drafts to authenticated;
`);
const read = (f) => readFile(new URL('../../supabase/migrations/' + f, import.meta.url), 'utf8');
for (const f of ['20261219042000_beacon_field_receipts.sql', '20261219044000_beacon_reviewed_field_save.sql',
                 '20261220010000_beacon_record_create.sql', '20261220030000_beacon_record_edit.sql', '20261220040000_beacon_every_action.sql']) {
  await db.exec(await read(f));
}
let sql = await read('20261221020000_beacon_last_page_actions.sql');
if (MUT) { assert.ok(sql.includes(MUTS[MUT][0]), `mutation ${MUT} is stale`); sql = sql.split(MUTS[MUT][0]).join(MUTS[MUT][1]); }
for (let i = 0; i < 2; i++) await db.exec(sql);
await owner('insert into public.beacon_create_pilot (company_entity_id) values ($1) on conflict do nothing', [A]);
const row = async (cap) => (await owner('select * from public.silo_action_capabilities where capability = $1', [cap]))[0];

let passed = 0;
const check = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };

await check('declared page saves join the canvas from the page\'s own fields; uploads and standing grants stay pages', async () => {
  const asset = await row('edit_launch_asset');
  assert.equal(asset.catalog_state, 'canvas');
  assert.deepEqual(asset.inputs['x-order'], ['launch_id', 'asset_name', 'asset_url', 'asset_type', 'notes']);
  assert.equal('file_path' in asset.inputs.properties, false, 'an upload path is not offered');
  assert.equal(asset.inputs['x-target'].find_by, 'asset_name', 'named by what a person calls it');
  assert.deepEqual(asset.inputs['x-fixed'], { create: { uploaded_by: '$me' } });
  const seo = await row('approve_seo_fix');
  assert.deepEqual(seo.inputs.properties.task_id['x-record'], { table: 'seo_tasks', find_by: 'title', column: 'task_id' });
  assert.deepEqual((await row('queue_po_email')).inputs['x-target'].where, { status: 'queued' }, 'only a queued email is changed');
  for (const c of ['attach_payment_request_file', 'work_while_away']) assert.equal((await row(c)).catalog_state, 'page', c);
});

await check('every moved row is behind the Test Company pilot, chained to its own gate', async () => {
  for (const c of ['edit_launch_asset', 'file_comp_request', 'edit_payment_request', 'confirm_receiving', 'send_customer_invoice']) {
    assert.equal((await row(c)).gate, 'beacon_create_pilot_' + c, c);
  }
  assert.equal((await row('mark_bill_paid')).service_args.beacon_pilot_previous_gate, 'current_user_can_manage_payment_requests');
  await as(U, B);
  assert.match(await fails(CALL, ['mark_bill_paid', JSON.stringify({ p_payment_request_id: PR, p_reviewed_amount_due: 120 }), null]) || '', /not available/);
});

await check('a comp request is filed as the person, and submitting writes its activity line', async () => {
  await as(U, A);
  const r = await call('file_comp_request', { p_employee_id: E1, p_adjustment_type: 'raise', p_justification: 'Took on purchasing', p_submit: true });
  assert.equal(r.status, 'submitted');
  const act = await owner('select activity_type from public.comp_adjustment_request_activity where request_id = $1', [r.id]);
  assert.deepEqual(act.map((x) => x.activity_type), ['submitted']);
  await as(U, A, 'file_comp_request');
  assert.match(await fails('select public.beacon_file_comp_request($1, $2, $3, false)', [E1, 'raise', 'x']) || '', /not available/, 'the off switch is asked');
});

await check('a decision compares the status the person reviewed and needs comp authority', async () => {
  await as(U, A);
  const r = await call('file_comp_request', { p_employee_id: E1, p_adjustment_type: 'bonus', p_justification: 'Q4', p_submit: true });
  await as(N, A);
  assert.match(await fails('select public.beacon_decide_comp_request($1, $2, $3)', [r.id, 'submitted', 'approved']) || '', /not available/);
  await as(U, A);
  assert.match(await fails('select public.beacon_decide_comp_request($1, $2, $3)', [r.id, 'in_review', 'approved']) || '', /changed since you reviewed/);
  const d = await call('decide_comp_request', { p_comp_adjustment_request_id: r.id, p_reviewed_status: 'submitted', p_status: 'approved', p_finance_notes: 'ok' });
  assert.equal(d.status, 'approved');
  const [got] = await owner('select status, reviewed_by, decided_at is not null as dated from public.comp_adjustment_requests where id = $1', [r.id]);
  assert.deepEqual(got, { status: 'approved', reviewed_by: U, dated: true });
});

await check('a payment request edit compares the reviewed amount and logs each change', async () => {
  await as(U, A);
  assert.match(await fails('select public.beacon_edit_payment_request($1, $2, $3)', [PR, 99, 130]) || '', /changed since you reviewed/);
  assert.equal((await owner('select amount_due from public.payment_requests where id = $1', [PR]))[0].amount_due, '120');
  await call('edit_payment_request', { p_payment_request_id: PR, p_reviewed_amount_due: 120, p_amount_due: 130.555, p_priority: 'high' });
  const [p] = await owner('select amount_due, priority from public.payment_requests where id = $1', [PR]);
  assert.deepEqual(p, { amount_due: '130.56', priority: 'high' });
  const logs = (await owner('select activity_type from public.payment_request_activity where payment_request_id = $1 order by activity_type', [PR])).map((x) => x.activity_type);
  assert.deepEqual(logs, ['amount_changed', 'priority_changed']);
  await as(N, A);
  assert.match(await fails('select public.beacon_edit_payment_request($1, $2, $3)', [PR, 130.56, 1]) || '', /not available/);
});

await check('marking a bill paid compares the amount, dates it, logs it, and a second press changes nothing', async () => {
  await as(U, A);
  assert.match(await fails('select public.beacon_mark_bill_paid($1, $2)', [PR, 120]) || '', /changed since you reviewed/);
  const r = await call('mark_bill_paid', { p_payment_request_id: PR, p_reviewed_amount_due: 130.56 });
  assert.equal(r.saved, true);
  const [p] = await owner('select workflow_status, completed, date_completed is not null as dated from public.payment_requests where id = $1', [PR]);
  assert.deepEqual(p, { workflow_status: 'paid', completed: true, dated: true });
  const n = (await owner("select count(*)::int as n from public.payment_request_activity where payment_request_id = $1 and activity_type in ('status_changed', 'completed_changed')", [PR]))[0].n;
  assert.equal(n, 2);
  assert.equal((await call('mark_bill_paid', { p_payment_request_id: PR, p_reviewed_amount_due: 130.56 })).saved, false);
});

await check('confirming a delivery refuses one that changed since it was reviewed, and runs the page\'s confirm otherwise', async () => {
  await as(U, A);
  const lines = [{ po_line_id: PL1, qty: 10 }, { po_line_id: PL2, qty: 4 }];
  assert.match(await fails('select public.beacon_confirm_receiving($1, $2::jsonb, $3::date)',
    [D1, JSON.stringify([{ po_line_id: PL1, qty: 10 }, { po_line_id: PL2, qty: 5 }]), '2026-12-20']) || '', /changed since you reviewed/);
  assert.match(await fails('select public.beacon_confirm_receiving($1, $2::jsonb, $3::date)', [D1, JSON.stringify(lines), '2026-12-19']) || '',
    /changed since you reviewed/, 'the received date is part of what was reviewed');
  assert.equal((await owner('select state from public.incoming_shipment_drafts where id = $1', [D1]))[0].state, 'pending');
  const r = await call('confirm_receiving', { p_incoming_shipment_draft_id: D1, p_reviewed_lines: [...lines].reverse(), p_reviewed_received_date: '2026-12-20' });
  assert.equal(r.state, 'applied', 'line order does not matter');
  assert.equal((await row('confirm_receiving')).safeguards.length, 0);
});

await check('a Stripe read older in status than what is stored is left alone; the send and void rows join the canvas', async () => {
  await owner(`select public.stripe_sync_invoice($1, 'acct_1', '{"id":"in_1","status":"void","number":"A-1"}'::jsonb, now() - interval '1 minute')`, [A]);
  await owner(`select public.stripe_sync_invoice($1, 'acct_1', '{"id":"in_1","status":"open","number":"A-1"}'::jsonb, now())`, [A]);
  assert.equal((await owner("select status from public.stripe_invoices where stripe_invoice_id = 'in_1'"))[0].status, 'void');
  await owner(`select public.stripe_sync_invoice($1, 'acct_1', '{"id":"in_2","status":"open","number":"A-2"}'::jsonb, now() - interval '1 minute')`, [A]);
  await owner(`select public.stripe_sync_invoice($1, 'acct_1', '{"id":"in_2","status":"paid","number":"A-2"}'::jsonb, now())`, [A]);
  assert.equal((await owner("select status from public.stripe_invoices where stripe_invoice_id = 'in_2'"))[0].status, 'paid', 'a newer status still lands');
  for (const [c, a] of [['send_customer_invoice', 'send'], ['void_customer_invoice', 'void']]) {
    const r = await row(c);
    assert.equal(r.catalog_state, 'canvas', c);
    assert.equal(r.safeguards.length, 0, c);
    assert.equal(r.service_args.body.action, a, c);
    assert.equal(r.inputs.properties.invoice_id['x-record'].table, 'stripe_invoices', c);
  }
});

await check('anon can run none of the new functions', async () => {
  for (const f of ['beacon_file_comp_request(uuid,text,text,boolean,text,text,text,text,date,uuid)', 'beacon_decide_comp_request(uuid,text,text,text,uuid)',
                   'beacon_edit_payment_request(uuid,numeric,numeric,text,text,text,text,uuid)', 'beacon_mark_bill_paid(uuid,numeric,text,uuid)',
                   'beacon_confirm_receiving(uuid,jsonb,date,uuid)']) {
    assert.equal((await owner(`select has_function_privilege('anon', 'public.${f}', 'execute') as x`))[0].x, false, f);
  }
});

console.log(`\n${passed} passed${MUT ? ` (mutation ${MUT} NOT caught)` : ''}`);
if (MUT) process.exit(1);
