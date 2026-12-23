-- 20261223080000 — after a person acts on a board, SILO follows it up.
--
-- What SILO is waiting on is READ, never stored: a bill approved and not paid,
-- a question on a bill nobody answered, a PO emailed and not moved since, work
-- handed to someone. The answer is DATA on silo_record_types, like needs_query:
--
--   waiting_query  one self-scoping SELECT over the keys on a board answering
--                  (key, kind, headline, detail, action, overdue, since, reply)
--                    kind     what is waited on; 'given' counts only while the
--                             record still needs a person; 'done' waits on
--                             nothing: it was finished since yesterday
--                    overdue  waited long enough to come back as something that
--                             needs a person, in its own words
--                    reply    where an answer would come from, for the page to
--                             look in the person's OWN mailbox:
--                             { from: [addresses], subject, names: [text],
--                               who, action: what an answer opens }
--   next_offer     the Today watcher that brings the next ones like it, offered
--                  after the work is done (silo_today_watch_offers.offer_key)
--
-- A PO gets a person, as a bill has: po_headers.assigned_to, who gave it and
-- when, set by beacon_assign_po() as the caller under the PO editing gate.

alter table public.silo_record_types
  add column if not exists waiting_query text,
  add column if not exists next_offer text;

alter table public.silo_record_types drop constraint if exists silo_record_types_waiting_shape;
alter table public.silo_record_types add constraint silo_record_types_waiting_shape check (
  waiting_query is null or (
    length(waiting_query) between 20 and 8000
    and waiting_query ~* '^\s*(select|with)\s'
    and position(';' in waiting_query) = 0
    and position('{{company}}' in waiting_query) > 0
    and position('{{keys}}' in waiting_query) > 0
    and waiting_query !~* '\y(insert|update|delete|drop|alter|grant|revoke|create|truncate|copy|call|merge|vacuum|analyze|refresh|execute|prepare|listen|notify|lock|dblink|pg_sleep|pg_read_file|pg_write|lo_import|lo_export)\y'
  )
);

alter table public.po_headers
  add column if not exists assigned_to uuid references public.profiles(id) on delete set null,
  add column if not exists assigned_by uuid references public.profiles(id) on delete set null,
  add column if not exists assigned_at timestamptz,
  add column if not exists assigned_over timestamptz;
comment on column public.po_headers.assigned_to is
  'Who is on this PO. Written by beacon_assign_po(); it grants no access: only someone who can already open the PO can be given it. 20261223080000.';
comment on column public.po_headers.assigned_over is
  'When the PO itself last changed before it was given to someone. Giving it moves updated_at, and that is not the PO moving. 20261223080000.';

