-- 20261223020000 — what a row on a board is, and what can be done to it.
--
-- A dashboard's row that names a bill, PO, product, vendor or launch opens in
-- place on the canvas. Which column names a record, how a visible value
-- becomes the record's key, and which actions a record offers are DATA on
-- silo_record_types, so a workspace's own type (its own row) gets the same.
--
--   key_columns    result columns that hold the type's key itself
--   alias_columns  result columns that name it another way (an invoice number)
--   alias_query    one self-scoping SELECT answering (label, key) for those
--                  labels; a label naming two records is not answered
--   row_actions    silo_action_capabilities a row offers, first is the main one
--   needs_query    one self-scoping SELECT over the keys on a board answering
--                  (key, headline, detail, action, rank) for the records that
--                  need a person, most pressing first; action is a row_action
--   date_columns   result columns that hold the record's one movable date, and
--   date_action    the row_action that saves a new one
--
-- Two writes a board needs and nothing had: a bill's due date, and who is on
-- it. Both run as the caller, under the same authority as editing a bill, and
-- refuse when the bill is no longer what the person saw.

alter table public.silo_record_types
  add column if not exists key_columns text[] not null default '{}',
  add column if not exists alias_columns text[] not null default '{}',
  add column if not exists alias_query text,
  add column if not exists row_actions text[] not null default '{}',
  add column if not exists needs_query text,
  add column if not exists date_columns text[] not null default '{}',
  add column if not exists date_action text;

do $do$
declare v_col text;
begin
  foreach v_col in array array['alias', 'needs'] loop
    execute format('alter table public.silo_record_types drop constraint if exists silo_record_types_%s_shape', v_col);
    execute format($ck$alter table public.silo_record_types add constraint silo_record_types_%1$s_shape check (
      %1$s_query is null or (
        length(%1$s_query) between 20 and 4000
        and %1$s_query ~* '^\s*(select|with)\s'
        and position(';' in %1$s_query) = 0
        and position('{{company}}' in %1$s_query) > 0
        and position('{{keys}}' in %1$s_query) > 0
        and %1$s_query !~* '\y(insert|update|delete|drop|alter|grant|revoke|create|truncate|copy|call|merge|vacuum|analyze|refresh|execute|prepare|listen|notify|lock|dblink|pg_sleep|pg_read_file|pg_write|lo_import|lo_export)\y'
      )
    )$ck$, v_col);
  end loop;
end
$do$;

update public.silo_record_types t
   set key_columns = v.keys, alias_columns = v.aliases, alias_query = v.alias_query, row_actions = v.actions
  from (values
    ('bill', array['payment_request_id', 'bill_id'], array['invoice_number', 'invoice', 'bill_number'],
     $q$select min(p.invoice_number) as label, min(p.id::text) as key
  from public.payment_requests p
 where p.company_entity_id = {{company}} and p.invoice_number = any({{keys}})
 group by p.invoice_number having count(*) = 1$q$,
     array['approve_payment_request', 'set_bill_due_date', 'note_payment_request', 'assign_bill', 'create_silo_task']),
    ('po', array['po_name', 'po_number', 'purchase_order'], '{}'::text[], null,
     array['set_po_arrival', 'set_po_status', 'send_po_email', 'receive_shipment', 'create_silo_task']),
    ('product', array['product_title'], '{}'::text[], null, array['create_silo_task']),
    ('vendor', array['vendor_name'], '{}'::text[], null, array['create_silo_task']),
    ('launch', array['launch_title', 'launch_name'], '{}'::text[], null, array['set_launch_status', 'create_silo_task'])
  ) v(record_type, keys, aliases, alias_query, actions)
 where t.record_type = v.record_type and t.company_entity_id is null;

update public.silo_record_types set date_columns = array['due_date'], date_action = 'set_bill_due_date', needs_query = $q$with d as (select (select public.silo_business_today()) as today),
b as (
  select p.id::text as key, coalesce(nullif(btrim(p.vendor_name), ''), nullif(btrim(p.invoice_number), ''), 'This bill') as name,
         p.amount_due, p.due_date, coalesce(p.workflow_status, 'new') as status,
         concat_ws(' · ', to_char(p.amount_due, 'FM$999,999,990.00'), 'Invoice ' || nullif(btrim(p.invoice_number), '')) as detail
    from public.payment_requests p
   where p.company_entity_id = {{company}} and p.id::text = any({{keys}})
     and coalesce(p.completed, false) = false
     and coalesce(p.workflow_status, 'new') not in ('paid', 'cancelled', 'rejected')
)
select b.key,
       case when b.due_date < d.today then b.name || ' is ' || public.silo_day_count(d.today - b.due_date) || ' past due and not approved.'
            else b.name || ' has no due date.' end as headline,
       b.detail,
       case when b.due_date < d.today then 'approve_payment_request' else 'set_bill_due_date' end as action,
       case when b.due_date < d.today then 1 else 2 end as rank
  from b cross join d
 where (b.due_date < d.today and b.status in ('new', 'in_review', 'needs_info')) or b.due_date is null
 order by rank, b.amount_due desc nulls last, b.key$q$
 where record_type = 'bill' and company_entity_id is null;

