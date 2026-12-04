-- Credit an affiliate for an order their LINK drove, with no code on it.
--
-- Blake 2026-12-04: "in attribution -- we have journeys showing affiliate
-- connections --- we think this should be credited although code may have not
-- been used", "we feel we may have not gotten the order without the affiliate
-- link and need to recognize that even if they ended on meta", "but
-- configurable -- pay on links on or off".
--
-- WHO IS CREDITED, AND HOW THE JOURNEY NAMES THEM. Shopify's customer journey
-- records every visit with its UTM parameters, and the affiliate link SILO
-- hands a rep already carries utm_campaign = their discount CODE
-- (affiliateLink() in v2/affiliates/studio-core.js), while a trackable link
-- row carries its own slug. So a visit whose utm_campaign matches one of this
-- program's active codes or links NAMES the rep -- it is not inferred from the
-- channel. A visit tagged medium=affiliate that matches nothing is NOT
-- credited: there is nobody to pay. And the CAMPAIGN TEXT ALONE IS NOT PROOF
-- (review cycle 1): any ad platform can carry a campaign named after a rep's
-- code, so the visit must also carry the source and medium SILO's own link
-- writes (affiliate/affiliate), or the trackable link row's own configured
-- tuple. A journey that records no utm source or medium names nobody. Nothing here reads the channel model, so
-- Attribution keeps crediting the last non-direct click (Meta, often) while
-- the rep is still paid -- two separate questions, two separate numbers.
--
-- THE REP CANNOT PAY THEMSELVES. A code has to be typed; a link visit does
-- not, so the rep who opens their own link and checks out would otherwise earn
-- on their own purchase. Such an order is HELD as affiliate_own_order, matched
-- on the buyer's email against the rep's contact address and any payout
-- address, for a person to look at. (Audit thread, 2026-12-04.)
--
-- ONE COMMISSION PER ORDER, STILL. affiliate_attributions is UNIQUE on
-- (company, shop_domain, order_id) across every program, and that key is what
-- makes paying twice impossible. This pass adds rows only where no row exists,
-- and may only ever UPDATE a row it wrote itself (credit_source =
-- 'link_visit'): a code-based row, earning or refused, always wins, and the
-- code pass that runs before it overwrites a link row when a real affiliate
-- code turns up on the same order.
--
-- OFF BY DEFAULT, PER PROGRAM. credit_link_visits is false everywhere until a
-- company turns it on. Turning it OFF again stops new link credit; orders
-- already credited stay credited and keep correcting for refunds -- the same
-- rule as unticking a store (20261117030000), because freezing a correction
-- leaves money payable on an order that came back.
--
-- WHAT IT COSTS, AND WHO PAYS IT. The pass reads the stored journeys of the
-- orders in its range, so it is the one part of the resolver whose cost grows
-- with ORDERS rather than with coded orders. Measured on production
-- 2026-12-04, on the largest tenant (87,384 orders over 48 days, 20 stores):
-- 8.1s for the journey scan. Every caller of this function is the SERVICE
-- ROLE -- the nightly 45-day sweep and the 3-day run chained onto each Shopify
-- sync (scripts/lib/affiliate-commissions-core.mjs), neither under the 8s
-- statement timeout `authenticated` carries -- and the pass runs at all only
-- for a program that turned it on. The campaign list is collected first and
-- every visit is matched against it in one array test, which is what keeps a
-- journey of mostly Google and Meta visits cheap.
--
-- Idempotent. Nothing is deployed with it; the nightly commissions run
-- (scripts/affiliate-commissions.mjs) picks the new rows up unchanged, because
-- accrual pays any attribution that carries an affiliate and a known base.

-- ---------------------------------------------------------------------------
-- 1. The program's settings
-- ---------------------------------------------------------------------------

alter table public.affiliate_programs
  add column if not exists credit_link_visits boolean not null default false;
alter table public.affiliate_programs
  add column if not exists link_credit_window_days integer not null default 30;
alter table public.affiliate_programs
  add column if not exists link_credit_tie text not null default 'last_touch';

