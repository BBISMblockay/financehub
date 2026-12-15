-- Forward to bill pay sends only bills a PERSON has already approved.
--
-- Blake, 2026-12-15: "Ensure bill forwarder doesn't batch send requests not
-- yet approved by human". 20261215060000 offered Forward on any open bill, so
-- a batch could send unapproved bills to the bill-pay inbox. Now:
--   * the Money owed drill offers forward_to_bill_pay only on a bill whose
--     workflow_status is 'approved' (Approve for payment is the human step);
--   * payment_request_claim_forward, the guarded step every Today forward goes
--     through, refuses anything not approved ('unapproved'), against the LIVE
--     locked row, so a stale page cannot send one either.
-- Request Manager's own forward (no `once`) is unchanged.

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
  -- Only a bill a person approved for payment is sent.
  if v.st <> 'approved' then return 'unapproved'; end if;
  insert into public.payment_request_forward_claims (payment_request_id, company_entity_id, state, claimed_by)
  values (p_id, p_company, 'sending', p_by)
  on conflict (payment_request_id) do nothing;
  get diagnostics v_n = row_count;
  return case when v_n = 1 then 'claimed' else 'taken' end;
end
$fn$;
revoke all on function public.payment_request_claim_forward(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.payment_request_claim_forward(uuid, uuid, uuid) to service_role;

-- The drill: forward only on an approved bill, and a forward whose delivery
-- is unknown reads amber even on an approved bill (it read green, because the
-- tone looked at the approval first). Each edit is a replace on the shipped
-- text: a replay finds it already done and leaves it; a drill that has
-- neither shape is an error, never a silent no-op.
do $do$
declare
  v_edits text[][] := array[
    array['case when b.forwarded_at is null and b.sending_at is null and b.amount_due is not null and s.provider',
          'case when b.state = ''approved'' and b.forwarded_at is null and b.sending_at is null and b.amount_due is not null and s.provider'],
    array['case when b.forwarded_at is not null or b.state in (''approved'', ''processing'') then ''ok'' else ''un'' end as status_tone',
          'case when b.sending_at is not null and b.forwarded_at is null then ''un'' when b.forwarded_at is not null or b.state in (''approved'', ''processing'') then ''ok'' else ''un'' end as status_tone']
  ];
  v_q text;
  i int;
begin
  for i in 1 .. array_length(v_edits, 1) loop
    select drill_query into v_q from public.silo_today_checks
     where check_key = 'money.bills_due' and company_entity_id is null;
    if v_q is null then return; end if;
    continue when position(v_edits[i][2] in v_q) > 0;
    if position(v_edits[i][1] in v_q) = 0 then
      raise exception 'money.bills_due drill has an unexpected shape (edit %); forward guard not applied', i;
    end if;
    update public.silo_today_checks set drill_query = replace(drill_query, v_edits[i][1], v_edits[i][2])
     where check_key = 'money.bills_due' and company_entity_id is null;
  end loop;
end
$do$;