update public.silo_record_types set date_columns = array['expected_arrival_date', 'arrival_date', 'eta'], date_action = 'set_po_arrival', needs_query = $q$with d as (select (select public.silo_business_today()) as today),
h as (
  select distinct on (h.po_name) h.po_name as key, h.expected_arrival_date as eta, h.status, h.factory_id, h.id
    from public.po_headers h
   where h.company_entity_id = {{company}} and h.po_name = any({{keys}})
   order by h.po_name, h.updated_at desc
)
select h.key,
       case when h.eta is null then h.key || ' has no arrival date.'
            else h.key || ' is ' || public.silo_day_count(d.today - h.eta) || ' past its arrival date.' end as headline,
       concat_ws(' · ', nullif(btrim(f.factory_name), ''), h.status) as detail,
       'set_po_arrival' as action,
       case when h.eta is null then 2 else 1 end as rank
  from h cross join d
  left join public.factories f on f.id = h.factory_id
 where (h.eta is null or h.eta < d.today)
   and exists (select 1 from public.po_status_options so
                where so.company_entity_id = {{company}} and so.is_open and lower(btrim(so.name)) = lower(btrim(coalesce(h.status, ''))))
 order by rank, h.eta, h.key$q$
 where record_type = 'po' and company_entity_id is null;

-- Whoever may change a bill may record that they did. The activity log took a
-- line only from an admin, or the bill's creator or assignee, so a finance
-- member changing anyone else's bill (here, approving one, or editing its
-- amount) had the whole change rolled back by its own log line.
alter policy payment_request_activity_active_insert on public.payment_request_activity
  with check (
    company_entity_id = public.active_company_id()
    and exists (
      select 1 from public.payment_requests pr
       where pr.id = payment_request_activity.payment_request_id
         and (public.current_user_can_manage_payment_requests()
              or public.is_admin_user()
              or pr.created_by = auth.uid()
              or pr.assigned_to = auth.uid())
    )
  );

-- One gate for both: the same people who may edit a bill on Request Manager.
create or replace function public.beacon_set_bill_due_date(p_id uuid, p_reviewed_due date, p_due date)
returns jsonb language plpgsql security invoker set search_path to '' as $function$
declare
  v_co uuid := public.active_company_id();
  v_row record;
begin
  if auth.uid() is null or v_co is null then
    raise exception 'Sign in to a workspace first.' using errcode = '42501';
  end if;
  if not public.silo_operation_on_for_me('edit_payment_request')
     or not coalesce(public.current_user_can_manage_payment_requests(), false) then
    raise exception 'Changing a bill is not available to you in this workspace.' using errcode = '42501';
  end if;
  update public.payment_requests p
     set due_date = p_due, updated_by = auth.uid()
   where p.id = p_id and p.company_entity_id = v_co
     and p.due_date is not distinct from p_reviewed_due
     and coalesce(p.completed, false) = false
     and coalesce(p.workflow_status, 'new') not in ('paid', 'cancelled', 'rejected')
  returning p.id, p.invoice_number, p.vendor_name, p.due_date into v_row;
  if v_row.id is null then
    raise exception 'This bill changed since you opened it.' using errcode = '40001';
  end if;
  insert into public.payment_request_activity
    (company_entity_id, payment_request_id, activity_type, field_name, old_value, new_value, message, created_by)
  values (v_co, p_id, 'updated', 'due_date', p_reviewed_due::text, p_due::text,
          'Due date changed from ' || coalesce(p_reviewed_due::text, '—') || ' to ' || coalesce(p_due::text, '—'), auth.uid());
  return jsonb_build_object('id', v_row.id, 'due_date', v_row.due_date, 'saved', true);
end
$function$;

create or replace function public.beacon_assign_bill(p_id uuid, p_reviewed_to uuid, p_to uuid)
returns jsonb language plpgsql security invoker set search_path to '' as $function$
declare
  v_co uuid := public.active_company_id();
  v_row record;
  v_old text;
  v_new text;
begin
  if auth.uid() is null or v_co is null then
    raise exception 'Sign in to a workspace first.' using errcode = '42501';
  end if;
  if not public.silo_operation_on_for_me('edit_payment_request')
     or not coalesce(public.current_user_can_manage_payment_requests(), false) then
    raise exception 'Changing a bill is not available to you in this workspace.' using errcode = '42501';
  end if;
  if p_to is not null and not exists (
    select 1 from public.entity_memberships m where m.entity_id = v_co and m.user_id = p_to) then
    raise exception 'That person is not in this workspace.' using errcode = '22023';
  end if;
  update public.payment_requests p
     set assigned_to = p_to, updated_by = auth.uid()
   where p.id = p_id and p.company_entity_id = v_co
     and p.assigned_to is not distinct from p_reviewed_to
  returning p.id into v_row;
  if v_row.id is null then
    raise exception 'This bill changed since you opened it.' using errcode = '40001';
  end if;
  select coalesce(nullif(btrim(name), ''), 'Unassigned') into v_old from public.profiles where id = p_reviewed_to;
  select coalesce(nullif(btrim(name), ''), 'Unassigned') into v_new from public.profiles where id = p_to;
  insert into public.payment_request_activity
    (company_entity_id, payment_request_id, activity_type, field_name, old_value, new_value, message, created_by)
  values (v_co, p_id, 'assignment_changed', 'assigned_to', coalesce(v_old, 'Unassigned'), coalesce(v_new, 'Unassigned'),
          'Assignment changed from ' || coalesce(v_old, 'Unassigned') || ' to ' || coalesce(v_new, 'Unassigned'), auth.uid());
  return jsonb_build_object('id', p_id, 'assigned_to', p_to, 'saved', true);
end
$function$;

revoke all on function public.beacon_set_bill_due_date(uuid, date, date) from public, anon;
revoke all on function public.beacon_assign_bill(uuid, uuid, uuid) from public, anon;
grant execute on function public.beacon_set_bill_due_date(uuid, date, date) to authenticated;
grant execute on function public.beacon_assign_bill(uuid, uuid, uuid) to authenticated;
