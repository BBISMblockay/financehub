-- Affiliate Studio: Friday auto-pay, and a guard on duplicate manual adjustments.
--
-- Two unrelated-looking things ship together because they are the same
-- question asked twice: what may release money to an affiliate without a
-- person pressing a button at that moment.
--
-- 1. AUTO-PAY. v2/affiliates/studio.js has read `payout_mode` and
--    `auto_pay_ceiling_cents` since 2026-11-20 and writes `payout_mode` when
--    the Home switch is toggled. Neither column has ever existed. The read is
--    guarded by hasOwnProperty, so the switch is simply invisible in
--    production today -- but the write would have failed the moment anything
--    made it visible. This migration is the half that was missing.
--
--    The rule is Blake's, agreed 2026-11-13: reconciled, past the refund
--    window, and at or under a ceiling that defaults to $1,000. Over the
--    ceiling a person still approves. The run is UNCONDITIONAL: a Friday on
--    which nothing was owed is a recorded outcome, not a silence, because the
--    only way to trust an automation that moves money is to be able to see
--    every time it decided not to.
--
--    This migration does the money arithmetic only. It does NOT talk to
--    PayPal: the scheduled edge function calls affiliate_autopay_run() to
--    build and approve, then sends each approved payout through
--    affiliate_payout_send_claim, which already holds the whole idempotency
--    design (one attempt row written before the call, a deterministic
--    PayPal-Request-Id, an unanswered attempt blocking the next). Auto-pay
--    adds no second way to reach PayPal, which is the point.
--
-- 2. THE DUPLICATE GUARD. The 2026-11-30 audit found the automated path
--    sound -- one attribution per order, delta-based accrual, one ledger entry
--    claimable by one payout ever, keyed sends -- and exactly one way left to
--    pay somebody twice: type the same manual adjustment twice. 29 of the 31
--    ledger rows in production are manual. Nothing stopped a repeat.
--
--    The guard refuses an adjustment identical to one from the last 7 days
--    (same affiliate, currency, amount AND memo). It does not refuse a
--    deliberate repeat, because the memo is already mandatory and changing it
--    to say why is both the escape hatch and the audit trail. A trigger, not
--    a constraint, because "within 7 days" is not an index.

-- ---------------------------------------------------------------------------
-- 1. The two program columns the UI already expects
-- ---------------------------------------------------------------------------

alter table public.affiliate_programs
  add column if not exists payout_mode text not null default 'approve_each',
  add column if not exists auto_pay_ceiling_cents bigint not null default 100000;

do $$ begin
  if not exists (select 1 from pg_constraint
                 where conname = 'affiliate_programs_payout_mode_check'
                   and conrelid = 'public.affiliate_programs'::regclass) then
    alter table public.affiliate_programs
      add constraint affiliate_programs_payout_mode_check
      check (payout_mode in ('approve_each', 'auto_friday'));
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'affiliate_programs_auto_pay_ceiling_check'
                   and conrelid = 'public.affiliate_programs'::regclass) then
    alter table public.affiliate_programs
      add constraint affiliate_programs_auto_pay_ceiling_check
      check (auto_pay_ceiling_cents between 1 and 100000000);
  end if;
end $$;

comment on column public.affiliate_programs.payout_mode is
  'approve_each (default) means every payout waits for a person. auto_friday means the Friday run builds AND approves a payout whose total is at or under auto_pay_ceiling_cents; anything over it is still built but left for a person. Off by default for every workspace, including on upgrade.';

comment on column public.affiliate_programs.auto_pay_ceiling_cents is
  'The most the Friday run may release without a person, in minor units. Default 100000 = $1,000 (Blake, 2026-11-13). A payout above it is built as a draft and left alone.';

-- ---------------------------------------------------------------------------
-- 2. Duplicate manual adjustment guard
-- ---------------------------------------------------------------------------