update public.silo_record_types set next_offer = 'ap.past_due_unapproved', waiting_query = $q$with d as (select (select public.silo_business_today()) as today, (select public.silo_business_timezone()) as tz),
b as (
  select p.id, p.id::text as key, coalesce(nullif(btrim(p.vendor_name), ''), nullif(btrim(p.invoice_number), ''), 'This bill') as name,
         p.amount_due, p.due_date, coalesce(p.workflow_status, 'new') as status, p.assigned_to,
         coalesce(p.completed, false) = false and coalesce(p.workflow_status, 'new') not in ('paid', 'cancelled', 'rejected') as is_open
    from public.payment_requests p
   where p.company_entity_id = {{company}} and p.id::text = any({{keys}})
),
a as (
  select x.payment_request_id as id, x.activity_type as t, x.new_value, x.message, x.created_by, x.created_at,
         case when x.created_by = auth.uid() then 'You' else coalesce(nullif(btrim(w.name), ''), 'Someone') end as who
    from public.payment_request_activity x
    join b on b.id = x.payment_request_id
    left join public.profiles w on w.id = x.created_by
   where x.company_entity_id = {{company}}
     and x.activity_type in ('status_changed', 'note_added', 'assignment_changed')
),
w as (
  select b.key, 1 as o, 'paid' as kind,
         b.name || ': ' || coalesce(to_char(b.amount_due, 'FM$999,999,990.00'), 'the bill') || ' to be paid' as headline,
         y.who || ' approved it ' || to_char(y.created_at at time zone d.tz, 'Mon FMDD') as detail,
         'create_silo_task' as action, coalesce(b.due_date < d.today, false) as overdue, y.created_at as since
    from b cross join d
    join lateral (select * from a where a.id = b.id and a.t = 'status_changed' and a.new_value = 'approved' order by a.created_at desc limit 1) y on true
   where b.is_open and b.status = 'approved'
  union all
  select b.key, 2, 'answer', b.name || ': ' || left(btrim(y.message), 90),
         y.who || ' asked ' || to_char(y.created_at at time zone d.tz, 'Mon FMDD') || ', no answer yet',
         'note_payment_request', (y.created_at at time zone d.tz)::date < d.today - 1, y.created_at
    from b cross join d
    join lateral (select * from a where a.id = b.id and a.t = 'note_added' order by a.created_at desc limit 1) y on true
   where b.is_open and btrim(y.message) like '%?' and y.created_by is not null
     and not exists (select 1 from a z where z.id = b.id and z.created_at > y.created_at and z.created_by is distinct from y.created_by)
  union all
  select b.key, 3, 'given', coalesce(nullif(btrim(p.name), ''), 'Someone') || ' has ' || b.name,
         'You gave it ' || to_char(y.created_at at time zone d.tz, 'Mon FMDD'),
         'assign_bill', (y.created_at at time zone d.tz)::date < d.today - 2, y.created_at
    from b cross join d
    join public.profiles p on p.id = b.assigned_to
    join lateral (select * from a where a.id = b.id and a.t = 'assignment_changed' order by a.created_at desc limit 1) y on true
   where b.is_open and y.created_by = auth.uid() and b.assigned_to <> auth.uid()
  union all
  select b.key, 9, 'done', b.name || case when y.t = 'assignment_changed' then ' is with ' || coalesce(y.new_value, 'nobody') else ' is ' || replace(y.new_value, '_', ' ') end,
         y.who || ', ' || to_char(y.created_at at time zone d.tz, 'Mon FMDD'), '', false, y.created_at
    from b cross join d
    join lateral (select * from a where a.id = b.id and (a.t = 'assignment_changed' or (a.t = 'status_changed' and a.new_value = b.status)) order by a.created_at desc limit 1) y on true
   where (y.created_at at time zone d.tz)::date >= d.today - 1 and (y.t = 'assignment_changed' or y.new_value in ('approved', 'paid', 'rejected', 'cancelled'))
)
select distinct on (w.key) w.key, w.kind, w.headline, w.detail, w.action, w.overdue, w.since, null::jsonb as reply
  from w order by w.key, w.o$q$
 where record_type = 'bill' and company_entity_id is null;

-- A PO: sending an email moves the PO itself, so only a change ten minutes on
-- counts as moved. An answer can come from the address it went to or anyone
-- copied at the same company; a colleague on copy is not the vendor.
update public.silo_record_types set next_offer = 'purchasing.no_arrival',
  row_actions = array['set_po_arrival', 'set_po_status', 'send_po_email', 'receive_shipment', 'assign_po', 'create_silo_task'],
  waiting_query = $q$with d as (select (select public.silo_business_today()) as today, (select public.silo_business_timezone()) as tz),
h as (
  select distinct on (h.po_name) h.id, h.po_name as key, h.expected_arrival_date as eta, case when h.updated_at = h.assigned_at then coalesce(h.assigned_over, h.updated_at) else h.updated_at end as moved,
         h.assigned_to, h.assigned_by, h.assigned_at,
         coalesce(nullif(btrim(f.factory_name), ''), 'The vendor') as vendor, h.status,
         exists (select 1 from public.po_status_options so
                  where so.company_entity_id = {{company}} and so.is_open and lower(btrim(so.name)) = lower(btrim(coalesce(h.status, '')))) as is_open
    from public.po_headers h
    left join public.factories f on f.id = h.factory_id
   where h.company_entity_id = {{company}} and h.po_name = any({{keys}})
   order by h.po_name, h.updated_at desc
),
w as (
  select h.key, 1 as o, 'reply' as kind, h.vendor || ' to answer about ' || h.key as headline,
         case when e.queued_by = auth.uid() then 'You' else coalesce(nullif(btrim(p.name), ''), 'Someone') end
           || ' emailed ' || to_char(e.sent_at at time zone d.tz, 'Mon FMDD') 
           || case when h.eta is null then ', no arrival date since' else ', nothing has moved since' end as detail,
         'send_po_email' as action, (e.sent_at at time zone d.tz)::date < d.today - 3 as overdue, e.sent_at as since,
         jsonb_build_object('from', coalesce((select jsonb_agg(distinct lower(btrim(x))) from unnest(array[e.to_email] || coalesce(e.cc_emails, '{}')) x
                                      where split_part(lower(btrim(x)), '@', 2) = split_part(lower(btrim(e.to_email)), '@', 2)), '[]'::jsonb),
                            'subject', e.subject, 'names', jsonb_build_array(h.key), 'who', h.vendor, 'action', 'set_po_arrival') as reply
    from h cross join d
    join lateral (select * from public.po_vendor_emails v where v.po_header_id = h.id and v.company_entity_id = {{company}} and v.status = 'sent' and v.sent_at is not null
                   order by v.sent_at desc limit 1) e on true
    left join public.profiles p on p.id = e.queued_by
   where h.is_open and (h.eta is null or h.moved < e.sent_at + interval '10 minutes')
  union all
  select h.key, 2, 'given', coalesce(nullif(btrim(p.name), ''), 'Someone') || ' has ' || h.key,
         'You gave it ' || to_char(h.assigned_at at time zone d.tz, 'Mon FMDD'),
         'assign_po', (h.assigned_at at time zone d.tz)::date < d.today - 2, h.assigned_at, null::jsonb
    from h cross join d join public.profiles p on p.id = h.assigned_to
   where h.is_open and h.assigned_by = auth.uid() and h.assigned_to <> auth.uid() and h.assigned_at is not null
  union all
  select h.key, 9, 'done', h.key || ' is ' || h.status, coalesce(case when y.changed_by = auth.uid() then 'You' else nullif(btrim(p.name), '') end, 'Someone') || ', ' || to_char(y.changed_at at time zone d.tz, 'Mon FMDD'),
         '', false, y.changed_at, null::jsonb
    from h cross join d
    join lateral (select * from public.po_status_history s where s.po_header_id = h.id and s.old_status is not null order by s.changed_at desc limit 1) y on true
    left join public.profiles p on p.id = y.changed_by
   where y.new_status = h.status and (y.changed_at at time zone d.tz)::date >= d.today - 1
)
select distinct on (w.key) w.key, w.kind, w.headline, w.detail, w.action, w.overdue, w.since, w.reply
  from w order by w.key, w.o$q$
 where record_type = 'po' and company_entity_id is null;

