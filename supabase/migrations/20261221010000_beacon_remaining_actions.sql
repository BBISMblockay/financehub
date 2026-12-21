-- 20261221010000 -- the canvas actions bank runs 5-8 still could not reach.
--
-- Each is the page's own save, as the person (INVOKER, so their RLS decides),
-- behind a review they press, and each new or re-pointed row starts in the
-- create pilot (20261220010000) like every canvas row: its gate is
-- beacon_create_pilot_<cap>, which then asks the row's previous gate.
--   1. set_po_line_costs  -- PO Builder's line cost save (J03).
--   2. receive_shipment   -- Shipments' receive: status, received date and the
--                            units on each line, short or in full (O03).
--   3. edit_marketing_item -- Marketing Ops' item edit: channel, date, owner,
--                            notes (M03: "move the promo from email to SMS").
--   4. draft_customer_invoice -- the canvas customer invoice review
--                            (v2/beacon-customer-invoice.js) joins the catalog
--                            as a canvas row (F05).
--   5. approve_payment_request -- its owed safeguard ("one atomic transition
--                            that approves only the bill the person reviewed")
--                            is built: beacon_approve_payment_request.
-- Idempotent.

-- Each new row names its pilot gate when it is inserted, and the catalog's
-- gate trigger (silo_operation_gate_valid) refuses a gate that is not yet a
-- function, so the gates are created first. (The first apply of this file,
-- 2026-12-21, failed and rolled back on exactly that.)
create or replace function pg_temp.beacon_pilot_gate_fn(p_cap text)
returns void language plpgsql as $f$
declare v_fn text := 'beacon_create_pilot_' || p_cap;
begin
  if length(v_fn) > 63 or p_cap !~ '^[a-z][a-z0-9_]*$' then
    raise exception 'capability % is too long for a pilot gate', p_cap;
  end if;
  execute format('create or replace function public.%I() returns boolean language sql stable security invoker set search_path = '''' as $g$ select public.beacon_create_pilot_gate(%L) $g$', v_fn, p_cap);
  execute format('revoke all on function public.%I() from public, anon', v_fn);
  execute format('grant execute on function public.%I() to authenticated', v_fn);
end $f$;
select pg_temp.beacon_pilot_gate_fn(c) from unnest(array[
  'set_po_line_costs', 'receive_shipment', 'edit_marketing_item', 'draft_customer_invoice', 'approve_payment_request']) c;

-- ── 1. PO line costs ────────────────────────────────────────────────────────
-- Bank runs 5-6 (J03): "PO line costs aren't something this chat can edit".
-- PO Builder changes a line's cost with one update of po_lines.unit_cost
-- (v2/po-builder.html saveLine / applyPriorFobToLines), gated by
-- po_builder_can_write(). Here: every reviewed line compared against the cost
-- the person saw, all or nothing. Quantities, retail and titles stay on PO
-- Builder (retail_value is derived there).
create or replace function public.beacon_save_po_line_costs(p_po uuid, p_lines jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $fn$
declare
  v_po record;
  v_line jsonb;
  v_id uuid;
  v_from numeric;
  v_to numeric;
  v_ids uuid[] := '{}';
  v_done int := 0;
  v_out jsonb := '[]'::jsonb;
  v_row jsonb;
begin
  if auth.uid() is null or public.active_company_id() is null then
    raise exception 'Sign in to a workspace first' using errcode = '42501';
  end if;
  if not public.silo_operation_on_for_me('set_po_line_costs') then
    raise exception 'This action is turned off for you in this workspace.' using errcode = '42501';
  end if;
  if not coalesce(public.po_builder_can_write(), false) then
    raise exception 'Purchasing access in this company is required' using errcode = '42501';
  end if;
  if p_po is null or jsonb_typeof(p_lines) is distinct from 'array'
     or jsonb_array_length(p_lines) < 1 or jsonb_array_length(p_lines) > 200 then
    raise exception 'Review at least one line cost on the selected PO' using errcode = '22023';
  end if;
  select h.id, h.po_name into v_po from public.po_headers h
   where h.id = p_po and h.company_entity_id = public.active_company_id();
  if not found then
    raise exception 'That PO is not in this workspace' using errcode = '42501';
  end if;

  for v_line in select e from jsonb_array_elements(p_lines) e loop
    begin
      v_id := (v_line ->> 'id')::uuid;
      v_from := (v_line ->> 'from')::numeric;
      v_to := (v_line ->> 'to')::numeric;
    exception when others then
      raise exception 'Each line needs its id and a cost as a number' using errcode = '22023';
    end;
    if v_id is null or v_id = any(v_ids) or (v_to is not null and (v_to < 0 or v_to > 1000000))
       or v_to is not distinct from v_from then
      raise exception 'Each reviewed line appears once with a new cost between 0 and 1,000,000' using errcode = '22023';
    end if;
    v_ids := v_ids || v_id;
    update public.po_lines l set unit_cost = v_to
     where l.id = v_id and l.po_header_id = v_po.id and l.company_entity_id = public.active_company_id()
       and l.unit_cost is not distinct from v_from
    returning jsonb_build_object('id', l.id, 'sku', l.sku_snapshot, 'unit_cost', l.unit_cost) into v_row;
    if v_row is null then
      -- Someone changed it since the person looked, or it is not this PO's:
      -- nothing from this review is kept.
      raise exception 'A line changed since you reviewed it. Find the PO again.' using errcode = '40001';
    end if;
    v_out := v_out || v_row;
    v_done := v_done + 1;
    v_row := null;
  end loop;

  return jsonb_build_object('po_header_id', v_po.id, 'po_name', v_po.po_name, 'lines', v_out, 'changed', v_done);
end
$fn$;
revoke all on function public.beacon_save_po_line_costs(uuid, jsonb) from public, anon;
grant execute on function public.beacon_save_po_line_costs(uuid, jsonb) to authenticated;
comment on function public.beacon_save_po_line_costs(uuid, jsonb) is
  'Canvas review (v2/beacon-po-line-costs.mjs): PO Builder''s line cost save for the lines a person reviewed; compare-and-set on each reviewed cost, all or nothing, as the caller, only while set_po_line_costs is on for them. 20261221010000.';

-- The catalog row: the same shape as set_po_arrival (a typed canvas review
-- over a record write), new, off until the person presses.
insert into public.silo_action_capabilities
  (capability, noun, label, verb, suite, target_table, service_kind, service_ref, page_href,
   press, undo, money, active, catalog_state, authority, proof_kind, needs_connection,
   phrases, inputs, exposure, safeguards, mcp_aliases, service_args, gate)
values
  ('set_po_line_costs', 'change a po''s line costs', 'Change the cost on a PO''s lines', 'save', 'Purchasing',
   'po_lines', 'record_write', 'po_lines', '/v2/po-builder.html',
   'person', 'revert', false, false, 'canvas', 'catalog_gate', 'none', false,
   array['the factory quoted 4.20 a unit on PO 341'], '{"type": "object"}'::jsonb,
   '{"mcp": false, "canvas": true, "background": false}'::jsonb, '{}', '{}',
   '{"beacon_pilot_previous_gate": "po_builder_can_write"}'::jsonb, 'beacon_create_pilot_set_po_line_costs')
on conflict (capability) do nothing;


-- ── 2. Receive a shipment ───────────────────────────────────────────────────
-- Bank runs 5-6 (O03, "receive 18 of 20 on the shipment for PO X"): the canvas
-- could only open the shipment's columns. Shipments (v2/shipments.html) receives
-- with three saves: the shipment's status and received date (saveShipment),
-- and each line's units (setLineQty, or an insert when the line is not on the
-- shipment yet). This is those saves in one transaction, as the person, for
-- the lines they reviewed: the shipment must still hold the status and date
-- they saw, and each line the units they saw (held = on the shipment then,
-- its units possibly NULL for the full quantity; not held = not on it yet),
-- or nothing is kept. The PO's own status is not touched (that is set_po_status).
create or replace function public.beacon_receive_shipment(
  p_shipment uuid, p_from_status text, p_from_received date, p_received date, p_lines jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $fn$
declare
  v_co uuid := public.active_company_id();
  v_ship record;
  v_line jsonb;
  v_po_line uuid;
  v_from numeric;
  v_to numeric;
  v_held boolean;
  v_ids uuid[] := '{}';
  v_hit uuid;
  v_out jsonb := '[]'::jsonb;
begin
  if auth.uid() is null or v_co is null then
    raise exception 'Sign in to a workspace first' using errcode = '42501';
  end if;
  if not public.silo_operation_on_for_me('receive_shipment') then
    raise exception 'This action is turned off for you in this workspace.' using errcode = '42501';
  end if;
  if p_shipment is null or p_received is null or p_received > (now() at time zone 'utc')::date + 1
     or jsonb_typeof(p_lines) is distinct from 'array'
     or jsonb_array_length(p_lines) < 1 or jsonb_array_length(p_lines) > 500 then
    raise exception 'Review the received date and at least one line' using errcode = '22023';
  end if;

  update public.incoming_shipments s
     set shipment_status = 'Received', received_date = p_received
   where s.id = p_shipment and s.company_entity_id = v_co
     and s.shipment_status is not distinct from p_from_status
     and s.received_date is not distinct from p_from_received
  returning s.id, s.po_header_id, s.tracking_number into v_ship;
  if v_ship.id is null then
    raise exception 'The shipment changed since you reviewed it. Find it again.' using errcode = '40001';
  end if;

  for v_line in select e from jsonb_array_elements(p_lines) e loop
    begin
      v_po_line := (v_line ->> 'po_line_id')::uuid;
      v_from := (v_line ->> 'from')::numeric;
      v_to := (v_line ->> 'to')::numeric;
      -- Whether the line was ON the shipment when the person looked: a line
      -- there with no units (qty NULL = its full quantity) is not a missing one.
      v_held := coalesce((v_line ->> 'held')::boolean, v_from is not null);
    exception when others then
      raise exception 'Each line needs its PO line and the units as a number' using errcode = '22023';
    end;
    if v_po_line is null or v_po_line = any(v_ids) or v_to is null or v_to < 0 or v_to > 1000000 then
      raise exception 'Each reviewed line appears once with units between 0 and 1,000,000' using errcode = '22023';
    end if;
    v_ids := v_ids || v_po_line;
    if not exists (select 1 from public.po_lines l
                    where l.id = v_po_line and l.po_header_id = v_ship.po_header_id and l.company_entity_id = v_co) then
      raise exception 'A line is not on this shipment''s PO' using errcode = '22023';
    end if;
    v_hit := null;
    if not v_held then
      if not exists (select 1 from public.incoming_shipment_lines x
                      where x.shipment_id = v_ship.id and x.po_line_id = v_po_line) then
        insert into public.incoming_shipment_lines (shipment_id, po_line_id, qty, company_entity_id, created_by)
        values (v_ship.id, v_po_line, v_to, v_co, auth.uid())
        returning id into v_hit;
      end if;
    else
      update public.incoming_shipment_lines x set qty = v_to
       where x.shipment_id = v_ship.id and x.po_line_id = v_po_line and x.company_entity_id = v_co
         and x.qty is not distinct from v_from
      returning x.id into v_hit;
    end if;
    if v_hit is null then
      raise exception 'A line changed since you reviewed it. Find the shipment again.' using errcode = '40001';
    end if;
    v_out := v_out || jsonb_build_object('po_line_id', v_po_line, 'qty', v_to);
  end loop;

  return jsonb_build_object('shipment_id', v_ship.id, 'tracking_number', v_ship.tracking_number,
                            'received_date', p_received, 'lines', v_out);
end
$fn$;
revoke all on function public.beacon_receive_shipment(uuid, text, date, date, jsonb) from public, anon;
grant execute on function public.beacon_receive_shipment(uuid, text, date, date, jsonb) to authenticated;
comment on function public.beacon_receive_shipment(uuid, text, date, date, jsonb) is
  'Canvas review (v2/beacon-po-lines-review.mjs): Shipments'' receive for one shipment a person reviewed -- status Received, the received date and each reviewed line''s units -- compare-and-set, all or nothing, as the caller, only while receive_shipment is on for them. 20261221010000.';

insert into public.silo_action_capabilities
  (capability, noun, label, verb, suite, target_table, service_kind, service_ref, page_href,
   press, undo, money, active, catalog_state, authority, proof_kind, needs_connection,
   phrases, inputs, exposure, safeguards, mcp_aliases, service_args, gate)
values
  ('receive_shipment', 'receive a shipment', 'Receive a shipment, in full or short', 'save', 'Purchasing',
   'incoming_shipments', 'record_write', 'incoming_shipments', '/v2/shipments.html',
   'person', 'none', false, false, 'canvas', 'catalog_gate', 'none', false,
   array['18 of the 20 on PO 341 arrived today'], '{"type": "object"}'::jsonb,
   '{"mcp": false, "canvas": true, "background": false}'::jsonb, '{}', '{}',
   '{"beacon_pilot_previous_gate": null}'::jsonb, 'beacon_create_pilot_receive_shipment')
on conflict (capability) do nothing;

-- ── 3. Edit a marketing item ────────────────────────────────────────────────
-- Bank runs 5-8 (M03): the item's channel had no review. Marketing Ops' own
-- edit (v2/marketing-ops.html saveItem) changes these columns; its channel
-- list is the page's CHANNELS. A declared edit (20261220030000).
insert into public.silo_action_capabilities
select (jsonb_populate_record(null::public.silo_action_capabilities, to_jsonb(c) || jsonb_build_object(
  'capability', 'edit_marketing_item',
  'noun', 'edit a marketing item',
  'label', 'Edit a marketing calendar item',
  'catalog_state', 'canvas',
  'active', false,
  'undo', 'revert',
  'gate', 'beacon_create_pilot_edit_marketing_item',
  'exposure', jsonb_build_object('canvas', true, 'mcp', false, 'background', false),
  'mcp_aliases', '{}'::text[],
  'phrases', array['move the weekend promo from email to SMS'],
  'service_args', jsonb_build_object('beacon_pilot_previous_gate', null,
                    'update', jsonb_build_object('fixed', jsonb_build_object('updated_at', '$now'))),
  'inputs', jsonb_build_object(
    'type', 'object', 'additionalProperties', false, 'x-silo-edit', true,
    'x-source', 'v2/marketing-ops.html:saveItem',
    'required', jsonb_build_array('channel'),
    'x-order', jsonb_build_array('channel', 'scheduled_date', 'owner', 'notes'),
    'x-target', jsonb_build_object('find_by', 'item_title', 'show', jsonb_build_array('channel', 'scheduled_date'),
                                   'where', '{}'::jsonb, 'order', 'updated_at'),
    'properties', jsonb_build_object(
      'channel', jsonb_build_object('type', 'string', 'title', 'Channel',
                   'enum', jsonb_build_array('meta', 'google', 'tiktok', 'email', 'sms', 'organic', 'website', 'other'),
                   'x-enumLabels', jsonb_build_array('Meta', 'Google', 'TikTok', 'Email', 'SMS', 'Organic', 'Website', 'Other')),
      'scheduled_date', jsonb_build_object('type', 'string', 'title', 'Date', 'format', 'date'),
      'owner', jsonb_build_object('type', 'string', 'title', 'Owner', 'maxLength', 120),
      'notes', jsonb_build_object('type', 'string', 'title', 'Notes', 'maxLength', 5000)))))).*
  from public.silo_action_capabilities c
 where c.capability = 'create_marketing_item'
on conflict (capability) do nothing;

-- ── 5. Approve a payment request, only as reviewed ──────────────────────────
-- The owed safeguard on approve_payment_request: one transition that approves
-- the bill only while it still has the vendor, amount and due date the person
-- reviewed. Today's approve (silo_today_approve_payment_request) with those
-- three compared in the same UPDATE.
create or replace function public.beacon_approve_payment_request(
  p_id uuid, p_vendor text, p_amount numeric, p_due date, p_status text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $fn$
declare
  v_row record;
begin
  if auth.uid() is null or public.active_company_id() is null then
    raise exception 'Sign in to a workspace first' using errcode = '42501';
  end if;
  if not public.silo_operation_on_for_me('approve_payment_request') then
    raise exception 'This action is turned off for you in this workspace.' using errcode = '42501';
  end if;
  if not coalesce(public.current_user_can_manage_payment_requests(), false) then
    raise exception 'You may not approve payment requests here' using errcode = '42501';
  end if;
  update public.payment_requests p
     set workflow_status = 'approved'
   where p.id = p_id
     and p.company_entity_id = public.active_company_id()
     and coalesce(p.workflow_status, 'new') in ('new', 'in_review', 'needs_info')
     -- The status the person saw: a request moved to needs_info since is theirs to read again.
     and coalesce(p.workflow_status, 'new') = coalesce(p_status, 'new')
     and coalesce(p.completed, false) = false
     and p.vendor_name is not distinct from p_vendor
     and p.amount_due is not distinct from p_amount
     and p.due_date is not distinct from p_due
  returning p.id, p.company_entity_id, p.invoice_number, p.vendor_name, p.amount_due into v_row;
  if v_row.id is null then
    raise exception 'Not approved: the bill changed since you reviewed it, or it is not yours to approve.' using errcode = '40001';
  end if;
  insert into public.payment_request_activity
    (payment_request_id, activity_type, field_name, new_value, message, created_by, company_entity_id)
  values (p_id, 'status_changed', 'workflow_status', 'approved', 'Approved for payment in SILO', auth.uid(), v_row.company_entity_id);
  return jsonb_build_object('id', v_row.id, 'invoice_number', v_row.invoice_number, 'vendor_name', v_row.vendor_name,
                            'amount_due', v_row.amount_due, 'workflow_status', 'approved');
end
$fn$;
revoke all on function public.beacon_approve_payment_request(uuid, text, numeric, date, text) from public, anon;
grant execute on function public.beacon_approve_payment_request(uuid, text, numeric, date, text) to authenticated;
comment on function public.beacon_approve_payment_request(uuid, text, numeric, date, text) is
  'Canvas review (v2/beacon-payment-approve.mjs): approves one payment request only while it still has the status, vendor, amount and due date the person reviewed, in one UPDATE, as the caller, with the payment-request gate and the workspace switch. 20261221010000.';

-- ── 4. Rows that join the canvas, all behind the pilot ──────────────────────
-- The pilot wrap of 20261220040000: the row's gate moves behind the pilot and
-- is asked after it. A row already wrapped is left as it is.
create or replace function pg_temp.beacon_pilot_wrap(p_cap text)
returns void language plpgsql as $f$
declare v_fn text := 'beacon_create_pilot_' || p_cap;
begin
  if length(v_fn) > 63 or p_cap !~ '^[a-z][a-z0-9_]*$' then
    raise exception 'capability % is too long for a pilot gate', p_cap;
  end if;
  execute format('create or replace function public.%I() returns boolean language sql stable security invoker set search_path = '''' as $g$ select public.beacon_create_pilot_gate(%L) $g$', v_fn, p_cap);
  execute format('revoke all on function public.%I() from public, anon', v_fn);
  execute format('grant execute on function public.%I() to authenticated', v_fn);
  update public.silo_action_capabilities c
     set service_args = c.service_args || jsonb_build_object('beacon_pilot_previous_gate', c.gate), gate = v_fn
   where c.capability = p_cap and coalesce(c.gate, '') not like 'beacon_create_pilot_%';
end $f$;

update public.silo_action_capabilities
   set catalog_state = 'canvas', exposure = exposure || '{"canvas": true}'::jsonb
 where capability = 'draft_customer_invoice' and service_kind = 'edge' and service_ref = 'stripe-invoice';

update public.silo_action_capabilities
   set catalog_state = 'canvas', exposure = exposure || '{"canvas": true}'::jsonb,
       service_ref = 'beacon_approve_payment_request',
       safeguards = array_remove(safeguards, 'one atomic transition that approves only the bill the person reviewed (amount, vendor, due date)')
 where capability = 'approve_payment_request' and service_kind = 'rpc';

select pg_temp.beacon_pilot_wrap(c) from unnest(array[
  'set_po_line_costs', 'receive_shipment', 'edit_marketing_item', 'draft_customer_invoice', 'approve_payment_request']) c;