alter table public.affiliate_programs drop constraint if exists affiliate_programs_link_credit_window;
alter table public.affiliate_programs add constraint affiliate_programs_link_credit_window
  check (link_credit_window_days between 1 and 365);
alter table public.affiliate_programs drop constraint if exists affiliate_programs_link_credit_tie;
alter table public.affiliate_programs add constraint affiliate_programs_link_credit_tie
  check (link_credit_tie in ('last_touch','first_touch','refuse'));

comment on column public.affiliate_programs.credit_link_visits is
  'Pay on links: when true, an order with NO affiliate code is credited to the rep whose link the customer visited inside link_credit_window_days. False everywhere until a company turns it on. Turning it off stops new link credit; orders already credited keep their credit and keep correcting for refunds.';
comment on column public.affiliate_programs.link_credit_window_days is
  'How many days before the order a rep''s link visit may be credited. 30 by default, the same window Attribution settled on. This is a CLICK window, unlike attribution_window_days, which is grace after a code''s end date.';
comment on column public.affiliate_programs.link_credit_tie is
  'Which rep is paid when two reps'' links touched one order: last_touch (the most recent visit, the rule Attribution itself uses), first_touch (the rep who introduced the customer), or refuse (credit nobody and record it as ambiguous for a person to decide). Changing it decides what is credited FROM THEN ON: a commission already accrued on an order is not clawed back by a rule change, only by a refund or a cancellation.';

-- ---------------------------------------------------------------------------
-- 2. The attribution row can say it came from a link
-- ---------------------------------------------------------------------------

alter table public.affiliate_attributions
  add column if not exists credit_source text not null default 'code';
alter table public.affiliate_attributions
  add column if not exists matched_utm_campaign text;
alter table public.affiliate_attributions
  add column if not exists link_visit_id text;
alter table public.affiliate_attributions
  add column if not exists link_visit_at timestamptz;
alter table public.affiliate_attributions
  add column if not exists affiliate_link_id uuid references public.affiliate_links(id) on delete set null;

alter table public.affiliate_attributions drop constraint if exists affiliate_attributions_credit_source;
alter table public.affiliate_attributions add constraint affiliate_attributions_credit_source
  check (credit_source in ('code','link_visit'));

-- A link-credited order may carry NO discount code at all, which the original
-- check (>= 1) forbade, because until now every attribution came from a code.
alter table public.affiliate_attributions drop constraint if exists affiliate_attributions_codes_on_order_check;
alter table public.affiliate_attributions add constraint affiliate_attributions_codes_on_order_check
  check (codes_on_order >= 0);

-- Two new bases, both link-only:
--   affiliate_link_visit                -- earns: the rep's link drove it
--   ambiguous_multiple_affiliate_links  -- two reps' links, link_credit_tie = refuse
--   affiliate_own_order                 -- the buyer IS the rep; held for a person
alter table public.affiliate_attributions drop constraint if exists affiliate_attributions_basis_check;
alter table public.affiliate_attributions add constraint affiliate_attributions_basis_check
  check (basis in (
    'single_affiliate_code','first_affiliate_code',
    'ambiguous_multiple_affiliate_codes','multiple_codes_refused',
    'code_outside_window','currency_mismatch','refunds_not_measured',
    'order_cancelled','affiliate_link_visit','ambiguous_multiple_affiliate_links',
    'affiliate_own_order'));

alter table public.affiliate_attributions drop constraint if exists affiliate_attributions_basis_shape;
alter table public.affiliate_attributions add constraint affiliate_attributions_basis_shape
  check (
    case basis
      when 'single_affiliate_code' then affiliate_id is not null
      when 'first_affiliate_code'  then affiliate_id is not null
      when 'affiliate_link_visit'  then affiliate_id is not null and credit_source = 'link_visit'
      when 'currency_mismatch'     then affiliate_id is not null and commissionable_cents is null
      when 'refunds_not_measured'  then affiliate_id is not null and commissionable_cents is null
      when 'order_cancelled'       then affiliate_id is not null and commissionable_cents = 0
      when 'ambiguous_multiple_affiliate_codes' then affiliate_id is null and commissionable_cents is null
      when 'multiple_codes_refused'             then affiliate_id is null and commissionable_cents is null
      when 'code_outside_window'                then affiliate_id is null and commissionable_cents is null
      when 'ambiguous_multiple_affiliate_links' then affiliate_id is null and commissionable_cents is null
                                                     and credit_source = 'link_visit'
      when 'affiliate_own_order'   then affiliate_id is not null and commissionable_cents is null
                                          and credit_source = 'link_visit'
      else false
    end
  );

