-- Beacon field receipts, fixed (review of #1865, cycle 1).
--
-- 20261219042000 let a client write a receipt on its own: beacon_record_field_receipt
-- and a direct INSERT checked only that the record holds the value NOW. A
-- member who can only READ a record could therefore log a receipt saying they
-- changed it, with any prior value. Now the save and its receipt are ONE call,
-- beacon_save_reviewed_field (INVOKER): it locks and reads the record as the
-- person, compares the reviewed values as stored, updates it under their RLS,
-- and writes the receipt with the old and new values it read itself. The
-- insert trigger refuses any receipt whose record this transaction did not
-- change (its xmin), so no receipt exists without the change it describes.
-- The standalone receipt function is dropped.
--
-- Cycle 1 of #1866: a caller who CAN update the record could still label the
-- receipt with any operation and patch columns the receipt did not name. So
-- the operation now fixes the table, name column, field, the companion
-- columns it may also set and (for complete / reopen) the value, from the
-- rule list Beacon ships (v2/beacon-reviewed-fields.mjs RULES; a test fails
-- when they disagree), and the receipt carries every changed column's
-- before and after as the database read them (`changes`).

alter table public.beacon_field_receipts add column if not exists changes jsonb;
grant insert (changes) on public.beacon_field_receipts to authenticated;

-- BEFORE INSERT: the person and workspace come from the session, the field is
-- a real column of a workspace table, the record is readable here, holds
-- `becomes` now, AND was written by this very transaction. Runs as the
-- inserting user, so RLS decides the read-back.
create or replace function public.beacon_field_receipt_check()
returns trigger
language plpgsql security invoker set search_path = public
as $$
declare
  v_now text;
  v_xmin text;
  v_key text;
  v_cur jsonb;
begin
  new.actor_id := auth.uid();
  new.created_at := now();
  if new.actor_id is null or new.company_entity_id is distinct from public.active_company_id() then
    raise exception 'Sign in to a workspace first' using errcode = '42501';
  end if;
  if new.field in ('id', 'company_entity_id', 'created_at', 'created_by')
     or not exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = new.target_table and c.column_name = new.field)
     or not exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = new.target_table and c.column_name = 'company_entity_id') then
    raise exception 'That is not a field SILO records' using errcode = '22023';
  end if;
  execute format('select to_jsonb(t) ->> %L, t.xmin::text from public.%I t where t.id = $1 and t.company_entity_id = $2', new.field, new.target_table)
    into v_now, v_xmin using new.target_id, new.company_entity_id;
  if v_xmin is null then
    raise exception 'That record is not readable in this workspace' using errcode = '42501';
  end if;
  if v_xmin is distinct from (txid_current() % 4294967296)::text then
    raise exception 'A receipt is kept only with the change itself' using errcode = '42501';
  end if;
  if v_now is distinct from new.becomes then
    raise exception 'The record does not hold the saved value' using errcode = '22023';
  end if;
  if new.changes is not null then
    if jsonb_typeof(new.changes) <> 'object' then
      raise exception 'The record does not hold the saved value' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(new.changes) loop
      if not exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = new.target_table and c.column_name = v_key) then
        raise exception 'That is not a field SILO records' using errcode = '22023';
      end if;
      execute format('select to_jsonb(t) -> %L from public.%I t where t.id = $1', v_key, new.target_table) into v_cur using new.target_id;
      if v_cur is distinct from (new.changes -> v_key -> 'becomes') then
        raise exception 'The record does not hold the saved value' using errcode = '22023';
      end if;
    end loop;
  end if;
  return new;
end;
$$;
revoke all on function public.beacon_field_receipt_check() from public, anon, authenticated;
-- zz_ so it fires after the company stamp trigger fills company_entity_id.
drop trigger if exists zz_beacon_field_receipt_check on public.beacon_field_receipts;
create trigger zz_beacon_field_receipt_check before insert on public.beacon_field_receipts
  for each row execute function public.beacon_field_receipt_check();
revoke update, delete, truncate on public.beacon_field_receipts from public, anon, authenticated;

drop function if exists public.beacon_record_field_receipt(text, text, uuid, text, text, text, text);

-- The Beacon reviewed-field save (v2/beacon-reviewed-fields.mjs). p_patch is
-- the columns to set (one record, by id, in the active workspace, found by its
-- exact name); p_expect is what the person reviewed, compared as stored. NULL
-- when the record is not there, not theirs to edit, or changed since review.
-- No EXCEPTION block: a subtransaction would give the update another xid.
create or replace function public.beacon_save_reviewed_field(
  p_operation text, p_table text, p_id uuid, p_name_column text, p_name text,
  p_column text, p_patch jsonb, p_expect jsonb
) returns jsonb
language plpgsql security invoker set search_path = public
as $$
declare
  v_company uuid := public.active_company_id();
  v_old jsonb;
  v_new jsonb;
  v_cols text;
  v_key text;
  v_receipt uuid;
  v_rule record;
  v_changes jsonb := '{}'::jsonb;