create or replace function public.affiliate_ledger_refuse_duplicate_adjustment()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_prev timestamptz;
begin
  if new.kind <> 'manual_adjustment' then
    return new;
  end if;

  -- Same person, same money, same stated reason, inside a week. Memo is
  -- compared case- and whitespace-insensitively so that re-typing the same
  -- sentence is still caught; a DIFFERENT memo is always allowed through,
  -- which is how a genuine second bonus gets recorded and explained.
  select l.created_at into v_prev
    from public.affiliate_commission_ledger l
   where l.company_entity_id = new.company_entity_id
     and l.affiliate_id = new.affiliate_id
     and l.kind = 'manual_adjustment'
     and l.currency = new.currency
     and l.amount_cents = new.amount_cents
     and lower(btrim(coalesce(l.memo, ''))) = lower(btrim(coalesce(new.memo, '')))
     and l.created_at > now() - interval '7 days'
   order by l.created_at desc
   limit 1;

  if v_prev is not null then
    raise exception
      'affiliate_commission_ledger: an identical adjustment for this affiliate (% minor units, same memo) was already recorded on %. If this second one is deliberate, say so in the memo.',
      new.amount_cents, to_char(v_prev, 'YYYY-MM-DD HH24:MI')
      using errcode = '23505';
  end if;

  return new;
end;
$$;

drop trigger if exists affiliate_ledger_refuse_duplicate_adjustment_trg
  on public.affiliate_commission_ledger;
create trigger affiliate_ledger_refuse_duplicate_adjustment_trg
  before insert on public.affiliate_commission_ledger
  for each row execute function public.affiliate_ledger_refuse_duplicate_adjustment();

revoke execute on function public.affiliate_ledger_refuse_duplicate_adjustment()
  from public, anon, authenticated;

comment on function public.affiliate_ledger_refuse_duplicate_adjustment() is
  'Refuses a manual_adjustment identical to one from the last 7 days (same affiliate, currency, amount and memo). Accruals and refund adjustments are untouched -- those are delta-computed and cannot repeat. Changing the memo is the deliberate-repeat escape, and leaves the reason on the record.';

-- ---------------------------------------------------------------------------
-- 3. The run log -- a Friday that paid nobody is still a Friday that ran
-- ---------------------------------------------------------------------------

create table if not exists public.affiliate_autopay_runs (
  id                uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  program_id        uuid not null references public.affiliate_programs(id) on delete cascade,
  ran_for_date      date not null,
  started_at        timestamptz not null default now(),
  finished_at       timestamptz,
  -- considered counts every active affiliate looked at, so "nothing happened"
  -- is distinguishable from "nothing was looked at", which is the difference
  -- between a quiet week and a broken schedule.
  considered        integer not null default 0,
  built             integer not null default 0,
  approved          integer not null default 0,
  over_ceiling      integer not null default 0,
  nothing_payable   integer not null default 0,
  below_minimum     integer not null default 0,
  errored           integer not null default 0,
  approved_cents    bigint  not null default 0,
  currency          text,
  detail            jsonb   not null default '[]'::jsonb,
  created_at        timestamptz not null default now()
);

create index if not exists affiliate_autopay_runs_company_idx
  on public.affiliate_autopay_runs (company_entity_id, ran_for_date desc);

-- One run per program per day. The scheduled function is at-least-once (a
-- retried workflow re-invokes it), so the second call must not build a second
-- set of payouts; it collides here and stops.
create unique index if not exists affiliate_autopay_runs_once
  on public.affiliate_autopay_runs (program_id, ran_for_date);

alter table public.affiliate_autopay_runs enable row level security;

drop policy if exists affiliate_autopay_runs_select on public.affiliate_autopay_runs;
create policy affiliate_autopay_runs_select on public.affiliate_autopay_runs
  for select to authenticated
  using (company_entity_id = public.active_company_id());

revoke insert, update, delete on public.affiliate_autopay_runs from authenticated, anon;
grant all on public.affiliate_autopay_runs to service_role;

comment on table public.affiliate_autopay_runs is
  'One row per program per day the Friday auto-pay run executed, written whether or not anything was paid. UNIQUE on (program_id, ran_for_date) makes a retried workflow a no-op rather than a second set of payouts. Readable by the workspace, written only by affiliate_autopay_run().';

