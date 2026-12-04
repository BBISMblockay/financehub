-- 20261204090000 -- Affiliate money: the gaps the 2026-12-04 audit found.
--
-- Five database fixes, each small, each additive:
--
--   1. An automatic payout can be recorded as paid. The Friday run approves
--      with no person (approved_automatically), and the paid-evidence check
--      demanded a named person, so the record of a payment PayPal had already
--      CONFIRMED was refused and the payout sat "approved" with the money
--      gone. The evidence rule stays; "who" may now be "the automatic run".
--
--   2. Turning auto-pay on, and its ceiling, are money decisions in the
--      DATABASE, not only in the page. The table policy lets any program
--      manager write the row, so a manager could switch a program to
--      auto_friday or raise the ceiling through the API. A trigger now holds
--      those two columns (and SHORTENING the refund hold while auto-pay is
--      on) to can_approve_affiliate_commissions().
--
--   3. A rate change no longer re-prices orders already credited. Accrual
--      computed "owed now" at today's rate for every order in its 45-day
--      window, so editing a rate quietly paid, or took back, the difference
--      on a month of old orders. An order that has an accrual keeps the rate
--      on that accrual, as affiliate_refresh_credited_orders() already does.
--
--   4. Orders placed while a rep was paused or terminated stay unpaid after
--      they are resumed. Accrual only looked at the rep's status TODAY, so
--      the first run after a resume credited every order from the pause. The
--      rep row now carries when they were not earning, kept by a trigger
--      nobody can write around, and accrual skips orders placed inside it.
--
--   5. A refund is taken from the rep who was credited. When an order's
--      attribution moved to another rep (a code re-issued, an import), the
--      reduction was written against the NEW rep, who never earned on it.
--      The rep holding the order's accrual owns every later change to it.
--
-- Nothing here creates credit, moves money, or touches a ledger row that
-- exists. No own BEGIN/COMMIT: the applier's request is one transaction.

-- ---------------------------------------------------------------------------
-- 1. Paid evidence: a person, or the automatic run
-- ---------------------------------------------------------------------------

alter table public.affiliate_payouts
  drop constraint if exists affiliate_payouts_paid_has_evidence;
alter table public.affiliate_payouts
  add constraint affiliate_payouts_paid_has_evidence check (
    status <> 'marked_paid'
    or ((marked_paid_by is not null or approved_automatically)
        and marked_paid_at is not null
        and btrim(coalesce(external_reference,'')) <> ''
        and btrim(coalesce(paid_evidence,'')) <> '')
  );

comment on constraint affiliate_payouts_paid_has_evidence on public.affiliate_payouts is
  'A paid payout names who recorded it, an external reference and written evidence. "Who" is a person, or -- for a payout the Friday run approved (approved_automatically) -- nobody, because nobody did: the provider''s confirmation is the evidence (20261204090000).';

-- The nightly "you were paid" sweep takes fifty payouts a run. This is its
-- place in line: the ones never tried, then the ones tried longest ago, so
-- fifty emails that keep failing cannot stand in front of the fifty-first
-- until it is too old to announce.
alter table public.affiliate_payouts
  add column if not exists paid_notice_tried_at timestamptz;
comment on column public.affiliate_payouts.paid_notice_tried_at is
  'When the nightly paid-email sweep last looked at this payout (affiliate-invite, deliverPaidNotices). Ordering only: it decides nothing about whether the email is owed -- paid_notice_done_at and paid_notice_claimed_at do.';

-- ---------------------------------------------------------------------------
-- 2. Auto-pay settings are held to the money gate
-- ---------------------------------------------------------------------------

