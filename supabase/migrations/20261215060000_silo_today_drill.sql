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

-- Approve for payment, as ONE database call: the guarded move and its
-- activity row commit together or not at all (review of #1721: an UPDATE
-- that landed before a failed log left an approved bill with no trail and no
-- way to retry). INVOKER: the table's own RLS decides who may (the UPDATE
-- policy is current_user_can_manage_payment_requests()), and a refused or
-- moved bill changes zero rows, which is raised, never reported as done.
create or replace function public.silo_today_approve_payment_request(p_id uuid)
returns text
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_co uuid;
begin
  if not coalesce(public.current_user_can_manage_payment_requests(), false) then
    raise exception 'You may not approve payment requests here' using errcode = '42501';
  end if;
  update public.payment_requests p
     set workflow_status = 'approved'
   where p.id = p_id
     and p.company_entity_id = public.active_company_id()
     and coalesce(p.workflow_status, 'new') in ('new', 'in_review', 'needs_info')
     and coalesce(p.completed, false) = false
  returning p.company_entity_id into v_co;
  if v_co is null then
    raise exception 'not changed: it moved, or you may not approve it' using errcode = 'P0002';
  end if;
  insert into public.payment_request_activity
    (payment_request_id, activity_type, field_name, new_value, message, created_by, company_entity_id)
  values (p_id, 'status_changed', 'workflow_status', 'approved', 'Approved for payment from Today', auth.uid(), v_co);
  return 'approved';
end
$fn$;
revoke all on function public.silo_today_approve_payment_request(uuid) from public, anon;
grant execute on function public.silo_today_approve_payment_request(uuid) to authenticated;

-- Forward claims: one row per bill the bill-pay forward has CLAIMED before it
-- sends (payment-request-forward-melio with `once`). The primary key is the
-- gate: a second press on the same bill, by anyone, finds the claim and is
-- refused instead of emailing the inbox twice. `sending` that never became
-- `sent` is an UNKNOWN delivery (the send may have gone out): it is shown as
-- such and never re-offered; a person checks the inbox and re-sends from
-- Request Manager if it truly did not arrive. Only the function (service
-- role) writes; a reader sees their own workspace's claims.
create table if not exists public.payment_request_forward_claims (
  payment_request_id uuid primary key references public.payment_requests(id) on delete cascade,
  company_entity_id uuid not null references public.entities(id),
  state text not null default 'sending',
  claimed_by uuid,
  claimed_at timestamptz not null default now(),
  sent_at timestamptz,
  constraint payment_request_forward_claims_state check (state in ('sending', 'sent'))
);
alter table public.payment_request_forward_claims enable row level security;
drop policy if exists payment_request_forward_claims_read on public.payment_request_forward_claims;
create policy payment_request_forward_claims_read on public.payment_request_forward_claims
  for select to authenticated
  using (company_entity_id = public.active_company_id());
revoke all on table public.payment_request_forward_claims from anon;
revoke insert, update, delete on table public.payment_request_forward_claims from authenticated;
grant select on table public.payment_request_forward_claims to authenticated;
select public.attach_stamp_company_entity_id_triggers();

-- The claim itself, checked against the LIVE request in one guarded step
-- (review of #1721, cycle 2): the request row is locked, so a bill marked
-- paid, cancelled, rejected or completed (or forwarded) in the meantime is
-- refused here, never sent from a stale read. Answers
-- claimed | closed | forwarded | taken | missing. Only the forward function
-- (service role) calls it.
create or replace function public.payment_request_claim_forward(p_id uuid, p_company uuid, p_by uuid)
returns text
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v record;
  v_n int;
begin
  select p.id, coalesce(p.workflow_status, 'new') as st, coalesce(p.completed, false) as done, p.melio_forwarded_at
    into v
    from public.payment_requests p
   where p.id = p_id and p.company_entity_id = p_company
   for update;
  if not found then return 'missing'; end if;
  if v.st in ('paid', 'cancelled', 'rejected') or v.done then return 'closed'; end if;
  if v.melio_forwarded_at is not null or exists (
       select 1 from public.payment_request_activity a
        where a.payment_request_id = p_id
          and a.activity_type in ('forwarded_to_bill_pay', 'forwarded_to_melio')) then
    return 'forwarded';
  end if;
  insert into public.payment_request_forward_claims (payment_request_id, company_entity_id, state, claimed_by)
  values (p_id, p_company, 'sending', p_by)
  on conflict (payment_request_id) do nothing;
  get diagnostics v_n = row_count;
  return case when v_n = 1 then 'claimed' else 'taken' end;
end
$fn$;
revoke all on function public.payment_request_claim_forward(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.payment_request_claim_forward(uuid, uuid, uuid) to service_role;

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
         coalesce(f.at, p.melio_forwarded_at, case when k.state = 'sent' then k.sent_at end) as forwarded_at,
         case when k.state = 'sending' then k.claimed_at end as sending_at
    from public.payment_requests p
    left join f on f.payment_request_id = p.id
    left join public.payment_request_forward_claims k on k.payment_request_id = p.id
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
            when b.sending_at is not null then 'forward unconfirmed'
            when b.state = 'approved' then 'approved'
            when b.state = 'processing' then 'processing'
            when b.state = 'in_review' then 'in review'
            when b.state = 'needs_info' then 'needs info'
            else 'not confirmed' end as status,
       case when b.forwarded_at is not null or b.state in ('approved', 'processing') then 'ok' else 'un' end as status_tone,
       coalesce(b.forwarded_at, b.sending_at) as status_at,
       array_remove(array[
         -- A bill already forwarded is paid from the bill-pay inbox, and approving it
         -- here would also read back as "forwarded", never as approved.
         case when b.forwarded_at is null and b.sending_at is null and b.state in ('new', 'in_review', 'needs_info') and b.amount_due is not null
              then 'approve_for_payment' end,
         case when b.forwarded_at is null and b.sending_at is null and b.amount_due is not null and s.provider is not null and s.inbox is not null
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