create or replace function public.beacon_assign_po(p_id uuid, p_reviewed_to uuid, p_to uuid)
returns jsonb language plpgsql security invoker set search_path to '' as $function$
declare
  v_co uuid := public.active_company_id();
  v_id uuid;
begin
  if auth.uid() is null or v_co is null then
    raise exception 'Sign in to a workspace first.' using errcode = '42501';
  end if;
  -- The switch a workspace already has for changing a PO here, as a bill's uses
  -- edit_payment_request.
  if not public.silo_operation_on_for_me('set_po_arrival') or not coalesce(public.po_builder_can_write(), false) then
    raise exception 'Changing a purchase order is not available to you in this workspace.' using errcode = '42501';
  end if;
  if p_to is not null and not exists (
    select 1 from public.entity_memberships m where m.entity_id = v_co and m.user_id = p_to) then
    raise exception 'That person is not in this workspace.' using errcode = '22023';
  end if;
  -- Being given a PO opens nothing: it goes to someone who can already see it.
  if p_to is not null and not exists (
    select 1 from public.entity_memberships m where m.entity_id = v_co and m.user_id = p_to and m.role::text in ('owner_admin', 'admin'))
    and not exists (select 1 from public.po_headers h where h.id = p_id and h.company_entity_id = v_co and h.created_by = p_to) then
    raise exception 'That person cannot open this purchase order.' using errcode = '22023';
  end if;
  update public.po_headers h
     set assigned_to = p_to,
         assigned_by = auth.uid(),
         assigned_at = now(),
         assigned_over = case when h.updated_at = h.assigned_at then h.assigned_over else h.updated_at end
   where h.id = p_id and h.company_entity_id = v_co
     and h.assigned_to is not distinct from p_reviewed_to
  returning h.id into v_id;
  if v_id is null then
    raise exception 'This purchase order changed since you opened it.' using errcode = '40001';
  end if;
  return jsonb_build_object('id', v_id, 'assigned_to', p_to, 'saved', true);
end
$function$;
revoke all on function public.beacon_assign_po(uuid, uuid, uuid) from public, anon;
grant execute on function public.beacon_assign_po(uuid, uuid, uuid) to authenticated;

-- "Get the next ones ready for me": two watchers, started the way every other
-- one is. Their records open on the same reviews from Today and from a board.
insert into public.silo_today_watch_offers
  (offer_key, company_entity_id, area_key, rule, cadence, check_title, check_query, backtest_query, ready_query, connect_href, connect_label)