comment on column public.affiliate_attributions.credit_source is
  'How the rep was identified: code (a discount code on the order) or link_visit (a journey visit whose utm_campaign named one of their codes or links). The link pass may only update rows that are already link_visit, so a code-based row -- earning or refused -- is never turned into a link payment.';
comment on column public.affiliate_attributions.matched_utm_campaign is
  'The utm_campaign value on the credited visit, as the customer''s browser carried it (lowercased). Link rows only; a coded order records matched_code instead.';
comment on column public.affiliate_attributions.link_visit_id is
  'Shopify CustomerVisit id of the visit that earned the credit. The proof a person can open in Attribution.';
comment on column public.affiliate_attributions.affiliate_link_id is
  'The affiliate_links row matched, when the visit matched a trackable link rather than a code.';

-- ---------------------------------------------------------------------------
-- 3. The resolver: the code pass unchanged, then the link pass
-- ---------------------------------------------------------------------------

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
  v_links     integer := 0;
  v_camps     text[];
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
      codes_on_order, matched_code, basis, credit_source,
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
      s.basis, 'code',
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
          -- A real code outranks a link: the row becomes a coded one, and its
          -- link evidence is cleared so nothing reads stale proof.
          credit_source           = 'code',
          matched_utm_campaign    = null,
          link_visit_id           = null,
          link_visit_at           = null,
          affiliate_link_id       = null,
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

  -- -------------------------------------------------------------------------
  -- Pay on links. Second pass, after the codes, so a coded order is already
  -- claimed and this one cannot touch it.
  -- -------------------------------------------------------------------------
  -- The utm_campaign values that NAME a rep in this program: their codes and
  -- their links. Collected once, and used to throw away every other visit
  -- before any matching work -- a storefront journey is mostly Google and
  -- Meta, and matching all of it row by row is what would turn the nightly
  -- run's seconds into minutes.
  select array_agg(distinct c) into v_camps from (
    select lower(ac.code) as c
      from public.affiliate_codes ac
     where ac.company_entity_id = v_company and ac.program_id = p_program
       and ac.status = 'active'
    union
    select lower(al.slug)
      from public.affiliate_links al
     where al.company_entity_id = v_company and al.program_id = p_program
       and al.status = 'active'
    union
    select lower(al.utm_campaign)
      from public.affiliate_links al
     where al.company_entity_id = v_company and al.program_id = p_program
       and al.status = 'active' and nullif(btrim(al.utm_campaign), '') is not null
  ) t where nullif(btrim(c), '') is not null;

  if coalesce(v_prog.credit_link_visits, false) and coalesce(array_length(v_camps, 1), 0) > 0 then
    with ords as (
      select
        o.shop_domain, o.order_id, o.order_number, o.currency,
        o.subtotal_price, o.refunded_subtotal,
        (o.shopify_created_at at time zone v_tz)::date as order_day,
        o.shopify_created_at as ord_at,
        coalesce(jsonb_array_length(o.discount_codes), 0) as codes_on_order,
        (o.cancelled_at is not null) as cancelled,
        lower(nullif(btrim(o.customer_email), '')) as cust_email
      from public.shopify_orders o
      where o.company_entity_id = v_company
        and (v_prog.shop_domains is null
             or lower(o.shop_domain) = any (v_prog.shop_domains)
             or exists (select 1 from public.affiliate_attributions pa
                         where pa.company_entity_id = v_company
                           and pa.shop_domain = o.shop_domain
                           and pa.order_id = o.order_id
                           and pa.program_id = p_program))
        and o.shopify_created_at >= (p_from - 3)::timestamptz
        and o.shopify_created_at <  (p_to + 4)::timestamptz
        -- Skip what this pass could never write anyway: an order a code
        -- already claimed, or one another program owns. The upsert guard
        -- below would refuse both; refusing them HERE is what keeps the pass
        -- off the journeys of orders it has no business reading.
        and not exists (
          select 1 from public.affiliate_attributions pa
           where pa.company_entity_id = v_company
             and pa.shop_domain = o.shop_domain
             and pa.order_id = o.order_id
             and (pa.credit_source = 'code' or pa.program_id <> p_program))
    ),
    windowed as (
      select * from ords where order_day between p_from and p_to
    ),
    -- Every visit Shopify recorded for the order, from the attribution
    -- evidence the Attribution module already collects. No journey, no
    -- credit: a store that does not collect journeys simply has no link
    -- rows, which is why this is forward-looking from where evidence exists.
    visits as (
      select
        w.*,
        m.x->>'id' as visit_id,
        (m.x->>'occurredAt')::timestamptz as visit_at,
        lower(btrim(m.x->'utmParameters'->>'campaign')) as camp,
        lower(btrim(m.x->'utmParameters'->>'source')) as src,
        lower(btrim(m.x->'utmParameters'->>'medium')) as med
      from windowed w
      join public.shopify_connections sc
        on sc.company_entity_id = v_company
       and lower(sc.shop_domain) = lower(w.shop_domain)
      join public.shopify_attribution_orders ao
        on ao.connection_id = sc.id
       and ao.order_id = w.order_id
      cross join lateral (
        select jsonb_array_elements(
                 coalesce(ao.evidence->'order'->'customerJourneySummary'->'moments'->'nodes',
                          '[]'::jsonb)) as x
        union all select ao.evidence->'order'->'customerJourneySummary'->'firstVisit'
        union all select ao.evidence->'order'->'customerJourneySummary'->'lastVisit'
      ) m(x)
      where m.x is not null
        and coalesce(m.x->>'__typename', 'CustomerVisit') = 'CustomerVisit'
        and (m.x->>'occurredAt') is not null
        and lower(btrim(m.x->'utmParameters'->>'campaign')) = any (v_camps)
    ),
    -- The visit NAMES a rep, or it is not a touch. A code match is preferred
    -- over a link match so the credited evidence is the stronger one.
    touches as (
      select distinct v.shop_domain, v.order_id, v.order_number, v.currency,
             v.subtotal_price, v.refunded_subtotal, v.order_day, v.ord_at,
             v.codes_on_order, v.cancelled, v.cust_email,
             v.visit_id, v.visit_at, v.camp, v.src, v.med,
             x.affiliate_id, x.link_id
      from visits v
      join lateral (
        select c.affiliate_id, c.link_id
        from (
          select ac.affiliate_id, null::uuid as link_id, 0 as rank
            from public.affiliate_codes ac
           where ac.company_entity_id = v_company
             and ac.program_id = p_program
             and ac.status = 'active'
             and lower(ac.code) = v.camp
             -- The campaign alone is just text: a paid or email campaign named
             -- after a rep's code would otherwise buy that rep a commission.
             -- SILO's own affiliate link always carries source and medium
             -- 'affiliate' (affiliateLink() in v2/affiliates/studio-core.js and
             -- the identical builder in affiliate-mail.mjs), so a visit that
             -- does not is not a visit through the rep's link.
             and v.src = 'affiliate' and v.med = 'affiliate'
             and (ac.earns_from is null or v.ord_at >= ac.earns_from)
             and v.order_day >= ac.starts_on
             and v.order_day <= coalesce(ac.ends_on + v_prog.attribution_window_days,
                                         'infinity'::date)
          union all
          select al.affiliate_id, al.id, 1
            from public.affiliate_links al
           where al.company_entity_id = v_company
             and al.program_id = p_program
             and al.status = 'active'
             and v.camp in (lower(al.slug), lower(coalesce(al.utm_campaign, '')))
             -- Same rule for a trackable link, against ITS configured tuple;
             -- a link that configures neither is the builder's default pair.
             and v.src = lower(coalesce(nullif(btrim(al.utm_source), ''), 'affiliate'))
             and v.med = lower(coalesce(nullif(btrim(al.utm_medium), ''), 'affiliate'))
             and v.order_day >= al.starts_on
             and v.order_day <= coalesce(al.ends_on + v_prog.attribution_window_days,
                                         'infinity'::date)
        ) c
        order by c.rank
        limit 1
      ) x on true
      where v.visit_at <= v.ord_at
        and v.visit_at >= v.ord_at - make_interval(days => v_prog.link_credit_window_days)
    ),
    agg as (
      select
        t.shop_domain, t.order_id, t.order_number, t.currency,
        t.subtotal_price, t.refunded_subtotal, t.order_day,
        t.codes_on_order, t.cancelled, t.cust_email,
        count(distinct t.affiliate_id) as affiliates,
        (array_agg(t.affiliate_id order by t.visit_at desc, t.visit_id desc))[1] as last_affiliate,
        (array_agg(t.visit_id     order by t.visit_at desc, t.visit_id desc))[1] as last_visit,
        (array_agg(t.visit_at     order by t.visit_at desc, t.visit_id desc))[1] as last_visit_at,
        (array_agg(t.camp         order by t.visit_at desc, t.visit_id desc))[1] as last_camp,
        (array_agg(t.link_id      order by t.visit_at desc, t.visit_id desc))[1] as last_link,
        (array_agg(t.affiliate_id order by t.visit_at asc, t.visit_id asc))[1] as first_affiliate,
        (array_agg(t.visit_id     order by t.visit_at asc, t.visit_id asc))[1] as first_visit,
        (array_agg(t.visit_at     order by t.visit_at asc, t.visit_id asc))[1] as first_visit_at,
        (array_agg(t.camp         order by t.visit_at asc, t.visit_id asc))[1] as first_camp,
        (array_agg(t.link_id      order by t.visit_at asc, t.visit_id asc))[1] as first_link
      from touches t
      group by 1,2,3,4,5,6,7,8,9,10
    ),
    picked as (
      select
        a.*,
        case when v_prog.link_credit_tie = 'first_touch' then a.first_affiliate
             else a.last_affiliate end as win_affiliate,
        case when v_prog.link_credit_tie = 'first_touch' then a.first_visit
             else a.last_visit end as win_visit,
        case when v_prog.link_credit_tie = 'first_touch' then a.first_visit_at
             else a.last_visit_at end as win_visit_at,
        case when v_prog.link_credit_tie = 'first_touch' then a.first_camp
             else a.last_camp end as win_camp,
        case when v_prog.link_credit_tie = 'first_touch' then a.first_link
             else a.last_link end as win_link
      from agg a
    ),
    decided as (
      select
        p.*,
        case
          when v_prog.link_credit_tie = 'refuse' and p.affiliates > 1
            then 'ambiguous_multiple_affiliate_links'
          -- THE REP BUYING THROUGH THEIR OWN LINK. A code has to be typed by
          -- somebody; a link visit does not, so a rep could open their own
          -- link and check out and pay themselves a commission, with nothing
          -- in the order to show for it. Held, not silently dropped, so a
          -- person can see the order and decide. Matched on the buyer's email
          -- against the rep's own contact address and any payout address --
          -- 96% of orders carry an email (measured on production 2026-12-04);
          -- an order with none cannot be identified and is not held on a
          -- guess. This is the LINK path only: a rep typing their own code is
          -- a choice a company already made and is not changed here.
          when p.cust_email is not null and p.win_affiliate is not null
           and (exists (select 1 from public.affiliates af
                         where af.id = p.win_affiliate
                           and af.company_entity_id = v_company
                           and lower(btrim(af.contact_email)) = p.cust_email)
             or exists (select 1 from public.affiliate_payout_accounts pa
                         where pa.affiliate_id = p.win_affiliate
                           and pa.company_entity_id = v_company
                           and lower(btrim(pa.payout_email)) = p.cust_email))
            then 'affiliate_own_order'
          when p.cancelled then 'order_cancelled'
          when upper(coalesce(p.currency, '')) <> v_prog.currency then 'currency_mismatch'
          when p.subtotal_price is null or p.refunded_subtotal is null then 'refunds_not_measured'
          else 'affiliate_link_visit'
        end as basis
      from picked p
    ),
    shaped as (
      select d.*, public.affiliate_currency_minor_units(d.currency) as minor
      from decided d
    ),
    upserted as (
      insert into public.affiliate_attributions (
        company_entity_id, program_id, affiliate_id, affiliate_code_id,
        shop_domain, order_id, order_number, order_day, order_currency,
        codes_on_order, matched_code, basis, credit_source,
        matched_utm_campaign, link_visit_id, link_visit_at, affiliate_link_id,
        gross_subtotal_cents, refunded_subtotal_cents, commissionable_cents,
        run_id, attributed_at, updated_at
      )
      select
        v_company, p_program,
        case when s.basis = 'ambiguous_multiple_affiliate_links' then null
             else s.win_affiliate end,
        null,
        s.shop_domain, s.order_id, s.order_number, s.order_day, upper(nullif(s.currency, '')),
        s.codes_on_order, null, s.basis, 'link_visit',
        s.win_camp, s.win_visit, s.win_visit_at, s.win_link,
        case when s.subtotal_price    is null then null
             else round(s.subtotal_price * s.minor)::bigint end,
        case when s.refunded_subtotal is null then null
             else round(s.refunded_subtotal * s.minor)::bigint end,
        case when s.basis = 'order_cancelled' then 0::bigint
             when s.basis = 'affiliate_link_visit'
              and s.subtotal_price is not null
              and s.refunded_subtotal is not null
             then greatest(round((s.subtotal_price - s.refunded_subtotal) * s.minor)::bigint, 0)
             else null end,
        v_run, now(), now()
      from shaped s
      on conflict (company_entity_id, shop_domain, order_id) do update
        set affiliate_id            = excluded.affiliate_id,
            order_number            = excluded.order_number,
            order_day               = excluded.order_day,
            order_currency          = excluded.order_currency,
            codes_on_order          = excluded.codes_on_order,
            basis                   = excluded.basis,
            matched_utm_campaign    = excluded.matched_utm_campaign,
            link_visit_id           = excluded.link_visit_id,
            link_visit_at           = excluded.link_visit_at,
            affiliate_link_id       = excluded.affiliate_link_id,
            gross_subtotal_cents    = excluded.gross_subtotal_cents,
            refunded_subtotal_cents = excluded.refunded_subtotal_cents,
            commissionable_cents    = excluded.commissionable_cents,
            run_id                  = excluded.run_id,
            updated_at              = now()
        -- THE guard. A link pass may only ever correct a row IT wrote, for
        -- THIS program: never a coded order (earning or refused), and never
        -- another program's row. Everything else is left exactly as it is.
        where affiliate_attributions.program_id = excluded.program_id
          and affiliate_attributions.credit_source = 'link_visit'
      returning 1
    )
    select count(*) into v_links from upserted;
  end if;

  -- A cancelled order reverses what it earned even when its code no longer
  -- matches (retired, re-dated or removed since it was credited): the matching
  -- above only sees ACTIVE codes, so this pass works from the stored
  -- attribution and its affiliate instead. The known entitlement becomes
  -- zero and the next accrual appends the negative delta (review cycle 2, P1).
  -- It covers a link-credited order for the same reason: it reads the stored
  -- row, not the evidence.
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
  -- recorded here exists in the merchant's admin at all. Link rows carry no
  -- affiliate_code_id, so a UTM mention never verifies a code as live in the
  -- store -- only a code the customer actually typed does.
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
    'credit_link_visits', coalesce(v_prog.credit_link_visits, false),
    'link_rows_written', v_links,
    'by_basis', coalesce(v_counts, '{}'::jsonb)
  );