begin
  if auth.uid() is null or v_company is null then
    raise exception 'Sign in to a workspace first' using errcode = '42501';
  end if;
  select r.tbl, r.name_col, r.col, r.companions, r.fixed into v_rule
    from (values
    ('factory_address', 'factories', 'factory_name', 'address', array[]::text[], null::text),
    ('factory_country', 'factories', 'factory_name', 'country', array[]::text[], null::text),
    ('factory_short_code', 'factories', 'factory_name', 'short_code', array[]::text[], null::text),
    ('factory_notes', 'factories', 'factory_name', 'notes', array[]::text[], null::text),
    ('booking_mode', 'shipment_bookings', 'booking_ref', 'mode', array[]::text[], null::text),
    ('incoming_shipment_ship_date', 'incoming_shipments', 'tracking_number', 'ship_date', array[]::text[], null::text),
    ('incoming_shipment_notes', 'incoming_shipments', 'tracking_number', 'notes', array[]::text[], null::text),
    ('factory_contact_name', 'factories', 'factory_name', 'contact_name', array[]::text[], null::text),
    ('factory_contact_email', 'factories', 'factory_name', 'contact_email', array[]::text[], null::text),
    ('factory_payment_terms', 'factories', 'factory_name', 'payment_terms', array[]::text[], null::text),
    ('factory_shipping_terms', 'factories', 'factory_name', 'shipping_terms', array[]::text[], null::text),
    ('booking_eta', 'shipment_bookings', 'booking_ref', 'eta', array[]::text[], null::text),
    ('booking_etd', 'shipment_bookings', 'booking_ref', 'etd', array[]::text[], null::text),
    ('booking_forwarder', 'shipment_bookings', 'booking_ref', 'forwarder', array[]::text[], null::text),
    ('booking_container', 'shipment_bookings', 'booking_ref', 'container_ref', array[]::text[], null::text),
    ('incoming_shipment_eta', 'incoming_shipments', 'tracking_number', 'eta', array[]::text[], null::text),
    ('incoming_shipment_carrier', 'incoming_shipments', 'tracking_number', 'carrier', array[]::text[], null::text),
    ('task_due_date', 'launch_tasks', 'task_title', 'due_date', array[]::text[], null::text),
    ('task_complete', 'launch_tasks', 'task_title', 'status', array['completed_at', 'completed_by']::text[], 'done'),
    ('task_reopen', 'launch_tasks', 'task_title', 'status', array['completed_at', 'completed_by']::text[], 'open'),
    ('task_priority', 'launch_tasks', 'task_title', 'priority', array[]::text[], null::text),
    ('launch_details', 'launch_calendar', 'title', 'details', array[]::text[], null::text),
    ('launch_notes', 'launch_calendar', 'title', 'notes', array[]::text[], null::text),
    ('marketing_item_owner', 'launch_channel_items', 'item_title', 'owner', array[]::text[], null::text),
    ('marketing_item_notes', 'launch_channel_items', 'item_title', 'notes', array[]::text[], null::text),
    ('launch_reschedule', 'launch_calendar', 'title', 'launch_date', array['launch_end_date']::text[], null::text),
    ('marketing_item_date', 'launch_channel_items', 'item_title', 'scheduled_date', array[]::text[], null::text),
    ('factory_contact_phone', 'factories', 'factory_name', 'phone', array[]::text[], null::text)
    ) as r(op, tbl, name_col, col, companions, fixed)
   where r.op = p_operation;
  if not found then
    raise exception 'Review the exact SILO record before saving' using errcode = '22023';
  end if;
  if p_id is null
     or p_table is distinct from v_rule.tbl or p_name_column is distinct from v_rule.name_col or p_column is distinct from v_rule.col
     or jsonb_typeof(p_patch) is distinct from 'object' or jsonb_typeof(p_expect) is distinct from 'object'
     or not (p_patch ? p_column) or not (p_expect ? p_column)
     or (v_rule.fixed is not null and p_patch ->> p_column is distinct from v_rule.fixed) then
    raise exception 'Review the exact SILO record before saving' using errcode = '22023';
  end if;
  for v_key in select k from jsonb_object_keys(p_patch) k union select k from jsonb_object_keys(p_expect) k loop
    if not (v_key = v_rule.col or v_key = any (v_rule.companions)) then
      raise exception 'That is not a field SILO records' using errcode = '22023';
    end if;
  end loop;
  if not exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = p_table and c.column_name = 'company_entity_id') then
    raise exception 'That is not a field SILO records' using errcode = '22023';
  end if;
  execute format('select to_jsonb(t) from public.%I t where t.id = $1 and t.company_entity_id = $2 and t.%I::text = $3 for update', p_table, p_name_column)
    into v_old using p_id, v_company, p_name;
  if v_old is null then return null; end if;
  for v_key in select jsonb_object_keys(p_expect) loop
    if (v_old -> v_key) is distinct from (p_expect -> v_key) then return null; end if;
  end loop;
  select string_agg(format('%I', k), ', ') into v_cols from jsonb_object_keys(p_patch) k;
  execute format('update public.%I t set (%s) = (select %s from jsonb_populate_record(null::public.%I, $1)) where t.id = $2 and t.company_entity_id = $3 returning to_jsonb(t)',
    p_table, v_cols, v_cols, p_table) into v_new using p_patch, p_id, v_company;
  if v_new is null then return null; end if;
  for v_key in select jsonb_object_keys(p_patch) loop
    v_changes := v_changes || jsonb_build_object(v_key, jsonb_build_object('was', v_old -> v_key, 'becomes', v_new -> v_key));
  end loop;
  insert into public.beacon_field_receipts (company_entity_id, actor_id, operation, target_table, target_id, field, record_name, was, becomes, changes)
  values (v_company, auth.uid(), p_operation, p_table, p_id, p_column, left(p_name, 150),
          left(v_old ->> p_column, 5000), left(v_new ->> p_column, 5000), v_changes)
  returning id into v_receipt;
  return jsonb_build_object('row', v_new, 'receipt', v_receipt);
end;
$$;
revoke all on function public.beacon_save_reviewed_field(text, text, uuid, text, text, text, jsonb, jsonb) from public, anon;
grant execute on function public.beacon_save_reviewed_field(text, text, uuid, text, text, text, jsonb, jsonb) to authenticated;

