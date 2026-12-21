// 20261221010000 on real PostgreSQL (PGlite): the canvas saves bank runs 5-8
// could not reach -- PO line costs, receiving a shipment, approving a payment
// request only as reviewed -- run as the person, compare against what they
// reviewed, keep nothing on a partial failure, and honour the workspace's
// off switch. The catalog rows join the canvas behind the pilot gate.
//
// Mutations (BEACON_REMAINING_MUTATION=<name>; CI requires each to FAIL):
//   costnocompare   a line cost changed since review is overwritten
//   costnoswitch    the off switch is not asked before saving costs
//   recvnostatus    a shipment changed since review is received anyway
//   recvnopo        a line of another PO is put on the shipment
//   recvnoline      a shipment line changed since review is overwritten
//   approvenoamount a bill whose amount changed is approved
//   approvenogate   someone without payment-request authority approves
//   approvenostatus a bill moved to another status since review is approved
//   recvnoheld      a line on the shipment with no units is refused (or a second copy made)
//   nopilot         a re-pointed row keeps its old gate (not behind the pilot)
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { costChanges, receiveChanges, prefill } from '../../v2/beacon-po-lines-review.mjs';
import { approveArgs, approvable } from '../../v2/beacon-payment-approve.mjs';

const MUT = process.env.BEACON_REMAINING_MUTATION || '';
const MUTS = {
  costnocompare: ['       and l.unit_cost is not distinct from v_from\n', '\n'],
  costnoswitch: ["  if not public.silo_operation_on_for_me('set_po_line_costs') then", "  if false then"],
  recvnostatus: ['     and s.shipment_status is not distinct from p_from_status\n', '\n'],
  recvnopo: ["    if not exists (select 1 from public.po_lines l\n                    where l.id = v_po_line and l.po_header_id = v_ship.po_header_id", "    if false and not exists (select 1 from public.po_lines l\n                    where l.id = v_po_line and l.po_header_id = v_ship.po_header_id"],
  recvnoline: ['         and x.qty is not distinct from v_from\n', '\n'],
  approvenoamount: ['     and p.amount_due is not distinct from p_amount\n', '\n'],
  approvenogate: ["  if not coalesce(public.current_user_can_manage_payment_requests(), false) then\n    raise exception 'You may not approve payment requests here' using errcode = '42501';\n  end if;\n  update", "  update"],
  approvenostatus: ["     and coalesce(p.workflow_status, 'new') = coalesce(p_status, 'new')\n", '\n'],
  recvnoheld: ["      v_held := coalesce((v_line ->> 'held')::boolean, v_from is not null);", '      v_held := v_from is not null;'],
  nopilot: ["   where c.capability = p_cap and coalesce(c.gate, '') not like 'beacon_create_pilot_%';", "   where false;"],
};
if (MUT && !MUTS[MUT]) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const U = 'aaaaaaaa-0000-4000-8000-000000000001';   // purchasing and AP
const N = 'aaaaaaaa-0000-4000-8000-000000000002';   // no payment-request authority
const PO = 'bbbbbbbb-0000-4000-8000-000000000001';
const PO2 = 'bbbbbbbb-0000-4000-8000-000000000002';
const POB = 'bbbbbbbb-0000-4000-8000-00000000000b';
const L1 = 'cccccccc-0000-4000-8000-000000000001';
const L2 = 'cccccccc-0000-4000-8000-000000000002';
const L9 = 'cccccccc-0000-4000-8000-000000000009';  // on PO2
const S1 = 'dddddddd-0000-4000-8000-000000000001';
const PR = 'eeeeeeee-0000-4000-8000-000000000001';
const as = async (uid, company, off = '') => {
  await db.exec('reset role;');
  await db.query('select set_config($1, $2, false), set_config($3, $4, false), set_config($5, $6, false)',
    ['test.uid', uid, 'test.company', company, 'test.off', off]);
  await db.exec('set role authenticated;');
};
const owner = async (sql, params = []) => { await db.exec('reset role;'); return (await db.query(sql, params)).rows; };
const fails = async (sql, params = []) => { try { await db.query(sql, params); return null; } catch (e) { return String(e.message || e); } };