end;
$$;

comment on function public.affiliate_resolve_attributions(uuid, date, date) is
  'Resolves one program''s Shopify orders in a date range into affiliate_attributions: at most one row per order per store across all programs, every refusal recorded with its reason rather than dropped, and an order another program already owns left untouched (counted as conflict_other_program). Two passes: coded orders first, then -- only when the program has credit_link_visits on -- orders with no affiliate code whose Shopify journey carries a visit whose utm_campaign names one of this program''s codes or links, inside link_credit_window_days. The link pass may only write or correct rows with credit_source = ''link_visit'', so a coded order is never turned into a link payment. Re-running is idempotent. Caller must be can_manage_affiliate_programs() for the program''s company, which is re-checked inside because this is SECURITY DEFINER, or the service role. Range is capped at 400 days for the 8s statement timeout. Also stamps affiliate_codes.verified_at the first time a code is seen on a real order.';

revoke execute on function public.affiliate_resolve_attributions(uuid, date, date) from public, anon;
grant execute on function public.affiliate_resolve_attributions(uuid, date, date) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. The two sweeps that read "a credited order" learn the new basis
-- ---------------------------------------------------------------------------
--
-- affiliate_refresh_credited_orders() is what takes a commission back when a
-- refund lands after the resolver's 45-day window, and affiliate_seed_sweep()
-- measures a rep's sales toward paying back a seeded product. Both select
-- `basis in ('single_affiliate_code','first_affiliate_code')`, so without this
-- a link-credited order would be the ONE kind of credited order whose later
-- refund is never taken back -- money out the door -- and would not count
-- toward a payback the rep actually earned.
--
-- Patched from the LIVE definition rather than restated here. Both bodies are
-- long, neither changes other than these predicates, and a hand-copy would
-- silently revert any fix applied to them since. The rewrite is idempotent
-- (it does nothing once the basis is in the body) and it RAISES if a
-- predicate it expects is not there, so a drifted body fails the apply
-- instead of leaving a refund sweep that quietly skips link credit.
do $$
declare
  d text;
