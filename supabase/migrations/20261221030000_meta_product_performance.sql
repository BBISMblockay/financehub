-- 20261221030000 -- Meta spend at PRODUCT grain, and the product's real sales beside it.
--
-- Asked for 2026-12-21: "in Meta you can see which individual products our
-- PLA/catalog ads are pushing (breakdowns=product_id) ... we want to tie that
-- to our product sales so we know where our marketing dollars are actually
-- going." Nothing product-level was coming through: the Meta sync asked for
-- no breakdown at all, so ad grain was the floor.
--
-- Measured against a live ad account before this was written, last 30 days:
--   * 58% of account spend carries a product attribution; the other 42% is
--     non-catalog ads, which return NOTHING under this breakdown. That is why
--     this is a SEPARATE request and a separate table -- folding it into the
--     ad-level call would undercount spend.
--   * Meta returns product_id as "<shopify variant id>, <product title>", one
--     string. 118 of 120 sampled ids joined straight to shopify_product_skus.
--     The rest are collection "tile card" pseudo-ids (hex, or short
--     alphanumerics) from collection ads -- under 1% of spend. They are KEPT,
--     with product_variant_id null, so the money is never silently dropped.
--   * The grain is CAMPAIGN x product x day, not ad x product x day. Both were
--     measured on the same day and tie out to the cent ($7,951), and campaign
--     grain is less than half the rows (1,469 vs 3,334 a day).
--
-- NEVER REPORT SPEND PER VARIANT. Meta charges a catalog ad's spend to
-- whichever size it rendered: on one real product 89% of the spend landed on
-- XL alone. That is a feed artifact, not demand. The variant id is stored
-- because it is the join key; everything a person reads rolls to the PRODUCT
-- (meta_product_spend below).
--
-- Written by the nightly ad-platforms sync (service role); read-only to
-- clients, scoped to the active company like every marketing table.

create table if not exists public.meta_product_performance_daily (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  connection_id uuid references public.ad_platform_connections(id) on delete set null,
  account_id text,
  day_date date not null,
  campaign_id text,
  campaign_name text,
  -- Meta's product_id verbatim, so a row is always traceable to what it said.
  product_ref text not null,
  -- The numeric Shopify variant id parsed out of product_ref, or NULL when
  -- product_ref is not one (a collection tile card). Never guessed at.
  product_variant_id text,
  -- The title half of product_ref, as Meta's catalog held it that day. The
  -- catalog's own wording can drift from Shopify's, so nothing JOINS on this;
  -- it is what to show when the variant id matches no product SILO has synced.
  product_label text,
  impressions bigint not null default 0,
  clicks bigint not null default 0,
  spend numeric(14,2) not null default 0,
  conversions numeric(14,2) not null default 0,
  conversion_value numeric(14,2) not null default 0,
  -- Identity only, exactly as meta_ad_performance_daily does it: metrics are
  -- excluded so Meta's restated numbers update in place.
  row_hash text not null unique,
  source text not null default 'meta_ads_api',
  synced_at timestamptz not null default now(),
  sync_batch_id text
);

create index if not exists idx_meta_product_perf_co_day
  on public.meta_product_performance_daily (company_entity_id, day_date);
create index if not exists idx_meta_product_perf_co_variant_day
  on public.meta_product_performance_daily (company_entity_id, product_variant_id, day_date);

alter table public.meta_product_performance_daily enable row level security;
revoke all on public.meta_product_performance_daily from public, anon;
grant select on public.meta_product_performance_daily to authenticated;

drop policy if exists meta_product_performance_daily_active_select on public.meta_product_performance_daily;
create policy meta_product_performance_daily_active_select
  on public.meta_product_performance_daily for select
  to authenticated
  using (company_entity_id = public.active_company_id());

-- One spend row with the product it belongs to. security_invoker, so RLS on
-- the base table is the tenant boundary here too.
drop view if exists public.meta_product_performance_v;
create view public.meta_product_performance_v
with (security_invoker = true) as
select
  p.company_entity_id,
  p.day_date,
  p.account_id,
  p.campaign_id,
  p.campaign_name,
  p.product_ref,
  p.product_variant_id,
  s.shopify_product_id,
  s.shop_domain,
  s.sku,
  -- Shopify's title where SILO knows the product, else what Meta called it.
  coalesce(s.product_title, p.product_label) as product_title,
  s.variant_title,
  p.product_label,
  p.impressions,
  p.clicks,
  p.spend,
  p.conversions,
  p.conversion_value