await db.exec(`
create role anon; create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.po_builder_can_write() returns boolean language sql stable as $$ select auth.uid() is not null $$;
create function public.current_user_can_manage_payment_requests() returns boolean language sql stable as $$ select auth.uid() <> '${N}'::uuid $$;
create function public.can_manage_client_invoices() returns boolean language sql stable as $$ select true $$;
create function public.silo_operation_on_for_me(p text) returns boolean language sql stable as $$
  select not (p = any (string_to_array(coalesce(current_setting('test.off', true), ''), ','))) $$;
create function public.beacon_create_pilot_gate(p text) returns boolean language sql stable as $$ select true $$;
create table public.silo_action_capabilities (capability text primary key, noun text, label text, verb text, suite text,
  target_table text, service_kind text, service_ref text, page_href text, press text, undo text, money boolean default false,
  active boolean not null default false, catalog_state text, authority text, proof_kind text, needs_connection boolean default false,
  phrases text[] not null default '{}', inputs jsonb not null default '{"type":"object"}', exposure jsonb not null default '{}',
  safeguards text[] not null default '{}', mcp_aliases text[] not null default '{}', service_args jsonb not null default '{}', gate text,
  record_write jsonb);
insert into public.silo_action_capabilities (capability, noun, label, verb, suite, target_table, service_kind, service_ref, page_href,
  press, undo, catalog_state, authority, proof_kind, gate, money, safeguards, exposure, mcp_aliases) values
  ('create_marketing_item', 'add an item', 'Add a marketing item', 'save', 'Marketing', 'launch_channel_items', 'record_write',
   'launch_channel_items', '/v2/marketing-ops.html', 'person', 'none', 'canvas', 'catalog_gate', 'none', 'beacon_create_pilot_create_marketing_item', false, '{}', '{"mcp":false,"canvas":true}', '{}'),
  ('draft_customer_invoice', 'draft an invoice', 'Draft a customer invoice', 'prepare', 'AR', null, 'edge', 'stripe-invoice',
   '/v2/invoicing.html', 'person_only', 'void', 'page', 'catalog_gate', 'none', 'can_manage_client_invoices', true, '{}', '{"mcp":false,"canvas":false}', '{}'),
  ('approve_payment_request', 'approve a bill', 'Approve a payment request', 'approve', 'AP', null, 'rpc', 'silo_today_approve_payment_request',
   '/v2/request_manager.html', 'person_only', 'none', 'page', 'catalog_gate', 'none', 'current_user_can_manage_payment_requests', true,
   '{"one atomic transition that approves only the bill the person reviewed (amount, vendor, due date)"}', '{"mcp":false,"canvas":false}', '{}');
-- The catalog's gate trigger (20261219010000): a gate must already be a function.
create function public.silo_operation_gate_valid() returns trigger language plpgsql as $t$
begin
  if new.gate is not null and to_regprocedure('public.' || quote_ident(new.gate) || '()') is null then
    raise exception 'gate % is not a function public.%()', new.gate, new.gate;
  end if;
  return new;
end $t$;
create trigger silo_operation_gate_valid before insert or update of gate on public.silo_action_capabilities
  for each row execute function public.silo_operation_gate_valid();
create table public.po_headers (id uuid primary key, company_entity_id uuid not null, po_name text);
create table public.po_lines (id uuid primary key, company_entity_id uuid not null, po_header_id uuid not null, sku_snapshot text, qty numeric, unit_cost numeric);
create table public.incoming_shipments (id uuid primary key, company_entity_id uuid not null, po_header_id uuid not null,
  shipment_status text, received_date date, tracking_number text);
create table public.incoming_shipment_lines (id uuid primary key default gen_random_uuid(), company_entity_id uuid, shipment_id uuid not null,
  po_line_id uuid not null, qty numeric, created_by uuid);
create table public.payment_requests (id uuid primary key, company_entity_id uuid not null, invoice_number text, vendor_name text,
  amount_due numeric, due_date date, workflow_status text, completed boolean default false);
create table public.payment_request_activity (id uuid primary key default gen_random_uuid(), payment_request_id uuid, activity_type text,
  field_name text, new_value text, message text, created_by uuid, company_entity_id uuid);
insert into public.po_headers values ('${PO}', '${A}', 'PO-1'), ('${PO2}', '${A}', 'PO-2'), ('${POB}', '${B}', 'PO-B');
insert into public.po_lines values ('${L1}', '${A}', '${PO}', 'SKU-A', 20, 4), ('${L2}', '${A}', '${PO}', 'SKU-B', 10, 6),
  ('${L9}', '${A}', '${PO2}', 'SKU-Z', 5, 1);
insert into public.incoming_shipments values ('${S1}', '${A}', '${PO}', 'In Transit', null, 'TRK-1');
insert into public.payment_requests values ('${PR}', '${A}', 'INV-1', 'Vendor A', 125, '2026-12-28', 'in_review', false);
do $$ declare t text; begin
  foreach t in array array['po_headers','po_lines','incoming_shipments','incoming_shipment_lines','payment_requests','payment_request_activity'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy own on public.%I for all to authenticated using (company_entity_id = public.active_company_id()) with check (company_entity_id = public.active_company_id())', t);
    execute format('grant select, insert, update on public.%I to authenticated', t);
  end loop;
end $$;
grant usage on schema public, auth to authenticated;
grant select on public.silo_action_capabilities to authenticated;
`);
let sql = await readFile(new URL('../../supabase/migrations/20261221010000_beacon_remaining_actions.sql', import.meta.url), 'utf8');
if (MUT) { assert.ok(sql.includes(MUTS[MUT][0]), `mutation ${MUT} is stale`); sql = sql.split(MUTS[MUT][0]).join(MUTS[MUT][1]); }
for (let i = 0; i < 2; i++) await db.exec(sql); // idempotent

