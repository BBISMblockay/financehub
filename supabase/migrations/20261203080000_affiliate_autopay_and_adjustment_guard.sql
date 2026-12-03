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

  -- Serialize before looking. Without this the check below is a
  -- read-then-write race: two tabs, or a retry overlapping the request it is
  -- retrying, each run this SELECT before the other's row is visible, both
  -- see nothing, and the same manual amount lands in the payout ledger twice.
  -- The lock is keyed on the affiliate inside the company and taken ONLY for
  -- manual adjustments, so accruals and refund adjustments -- the high-volume
  -- paths -- never contend. It is a transaction lock: it is held until the
  -- insert commits, which is exactly the window the check needs, and released
  -- without anybody remembering to.
  perform pg_advisory_xact_lock(hashtextextended(
    'affiliate_adjustment:' || new.company_entity_id::text || ':' || new.affiliate_id::text, 0));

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
  'Refuses a manual_adjustment identical to one from the last 7 days (same affiliate, currency, amount and memo), serialized per affiliate with a transaction advisory lock so two concurrent inserts cannot both pass the check. Accruals and refund adjustments are untouched -- those are delta-computed and cannot repeat. Changing the memo is the deliberate-repeat escape, and leaves the reason on the record.';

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

-- One run per program per Friday. The scheduled function is at-least-once (a
-- retried workflow re-invokes it), so the second call must not build a second
-- set of payouts; it collides here and stops.
create unique index if not exists affiliate_autopay_runs_once
  on public.affiliate_autopay_runs (program_id, ran_for_date);

alter table public.affiliate_autopay_runs enable row level security;

-- Readable by exactly the people who can already read a payout attempt
-- (affiliate_payout_sends_select, read live 2026-12-03). A run row names
-- amounts and counts money released without a person, so it is not for every
-- member of the workspace; it is for whoever is answerable for that money.
drop policy if exists affiliate_autopay_runs_select on public.affiliate_autopay_runs;
create policy affiliate_autopay_runs_select on public.affiliate_autopay_runs
  for select to authenticated
  using (
    company_entity_id = public.active_company_id()
    and (public.can_manage_affiliate_programs() or public.can_approve_affiliate_commissions())
  );

-- Supabase's default privileges grant every new public table to anon and
-- authenticated, so the write privileges have to be taken back by name, and
-- anon has no business reading this at all.
revoke all on public.affiliate_autopay_runs from anon;
revoke insert, update, delete on public.affiliate_autopay_runs from authenticated;
grant select on public.affiliate_autopay_runs to authenticated;
grant all on public.affiliate_autopay_runs to service_role;

comment on table public.affiliate_autopay_runs is
  'One row per program per Friday the auto-pay run executed, written whether or not anything was paid. UNIQUE on (program_id, ran_for_date) makes a retried workflow a no-op rather than a second set of payouts. Read by whoever may already read a payout attempt; written only by affiliate_autopay_run().';

-- ---------------------------------------------------------------------------
-- 4. An approval with no human approver has to be expressible
-- ---------------------------------------------------------------------------
-- affiliate_payouts_approval has always read
--   check ((approved_at is null) = (approved_by is null))
-- (confirmed live 2026-12-03), which says: a payout is approved by somebody,
-- at a time. That is correct for every approval that existed until now, and
-- it makes an UNATTENDED approval impossible -- the Friday run has no
-- auth.uid() to put in approved_by, so the insert would have been refused on
-- the first run, for every affiliate, with a constraint error.
--
-- Two changes, and no third:
--
--   * approved_automatically says WHO approved it in the only way that is
--     true: nobody did, the rule did. It is not inferred from a null
--     approved_by, because the scheduled sender filters on it and a marker
--     that means "approved by automation" only as long as nothing else ever
--     leaves approved_by null is a trap for whoever touches this next.
--
--   * the approval check keeps its real invariant -- an approver implies a
--     time -- and drops the half that forbids a time without an approver.
--     affiliate_payouts_states_in_order still requires approved_at for any
--     approved payout, so "approved with no timestamp" stays impossible.

alter table public.affiliate_payouts
  add column if not exists approved_automatically boolean not null default false;