select v.* from (values
  ('ap.past_due_unapproved', null::uuid, 'ap', 'Tell me when a bill goes past due without approval.', 'every day', 'Past due and not approved',
$q$with d as (select (select public.silo_business_today()) as today),
b as (
  select p.id::text as key, coalesce(nullif(btrim(p.vendor_name), ''), nullif(btrim(p.invoice_number), ''), 'A bill') as vendor, p.amount_due, p.due_date, d.today - p.due_date as late
    from public.payment_requests p, d
   where p.company_entity_id = {{company}} and p.due_date < d.today and coalesce(p.completed, false) = false
     and coalesce(p.workflow_status, 'new') in ('new', 'in_review', 'needs_info')
),
t as (select count(*)::int as n, sum(coalesce(amount_due, 0)) as owed, max(late) as oldest from b),
k as (select jsonb_agg(jsonb_build_object('type', 'bill', 'key', key) order by late desc, key) as recs from (select * from b order by late desc, key limit 2) x)
select b.vendor, b.amount_due, to_char(b.due_date, 'Mon FMDD') as was_due, b.late as days_late,
       case when t.n = 1 then b.vendor || ' is ' || public.silo_day_count(t.oldest) || ' past due and not approved.'
            else t.n || ' bills are past due and not approved, the oldest by ' || public.silo_day_count(t.oldest) || '.' end as headline,
       round(t.owed) as stake_usd, to_char(t.owed, 'FM$999,999,990') || ' waiting' as stake_label, now() as as_of,
       k.recs as records, t.n || '|' || t.owed as watch, '/v2/request_manager.html' as open_href
  from b cross join t cross join k
 order by b.late desc, b.key limit 8$q$,
$q$select 'Now' as label, count(*) filter (where p.due_date < (select public.silo_business_today()))::int as value, count(*)::int as last_year, 'bills not approved' as base_label,
       count(*) filter (where p.due_date < (select public.silo_business_today())) > 0 as fired
  from public.payment_requests p
 where p.company_entity_id = {{company}} and coalesce(p.completed, false) = false and coalesce(p.workflow_status, 'new') in ('new', 'in_review', 'needs_info')$q$,
   'select 1 as ok from public.payment_requests where company_entity_id = {{company}} limit 1', '/v2/request_manager.html', 'Needs bills in SILO'),
  ('purchasing.no_arrival', null::uuid, 'purchasing', 'Tell me when an open PO is a week from shipping with no arrival date.', 'every day', 'Shipping soon with no arrival date',
$q$with d as (select (select public.silo_business_today()) as today),
p as (
  select h.po_name, h.status, h.req_ship_date as ships
    from public.po_headers h, d
   where h.company_entity_id = {{company}} and h.expected_arrival_date is null and h.req_ship_date <= d.today + 7
     and exists (select 1 from public.po_status_options so
                  where so.company_entity_id = {{company}} and so.is_open and lower(btrim(so.name)) = lower(btrim(coalesce(h.status, ''))))
),
t as (select count(*)::int as n from p),
k as (select jsonb_agg(jsonb_build_object('type', 'po', 'key', po_name) order by ships, po_name) as recs from (select * from p order by ships, po_name limit 2) x)
select p.po_name as po, p.status, to_char(p.ships, 'Mon FMDD') as ships,
       case when t.n = 1 then p.po_name || ' ships ' || to_char(p.ships, 'Mon FMDD') || ' and has no arrival date.'
            else t.n || ' POs ship within a week or already should have, with no arrival date.' end as headline,
       null::numeric as stake_usd, t.n || ' with no date' as stake_label, now() as as_of,
       k.recs as records, t.n::text || '|' || (select string_agg(po_name, ',' order by po_name) from (select po_name from p order by po_name limit 10) y) as watch, '/v2/po-report.html' as open_href
  from p cross join t cross join k
 order by p.ships, p.po_name limit 8$q$,
$q$select 'Now' as label, count(*) filter (where h.expected_arrival_date is null and h.req_ship_date <= (select public.silo_business_today()) + 7)::int as value, count(*)::int as last_year, 'open POs' as base_label,
       count(*) filter (where h.expected_arrival_date is null and h.req_ship_date <= (select public.silo_business_today()) + 7) > 0 as fired
  from public.po_headers h
 where h.company_entity_id = {{company}}
   and exists (select 1 from public.po_status_options so where so.company_entity_id = {{company}} and so.is_open and lower(btrim(so.name)) = lower(btrim(coalesce(h.status, ''))))$q$,
   'select 1 as ok from public.po_headers where company_entity_id = {{company}} limit 1', '/v2/po-builder.html', 'Needs purchase orders in SILO')
) v(offer_key, company_entity_id, area_key, rule, cadence, check_title, check_query, backtest_query, ready_query, connect_href, connect_label)
 where not exists (select 1 from public.silo_today_watch_offers o where o.offer_key = v.offer_key and o.company_entity_id is null);