begin
  d := pg_get_functiondef('public.affiliate_refresh_credited_orders(uuid)'::regprocedure);
  if position('affiliate_link_visit' in d) = 0 then
    d := replace(d,
      'a.basis in (''single_affiliate_code'', ''first_affiliate_code'')',
      'a.basis in (''single_affiliate_code'', ''first_affiliate_code'', ''affiliate_link_visit'')');
    -- An order whose refunds read as unknown and are measured again goes back
    -- to the basis it had. For a link row that is the link basis; the coded
    -- answer would break the shape CHECK and lose the credit's own evidence.
    d := replace(d,
      'then case when a.codes_on_order = 1 then ''single_affiliate_code'' else ''first_affiliate_code'' end',
      'then case when a.credit_source = ''link_visit'' then ''affiliate_link_visit''
                                                 when a.codes_on_order = 1 then ''single_affiliate_code''
                                                 else ''first_affiliate_code'' end');
    -- BOTH predicates, named one at a time: the sweep's selection and the
    -- restore. One of them silently unpatched is the whole risk here.
    if position('''first_affiliate_code'', ''affiliate_link_visit''' in d) = 0
       or position('a.credit_source = ''link_visit''' in d) = 0 then
      raise exception 'affiliate_refresh_credited_orders: its credited-order predicates have changed; patch it by hand';
    end if;
    execute d;
  end if;

  d := pg_get_functiondef('public.affiliate_seed_sweep(uuid)'::regprocedure);
  if position('affiliate_link_visit' in d) = 0 then
    d := replace(d,
      'at.basis in (''single_affiliate_code'', ''first_affiliate_code'')',
      'at.basis in (''single_affiliate_code'', ''first_affiliate_code'', ''affiliate_link_visit'')');
    if position('affiliate_link_visit' in d) = 0 then
      raise exception 'affiliate_seed_sweep: its credited-order predicate has changed; patch it by hand';
    end if;
    execute d;
  end if;
end $$;

-- affiliate_attributions.affiliate_link_id is a new affiliate reference, so it
-- gets its same-company twin: without it a row could name another company's
-- link, which is what verify_v2_schema.sql's "Affiliate Studio" check refuses.
select public.attach_affiliate_same_company_twins();

select public.refresh_chat_schema_catalog();