from public.meta_product_performance_daily p
left join (
  -- ONE DE-DUPLICATED PASS OVER THE CATALOGUE, hash-joined -- deliberately not
  -- a per-row LATERAL, which is what this was first written as.
  --
  -- The only index on shopify_product_skus that leads with the variant id is
  -- UNIQUE (company_entity_id, shop_domain, shopify_variant_id), and a lookup
  -- that does not know shop_domain cannot use it: measured on production, a
  -- lateral of 5,000 probes hit the 8s statement timeout, and a 30-day window
  -- is nearer 45,000. The same 260,000 probes against this subquery finish
  -- well inside it. (Changing the join is cheaper than adding an index to a
  -- table this migration does not own.)
  --
  -- DISTINCT ON keeps the 1:1 the lateral gave: a variant id is unique within
  -- a shop, but a duplicated catalogue row would otherwise multiply the SPEND
  -- on every product it touched.
  select distinct on (company_entity_id, shopify_variant_id)
         company_entity_id, shopify_variant_id, shopify_product_id, shop_domain,
         sku, product_title, variant_title
    from public.shopify_product_skus
   where shopify_variant_id is not null
   order by company_entity_id, shopify_variant_id, last_seen_at desc nulls last, id
) s on s.company_entity_id = p.company_entity_id
   and s.shopify_variant_id = p.product_variant_id;

revoke all on public.meta_product_performance_v from public, anon;
grant select on public.meta_product_performance_v to authenticated;

-- Ranked products for a window: Meta's spend beside the product's OWN sales.
--
-- Why a function and not a view: the sales half has to be read for the same
-- window, and a view cannot be told one. SECURITY INVOKER, so every read
-- inside it is still the caller's, scoped by RLS to their active company.
--
-- net_sales/units_sold are SILO's own numbers from sales_by_day, joined on the
-- SKUs of the product -- not Meta's claim, which is also returned
-- (meta_conversion_value) so the two can be read side by side. They diverge:
-- Meta credits a product that appeared in the ad, whoever bought what.
drop function if exists public.meta_product_spend(date, date, integer);
create function public.meta_product_spend(p_start date, p_end date, p_limit integer default 200)
returns table (
  shopify_product_id text,
  product_title text,
  product_type text,
  variants integer,
  spend numeric,
  impressions bigint,
  clicks bigint,
  meta_conversion_value numeric,
  units_sold bigint,
  net_sales numeric
)
language sql
stable
security invoker
set search_path = ''
as $fn$
  with span as (
    select least(p_start, p_end) as d0, greatest(p_start, p_end) as d1,
           greatest(1, least(coalesce(p_limit, 200), 1000)) as n
  ),
  -- Spend rolled to the product. A row Meta could not tie to a product
  -- (collection tile cards) keeps its own identity rather than vanishing.
  spend_rows as (
    select
      v.shopify_product_id,
      coalesce(v.shopify_product_id, 'unmatched:' || v.product_ref) as group_key,
      max(v.product_title) as product_title,
      count(distinct coalesce(v.product_variant_id, v.product_ref)) as variants,
      sum(v.spend) as spend,
      sum(v.impressions) as impressions,
      sum(v.clicks) as clicks,
      sum(v.conversion_value) as meta_conversion_value
    from public.meta_product_performance_v v, span
    where v.day_date between span.d0 and span.d1
    group by 1, 2
  ),
  top_rows as (
    select * from spend_rows order by spend desc limit (select n from span)
  ),
  -- Only the SKUs of the products that made the cut, so the sales read stays
  -- proportional to what is shown rather than to the whole catalogue.
  skus as (
    select distinct t.group_key, k.sku
      from top_rows t
      join public.shopify_product_skus k
        on k.shopify_product_id = t.shopify_product_id
     where t.shopify_product_id is not null
       and k.sku is not null and k.sku <> ''
  ),
  sales as (
    select s.group_key,
           sum(d.total_quantity_sold)::bigint as units_sold,
           sum(d.total_net_sales) as net_sales
      from skus s
      join public.sales_by_day d on d.sku = s.sku
      cross join span
     where d.day_date between span.d0 and span.d1
     group by 1
  )
  select
    t.shopify_product_id,
    t.product_title,
    m.product_type,
    t.variants::integer,
    t.spend,
    t.impressions,
    t.clicks,
    t.meta_conversion_value,
    coalesce(sa.units_sold, 0)::bigint,
    coalesce(sa.net_sales, 0)
  from top_rows t
  left join sales sa on sa.group_key = t.group_key
  left join lateral (
    select pm.product_type
      from public.products_master pm
     where pm.shopify_product_id = t.shopify_product_id
       and pm.product_type is not null
     limit 1
  ) m on true
  order by t.spend desc
$fn$;

-- anon is named EXPLICITLY. Supabase's default privileges grant EXECUTE on new
-- functions to anon, and `revoke ... from public` does NOT reach a grant anon
-- holds in its own right -- the same hole 20261218 had to close twice on
-- mfa_requirement_status. Without this line a signed-out caller could run this
-- function; its own verify fragment fails if the line is ever dropped.
revoke all on function public.meta_product_spend(date, date, integer) from public, anon;
grant execute on function public.meta_product_spend(date, date, integer) to authenticated;

select public.attach_stamp_company_entity_id_triggers();