let passed = 0;
const check = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };
const costs = (po, lines) => db.query('select public.beacon_save_po_line_costs($1::uuid, $2::jsonb) as r', [po, JSON.stringify(lines)]);
const recv = (from, fromDate, date, lines, ship = S1) =>
  db.query('select public.beacon_receive_shipment($1::uuid, $2, $3::date, $4::date, $5::jsonb) as r', [ship, from, fromDate, date, JSON.stringify(lines)]);
const approve = (vendor, amount, due, status = 'in_review') => db.query('select public.beacon_approve_payment_request($1::uuid, $2, $3::numeric, $4::date, $5) as r', [PR, vendor, amount, due, status]);

await check('every row is on the canvas behind the pilot, its old gate asked after it, and nothing owed', async () => {
  const rows = await owner(`select capability, catalog_state, gate, service_args ->> 'beacon_pilot_previous_gate' prev, service_ref, safeguards,
    exposure ->> 'mcp' mcp, active from public.silo_action_capabilities order by 1`);
  const by = Object.fromEntries(rows.map(r => [r.capability, r]));
  for (const c of ['set_po_line_costs', 'receive_shipment', 'edit_marketing_item', 'draft_customer_invoice', 'approve_payment_request']) {
    assert.equal(by[c]?.catalog_state, 'canvas', c);
    assert.equal(by[c].gate, 'beacon_create_pilot_' + c, c + ' is behind the pilot');
    assert.equal(by[c].active, false, c);
    assert.deepEqual(by[c].safeguards, [], c);
    assert.equal(by[c].mcp, 'false', c);
  }
  assert.equal(by.set_po_line_costs.prev, 'po_builder_can_write');
  assert.equal(by.draft_customer_invoice.prev, 'can_manage_client_invoices');
  assert.equal(by.approve_payment_request.prev, 'current_user_can_manage_payment_requests');
  assert.equal(by.approve_payment_request.service_ref, 'beacon_approve_payment_request');
  const [m] = await owner(`select inputs from public.silo_action_capabilities where capability = 'edit_marketing_item'`);
  assert.equal(m.inputs['x-silo-edit'], true);
  assert.ok(m.inputs.properties.channel.enum.includes('sms'));
  assert.equal(m.inputs['x-target'].find_by, 'item_title');
  const fns = await owner(`select proname from pg_proc where proname like 'beacon_create_pilot_%' and proname <> 'beacon_create_pilot_gate' order by 1`);
  assert.equal(fns.length, 5);
});

await check('line costs save as the person, compared with what they saw; a changed line keeps nothing', async () => {
  await as(U, A);
  const r = (await costs(PO, [{ id: L1, from: 4, to: 4.2 }])).rows[0].r;
  assert.deepEqual([r.po_name, r.changed], ['PO-1', 1]);
  const err = await fails('select public.beacon_save_po_line_costs($1::uuid, $2::jsonb)', [PO, JSON.stringify([{ id: L2, from: 6, to: 6.5 }, { id: L1, from: 4, to: 5 }])]);
  assert.match(err, /changed since you reviewed/);
  const rows = await owner('select id, unit_cost::text c from public.po_lines where po_header_id = $1 order by sku_snapshot', [PO]);
  assert.deepEqual(rows.map(x => x.c), ['4.2', '6'], 'all or nothing');
});

