-- 20261207183000_cost_above_price_guard.sql
--
-- Refuse a candidate cost that is at or above what the product sells for.
--
-- Why, measured on production 2026-12-07. The first catalog sync after
-- 20261206050000 read Shopify's own InventoryItem.unitCost for 15,412 variants,
-- and one workspace's Cost per item field turns out to hold a near-retail
-- number: of its Shopify-costed SKUs, 96% carried a "cost" at or above the
-- price the SKU actually realised. SILO believed it, because nothing in
-- v_product_cost judged a candidate's plausibility, and COGS read $6.24M on
-- $8.39M of net sales -- 94.4% of costed revenue. A raw Shopify Admin read
-- settled where the fault is: Shopify itself returns unitCost 49.00 on a
-- variant priced 49.00, and 44.00 on the same variant in another of that
-- company's shops. SILO reads cost, stores cost, and the field is wrong at
-- source. Repairing the field is the merchant's; refusing to build a margin on
-- a number that cannot be a cost is SILO's.
--
-- The rule, generic for every workspace and every cost source:
--
--   a candidate cost at or above that SKU's own TICKET price is implausible,
--   and never becomes the cost of record on its own. Resolution falls through
--   to the next plausible source in the workspace's order; if none is left the
--   SKU has NO cost -- the same answer SILO already gives for a SKU it knows
--   nothing about, and never an imputed one.
--
-- Ticket price is gross sales divided by units sold for that SKU over a
-- trailing 365 days, from sales_by_day. Three things follow from that choice:
--
--   * GROSS, not net, so a genuinely discounted sale keeps its real negative
--     margin. Only numbers that cannot be costs are removed, not losses.
--   * from SILO's own sales table, not from Shopify, so it works for any
--     source that feeds sales -- wholesale, retail locations, whatever is
--     added later -- with no SKU convention and no store name anywhere.
--   * a SKU with no sales in the window has no ticket price, so there is
--     nothing to judge: its cost passes through and the row says so.
--
-- A person's explicit pick still wins and is marked, because the pick is a
-- decision and this is a default. Everything the guard refuses stays visible:
-- rejected_sources names it, cost_above_price marks a pick that kept it, and
-- the page carries the count beside its coverage number.

-- ---------------------------------------------------------------------------
-- 1. The threshold, per workspace
-- ---------------------------------------------------------------------------

alter table public.company_settings
  add column if not exists product_cost_max_price_ratio numeric;

comment on column public.company_settings.product_cost_max_price_ratio is
  'A candidate cost is refused at or above ticket price x this ratio. NULL = SILO default (1.00). 1.10 leaves room; 0.90 insists a cost be under 90% of the tag.';

-- The default lives in ONE function, beside product_cost_default_priority(),
-- so the view, the RPCs and any later caller cannot drift on what unset means.
create or replace function public.product_cost_default_max_price_ratio()
returns numeric
language sql
immutable
set search_path = ''
as $$ select 1.00::numeric $$;

revoke all on function public.product_cost_default_max_price_ratio() from public, anon;
grant execute on function public.product_cost_default_max_price_ratio() to authenticated;

-- ---------------------------------------------------------------------------
-- 2. The reference price
-- ---------------------------------------------------------------------------
--
-- One row per (company, sku) that sold in the window. total_gross_sales is
-- before discounts and refunds, which is exactly the comparison wanted: the
-- price on the tag, not the price after a sale.
--
-- It is a TABLE refreshed on a schedule, not a view, and that is a measured
-- decision rather than a preference. Computed live on production this
-- aggregate reads 460,000 sales rows for one workspace and takes **7 seconds**
-- as a grouped subquery, or 13.8 as a per-SKU lateral over 6,044 SKUs -- and a
-- grouped subquery cannot have the outer SKU pushed into it, so every read of
-- v_product_cost would pay the whole thing, twice per page load, against an 8
-- second statement timeout for `authenticated`. Nightly is also the right
-- cadence for the thing itself: a price list does not move hourly.
--
-- What staleness costs here is bounded and visible by construction: a SKU
-- whose first sale is more recent than the last refresh has NO row, so its
-- cost is not judged -- the same answer as a SKU that has never sold, which is
-- the honest one. A refresh that stops running is reported by the cron
-- watchdog, because the job is defined through silo_cron_define.

