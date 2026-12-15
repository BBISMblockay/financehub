-- Today: a press on one part of a check's picture opens that part's records
-- IN PLACE, and the records can carry one batch action.
--
-- Blake, 2026-12-15 (PR #1717 thread): "bring the work into Today, not the
-- whole v2 page… Money owed first: tap the Dec 16 bar -> the bills behind
-- that bar in place… prepare the eligible batch, review the exact bills and
-- total, then show the receipt after explicit approval and verified
-- execution." And: "forward to melio would make sense", "iframe veto".
--
-- A check may declare
--   drill_by     the column of its own rows that names a part (e.g. day)
--   drill_query  one SELECT/WITH, {{company}} AND {{key}} (the pressed
--                part's value, filled by the page as a quoted literal), run
--                as the reader through chat_run_readonly_query like every
--                other Today read.
-- The drill's rows: record_id, label, detail, day, amount, status,
-- status_tone (ok | un), status_at, can (the batch actions THIS row may
-- take), batch (on every row the same jsonb list of {action, label, done}
-- this reader may run, [] when none; action is a name the page knows how to
-- run), and optionally noun / noun_one. The RECEIPT is the same drill re-read
-- after the action: a row counts as done only when its status came back as
-- that action's `done`. Nothing is claimed from the action's reply alone.
alter table public.silo_today_checks add column if not exists drill_by text;
alter table public.silo_today_checks add column if not exists drill_query text;

alter table public.silo_today_checks drop constraint if exists silo_today_checks_drill_shape;
alter table public.silo_today_checks add constraint silo_today_checks_drill_shape check (
  (drill_by is null and drill_query is null)
  or (
    -- Both named outright: a CHECK that comes out NULL passes.
    drill_by is not null and drill_query is not null
    and drill_by ~ '^[a-z_][a-z0-9_]{0,40}$'
    and length(drill_query) between 20 and 8000
    and drill_query ~* '^\s*(select|with)\s'
    and position(';' in drill_query) = 0
    and position('{{company}}' in drill_query) > 0
    and position('{{key}}' in drill_query) > 0
    and drill_query !~* '\y(insert|update|delete|drop|alter|grant|revoke|create|truncate|copy|call|merge|vacuum|analyze|refresh|execute|prepare|listen|notify|lock|dblink|pg_sleep|pg_read_file|pg_write|lo_import|lo_export)\y'
  )
);

comment on column public.silo_today_checks.drill_by is
  'The column of this check''s own rows that names one part of its picture (e.g. day). A press on that part opens drill_query with {{key}} = that value. 20261215060000.';
comment on column public.silo_today_checks.drill_query is
  'One SELECT/WITH with {{company}} and {{key}}, run as the reader. Rows: record_id, label, detail, day, amount, status, status_tone (ok|un), status_at, can text[], batch jsonb [{action,label,done}], noun, noun_one. 20261215060000.';

-- Money owed: a day's open bills, and what a finance person may do with them.
-- Two batch actions, each declared on the rows with the status that proves it
-- done (the receipt reads the drill back and checks for exactly that):
--   approve_for_payment  workflow_status -> approved: the bill joins the
--                        Approved queue another finance member pays from
--                        (Blake 2026-12-15: "approve for payment which
--                        queues other finance member")
--   forward_to_bill_pay  the existing forward to the company's own bill-pay
--                        inbox (Melio or BILL), only when one is set
-- Both only for a reader who may manage payment requests (the same gate the
-- table's UPDATE policy and the forward function use). Forwarded = an
-- activity row the forward writes, or the legacy Melio stamp; nothing else is
-- called scheduled.
update public.silo_today_checks
   set drill_by = 'day',
       drill_query = $q$
with s as (
  select c.bill_pay_provider as provider, c.bill_pay_forward_email as inbox
    from public.company_settings c
   where c.company_entity_id = {{company}}
),
f as (
  select a.payment_request_id, max(a.created_at) as at
    from public.payment_request_activity a
   where a.company_entity_id = {{company}}
     and a.activity_type in ('forwarded_to_bill_pay', 'forwarded_to_melio')
   group by a.payment_request_id
),
b as (
  select p.id, coalesce(p.vendor_name_manual, p.vendor_name) as vendor, p.invoice_number,
         p.amount_due, p.due_date, coalesce(p.workflow_status, 'new') as state,
         coalesce(f.at, p.melio_forwarded_at) as forwarded_at
    from public.payment_requests p
    left join f on f.payment_request_id = p.id
   where p.company_entity_id = {{company}}
     and p.due_date = ({{key}})::date
     and coalesce(p.workflow_status, '') not in ('paid', 'cancelled', 'rejected')
     and coalesce(p.completed, false) = false
),
m as (select (select public.current_user_can_manage_payment_requests()) as may)
select b.id::text as record_id,
       coalesce(b.vendor, 'No vendor') as label,
       b.invoice_number as detail,
       b.due_date as day,
       b.amount_due as amount,
       case when b.forwarded_at is not null then 'forwarded'
            when b.state = 'approved' then 'approved'
            when b.state = 'processing' then 'processing'
            when b.state = 'in_review' then 'in review'
            when b.state = 'needs_info' then 'needs info'
            else 'not confirmed' end as status,
       case when b.forwarded_at is not null or b.state in ('approved', 'processing') then 'ok' else 'un' end as status_tone,
       b.forwarded_at as status_at,
       array_remove(array[
         -- A bill already forwarded is paid from the bill-pay inbox, and approving it
         -- here would also read back as "forwarded", never as approved.
         case when b.forwarded_at is null and b.state in ('new', 'in_review', 'needs_info') and b.amount_due is not null
              then 'approve_for_payment' end,
         case when b.forwarded_at is null and b.amount_due is not null and s.provider is not null and s.inbox is not null
              then 'forward_to_bill_pay' end
       ], null) as can,
       case when m.may then
         jsonb_build_array(jsonb_build_object('action', 'approve_for_payment', 'label', 'Approve for payment', 'done', 'approved'))
         || case when s.provider is not null and s.inbox is not null
                 then jsonb_build_array(jsonb_build_object('action', 'forward_to_bill_pay',
                        'label', 'Forward to ' || case s.provider when 'bill' then 'BILL' else 'Melio' end, 'done', 'forwarded'))
                 else '[]'::jsonb end
       else '[]'::jsonb end as batch,
       'bills' as noun, 'bill' as noun_one
  from b
  left join s on true
  cross join m
 order by b.amount_due desc nulls last, b.vendor
$q$
 where check_key = 'money.bills_due' and company_entity_id is null;