await check('line costs refuse another workspace\'s PO, a line of another PO, a repeat and the off switch', async () => {
  await as(U, A);
  assert.match(await fails('select public.beacon_save_po_line_costs($1::uuid, $2::jsonb)', [POB, JSON.stringify([{ id: L1, from: 4.2, to: 3 }])]), /not in this workspace/);
  assert.match(await fails('select public.beacon_save_po_line_costs($1::uuid, $2::jsonb)', [PO, JSON.stringify([{ id: L9, from: 1, to: 2 }])]), /changed since/);
  assert.match(await fails('select public.beacon_save_po_line_costs($1::uuid, $2::jsonb)', [PO, JSON.stringify([{ id: L2, from: 6, to: 7 }, { id: L2, from: 6, to: 8 }])]), /appears once/);
  await as(U, A, 'set_po_line_costs');
  assert.match(await fails('select public.beacon_save_po_line_costs($1::uuid, $2::jsonb)', [PO, JSON.stringify([{ id: L2, from: 6, to: 7 }])]), /turned off/);
});

await check('receiving marks the shipment received on the day and puts the units that arrived on its lines', async () => {
  await as(U, A);
  const r = (await recv('In Transit', null, '2026-12-21', [{ po_line_id: L1, from: null, to: 18 }])).rows[0].r;
  assert.equal(r.tracking_number, 'TRK-1');
  const [s] = await owner('select shipment_status, received_date::text d from public.incoming_shipments where id = $1', [S1]);
  assert.deepEqual([s.shipment_status, s.d], ['Received', '2026-12-21']);
  const lines = await owner('select po_line_id, qty::text q, created_by from public.incoming_shipment_lines where shipment_id = $1', [S1]);
  assert.deepEqual(lines.map(x => [x.po_line_id, x.q, x.created_by]), [[L1, '18', U]]);
});

await check('receiving again needs what the person saw: the status, the date and each line', async () => {
  await as(U, A);
  assert.match(await fails('select public.beacon_receive_shipment($1::uuid, $2, $3::date, $4::date, $5::jsonb)',
    [S1, 'In Transit', null, '2026-12-22', JSON.stringify([{ po_line_id: L1, from: 18, to: 20 }])]), /shipment changed/);
  assert.match(await fails('select public.beacon_receive_shipment($1::uuid, $2, $3::date, $4::date, $5::jsonb)',
    [S1, 'Received', '2026-12-21', '2026-12-22', JSON.stringify([{ po_line_id: L2, from: null, to: 10 }, { po_line_id: L1, from: 17, to: 20 }])]), /line changed/);
  const lines = await owner('select qty::text q from public.incoming_shipment_lines where shipment_id = $1', [S1]);
  assert.deepEqual(lines.map(x => x.q), ['18'], 'all or nothing: the new line was not kept');
  const [s] = await owner('select received_date::text d from public.incoming_shipments where id = $1', [S1]);
  assert.equal(s.d, '2026-12-21');
  const ok = (await recv('Received', '2026-12-21', '2026-12-22', [{ po_line_id: L1, from: 18, to: 20 }])).rows[0].r;
  assert.equal(ok.lines[0].qty, 20);
});

await check('a line already on the shipment with no units (its full quantity) is received as held, not refused', async () => {
  await owner(`insert into public.incoming_shipment_lines (shipment_id, po_line_id, qty, company_entity_id) values ($1, $2, null, $3)`, [S1, L2, A]);
  await as(U, A);
  assert.match(await fails('select public.beacon_receive_shipment($1::uuid, $2, $3::date, $4::date, $5::jsonb)',
    [S1, 'Received', '2026-12-22', '2026-12-22', JSON.stringify([{ po_line_id: L2, held: false, from: null, to: 8 }])]), /line changed/, 'said absent but it is there');
  const r = (await recv('Received', '2026-12-22', '2026-12-22', [{ po_line_id: L2, held: true, from: null, to: 8 }])).rows[0].r;
  assert.equal(r.lines[0].qty, 8);
  const rows = await owner('select qty::text q from public.incoming_shipment_lines where shipment_id = $1 and po_line_id = $2', [S1, L2]);
  assert.deepEqual(rows.map(x => x.q), ['8'], 'updated in place, not a second line');
});