alter table public.affiliate_payouts drop constraint if exists affiliate_payouts_approval;
alter table public.affiliate_payouts
  add constraint affiliate_payouts_approval
  check (approved_by is null or approved_at is not null);

-- An automatic approval is one with no approver. Belt and braces with the
-- function below, so a hand-written UPDATE cannot claim a person approved
-- something the Friday run did.
alter table public.affiliate_payouts drop constraint if exists affiliate_payouts_auto_has_no_approver;
alter table public.affiliate_payouts
  add constraint affiliate_payouts_auto_has_no_approver
  check (not approved_automatically or approved_by is null);

comment on column public.affiliate_payouts.approved_automatically is
  'True when the Friday auto-pay run approved this payout under the program rule, with no person pressing anything -- approved_by is then null because nobody approved it. The scheduled sender will send ONLY these: a payout a person approved is theirs to send (20261203080000).';

-- ---------------------------------------------------------------------------
-- 5. Build and approve, split into work and gate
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

  -- NOT 55000. PostgreSQL treats a SQLSTATE ending 000 as the whole CLASS:
  -- an exception handler written `when sqlstate '55000'` catches 55001 and
  -- 55P03 as well. The Friday run counts these two outcomes separately and
  -- must let a lock failure through as an error, so both get a specific code
  -- and the class code is used for neither. The database test proves the
  -- distinction; it is invisible in the code.
  if v_sum <= 0 then
    raise exception 'affiliate_build_payout: nothing payable (balance would be % minor units)', v_sum
      using errcode = '55002';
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
  'The payout-building arithmetic, with the company passed in instead of read from the session. Service role only. affiliate_build_payout() is the browser''s gated entry to it, and the Friday run is the other. Distinguishable failures: 55002 nothing payable, 55001 below the program minimum. Neither is 55000, which PostgreSQL reads as the whole of class 55.';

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
     set status = 'approved', approved_by = p_actor, approved_at = now(),
         -- No actor means no person: this is the rule approving, and that is
         -- what the record says.
         approved_automatically = (p_actor is null)
   where id = p_payout and status = 'draft';
  if not found then raise exception 'affiliate_approve_payout: payout is not a draft'; end if;
end;
$$;