create or replace function public.affiliate_programs_autopay_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_changed boolean;
begin
  if tg_op = 'INSERT' then
    v_changed := new.payout_mode <> 'approve_each';
  else
    v_changed := new.payout_mode is distinct from old.payout_mode
              or new.auto_pay_ceiling_cents is distinct from old.auto_pay_ceiling_cents
              -- A shorter hold pays sooner with nobody approving it. A longer
              -- one is only more careful, and stays the manager's to set.
              or (new.payout_mode = 'auto_friday'
                  and new.refund_hold_days < old.refund_hold_days);
  end if;
  -- auth.uid() is null for the service role and for a migration: neither is
  -- a browser, and the Friday run never writes these columns.
  if v_changed and auth.uid() is not null
     and not public.can_approve_affiliate_commissions() then
    raise exception 'Only someone who can approve payouts can change automatic payouts, their ceiling, or shorten the refund hold while they are on.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke execute on function public.affiliate_programs_autopay_guard() from public, anon, authenticated;

drop trigger if exists affiliate_programs_autopay_guard_trg on public.affiliate_programs;
create trigger affiliate_programs_autopay_guard_trg
  before insert or update on public.affiliate_programs
  for each row execute function public.affiliate_programs_autopay_guard();

-- ---------------------------------------------------------------------------
-- 4a. When a rep was not earning
-- ---------------------------------------------------------------------------
--
-- Two columns on the rep, not a table: there is nothing to list, only a
-- question accrual asks of one order ("was this placed while they were
-- paused?"). not_earning_since is the open stretch; not_earning_ranges is
-- every closed one.

alter table public.affiliates
  add column if not exists not_earning_since timestamptz,
  add column if not exists not_earning_ranges tstzmultirange not null default '{}'::tstzmultirange;

comment on column public.affiliates.not_earning_since is
  'When this rep was last paused or terminated, while they still are. Kept by affiliates_not_earning_trg; a write to it is ignored. Accrual credits nothing new for an order placed at or after it (20261204090000).';
comment on column public.affiliates.not_earning_ranges is
  'Every finished stretch this rep spent paused or terminated. Kept by affiliates_not_earning_trg; a write to it is ignored. An order placed inside one is never credited, including after the rep is resumed (20261204090000).';

-- Reps already paused or terminated: the exact moment was never stored. The
-- row's last change is the latest it can have been, so it is the choice that
-- can only under-withhold -- an order between the real pause and that change
-- is treated as it is today, and nothing a rep earned before pausing is lost.
-- Before the trigger exists, because the trigger ignores writes to these.
update public.affiliates
   set not_earning_since = coalesce(updated_at, now())
 where status in ('paused', 'terminated')
   and not_earning_since is null
   and not exists (select 1 from pg_trigger
                    where tgname = 'affiliates_not_earning_trg'
                      and tgrelid = 'public.affiliates'::regclass);

create or replace function public.affiliates_not_earning_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_now timestamptz := clock_timestamp();
begin
  if tg_op = 'INSERT' then
    new.not_earning_ranges := '{}'::tstzmultirange;
    new.not_earning_since := case when new.status in ('paused', 'terminated') then v_now end;
    return new;
  end if;
  -- Derived from the status change alone; whatever the writer sent is dropped.
  new.not_earning_ranges := old.not_earning_ranges;
  new.not_earning_since := old.not_earning_since;
  if new.status in ('paused', 'terminated') then
    if old.status not in ('paused', 'terminated') or old.not_earning_since is null then
      new.not_earning_since := v_now;
    end if;
  elsif old.not_earning_since is not null then
    new.not_earning_ranges := old.not_earning_ranges
      + tstzmultirange(tstzrange(old.not_earning_since, greatest(v_now, old.not_earning_since), '[)'));
    new.not_earning_since := null;
  end if;
  return new;
end;
$$;

revoke execute on function public.affiliates_not_earning_guard() from public, anon, authenticated;

drop trigger if exists affiliates_not_earning_trg on public.affiliates;
create trigger affiliates_not_earning_trg
  before insert or update on public.affiliates
  for each row execute function public.affiliates_not_earning_guard();

-- ---------------------------------------------------------------------------
-- 3, 4b, 5. Accrual: the rate an order was credited at, the pause window,
--           and the rep who holds the credit
-- ---------------------------------------------------------------------------
--
-- The body is 20261110180000s, with three changes inside the loop, each
-- marked (20261204090000). Same signature, so the grants are kept.

create or replace function public.affiliate_accrue_commissions(
  p_program uuid,
  p_from date,
  p_to date,
  p_period uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prog     public.affiliate_programs;
  v_company  uuid;
  v_run      uuid := gen_random_uuid();
  v_actor    uuid := auth.uid();
  v_accrued  integer := 0;
  v_reduced  integer := 0;
  v_unchanged integer := 0;
  v_skipped_inactive integer := 0;
  v_skipped_unknown  integer := 0;
  v_skipped_paused   integer := 0;
  v_total    bigint := 0;
  r          record;
  v_first    record;
  v_owner    record;
  v_aff      uuid;
  v_kind     text;
  v_rate     numeric;
  v_placed   timestamptz;
  v_entitled bigint;
  v_existing bigint;
  v_delta    bigint;
  v_period   uuid;
begin
  if p_program is null or p_from is null or p_to is null then
    raise exception 'affiliate_accrue_commissions: program and date range are required';
  end if;
  if p_to < p_from then
    raise exception 'affiliate_accrue_commissions: p_to is before p_from';
  end if;

  select * into v_prog from public.affiliate_programs where id = p_program;
  if not found then
    raise exception 'affiliate_accrue_commissions: no such program';
  end if;
  v_company := v_prog.company_entity_id;

  -- The nightly commissions run (scripts/affiliate-commissions.mjs) calls
  -- this with the service role, which has no person and no active company;
  -- everyone else is held to the caller's own company and manager gate
  -- (20261110180000).
  if coalesce(auth.role()::text, '') <> 'service_role'
     and (v_company is distinct from public.active_company_id()
          or not public.can_manage_affiliate_programs()) then
    raise exception 'affiliate_accrue_commissions: not permitted for this company'
      using errcode = '42501';
  end if;

  -- One accrual per program at a time. Each attribution's delta is "what is
  -- owed now minus what the ledger holds", so two overlapping runs could both
  -- read $0 held and both append the full $10 (review cycle 1, P1). The same
  -- program lock is taken by building and approving a payout, so a payout is
  -- never assembled from a ledger an accrual is half-way through.
  perform public.affiliate_lock_program_money(p_program);

  if p_period is not null then
    perform 1 from public.affiliate_commission_periods
      where id = p_period and company_entity_id = v_company and program_id = p_program;
    if not found then
      raise exception 'affiliate_accrue_commissions: period does not belong to this program';
    end if;
    -- An approved or paid period is closed. Appending to it after the money
    -- was released would change a number somebody signed off; the entry
    -- belongs to whichever period now contains its order day, or to none.
    perform 1 from public.affiliate_commission_periods
      where id = p_period and status in ('approved','paid');
    if found then
      raise exception 'affiliate_accrue_commissions: period % is already %, so it cannot take new entries',
        p_period, (select status from public.affiliate_commission_periods where id = p_period);
    end if;
  end if;

  for r in
    select
      a.id as attribution_id, a.affiliate_id, a.shop_domain, a.order_id, a.order_day,
      a.commissionable_cents, a.order_currency,
      af.status as affiliate_status,
      coalesce(af.commission_kind, v_prog.commission_kind) as kind,
      case when af.commission_kind is null then v_prog.commission_percent
           else af.commission_percent end as pct,
      case when af.commission_kind is null then v_prog.commission_fixed_cents
           else af.commission_fixed_cents end as fixed
    from public.affiliate_attributions a
    join public.affiliates af
      on af.id = a.affiliate_id and af.company_entity_id = v_company
    where a.company_entity_id = v_company
      and a.program_id = p_program
      and a.order_day between p_from and p_to
      and a.affiliate_id is not null
    order by a.order_day, a.order_id
  loop
    if r.commissionable_cents is null then
      -- currency_mismatch or refunds_not_measured: the base is UNKNOWN, and
      -- an unknown base accrues nothing. Counted, never guessed.
      v_skipped_unknown := v_skipped_unknown + 1;
      continue;
    end if;

    -- (20261204090000) An order that has been credited keeps what its
    -- credit says: the RATE it was accrued at, and the REP it was accrued
    -- to. Without the first, editing a rate re-priced every order in the
    -- window; without the second, a refund on an order whose attribution
    -- had since moved was charged to a rep who never earned on it.
    v_aff  := r.affiliate_id;
    v_kind := r.kind;
    v_rate := case when r.kind = 'percent_of_net' then r.pct else r.fixed end;
    v_first := null;
    select l.affiliate_id, l.rate_kind, l.rate_value into v_first
      from public.affiliate_commission_ledger l
     where l.company_entity_id = v_company
       and l.attribution_id = r.attribution_id
       and l.kind = 'accrual'
     order by l.created_at desc, l.id desc
     limit 1;
    if found then
      v_aff := v_first.affiliate_id;
      if v_first.rate_kind is not null then
        v_kind := v_first.rate_kind;
        v_rate := v_first.rate_value;
      end if;
    end if;

    v_entitled := case v_kind
      when 'percent_of_net' then round(r.commissionable_cents * coalesce(v_rate, 0) / 100.0)::bigint
      -- A fully refunded order earns no flat fee either: the fee is per
      -- SALE, and a sale that came back is not one.
      when 'fixed_per_order' then case when r.commissionable_cents > 0
                                       then coalesce(v_rate, 0)::bigint else 0::bigint end
      else 0::bigint
    end;

    select coalesce(sum(l.amount_cents), 0) into v_existing
      from public.affiliate_commission_ledger l
     where l.company_entity_id = v_company
       and l.attribution_id = r.attribution_id
       and l.kind in ('accrual','refund_adjustment');

    v_delta := v_entitled - v_existing;

    -- A paused or terminated affiliate earns nothing NEW, but a refund or
    -- cancellation on what they already earned is still taken back:
    -- skipping them entirely left the old commission payable (review cycle 1).
    select af.status, af.not_earning_since, af.not_earning_ranges into v_owner
      from public.affiliates af
     where af.id = v_aff and af.company_entity_id = v_company;
    if coalesce(v_owner.status, 'terminated') <> 'active' and v_delta > 0 then
      v_skipped_inactive := v_skipped_inactive + 1;
      continue;
    end if;

    -- (20261204090000) Nor does an order placed WHILE they were paused
    -- become payable once they are resumed. Judged on the moment the order
    -- was placed; an order whose time is not known is not guessed at.
    if v_delta > 0 and v_owner.not_earning_ranges <> '{}'::tstzmultirange then
      select o.shopify_created_at into v_placed
        from public.shopify_orders o
       where o.company_entity_id = v_company
         and o.shop_domain = r.shop_domain
         and o.order_id = r.order_id
       limit 1;
      if v_placed is not null and v_owner.not_earning_ranges @> v_placed then
        v_skipped_paused := v_skipped_paused + 1;
        continue;
      end if;
    end if;

    if v_delta = 0 then
      v_unchanged := v_unchanged + 1;
      continue;
    end if;

    v_period := p_period;
    if v_period is null then
      select pr.id into v_period
        from public.affiliate_commission_periods pr
       where pr.company_entity_id = v_company
         and pr.program_id = p_program
         and pr.status in ('open','under_review')
         and r.order_day between pr.period_start and pr.period_end
       order by pr.period_start desc
       limit 1;
    end if;

    insert into public.affiliate_commission_ledger (
      company_entity_id, program_id, affiliate_id, period_id, attribution_id,
      kind, amount_cents, currency, rate_kind, rate_value, basis_cents,
      order_id, order_day, source, memo, run_id, created_by
    ) values (
      v_company, p_program, v_aff, v_period, r.attribution_id,
      case when v_delta < 0 then 'refund_adjustment' else 'accrual' end,
      v_delta, v_prog.currency, v_kind, v_rate,
      r.commissionable_cents,
      r.order_id, r.order_day, 'resolver',
      case when v_delta < 0
           then 'commissionable base fell to ' || r.commissionable_cents || ' minor units'
           else null end,
      v_run, v_actor
    );

    v_total := v_total + v_delta;
    if v_delta < 0 then v_reduced := v_reduced + 1; else v_accrued := v_accrued + 1; end if;
  end loop;

  return jsonb_build_object(
    'run_id', v_run,
    'program_id', p_program,
    'from', p_from, 'to', p_to,
    'currency', v_prog.currency,
    'entries_accrued', v_accrued,
    'entries_reduced', v_reduced,
    'unchanged', v_unchanged,
    'skipped_inactive_affiliate', v_skipped_inactive,
    'skipped_unknown_base', v_skipped_unknown,
    'skipped_paused_window', v_skipped_paused,
    'net_amount_cents', v_total
  );
end;
$$;

-- The nightly re-read of older credited orders, with the same owner rule.
--
-- PATCHED from the live definition, not restated: another open change
-- (20261204040000, link credit) patches this same function the same way, and
-- a restatement here would silently undo it if that one applied first -- a
-- link-credited order's refund would then never be taken back. The two
-- patches touch different lines, so either order gives the same body. Each
-- pattern is one line, because the live body has CRLF line endings. It does
-- nothing once applied, and RAISES if a line it expects is not there, so a
-- drifted body fails the apply rather than leaving the wrong rep charged.
do $$
declare
  d text;
begin
  d := pg_get_functiondef('public.affiliate_refresh_credited_orders(uuid)'::regprocedure);
  if position('v_rate.affiliate_id' in d) = 0 then
    -- The rate this order was accrued at already comes from its own accrual;
    -- the rep it was accrued TO comes with it.
    d := replace(d,
      'select l.rate_kind, l.rate_value into v_rate',
      'select l.rate_kind, l.rate_value, l.affiliate_id into v_rate');
    d := replace(d,
      'v_prog.company_entity_id, p_program, r.affiliate_id, v_period, r.id,',
      'v_prog.company_entity_id, p_program, coalesce(v_rate.affiliate_id, r.affiliate_id), v_period, r.id,');
    if position('l.rate_value, l.affiliate_id into v_rate' in d) = 0
       or position('coalesce(v_rate.affiliate_id, r.affiliate_id), v_period, r.id,' in d) = 0 then
      raise exception 'affiliate_refresh_credited_orders: the lines that name the credited rep have changed; patch it by hand';
    end if;
    execute d;
  end if;
end $$;

comment on function public.affiliate_accrue_commissions(uuid, date, date, uuid) is
  'Appends to the commission ledger what each attributed order is owed minus what the ledger already holds. An order that has an accrual keeps that accrual''s rate and rep; a paused or terminated rep earns nothing new, and an order placed while they were paused stays unpaid after a resume (skipped_paused_window). Manager gate, or the service role nightly (20261204090000).';

-- A `create or replace` keeps grants; these are stated so a fresh database
-- and production agree.
revoke execute on function public.affiliate_accrue_commissions(uuid, date, date, uuid) from public, anon;
grant execute on function public.affiliate_accrue_commissions(uuid, date, date, uuid) to authenticated, service_role;
revoke all on function public.affiliate_refresh_credited_orders(uuid) from public, anon, authenticated;
grant execute on function public.affiliate_refresh_credited_orders(uuid) to service_role;

select public.refresh_chat_schema_catalog();
