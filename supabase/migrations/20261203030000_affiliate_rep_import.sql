-- Importing reps a brand already runs, with the discount codes those reps are
-- already using (Blake 2026-12-02: "we should have easy migration to onboard
-- list of current reps (not yet in silo) with their codes that may already be
-- working").
--
-- The whole risk of this feature is a code that is EARNING MONEY in the
-- brand's store today. SILO must take it over for attribution, pausing,
-- scheduling and ending WITHOUT recreating, renaming, re-dating or re-rating
-- it. Two facts make that possible and are what this migration records:
--
--   1. `affiliate_codes.adopted_at` -- this code existed in Shopify before
--      SILO knew about it, and SILO did not create it. Every Shopify write
--      SILO performs on a code goes through `shopify_discount_id` (see
--      shopify-codes.mjs `discountId()`, which refuses anything else), so an
--      adopted code is driven by that stored id and never by its text or by
--      the "Affiliate: " title SILO puts on codes it makes itself. The title
--      prefix is only how SILO's own CREATE path recognises its own work; an
--      adopted code keeps whatever the brand called it.
--
--   2. `affiliates.imported_at` -- this rep came in on a list, not from an
--      application or a search. It is how "imported, invite not sent yet" is
--      told apart from a prospect who applied, and it is the provenance a
--      brand needs when a rep asks why they are in SILO at all.
--
-- Commission starts at the import day. That is not a default this migration
-- can enforce -- `starts_on` is given per code by the importer -- but it is
-- why `starts_on` was NOT NULL from the beginning (20261110084000): an
-- open-ended start would hand a rep every historical order that ever used a
-- code the brand had been running for years. Blake 2026-12-02: "all prior
-- commissions to be paid out prior to migration, then payments can calculate
-- going forward. past history or orders is fine to show."
--
-- Showing that history is the third piece: `affiliate_code_order_history()`
-- counts the orders a code has already taken, so a brand can see what a code
-- did before SILO and still not pay commission on any of it.
--
-- Additive: two nullable columns and one new read-only function. Nothing
-- changes behaviour until the import UI is used.

-- ── 1. A code SILO adopted rather than created ────────────────────────────
alter table public.affiliate_codes add column if not exists adopted_at timestamptz;

comment on column public.affiliate_codes.adopted_at is
  'When SILO took over a discount that ALREADY EXISTED in the brand''s Shopify store (rep import), rather than creating it. SILO never recreates, renames, re-dates or re-rates an adopted code: it drives it only by shopify_discount_id, so the brand''s own title and settings stand. Null = not adopted (SILO made it, or it is tracked by text alone). 20261203030000.';

-- ── 2. A rep who came in on a list ────────────────────────────────────────
alter table public.affiliates add column if not exists imported_at timestamptz;

comment on column public.affiliates.imported_at is
  'When this affiliate was created by a rep import (a pasted or uploaded list, or a match against the store''s existing discount codes), rather than by applying or being invited one at a time. Provenance only: it changes no gate. 20261203030000.';

-- ── 1b. The discount's OWN window, so a pause never rewrites it ───────────
-- `starts_on` on an adopted code is the IMPORT day, because that is when
-- commission starts (Blake 2026-12-02). It is NOT the day the brand's
-- discount began, and `ends_on` is null because SILO adds no end of its own.
-- Those two facts are correct for commission and WRONG for Shopify: resuming
-- a paused code writes the window back (`resumeCode` in shopify-codes.mjs,
-- because activating a deactivated discount clears its end date), so with
-- only SILO's dates a pause and resume would move the brand's start to the
-- import day and erase an expiry it had on purpose -- a discount that was to
-- stop on Friday would run for ever. These two columns hold the instants
-- Shopify reported at adoption, and they are what a resume restores.
alter table public.affiliate_codes add column if not exists adopted_starts_at timestamptz;
alter table public.affiliate_codes add column if not exists adopted_ends_at timestamptz;

comment on column public.affiliate_codes.adopted_starts_at is
  'The startsAt Shopify reported for an adopted discount, at adoption. Restored verbatim when SILO resumes the code, so a pause never re-dates the brand''s own discount. Null unless adopted_at is set. 20261203030000.';
comment on column public.affiliate_codes.adopted_ends_at is
  'The endsAt Shopify reported for an adopted discount, at adoption (null = the brand set no end). Restored when SILO resumes the code, unless SILO has since been given an ends_on of its own, which then wins. 20261203030000.';

-- ── 1c. The instant an IMPORTED code starts earning ──────────────────────
-- `starts_on` is a DAY, and that is not fine enough for an import: a brand
-- that settles a rep by hand at noon and imports them at 3pm would otherwise
-- have that morning's orders attributed and paid a second time. This column
-- is the exact instant from which a code may earn, and the import sets it on
-- EVERY code it writes -- a code SILO adopts and drives by id, a code it can
-- only track by text (a free-shipping or batch discount), and a code the
-- store does not hold yet, because orders can carry a code text whose
-- discount was deleted. `adopted_at` says SILO took a discount over, which
-- is a different fact and is not every imported code (review cycle 2, P1).
--
-- Null for every code SILO created itself, which is all of them until this
-- migration: those keep the day rule exactly as it was.
alter table public.affiliate_codes add column if not exists earns_from timestamptz;

comment on column public.affiliate_codes.earns_from is
  'The exact instant from which this code may earn commission. Set on every code a rep import writes, because starts_on is only a day and a brand settles prior commissions by hand before migrating (Blake 2026-12-02). Null = no instant bound, so affiliate_resolve_attributions() uses starts_on alone, which is every code SILO created itself. 20261203030000.';

-- ── 3. What a code did before SILO ────────────────────────────────────────
-- Read-only history for the import preview and the codes table: how many
-- orders have already used each code, over what period, and for how much.
--
-- SECURITY INVOKER: `shopify_orders` RLS is what scopes this to the caller's
-- active company, exactly as `shopify_order_discount_codes_v` relies on.
--
-- The `discount_codes @> ...` containment is what the partial GIN index
-- `shopify_orders_discount_codes_idx` serves (20261110083000), and the
-- predicate below repeats that index's `discount_codes is not null` so the
-- planner can use it -- the same trap that made the attribution resolver time
-- out before #1258. One statement for every code asked about, because 200
-- codes as 200 statements cannot finish inside the 8s `authenticated` allows.
--
-- The stored array is folded to upper case by the sync, which is the column's
-- documented invariant, and the all-lower-case form is matched as well
-- because that is what a person types and what an older or hand-written row
-- can hold. Both are containment tests, so both still use that index --
-- `upper(code.value)` through shopify_order_discount_codes_v would be correct
-- for any mixture and could not use it, which on a store with a hundred
-- thousand coded orders is the 8s timeout again.
--
-- NULL means not measured, as everywhere: an order synced before
-- 20261110083000 has NULL `discount_codes` and is not counted, which is
-- "unknown", not "no code". `net_subtotal_sum` ignores orders whose refunds
-- were never measured for the same reason, and `orders` counts them.
create or replace function public.affiliate_code_order_history(p_codes text[])
returns table (
  code text,
  orders bigint,
  first_order_at timestamptz,
  last_order_at timestamptz,
  net_subtotal_sum numeric,
  net_subtotal_measured bigint
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  with want as (
    select distinct upper(btrim(c)) as code
    from unnest(coalesce(p_codes, array[]::text[])) as c
    where btrim(coalesce(c, '')) <> ''
  )
  select
    w.code,
    count(o.order_id) as orders,
    min(coalesce(o.shopify_processed_at, o.shopify_created_at)) as first_order_at,
    max(coalesce(o.shopify_processed_at, o.shopify_created_at)) as last_order_at,
    sum(o.subtotal_price - o.refunded_subtotal) as net_subtotal_sum,
    count(o.subtotal_price - o.refunded_subtotal) as net_subtotal_measured
  from want w
  left join public.shopify_orders o
    on o.discount_codes is not null
   and (o.discount_codes @> jsonb_build_array(w.code)
        or o.discount_codes @> jsonb_build_array(lower(w.code)))
   and o.cancelled_at is null
  group by w.code;
$$;

comment on function public.affiliate_code_order_history(text[]) is
  'For each code given (folded to upper case, as Shopify matches), how many of the active company''s Shopify orders have already used it, when the first and last were, and their net subtotal. Read-only history for the rep import preview and the codes table: it says what a code did BEFORE SILO adopted it and never creates an entitlement -- commission is decided by affiliate_codes.starts_on. Orders whose refunds were never measured are counted in `orders` but left out of `net_subtotal_sum`; net_subtotal_measured says how many went in. Cancelled orders are excluded. Matches the stored code folded (the sync''s invariant) and all-lower-case, both by containment so the partial GIN index serves them. 20261203030000.';

revoke all on function public.affiliate_code_order_history(text[]) from public, anon;
grant execute on function public.affiliate_code_order_history(text[]) to authenticated, service_role;

-- ── 4. A rep who arrived on the brand's own list is a recognised source ───
-- Imported reps take the SAME path every other person takes: a prospect row,
-- an affiliate row pointing at it, then the existing invite, suppression,
-- status-line and resend behaviour, untouched. Nothing about the import has
-- its own pipeline -- that is the lesson of the customer source
-- (20261124030000), which made room the same way.
--
-- `imported` rather than `csv_import`: those are two different facts. A
-- `csv_import` row is a list of creators a brand WANTS to reach, and SILO
-- must never email one (INVITE_SOURCES in affiliate-invite). An `imported`
-- row is a rep the brand ALREADY works with, usually with a live code in the
-- store, and the onboarding invite is exactly what they are owed.
-- An imported rep is identified by their EMAIL. The constraint already
-- accepts that (20261124030000, for customers, who have no channel either),
-- and it is re-stated here verbatim because this is the migration that makes
-- email-only rows the normal case: applying this file alone must be enough
-- for an import to work, rather than depending on an earlier file having
-- landed. Identical to the live definition, so re-running it changes nothing.
alter table public.affiliate_prospects drop constraint if exists affiliate_prospects_identifiable;
alter table public.affiliate_prospects add constraint affiliate_prospects_identifiable
  check (btrim(coalesce(profile_url, '')) <> ''
      or btrim(coalesce(handle, '')) <> ''
      or btrim(coalesce(contact_email, '')) <> '');

alter table public.affiliate_prospects drop constraint if exists affiliate_prospects_source_check;
alter table public.affiliate_prospects add constraint affiliate_prospects_source_check
  check (source in ('serp', 'manual', 'csv_import', 'applied', 'ai_research', 'customer', 'imported'));

-- One imported rep per email per program, enforced by the DATABASE, for the
-- same reason the customer index exists: `affiliate_prospects_identity` keys
-- on the profile URL or handle, and an imported rep usually has neither, so
-- that expression is NULL and a unique index permits NULLs without limit.
-- Two imports of the same list would otherwise be two prospects, two
-- affiliates and two signup links to one person. The importer's own
-- duplicate check spares the round trip; this is the guard.
--
-- Partial on `source = 'imported'`, which no existing row can carry, so
-- nothing already stored can collide with it.
create unique index if not exists affiliate_prospects_imported_identity
  on public.affiliate_prospects (company_entity_id, program_id, lower(btrim(contact_email)))
  where source = 'imported' and btrim(coalesce(contact_email, '')) <> '';

comment on index public.affiliate_prospects_imported_identity is
  'One imported rep per email per program (20261203030000). An imported rep has no handle or profile URL, so affiliate_prospects_identity keys them all as NULL and cannot deduplicate them.';

-- ── 5. Commission starts at the INSTANT of adoption, not that morning ─────
-- `affiliate_resolve_attributions` compared `order_day >= starts_on` only, a
-- DAY. A brand that settles a rep's commission by hand and then imports them
-- at 3pm would have that morning's orders attributed and accrued a second
-- time -- exactly what "all prior commissions to be paid out prior to
-- migration" rules out. For an imported code the real boundary is
-- `earns_from`, the instant the import ran, so the window now carries it.
--
-- Byte-identical to the live definition (20261117040000, verified against
-- production with pg_get_functiondef) apart from `ord_at` in `ords` and the
-- one added condition in `matched`. Null `adopted_at` -- every code SILO
-- created itself, which is all of them until this migration -- is unchanged.
create or replace function public.affiliate_resolve_attributions(
  p_program uuid,
  p_from date,
  p_to date
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prog     public.affiliate_programs;
  v_company  uuid;
  v_tz       text;
  v_run      uuid := gen_random_uuid();
  v_written   integer := 0;
  v_attempted integer := 0;
  v_conflict  integer := 0;
  v_counts   jsonb;
begin
  if p_program is null or p_from is null or p_to is null then
    raise exception 'affiliate_resolve_attributions: program and date range are required';
  end if;
  if p_to < p_from then
    raise exception 'affiliate_resolve_attributions: p_to is before p_from';
  end if;
  -- Bounded on purpose: `authenticated` has an 8s statement timeout, and a
  -- resolver asked for five years would simply time out halfway and look
  -- broken. A backfill runs it window by window.
  if (p_to - p_from) > 400 then
    raise exception 'affiliate_resolve_attributions: range is % days; resolve at most 400 at a time',
      (p_to - p_from);
  end if;

  select * into v_prog from public.affiliate_programs where id = p_program;
  if not found then
    raise exception 'affiliate_resolve_attributions: no such program';
  end if;
  v_company := v_prog.company_entity_id;

  -- A DEFINER function that takes an id must re-check the caller itself, or it
  -- is an RLS bypass. The program must belong to the caller's ACTIVE company
  -- and the caller must be a manager of it.
  -- The nightly commissions run (scripts/affiliate-commissions.mjs) calls
  -- this with the service role, which has no person and no active company;
  -- everyone else is held to the caller's own company and manager gate
  -- (20261110180000).
  if coalesce(auth.role()::text, '') <> 'service_role'
     and (v_company is distinct from public.active_company_id()
          or not public.can_manage_affiliate_programs()) then
    raise exception 'affiliate_resolve_attributions: not permitted for this company'
      using errcode = '42501';
  end if;

  v_tz := public.silo_company_timezone(v_company);

  with ords as (
    select
      o.shop_domain, o.order_id, o.order_number, o.currency,
      o.subtotal_price, o.refunded_subtotal, o.discount_codes,
      (o.shopify_created_at at time zone v_tz)::date as order_day,
      o.shopify_created_at as ord_at,
      jsonb_array_length(o.discount_codes) as codes_on_order,
      -- Cancelled orders are READ, not skipped: an order credited before it
      -- was cancelled must come back as a known zero so accrual appends the
      -- reversal. Skipping them left the old positive attribution in place
      -- and the commission payable (review cycle 1, P1).
      (o.cancelled_at is not null) as cancelled
    from public.shopify_orders o
    where o.company_entity_id = v_company
      -- Only the stores this program covers; NULL = every store (20261117030000).
      -- An order this program ALREADY credited is always re-read, whatever
      -- the stores are now: unticking a store stops new credit, it must not
      -- freeze a refund correction on credit already given (review cycle 1, P1).
      and (v_prog.shop_domains is null
           or lower(o.shop_domain) = any (v_prog.shop_domains)
           or exists (select 1 from public.affiliate_attributions pa
                       where pa.company_entity_id = v_company
                         and pa.shop_domain = o.shop_domain
                         and pa.order_id = o.order_id
                         and pa.program_id = p_program))
      and o.discount_codes is not null
      and jsonb_array_length(o.discount_codes) > 0
      -- Indexed on (company_entity_id, shopify_created_at). Widened by three
      -- days so no timezone can push a boundary day out of the scan, then
      -- narrowed to the business day below.
      and o.shopify_created_at >= (p_from - 3)::timestamptz
      and o.shopify_created_at <  (p_to + 4)::timestamptz
  ),
  windowed as (
    select * from ords where order_day between p_from and p_to
  ),
  exploded as (
    select w.*, upper(btrim(c.value)) as code
    from windowed w
    cross join lateral jsonb_array_elements_text(w.discount_codes) as c(value)
    where btrim(c.value) <> ''
  ),
  matched as (
    select
      e.*,
      ac.id as code_id,
      ac.affiliate_id,
      (e.order_day >= ac.starts_on
       -- An IMPORTED code (rep import, 20261203030000) was already in use in
       -- the brand's store before SILO knew about it, and the brand settled
       -- those commissions by hand before migrating. `starts_on` is a DAY, so
       -- a code imported at 3pm would otherwise take that morning's orders
       -- and pay them a second time. `earns_from` is the exact instant from
       -- which it may earn, set on every imported code -- adopted, tracked by
       -- text, or not in the store yet. Null for every code SILO created
       -- itself, which is unchanged.
       and (ac.earns_from is null or e.ord_at >= ac.earns_from)
       and e.order_day <= coalesce(ac.ends_on + v_prog.attribution_window_days, 'infinity'::date))
        as in_window
    from exploded e
    join public.affiliate_codes ac
      on ac.company_entity_id = v_company
     and ac.program_id = p_program
     and ac.status = 'active'
     and ac.code = e.code
  ),
  agg as (
    select
      m.shop_domain, m.order_id, m.order_number, m.currency,
      m.subtotal_price, m.refunded_subtotal, m.order_day, m.codes_on_order, m.cancelled,
      count(*) filter (where m.in_window)                        as in_window_codes,
      count(distinct m.affiliate_id) filter (where m.in_window)   as in_window_affiliates,
      (array_agg(m.code      order by m.code) filter (where m.in_window))[1] as win_code,
      (array_agg(m.code_id   order by m.code) filter (where m.in_window))[1] as win_code_id,
      (array_agg(m.affiliate_id order by m.code) filter (where m.in_window))[1] as win_affiliate
    from matched m
    group by 1,2,3,4,5,6,7,8,9
  ),
  decided as (
    select
      a.*,
      case
        when v_prog.code_precedence = 'single_code_only' and a.codes_on_order > 1
          then 'multiple_codes_refused'
        when a.in_window_affiliates = 0 then 'code_outside_window'
        when a.in_window_affiliates > 1 then 'ambiguous_multiple_affiliate_codes'
        when a.cancelled then 'order_cancelled'
        when upper(coalesce(a.currency, '')) <> v_prog.currency then 'currency_mismatch'
        when a.subtotal_price is null or a.refunded_subtotal is null then 'refunds_not_measured'
        when a.codes_on_order = 1 then 'single_affiliate_code'
        else 'first_affiliate_code'
      end as basis
    from agg a
  ),
  shaped as (
    select
      d.*,
      d.basis in ('single_affiliate_code','first_affiliate_code') as earns,
      public.affiliate_currency_minor_units(d.currency) as minor
    from decided d
  ),
  upserted as (
    insert into public.affiliate_attributions (
      company_entity_id, program_id, affiliate_id, affiliate_code_id,
      shop_domain, order_id, order_number, order_day, order_currency,
      codes_on_order, matched_code, basis,
      gross_subtotal_cents, refunded_subtotal_cents, commissionable_cents,
      run_id, attributed_at, updated_at
    )
    select
      v_company, p_program,
      case when s.basis in ('ambiguous_multiple_affiliate_codes',
                            'multiple_codes_refused','code_outside_window')
           then null else s.win_affiliate end,
      case when s.basis in ('ambiguous_multiple_affiliate_codes',
                            'multiple_codes_refused','code_outside_window')
           then null else s.win_code_id end,
      s.shop_domain, s.order_id, s.order_number, s.order_day, upper(nullif(s.currency, '')),
      s.codes_on_order,
      case when s.basis in ('ambiguous_multiple_affiliate_codes',
                            'multiple_codes_refused','code_outside_window')
           then null else s.win_code end,
      s.basis,
      case when s.subtotal_price    is null then null
           else round(s.subtotal_price * s.minor)::bigint end,
      case when s.refunded_subtotal is null then null
           else round(s.refunded_subtotal * s.minor)::bigint end,
      -- Clamped at zero: a refund larger than the merchandise subtotal
      -- (shipping refunded alongside it, say) must not create a NEGATIVE
      -- commissionable base, which would claw back more than was ever earned.
      case when s.basis = 'order_cancelled' then 0::bigint
           when s.earns
            and s.subtotal_price is not null
            and s.refunded_subtotal is not null
           then greatest(round((s.subtotal_price - s.refunded_subtotal) * s.minor)::bigint, 0)
           else null end,
      v_run, now(), now()
    from shaped s
    on conflict (company_entity_id, shop_domain, order_id) do update
      set program_id              = excluded.program_id,
          affiliate_id            = excluded.affiliate_id,
          affiliate_code_id       = excluded.affiliate_code_id,
          order_number            = excluded.order_number,
          order_day               = excluded.order_day,
          order_currency          = excluded.order_currency,
          codes_on_order          = excluded.codes_on_order,
          matched_code            = excluded.matched_code,
          basis                   = excluded.basis,
          gross_subtotal_cents    = excluded.gross_subtotal_cents,
          refunded_subtotal_cents = excluded.refunded_subtotal_cents,
          commissionable_cents    = excluded.commissionable_cents,
          run_id                  = excluded.run_id,
          updated_at              = now()
      -- An order another program already owns is NOT taken over. The unique
      -- key is the order, so without this a second program's run would
      -- silently move an attributed order (and, after the next accrual, the
      -- money) from one affiliate to another.
      where affiliate_attributions.program_id = excluded.program_id
    returning 1
  )
  -- Every shaped row either inserts, or updates and returns 1, or is filtered
  -- out by the DO UPDATE ... WHERE above -- which happens for exactly one
  -- reason: the order already belongs to another program. So the difference
  -- IS the cross-program conflict count, with no second pass over the orders.
  select (select count(*) from upserted), (select count(*) from shaped)
    into v_written, v_attempted;

  v_conflict := v_attempted - v_written;

  -- A cancelled order reverses what it earned even when its code no longer
  -- matches (retired, re-dated or removed since it was credited): the matching
  -- above only sees ACTIVE codes, so this pass works from the stored
  -- attribution and its affiliate instead. The known entitlement becomes
  -- zero and the next accrual appends the negative delta (review cycle 2, P1).
  update public.affiliate_attributions a
     set basis                = 'order_cancelled',
         commissionable_cents = 0,
         run_id               = v_run,
         updated_at           = now()
    from public.shopify_orders o
   where a.company_entity_id = v_company
     and a.program_id = p_program
     and a.affiliate_id is not null
     and a.basis <> 'order_cancelled'
     and a.order_day between p_from and p_to
     and o.company_entity_id = v_company
     and o.shop_domain = a.shop_domain
     and o.order_id = a.order_id
     and o.cancelled_at is not null;

  -- Stamp the codes SILO has now actually SEEN on a real order. With no
  -- Shopify write scope this is the only confirmation available that a code
  -- recorded here exists in the merchant's admin at all.
  update public.affiliate_codes ac
     set verified_at = coalesce(ac.verified_at, now()),
         first_seen_order_id = coalesce(ac.first_seen_order_id, seen.order_id)
    from (
      select a.affiliate_code_id, min(a.order_id) as order_id
        from public.affiliate_attributions a
       where a.company_entity_id = v_company
         and a.program_id = p_program
         and a.affiliate_code_id is not null
       group by 1
    ) seen
   where ac.id = seen.affiliate_code_id
     and ac.company_entity_id = v_company
     and ac.verified_at is null;

  select jsonb_object_agg(basis, n) into v_counts
    from (
      select basis, count(*) as n
        from public.affiliate_attributions
       where company_entity_id = v_company
         and program_id = p_program
         and order_day between p_from and p_to
       group by 1
    ) t;

  return jsonb_build_object(
    'run_id', v_run,
    'program_id', p_program,
    'from', p_from,
    'to', p_to,
    'timezone', v_tz,
    'rows_written', v_written,
    'conflict_other_program', v_conflict,
    'by_basis', coalesce(v_counts, '{}'::jsonb)
  );
end;
$$;

grant execute on function public.affiliate_resolve_attributions(uuid, date, date) to authenticated, service_role;

do $$ begin
  if to_regprocedure('public.refresh_chat_schema_catalog()') is not null then
    perform public.refresh_chat_schema_catalog();
  end if;
end $$;