await check('receiving refuses a shipment whose status moved, a line of another PO, and the off switch', async () => {
  await owner(`update public.incoming_shipments set shipment_status = 'Delayed' where id = $1`, [S1]);
  await as(U, A);
  assert.match(await fails('select public.beacon_receive_shipment($1::uuid, $2, $3::date, $4::date, $5::jsonb)',
    [S1, 'Received', '2026-12-22', '2026-12-22', JSON.stringify([{ po_line_id: L1, from: 20, to: 19 }])]), /shipment changed/);
  await owner(`update public.incoming_shipments set shipment_status = 'Received' where id = $1`, [S1]);
  await as(U, A);
  assert.match(await fails('select public.beacon_receive_shipment($1::uuid, $2, $3::date, $4::date, $5::jsonb)',
    [S1, 'Received', '2026-12-22', '2026-12-22', JSON.stringify([{ po_line_id: L9, from: null, to: 1 }])]), /not on this shipment's PO/);
  await as(U, A, 'receive_shipment');
  assert.match(await fails('select public.beacon_receive_shipment($1::uuid, $2, $3::date, $4::date, $5::jsonb)',
    [S1, 'Received', '2026-12-22', '2026-12-22', JSON.stringify([{ po_line_id: L2, from: null, to: 1 }])]), /turned off/);
});

await check('approval goes through only for the vendor, amount and due date the person reviewed, with an activity line', async () => {
  await as(N, A);
  assert.match(await fails('select public.beacon_approve_payment_request($1::uuid, $2, $3::numeric, $4::date, $5)', [PR, 'Vendor A', 125, '2026-12-28', 'in_review']), /may not approve/);
  await as(U, A);
  assert.match(await fails('select public.beacon_approve_payment_request($1::uuid, $2, $3::numeric, $4::date, $5)', [PR, 'Vendor A', 120, '2026-12-28', 'in_review']), /changed since you reviewed/);
  assert.match(await fails('select public.beacon_approve_payment_request($1::uuid, $2, $3::numeric, $4::date, $5)', [PR, 'Vendor B', 125, '2026-12-28', 'in_review']), /changed since you reviewed/);
  // Moved to needs_info after the person looked: their press does not approve it.
  await owner(`update public.payment_requests set workflow_status = 'needs_info' where id = $1`, [PR]);
  await as(U, A);
  assert.match(await fails('select public.beacon_approve_payment_request($1::uuid, $2, $3::numeric, $4::date, $5)', [PR, 'Vendor A', 125, '2026-12-28', 'in_review']), /changed since you reviewed/);
  await owner(`update public.payment_requests set workflow_status = 'in_review' where id = $1`, [PR]);
  const [before] = await owner('select workflow_status from public.payment_requests where id = $1', [PR]);
  assert.equal(before.workflow_status, 'in_review');
  await as(U, A);
  const r = (await approve('Vendor A', 125, '2026-12-28')).rows[0].r;
  assert.equal(r.workflow_status, 'approved');
  const act = await owner('select activity_type, new_value, created_by from public.payment_request_activity where payment_request_id = $1', [PR]);
  assert.deepEqual(act.map(a => [a.activity_type, a.new_value, a.created_by]), [['status_changed', 'approved', U]]);
  await as(U, A);
  assert.match(await fails('select public.beacon_approve_payment_request($1::uuid, $2, $3::numeric, $4::date, $5)', [PR, 'Vendor A', 125, '2026-12-28', 'in_review']), /changed since/, 'approved once');
});

await check('the canvas sends exactly what the person saw', async () => {
  const lines = [{ id: L1, sku_snapshot: 'SKU-A', unit_cost: 4 }, { id: L2, sku_snapshot: 'SKU-B', unit_cost: null }];
  const p = prefill(lines, { 'sku-a': '4.5', 'SKU-Q': '9' });
  assert.deepEqual(p, { values: { [L1]: '4.5' }, unmatched: ['sku-q'] });
  assert.deepEqual(costChanges(lines, { [L1]: '4', [L2]: '$3' }), [{ id: L2, from: null, to: 3 }], 'an unchanged cost is not sent');
  assert.equal(costChanges(lines, { [L1]: 'abc' }), null);
  assert.deepEqual(receiveChanges(lines, new Map([[L1, 18]]), { [L1]: '20', [L2]: '' }), [{ po_line_id: L1, held: true, from: 18, to: 20 }]);
  assert.deepEqual(receiveChanges(lines, new Map([[L2, null]]), { [L2]: '8' }), [{ po_line_id: L2, held: true, from: null, to: 8 }], 'on it with no units is held');
  assert.equal(receiveChanges(lines, new Map(), { [L1]: '2.5' }), null, 'units are whole');
  const bill = { id: PR, vendor_name: 'Vendor A', amount_due: '125.00', due_date: '2026-12-28', workflow_status: 'in_review' };
  assert.deepEqual(approveArgs(bill), { p_id: PR, p_vendor: 'Vendor A', p_amount: 125, p_due: '2026-12-28', p_status: 'in_review' });
  assert.equal(approvable(bill), true);
  assert.equal(approvable({ ...bill, workflow_status: 'approved' }), false);
});

console.log(`\n${passed} checks passed${MUT ? ` (mutation ${MUT} survived!)` : ''}`);
if (MUT) process.exit(1);