create table if not exists public.product_price_ref (
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  sku               text not null,
  ticket_unit       numeric not null check (ticket_unit > 0),
  ticket_units      numeric not null,
  ticket_source     text   not null default 'sales_gross',
  ticket_last_day   date,
  computed_at       timestamptz not null default now(),
  primary key (company_entity_id, sku)
);

comment on table public.product_price_ref is
  'Ticket price per (company, sku): gross sales / units over a trailing year, refreshed nightly by refresh_product_price_ref(). Gross, so a discounted sale is not mistaken for a cheap cost. No row means nothing to judge a cost against.';

alter table public.product_price_ref enable row level security;

drop policy if exists product_price_ref_select on public.product_price_ref;
create policy product_price_ref_select on public.product_price_ref
  for select to authenticated
  using (company_entity_id = public.active_company_id());

-- Nothing client-writable: the only writer is the definer function below,
-- which is callable by neither anon nor authenticated.
revoke all on public.product_price_ref from anon, authenticated;
grant select on public.product_price_ref to authenticated;

-- The rule for what a ticket price IS lives here and nowhere else; the view
-- below only compares against it.
create or replace function public.refresh_product_price_ref(
  p_company uuid default null,
  p_days    integer default 365
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_rows integer;
  v_days integer := greatest(1, least(coalesce(p_days, 365), 1095));
begin
  -- A full recompute for the companies in scope: a SKU that has not sold
  -- inside the window loses its row and stops being judged, which is the same
  -- answer as a SKU that never sold.
  delete from public.product_price_ref r
   where p_company is null or r.company_entity_id = p_company;

  insert into public.product_price_ref (
    company_entity_id, sku, ticket_unit, ticket_units, ticket_source, ticket_last_day, computed_at
  )
  select
    s.company_entity_id,
    s.sku,
    (sum(s.total_gross_sales)::numeric / sum(s.total_quantity_sold)::numeric),
    sum(s.total_quantity_sold)::numeric,
    'sales_gross',
    max(s.day_date),
    now()
  from public.sales_by_day s
  where s.sku is not null
    and btrim(s.sku) <> ''
    and s.day_date >= (current_date - v_days)
    and s.total_quantity_sold > 0
    and (p_company is null or s.company_entity_id = p_company)
  group by s.company_entity_id, s.sku
  having sum(s.total_quantity_sold) > 0
     and sum(s.total_gross_sales) > 0;

  get diagnostics v_rows = row_count;
  return v_rows;
end;
$$;

revoke all on function public.refresh_product_price_ref(uuid, integer) from public, anon, authenticated;

-- Fill it now, so the guard is live the moment this migration applies rather
-- than at the first nightly tick.
select public.refresh_product_price_ref();

-- Nightly, through the same manifest the cron watchdog reads, so a refresh
-- that stops running is reported rather than silently freezing every price.
select public.silo_cron_define(
  'product_price_ref_refresh',
  'Recomputes the ticket price per SKU that the cost-above-price guard judges against',
  '40 9 * * *',
  'select public.refresh_product_price_ref();',
  1560
);

-- ---------------------------------------------------------------------------
-- 3. The cost of record, now judging each candidate
-- ---------------------------------------------------------------------------
--
-- Same shape as 20261206050000 built, with three differences: the ticket price
-- is joined in, auto resolution walks the workspace's order over PLAUSIBLE
-- candidates only, and agreement is judged on the plausible ones too (an
-- impossible number is not a second opinion). The four candidate amounts
-- themselves are still reported untouched, so the rail can show what was
-- refused.

create or replace view public.v_product_cost as
with skus as (
  select company_entity_id, sku from public.v_product_cost_po
  union
  select company_entity_id, sku from public.v_product_cost_shopify
  union
  select company_entity_id, sku from public.products_master
    where sku is not null and btrim(sku) <> '' and unit_cost is not null and unit_cost > 0
  union
  select company_entity_id, sku from public.product_cost_decisions
),
candidates as (
  select
    k.company_entity_id,
    k.sku,
    po.landed_unit,
    po.fob_unit,
    coalesce(po.freight_included, false)        as freight_included,
    po.po_name,
    po.po_order_date,
    sh.shopify_unit,
    sh.shopify_currency,
    sh.shopify_seen_at,
    sh.shopify_shop_domain,
    nullif(pm.unit_cost, 0)                     as silo_unit,
    d.cost_source                               as decided_source,
    d.unit_cost                                 as decided_unit,
    d.decided_at,
    d.decided_by,
    d.seen_landed, d.seen_fob, d.seen_shopify, d.seen_silo,
    pr.ticket_unit,
    pr.ticket_source,
    pr.ticket_last_day,
    coalesce(cs.product_cost_priority, public.product_cost_default_priority()) as priority,
    coalesce(cs.product_cost_tolerance_pct, 2)    as tol_pct,
    coalesce(cs.product_cost_tolerance_abs, 0.25) as tol_abs,
    coalesce(cs.product_cost_max_price_ratio,
             public.product_cost_default_max_price_ratio())                    as max_ratio
  from skus k
  left join public.v_product_cost_po po
    on po.company_entity_id = k.company_entity_id and po.sku = k.sku
  left join public.v_product_cost_shopify sh
    on sh.company_entity_id = k.company_entity_id and sh.sku = k.sku
  left join public.products_master pm
    on pm.company_entity_id = k.company_entity_id and pm.sku = k.sku
  -- The company key is in this join as well as in RLS: a price reference from
  -- one tenant must never be able to judge another tenant's cost.
  left join public.product_price_ref pr
    on pr.company_entity_id = k.company_entity_id and pr.sku = k.sku
  left join lateral (
    select dd.* from public.product_cost_decisions dd
    where dd.company_entity_id = k.company_entity_id and dd.sku = k.sku
    order by dd.decided_at desc, dd.created_at desc
    limit 1
  ) d on true
  left join public.company_settings cs
    on cs.company_entity_id = k.company_entity_id
),
resolved as (
  select
    c.*,
    -- The ceiling a candidate must stay under. NULL where the SKU has not sold
    -- in the window, and then nothing is judged.
    (case when c.ticket_unit is null then null
          else c.ticket_unit * c.max_ratio end)                       as price_ceiling,
    a.src                                                             as auto_source,
    a.unit                                                            as auto_unit,
    rj.rejected_sources,
    p.plausible_count,
    p.plausible_max,
    p.plausible_min
  from candidates c
  -- First source in the workspace's own order that has a number AND whose
  -- number could be a cost.
  left join lateral (
    select t.p as src, v.unit
    from unnest(c.priority) with ordinality as t(p, ord)
    cross join lateral (
      select (case t.p
                when 'landed'  then c.landed_unit
                when 'fob'     then c.fob_unit
                when 'shopify' then c.shopify_unit
                when 'silo'    then c.silo_unit
              end) as unit
    ) v
    where v.unit is not null
      and (c.ticket_unit is null or v.unit < c.ticket_unit * c.max_ratio)
    order by t.ord
    limit 1
  ) a on true
  -- Every candidate the guard refused, whether or not the workspace's order
  -- would have reached it: the rail shows all four.
  left join lateral (
    select array_agg(x.src order by x.ord) as rejected_sources
    from (values
            ('landed',  1, c.landed_unit),
            ('fob',     2, c.fob_unit),
            ('shopify', 3, c.shopify_unit),
            ('silo',    4, c.silo_unit)
         ) x(src, ord, unit)
    where x.unit is not null
      and c.ticket_unit is not null
      and x.unit >= c.ticket_unit * c.max_ratio
  ) rj on true
  -- Agreement is about usable numbers. An impossible one is not a dissenting
  -- opinion, it is noise, and it is already named in rejected_sources.
  left join lateral (
    select count(*)::int as plausible_count, max(x.unit) as plausible_max, min(x.unit) as plausible_min
    from (values (c.landed_unit), (c.fob_unit), (c.shopify_unit), (c.silo_unit)) x(unit)
    where x.unit is not null
      and (c.ticket_unit is null or x.unit < c.ticket_unit * c.max_ratio)
  ) p on true
)
select
  r.company_entity_id,
  r.sku,
  r.landed_unit,
  r.fob_unit,
  r.shopify_unit,
  r.silo_unit,
  r.freight_included,
  r.po_name,
  r.po_order_date,
  r.shopify_currency,
  r.shopify_seen_at,
  r.shopify_shop_domain,
  r.decided_source,
  r.decided_unit,
  r.decided_at,
  r.decided_by,
  r.priority,
  -- A pick wins; otherwise the workspace's order over plausible candidates;
  -- otherwise there is no cost.
  case when r.decided_source is not null then r.decided_source else r.auto_source end as cost_source,
  case when r.decided_source is not null then r.decided_unit  else r.auto_unit   end as cost_unit,
  (r.decided_source is not null)                                     as cost_is_chosen,
  case
    when coalesce(r.plausible_count, 0) = 0 then 'none'
    when r.plausible_count = 1 then 'single'
    when (r.plausible_max - r.plausible_min)
           <= greatest(r.tol_abs, r.plausible_max * r.tol_pct / 100) then 'agree'
    else 'disagree'
  end                                                                as agreement,
  -- A pick goes stale rather than going quiet: if a candidate has moved past
  -- tolerance since the pick was made, the row asks to be looked at again.
  (
    r.decided_source is not null
    and (
         abs(coalesce(r.landed_unit, 0)  - coalesce(r.seen_landed, 0))
           > greatest(r.tol_abs, coalesce(r.landed_unit, 0)  * r.tol_pct / 100)
      or abs(coalesce(r.fob_unit, 0)     - coalesce(r.seen_fob, 0))
           > greatest(r.tol_abs, coalesce(r.fob_unit, 0)     * r.tol_pct / 100)
      or abs(coalesce(r.shopify_unit, 0) - coalesce(r.seen_shopify, 0))
           > greatest(r.tol_abs, coalesce(r.shopify_unit, 0) * r.tol_pct / 100)
      or abs(coalesce(r.silo_unit, 0)    - coalesce(r.seen_silo, 0))
           > greatest(r.tol_abs, coalesce(r.silo_unit, 0)    * r.tol_pct / 100)
    )
  )                                                                  as decision_stale,
  -- Everything below is new in 20261207183000, and is appended rather than
  -- slotted in: create or replace view may only ADD columns at the end, so a
  -- tidier order would have meant dropping the view and losing its grants.
  r.ticket_unit                                                      as price_ref,
  r.ticket_source                                                    as price_ref_source,
  r.ticket_last_day                                                  as price_ref_last_day,
  r.max_ratio                                                        as price_max_ratio,
  coalesce(r.rejected_sources, '{}'::text[])                         as rejected_sources,
  -- True only where a person's pick kept a cost the guard would have refused.
  -- Automatic resolution can never produce this.
  (
    r.price_ceiling is not null
    and (case when r.decided_source is not null then r.decided_unit else r.auto_unit end)
          >= r.price_ceiling
  )                                                                  as cost_above_price
from resolved r;

alter view public.v_product_cost set (security_invoker = true);

comment on view public.v_product_cost is
  'The cost of record per (company, sku): a person''s pick, else the workspace''s priority order over candidates that could be costs, else no cost. A candidate at or above ticket price x product_cost_max_price_ratio is refused and named in rejected_sources. Never imputed.';

revoke all on public.v_product_cost from anon;
grant select on public.v_product_cost to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Margin: report what was refused
-- ---------------------------------------------------------------------------
--
-- Neither function changes how COGS is summed -- the view has already decided
-- which cost is the cost of record, and that is the point of putting the guard
-- there rather than here. What changes is that a row can now say why it has no
-- cost, and the summary can count it.
--
-- The return columns change, so these are dropped and recreated rather than
-- replaced. Both keep their SECURITY INVOKER, STABLE and explicit company
-- filter; the grants are restated below.

drop function if exists public.product_margin_rows(date, date, text, text, text, int, int, text[]);
drop function if exists public.product_margin_summary(date, date, text[]);

create or replace function public.product_margin_rows(
  p_from         date,
  p_to           date,
  p_filter       text    default 'all',
  p_search       text    default null,
  p_sort         text    default 'net_sales',
  p_limit        int     default 200,
  p_offset       int     default 0,
  p_shop_domains text[]  default null
)
returns table (
  sku              text,
  product_title    text,
  units            numeric,
  net_sales        numeric,
  cost_unit        numeric,
  cost_source      text,
  cost_is_chosen   boolean,
  landed_unit      numeric,
  fob_unit         numeric,
  shopify_unit     numeric,
  silo_unit        numeric,
  freight_included boolean,
  agreement        text,
  decision_stale   boolean,
  decided_at       timestamptz,
  price_ref        numeric,
  rejected_sources text[],
  cost_above_price boolean,
  cogs             numeric,
  margin           numeric,
  margin_pct       numeric
)
language sql
stable
set search_path = public
as $$
  with sold as (
    select s.sku,
           sum(s.total_quantity_sold)::numeric as units,
           sum(s.total_net_sales)::numeric     as net_sales
    from public.sales_by_day s
    where s.day_date between p_from and p_to
      -- RLS already scopes this table, and the filter is here ANYWAY: the
      -- company key belongs in every join and filter of a cross-company
      -- table, so a future definer caller, or a read through the integration
      -- grant, cannot quietly total two tenants together.
      and s.company_entity_id = (select public.active_company_id())
      and s.sku is not null
      and btrim(s.sku) <> ''
      and (p_shop_domains is null or s.shop_domain = any (p_shop_domains))
    group by s.sku
  ),
  joined as (
    select
      sold.sku,
      coalesce(pm.product_title, sold.sku)                      as product_title,
      sold.units,
      sold.net_sales,
      c.cost_unit,
      coalesce(c.cost_source, 'none')                           as cost_source,
      coalesce(c.cost_is_chosen, false)                         as cost_is_chosen,
      c.landed_unit, c.fob_unit, c.shopify_unit, c.silo_unit,
      coalesce(c.freight_included, false)                       as freight_included,
      coalesce(c.agreement, 'none')                             as agreement,
      coalesce(c.decision_stale, false)                         as decision_stale,
      c.decided_at,
      c.price_ref,
      coalesce(c.rejected_sources, '{}'::text[])                as rejected_sources,
      coalesce(c.cost_above_price, false)                       as cost_above_price,
      case when c.cost_unit is null then null else sold.units * c.cost_unit end as cogs,
      case when c.cost_unit is null then null
           else sold.net_sales - sold.units * c.cost_unit end                   as margin,
      case when c.cost_unit is null or sold.net_sales = 0 then null
           else (sold.net_sales - sold.units * c.cost_unit) / sold.net_sales * 100 end as margin_pct
    from sold
    left join public.v_product_cost c
      on c.sku = sold.sku and c.company_entity_id = (select public.active_company_id())
    left join public.products_master pm
      on pm.sku = sold.sku and pm.company_entity_id = (select public.active_company_id())
  )
  select j.sku, j.product_title, j.units, j.net_sales, j.cost_unit, j.cost_source,
         j.cost_is_chosen, j.landed_unit, j.fob_unit, j.shopify_unit, j.silo_unit,
         j.freight_included, j.agreement, j.decision_stale, j.decided_at,
         j.price_ref, j.rejected_sources, j.cost_above_price,
         j.cogs, j.margin, j.margin_pct
  from joined j
  where (
          p_filter is null or p_filter = 'all'
          or (p_filter = 'no_cost'     and j.cost_unit is null)
          or (p_filter = 'disagree'    and j.agreement = 'disagree')
          or (p_filter = 'stale'       and j.decision_stale)
          or (p_filter = 'chosen'      and j.cost_is_chosen)
          or (p_filter = 'negative'    and j.margin is not null and j.margin < 0)
          -- Every SKU where a candidate could not be a cost, whether or not
          -- another source saved the row.
          or (p_filter = 'above_price' and coalesce(array_length(j.rejected_sources, 1), 0) > 0)
        )
    and (
          p_search is null or btrim(p_search) = ''
          or j.sku ilike '%' || btrim(p_search) || '%'
          or j.product_title ilike '%' || btrim(p_search) || '%'
        )
  order by
    case when p_sort = 'margin_pct' then j.margin_pct end desc nulls last,
    case when p_sort = 'margin'     then j.margin     end desc nulls last,
    case when p_sort = 'units'      then j.units      end desc nulls last,
    case when p_sort = 'gap'
         then greatest(coalesce(j.landed_unit, 0), coalesce(j.fob_unit, 0),
                       coalesce(j.shopify_unit, 0), coalesce(j.silo_unit, 0))
            - least(coalesce(j.landed_unit, 1e9), coalesce(j.fob_unit, 1e9),
                    coalesce(j.shopify_unit, 1e9), coalesce(j.silo_unit, 1e9))
         end desc nulls last,
    j.net_sales desc nulls last,
    j.sku
  limit greatest(1, least(coalesce(p_limit, 200), 1000))
  offset greatest(0, coalesce(p_offset, 0));
$$;

create or replace function public.product_margin_summary(
  p_from         date,
  p_to           date,
  p_shop_domains text[] default null
)
returns table (
  skus_sold        bigint,
  net_sales        numeric,
  costed_skus      bigint,
  costed_net_sales numeric,
  cogs             numeric,
  margin           numeric,
  margin_pct       numeric,
  costed_pct       numeric,
  no_cost_skus     bigint,
  disagree_skus    bigint,
  stale_skus       bigint,
  chosen_skus      bigint,
  negative_skus    bigint,
  above_price_skus bigint,
  -- Of those, the ones a person KEPT by choosing them: their cost is above
  -- the selling price and is in use, so "above price" and "not used" are not
  -- the same count and the page must not say they are.
  above_price_kept_skus bigint
)
language sql
stable
set search_path = public
as $$
  with sold as (
    select s.sku,
           sum(s.total_quantity_sold)::numeric as units,
           sum(s.total_net_sales)::numeric     as net_sales
    from public.sales_by_day s
    where s.day_date between p_from and p_to
      -- RLS already scopes this table, and the filter is here ANYWAY: the
      -- company key belongs in every join and filter of a cross-company
      -- table, so a future definer caller, or a read through the integration
      -- grant, cannot quietly total two tenants together.
      and s.company_entity_id = (select public.active_company_id())
      and s.sku is not null
      and btrim(s.sku) <> ''
      and (p_shop_domains is null or s.shop_domain = any (p_shop_domains))
    group by s.sku
  ),
  joined as (
    select sold.sku, sold.units, sold.net_sales,
           c.cost_unit,
           coalesce(c.cost_is_chosen, false) as cost_is_chosen,
           coalesce(c.agreement, 'none')     as agreement,
           coalesce(c.decision_stale, false) as decision_stale,
           coalesce(array_length(c.rejected_sources, 1), 0) > 0 as any_refused,
           coalesce(c.cost_above_price, false) as cost_above_price,
           case when c.cost_unit is null then null else sold.units * c.cost_unit end as cogs
    from sold
    left join public.v_product_cost c
      on c.sku = sold.sku and c.company_entity_id = (select public.active_company_id())
  )
  select
    count(*)::bigint                                                      as skus_sold,
    coalesce(sum(j.net_sales), 0)                                         as net_sales,
    count(*) filter (where j.cost_unit is not null)::bigint               as costed_skus,
    coalesce(sum(j.net_sales) filter (where j.cost_unit is not null), 0)  as costed_net_sales,
    coalesce(sum(j.cogs), 0)                                              as cogs,
    coalesce(sum(j.net_sales) filter (where j.cost_unit is not null), 0)
      - coalesce(sum(j.cogs), 0)                                          as margin,
    case when coalesce(sum(j.net_sales) filter (where j.cost_unit is not null), 0) = 0 then null
         else (coalesce(sum(j.net_sales) filter (where j.cost_unit is not null), 0)
                 - coalesce(sum(j.cogs), 0))
              / sum(j.net_sales) filter (where j.cost_unit is not null) * 100 end as margin_pct,
    case when coalesce(sum(j.net_sales), 0) = 0 then null
         else coalesce(sum(j.net_sales) filter (where j.cost_unit is not null), 0)
              / sum(j.net_sales) * 100 end                                as costed_pct,
    count(*) filter (where j.cost_unit is null)::bigint                   as no_cost_skus,
    count(*) filter (where j.agreement = 'disagree')::bigint              as disagree_skus,
    count(*) filter (where j.decision_stale)::bigint                      as stale_skus,
    count(*) filter (where j.cost_is_chosen)::bigint                      as chosen_skus,
    count(*) filter (where j.cost_unit is not null
                       and j.net_sales - j.cogs < 0)::bigint              as negative_skus,
    count(*) filter (where j.any_refused)::bigint                         as above_price_skus,
    count(*) filter (where j.cost_above_price)::bigint                    as above_price_kept_skus
  from joined j;
$$;

revoke all on function public.product_margin_rows(date, date, text, text, text, int, int, text[]) from public, anon;
revoke all on function public.product_margin_summary(date, date, text[]) from public, anon;
grant execute on function public.product_margin_rows(date, date, text, text, text, int, int, text[]) to authenticated;
grant execute on function public.product_margin_summary(date, date, text[]) to authenticated;

-- Company stamp backstop. The trigger only fills company_entity_id when it is
-- NULL, so the cross-tenant refresh above -- which always supplies it -- is
-- unaffected; a hand-written insert that forgot it is not.
select public.attach_stamp_company_entity_id_triggers();

-- Ask SILO's schema map, so the new columns are askable the day this lands.
select public.refresh_chat_schema_catalog();