revoke all on function public.affiliate_approve_payout_for(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.affiliate_approve_payout_for(uuid, uuid, uuid) to service_role;

comment on function public.affiliate_approve_payout_for(uuid, uuid, uuid) is
  'The approval checks, with the company and approver passed in instead of read from the session. Service role only. A null p_actor is an unattended approval: approved_by stays null and approved_automatically is set, rather than borrowing a person''s name for a payment they did not make.';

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
-- 6. The Friday run
-- ---------------------------------------------------------------------------

-- p_program is not a convenience. affiliate_lock_program_money() is a
-- pg_advisory_XACT_lock, so every lock this function takes is held until the
-- call commits: run across all tenants in one call and every auto_friday
-- program's money is locked for the duration, blocking the nightly commission
-- accrual and any person pressing Approve in any of those workspaces. One
-- program per call is one program's lock at a time, and it also bounds the
-- edge function's wall clock. The scheduled function pages by program id.
create or replace function public.affiliate_autopay_run(
  p_today date default null,
  p_program uuid default null
)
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
  v_friday   date;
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
       and (p_program is null or p.id = p_program)
     order by p.company_entity_id, p.id
  loop
    -- Each program's date is its OWN company's business day. A single UTC
    -- date would put a west-coast workspace on Thursday and an Australian one
    -- on Saturday, and the switch says Friday.
    v_today := coalesce(p_today,
      (now() at time zone public.silo_company_timezone(r_prog.company_entity_id))::date);

    -- WHICH Friday this call is for: the most recent one on or before the
    -- company's own today. Called ON a Friday that is today; called on any
    -- other day it is the Friday just gone, which is what makes a missed
    -- Friday catch itself up -- a workflow outage on Friday is settled by
    -- Saturday's call rather than skipping a week. A Friday already run is
    -- refused by the unique claim below, so a run every few hours costs
    -- nothing and the week is paid exactly once.
    --
    -- The entries it pays are the ones that Friday would have paid, not the
    -- ones standing today: a catch-up on Monday is the Friday payout, late.
    v_friday := v_today - ((extract(isodow from v_today)::int + 2) % 7);

    -- The catch-up reaches back three days and no further: Friday itself,
    -- then Saturday, Sunday and Monday. From Tuesday on, last Friday is
    -- water under the bridge and this week's is still coming.
    --
    -- That bound is what makes turning the switch ON safe. Without it, a
    -- workspace that enabled auto_friday on a Wednesday would have last
    -- Friday claimed and paid within hours of saving the setting, which is
    -- not what anybody choosing "pay on Fridays" is agreeing to.
    if v_today - v_friday > 3 then
      v_runs := v_runs || jsonb_build_object(
        'program_id', r_prog.id, 'ran_for_date', v_friday, 'skipped', 'not_due');
      continue;
    end if;

    v_considered := 0; v_built := 0; v_approved := 0;
    v_over := 0; v_nothing := 0; v_belowmin := 0; v_errored := 0;
    v_cents := 0; v_detail := '[]'::jsonb;

    -- Claim the day. A retried workflow collides here and skips the program
    -- rather than building a second set of payouts.
    begin
      insert into public.affiliate_autopay_runs
        (company_entity_id, program_id, ran_for_date, currency)
      values (r_prog.company_entity_id, r_prog.id, v_friday, r_prog.currency)
      returning id into v_run;
    exception when unique_violation then
      v_runs := v_runs || jsonb_build_object(
        'program_id', r_prog.id, 'ran_for_date', v_friday, 'skipped', 'already_ran');
      continue;
    end;

    for r_aff in
      select a.id, a.display_name
        from public.affiliates a
       where a.company_entity_id = r_prog.company_entity_id
         and a.program_id = r_prog.id
         -- Paused is included on purpose. Pausing an affiliate switches
         -- their discount codes off; it does not cancel what they already
         -- earned, and leaving those balances out means a paused rep's money
         -- waits for somebody to notice. Terminated is NOT included: a final
         -- payment to someone who has been let go is a person's decision.
         and a.status in ('active', 'paused')
       order by a.id
    loop
      v_considered := v_considered + 1;
      begin
        v_payout := public.affiliate_build_payout_for(
          r_aff.id, r_prog.company_entity_id, v_friday, null);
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
        -- Two outcomes that are not failures: nobody was owed anything past
        -- the refund hold, and somebody was owed less than the program's
        -- minimum. Both specific codes (see affiliate_build_payout_for):
        -- 55000 would also swallow a lock failure and report it as a quiet
        -- week.
        when sqlstate '55002' then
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
      'ran_for_date', v_friday, 'considered', v_considered,
      'built', v_built, 'approved', v_approved, 'over_ceiling', v_over,
      'nothing_payable', v_nothing, 'below_minimum', v_belowmin,
      'errored', v_errored, 'approved_cents', v_cents,
      'currency', r_prog.currency);
  end loop;

  return jsonb_build_object('ran_at', now(), 'programs', v_runs);
end;
$$;

revoke all on function public.affiliate_autopay_run(date, uuid) from public, anon, authenticated;
grant execute on function public.affiliate_autopay_run(date, uuid) to service_role;

comment on function public.affiliate_autopay_run(date, uuid) is
  'Builds and approves payouts for every program whose payout_mode is auto_friday, for the most recent Friday on or before that company''s own business date, and only while that Friday is at most three days old -- so a Friday the workflow missed is settled over the weekend rather than skipped for a week, while switching the mode on mid-week does not immediately pay last Friday, and a Friday already paid is refused by the unique claim on (program_id, ran_for_date). Includes active and paused affiliates (pausing stops earning, it does not cancel what was earned); terminated stays manual. At or under the program ceiling it approves; above it the draft is left for a person. Writes one affiliate_autopay_runs row per program per Friday whether or not anything was paid. Moves no money: the scheduled function sends approved payouts through the existing claim path. p_program runs ONE program, which is how the scheduled run keeps the program money lock -- an advisory XACT lock -- down to one workspace at a time instead of every tenant at once. Service role only.';

select public.attach_stamp_company_entity_id_triggers();
select public.refresh_chat_schema_catalog();
