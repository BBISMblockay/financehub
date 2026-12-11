-- 20261210190000 -- A program that is not active reverses, and never accrues.
--
-- The nightly Affiliate Studio run used to visit programs with
-- status = 'active' only, so the day a program closed SILO stopped matching
-- orders to its codes and links -- and closing a program switches nothing off
-- in the store, so a code that leaked after its program closed showed no uses
-- anywhere. The run now records every non-draft program
-- (SWEPT_PROGRAM_STATUSES in scripts/lib/affiliate-commissions-core.mjs).
--
-- Recording must not become paying, and the caller is the wrong place to
-- enforce that: not calling accrual for a closed program would leave an
-- in-window refund permanently payable, because the resolver runs first and
-- writes the reduced base onto the attribution, so
-- affiliate_refresh_credited_orders then sees no disagreement and never
-- reverses the ledger. So accrual is called for every program the run
-- records, and refuses a POSITIVE delta unless the program is active --
-- the rule 20261204090000 gave a paused or terminated affiliate. (Only that
-- rule's first half: a program has no not_earning_ranges, so an order placed
-- while a program was paused does become payable if the program is resumed
-- inside the lookback -- which it would have anyway, since resuming brings
-- the program back into a 45-day sweep.)
--
-- This RE-STATES affiliate_accrue_commissions (last definition wins), copied
-- from 20261204090000 with the one guard and its counter added. Idempotent.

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
  v_skipped_program  integer := 0;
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

    -- The same rule for the PROGRAM as for the rep below: a program that is
    -- not active earns nothing NEW, and a refund or cancellation on what it
    -- accrued while it was active is still taken back. The nightly run used
    -- to visit active programs only, so a closed program's orders were not
    -- recorded at all; now that they are, the run calls this function for
    -- every non-draft program, and this guard -- not the caller -- is what
    -- keeps a closed or paused program from paying. Skipping the call
    -- instead would have left an in-window refund permanently payable: the
    -- resolver writes the reduced base onto the attribution, so the
    -- any-age re-read that follows sees no disagreement and never reverses
    -- it (review cycle 1).
    if coalesce(v_prog.status, 'closed') <> 'active' and v_delta > 0 then
      v_skipped_program := v_skipped_program + 1;
      continue;
    end if;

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
    'skipped_inactive_program', v_skipped_program,
    'skipped_unknown_base', v_skipped_unknown,
    'skipped_paused_window', v_skipped_paused,
    'net_amount_cents', v_total
  );
end;
$$;

-- ──────────────────────────────────────────────────────────────────────────
-- A program that cannot pay does not keep an order from one that can.
--
-- The resolver's upsert is keyed on the ORDER, and it deliberately refuses to
-- take over a row another program owns -- otherwise a second program's run
-- would move an attributed order, and its money, from one rep to another.
-- Until now only active programs ever resolved, so the owner was always a
-- program that pays. Now that a closed or paused program records too, it can
-- get there first: a brand that reuses a code's text on a new program (the
-- old code out of window, which is a refused `code_outside_window` row with
-- no money on it) would find the live rep could never be credited, and
-- attributions are not client-writable, so there would be no way back.
--
-- So the guard gains one exception, in both passes: an ACTIVE program may
-- take over a row owned by a program that is not active, and only while that
-- row has no ledger entry of its own -- money already accrued must never
-- change program, because accrual reads the ledger by attribution.
--
-- PATCHED from the live definition, not restated: the resolver is 400 lines
-- of money logic with five earlier definitions, and a restatement here would
-- undo any later patch of it. The pattern is ONE line and appears in both
-- passes, which is where it is wanted. It does nothing once applied and
-- RAISES if the line it expects is gone, so a drifted body fails the apply.
do $$
declare
  d text;
  v_old text := 'where affiliate_attributions.program_id = excluded.program_id';
  v_new text := 'where (affiliate_attributions.program_id = excluded.program_id'
    || ' or (v_prog.status = ''active'''
    || ' and not exists (select 1 from public.affiliate_programs pr'
    || ' where pr.id = affiliate_attributions.program_id and pr.status = ''active'')'
    || ' and not exists (select 1 from public.affiliate_commission_ledger l'
    || ' where l.company_entity_id = affiliate_attributions.company_entity_id'
    || ' and l.attribution_id = affiliate_attributions.id)))';
begin
  d := pg_get_functiondef('public.affiliate_resolve_attributions(uuid,date,date)'::regprocedure);
  if position('pr.status = ''active''' in d) = 0 then
    if position(v_old in d) = 0 then
      raise exception 'affiliate_resolve_attributions: the cross-program guard has changed; patch it by hand';
    end if;
    d := replace(d, v_old, v_new);
    execute d;
  end if;
end $$;