-- ---------------------------------------------------------------------------
-- 4. Build and approve, split into work and gate
-- ---------------------------------------------------------------------------
-- The bodies below are the live production definitions (read 2026-12-02) with
-- the permission check lifted out and the company and actor passed in. The
-- public functions keep their exact signatures, gates and behaviour, so every
-- existing caller -- the Studio page, the payouts edge function -- is
-- unaffected. The _for variants are service-role only and exist so the Friday
-- run executes the SAME arithmetic rather than a second copy of it that can
-- drift.

create or replace function public.affiliate_build_payout_for(
  p_affiliate uuid,
  p_company uuid,
  p_through date default null,
  p_actor uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_aff      public.affiliates;
  v_prog     public.affiliate_programs;
  v_company  uuid;
  v_through  date;
  v_payout   uuid;
  v_sum      bigint;
begin
  select * into v_aff from public.affiliates where id = p_affiliate;
  if not found then raise exception 'affiliate_build_payout: no such affiliate'; end if;
  v_company := v_aff.company_entity_id;

  -- The tenant check, and it has to be here: this runs as the service role,
  -- which bypasses RLS. The caller's company is passed in, never taken from
  -- the affiliate row itself, so a wrong company is an error rather than a
  -- silent cross-tenant build.
  if p_company is null or v_company is distinct from p_company then
    raise exception 'affiliate_build_payout: that affiliate belongs to another company'
      using errcode = '42501';
  end if;

  select * into v_prog from public.affiliate_programs where id = v_aff.program_id;
  perform public.affiliate_lock_program_money(v_aff.program_id);
  v_through := coalesce(p_through, (now() at time zone public.silo_company_timezone(v_company))::date);

  create temporary table if not exists affiliate_payout_candidates (
    ledger_entry_id uuid primary key, amount_cents bigint
  ) on commit drop;
  -- pg_safeupdate (production) refuses a DELETE with no WHERE clause.
  delete from affiliate_payout_candidates where true;

  insert into affiliate_payout_candidates (ledger_entry_id, amount_cents)
  select l.id, l.amount_cents
    from public.affiliate_commission_ledger l
   where l.company_entity_id = v_company
     and l.affiliate_id = p_affiliate
     and l.currency = v_prog.currency
     -- Not already claimed by a payout. The unique index on
     -- affiliate_payout_items.ledger_entry_id is the real guarantee; this is
     -- the query that respects it.
     and not exists (
       select 1 from public.affiliate_payout_items i where i.ledger_entry_id = l.id
     )
     and (
       -- A reduction is payable immediately -- it reduces what we owe, and
       -- holding it back would mean paying out money we already know came
       -- back. Only POSITIVE entries wait out the program's refund hold.
       l.amount_cents < 0
       or l.order_day is null
       or (l.order_day + v_prog.refund_hold_days) <= v_through
     )
     -- An entry whose period exists and is not yet approved is not payable:
     -- the review gate is the point.
     and (
       l.period_id is null
       or exists (
         select 1 from public.affiliate_commission_periods pr
          where pr.id = l.period_id and pr.status in ('approved','paid')
       )
     );

  select coalesce(sum(amount_cents), 0) into v_sum from affiliate_payout_candidates;

  if v_sum <= 0 then
    raise exception 'affiliate_build_payout: nothing payable (balance would be % minor units)', v_sum
      using errcode = '55000';
  end if;
  if v_sum < v_prog.payout_minimum_cents then
    raise exception 'affiliate_build_payout: % is below the program minimum of %',
      v_sum, v_prog.payout_minimum_cents
      using errcode = '55001';
  end if;

  insert into public.affiliate_payouts (
    company_entity_id, program_id, affiliate_id, currency, amount_cents,
    method, status, created_by
  ) values (
    v_company, v_aff.program_id, p_affiliate, v_prog.currency, v_sum,
    v_prog.payout_method, 'draft', p_actor
  ) returning id into v_payout;

  insert into public.affiliate_payout_items (company_entity_id, payout_id, ledger_entry_id, amount_cents)
  select v_company, v_payout, c.ledger_entry_id, c.amount_cents
    from affiliate_payout_candidates c;

  return v_payout;
end;
$$;

revoke all on function public.affiliate_build_payout_for(uuid, uuid, date, uuid)
  from public, anon, authenticated;
grant execute on function public.affiliate_build_payout_for(uuid, uuid, date, uuid) to service_role;

comment on function public.affiliate_build_payout_for(uuid, uuid, date, uuid) is
  'The payout-building arithmetic, with the company passed in instead of read from the session. Service role only. affiliate_build_payout() is the browser''s gated entry to it, and the Friday run is the other. Distinguishable failures: 55000 nothing payable, 55001 below the program minimum.';

create or replace function public.affiliate_build_payout(
  p_affiliate uuid,
  p_through date default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_company uuid;
begin
  select company_entity_id into v_company from public.affiliates where id = p_affiliate;
  if not found then raise exception 'affiliate_build_payout: no such affiliate'; end if;

  if v_company is distinct from public.active_company_id()
     or not public.can_manage_affiliate_programs() then
    raise exception 'affiliate_build_payout: not permitted' using errcode = '42501';
  end if;

  return public.affiliate_build_payout_for(p_affiliate, v_company, p_through, auth.uid());
end;
$$;

revoke execute on function public.affiliate_build_payout(uuid, date) from public, anon;
grant execute on function public.affiliate_build_payout(uuid, date) to authenticated;

comment on function public.affiliate_build_payout(uuid, date) is
  'Builds a DRAFT payout from this affiliate''s unclaimed ledger entries: positive entries only once the program''s refund hold has expired, negative entries always, and nothing from a period that exists and has not been approved. Refuses a non-positive total and a total under the program minimum. Manager gate; approving it is the money gate. Moves no money. The arithmetic lives in affiliate_build_payout_for().';

create or replace function public.affiliate_approve_payout_for(
  p_payout uuid,
  p_company uuid,
  p_actor uuid default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_company uuid; v_amount bigint; v_claimed bigint; v_program uuid; v_affiliate uuid;
  v_currency text; v_newer bigint;
begin
  select company_entity_id, amount_cents, program_id, affiliate_id, currency
    into v_company, v_amount, v_program, v_affiliate, v_currency
    from public.affiliate_payouts where id = p_payout;
  if not found then raise exception 'affiliate_approve_payout: no such payout'; end if;

  if p_company is null or v_company is distinct from p_company then
    raise exception 'affiliate_approve_payout: that payout belongs to another company'
      using errcode = '42501';
  end if;

  perform public.affiliate_lock_program_money(v_program);

  -- A reduction that landed AFTER the draft was built (a refund, a
  -- cancellation, a negative manual adjustment) is money already known to
  -- have come back. Approving the old total would pay it anyway, so the
  -- draft must be rebuilt first. Approved amounts are never edited in place.
  select coalesce(sum(l.amount_cents), 0) into v_newer
    from public.affiliate_commission_ledger l
   where l.company_entity_id = v_company
     and l.affiliate_id = v_affiliate
     and l.currency = v_currency
     and l.amount_cents < 0
     and not exists (select 1 from public.affiliate_payout_items i where i.ledger_entry_id = l.id);
  if v_newer < 0 then
    raise exception 'affiliate_approve_payout: % minor units of refunds or reductions arrived after this draft was built -- void it and build again',
      -v_newer using errcode = '55000';
  end if;

  -- The stored total must still equal the entries it claims.
  select coalesce(sum(amount_cents), 0) into v_claimed
    from public.affiliate_payout_items where payout_id = p_payout;
  if v_claimed <> v_amount then
    raise exception 'affiliate_approve_payout: the ledger entries now total % but the payout says % -- void it and build again',
      v_claimed, v_amount using errcode = '55000';
  end if;

  update public.affiliate_payouts
     set status = 'approved', approved_by = p_actor, approved_at = now()
   where id = p_payout and status = 'draft';
  if not found then raise exception 'affiliate_approve_payout: payout is not a draft'; end if;
end;
$$;

revoke all on function public.affiliate_approve_payout_for(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.affiliate_approve_payout_for(uuid, uuid, uuid) to service_role;

comment on function public.affiliate_approve_payout_for(uuid, uuid, uuid) is
  'The approval checks, with the company and approver passed in instead of read from the session. Service role only. approved_by is nullable precisely so an unattended Friday run is recorded as having no human approver, rather than borrowing one.';

create or replace function public.affiliate_approve_payout(p_payout uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_company uuid;
begin
  select company_entity_id into v_company from public.affiliate_payouts where id = p_payout;
  if not found then raise exception 'affiliate_approve_payout: no such payout'; end if;

  if v_company is distinct from public.active_company_id()
     or not public.can_approve_affiliate_commissions() then
    raise exception 'affiliate_approve_payout: approving a payout needs can_approve_affiliate_commissions()'
      using errcode = '42501';
  end if;

  perform public.affiliate_approve_payout_for(p_payout, v_company, auth.uid());
end;
$$;

revoke execute on function public.affiliate_approve_payout(uuid) from public, anon;
grant execute on function public.affiliate_approve_payout(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. The Friday run
-- ---------------------------------------------------------------------------

create or replace function public.affiliate_autopay_run(p_today date default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r_prog     record;
  r_aff      record;
  v_run      uuid;
  v_today    date;
  v_payout   uuid;
  v_amount   bigint;
  v_detail   jsonb;
  v_considered integer; v_built integer; v_approved integer;
  v_over integer; v_nothing integer; v_belowmin integer; v_errored integer;
  v_cents    bigint;
  v_runs     jsonb := '[]'::jsonb;
  v_err      text;
begin
  for r_prog in
    select p.id, p.company_entity_id, p.currency, p.auto_pay_ceiling_cents
      from public.affiliate_programs p
     where p.payout_mode = 'auto_friday'
     order by p.company_entity_id, p.id
  loop
    -- Each program's date is its OWN company's business day. A single UTC
    -- date would put a west-coast workspace on Thursday and an Australian one
    -- on Saturday, and the switch says Friday.
    v_today := coalesce(p_today,
      (now() at time zone public.silo_company_timezone(r_prog.company_entity_id))::date);

    v_considered := 0; v_built := 0; v_approved := 0;
    v_over := 0; v_nothing := 0; v_belowmin := 0; v_errored := 0;
    v_cents := 0; v_detail := '[]'::jsonb;

    -- Claim the day. A retried workflow collides here and skips the program
    -- rather than building a second set of payouts.
    begin
      insert into public.affiliate_autopay_runs
        (company_entity_id, program_id, ran_for_date, currency)
      values (r_prog.company_entity_id, r_prog.id, v_today, r_prog.currency)
      returning id into v_run;
    exception when unique_violation then
      v_runs := v_runs || jsonb_build_object(
        'program_id', r_prog.id, 'ran_for_date', v_today, 'skipped', 'already_ran');
      continue;
    end;

    for r_aff in
      select a.id, a.display_name
        from public.affiliates a
       where a.company_entity_id = r_prog.company_entity_id
         and a.program_id = r_prog.id
         and a.status = 'active'
       order by a.id
    loop
      v_considered := v_considered + 1;
      begin
        v_payout := public.affiliate_build_payout_for(
          r_aff.id, r_prog.company_entity_id, v_today, null);
        v_built := v_built + 1;

        select amount_cents into v_amount
          from public.affiliate_payouts where id = v_payout;

        if v_amount <= r_prog.auto_pay_ceiling_cents then
          perform public.affiliate_approve_payout_for(
            v_payout, r_prog.company_entity_id, null);
          v_approved := v_approved + 1;
          v_cents := v_cents + v_amount;
          v_detail := v_detail || jsonb_build_object(
            'affiliate_id', r_aff.id, 'payout_id', v_payout,
            'amount_cents', v_amount, 'outcome', 'approved');
        else
          -- Built and left as a draft on purpose: a person sees it waiting
          -- with the real number rather than an empty queue.
          v_over := v_over + 1;
          v_detail := v_detail || jsonb_build_object(
            'affiliate_id', r_aff.id, 'payout_id', v_payout,
            'amount_cents', v_amount, 'outcome', 'over_ceiling');
        end if;
      exception
        when sqlstate '55000' then
          v_nothing := v_nothing + 1;
        when sqlstate '55001' then
          v_belowmin := v_belowmin + 1;
        when others then
          -- One affiliate's failure must not end the run for the rest. The
          -- message is kept so a stuck affiliate is visible on the run row.
          get stacked diagnostics v_err = message_text;
          v_errored := v_errored + 1;
          v_detail := v_detail || jsonb_build_object(
            'affiliate_id', r_aff.id, 'outcome', 'error',
            'message', left(coalesce(v_err, ''), 300));
      end;
    end loop;

    update public.affiliate_autopay_runs
       set finished_at = now(), considered = v_considered, built = v_built,
           approved = v_approved, over_ceiling = v_over,
           nothing_payable = v_nothing, below_minimum = v_belowmin,
           errored = v_errored, approved_cents = v_cents, detail = v_detail
     where id = v_run;

    v_runs := v_runs || jsonb_build_object(
      'run_id', v_run, 'program_id', r_prog.id,
      'company_entity_id', r_prog.company_entity_id,
      'ran_for_date', v_today, 'considered', v_considered,
      'built', v_built, 'approved', v_approved, 'over_ceiling', v_over,
      'nothing_payable', v_nothing, 'below_minimum', v_belowmin,
      'errored', v_errored, 'approved_cents', v_cents,
      'currency', r_prog.currency);
  end loop;

  return jsonb_build_object('ran_at', now(), 'programs', v_runs);
end;
$$;

revoke all on function public.affiliate_autopay_run(date) from public, anon, authenticated;
grant execute on function public.affiliate_autopay_run(date) to service_role;

comment on function public.affiliate_autopay_run(date) is
  'Builds and approves payouts for every program whose payout_mode is auto_friday, using each company''s own business date. At or under the program ceiling it approves; above it the draft is left for a person. Writes one affiliate_autopay_runs row per program whether or not anything was paid, and a retried call collides on (program_id, ran_for_date) and skips. Moves no money: the scheduled function sends approved payouts through the existing claim path. Service role only.';

-- ---------------------------------------------------------------------------
-- 6. Reporting: what the Money tab needs to show about sends
-- ---------------------------------------------------------------------------
-- affiliate_payout_sends is service-role only, deliberately: it holds the
-- provider ids an attempt was made with. The page still has to show what
-- happened, so this view exposes the OUTCOME columns and no identifiers that
-- could be replayed, under the caller's own RLS.

create or replace view public.affiliate_payout_send_status_v
with (security_invoker = true) as
select
  s.id,
  s.company_entity_id,
  s.payout_id,
  p.affiliate_id,
  p.program_id,
  a.display_name as affiliate_name,
  s.attempt,
  s.environment,
  s.state,
  s.provider_status,
  s.amount_cents,
  s.currency,
  s.fee_cents,
  s.error_code,
  s.error_message,
  s.sent_at,
  s.settled_at,
  s.checked_at,
  s.created_at,
  p.status as payout_status,
  -- The one summary the page actually renders, so every surface says the
  -- same word for the same state.
  case s.state
    when 'paid'      then 'Paid'
    when 'returned'  then 'Came back'
    when 'refused'   then 'Refused'
    when 'unclaimed' then 'Waiting to be claimed'
    when 'sent'      then 'With PayPal'
    else 'Never answered'
  end as state_label,
  -- Needs a person: an attempt that never answered, or money that came back.
  (s.state in ('unknown', 'returned')
   or (s.state = 'unclaimed' and s.sent_at < now() - interval '25 days')) as needs_attention
from public.affiliate_payout_sends s
join public.affiliate_payouts p on p.id = s.payout_id
left join public.affiliates a on a.id = p.affiliate_id;

revoke all on public.affiliate_payout_send_status_v from public, anon;
grant select on public.affiliate_payout_send_status_v to authenticated;

comment on view public.affiliate_payout_send_status_v is
  'Every PayPal send attempt as the Money tab shows it: state, provider status, fee, error and whether it needs a person. security_invoker, so the workspace''s own RLS on affiliate_payout_sends and affiliate_payouts is the boundary. Deliberately omits request_id, sender_batch_id and the provider batch and item ids -- those are the idempotency keys, and nothing in a browser needs them. needs_attention flags an attempt that never answered, money that came back, and an unclaimed payment approaching PayPal''s 30-day return.';

select public.attach_stamp_company_entity_id_triggers();
select public.refresh_chat_schema_catalog();
