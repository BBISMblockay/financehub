-- 20261222000000 -- Ad spend at PRODUCT grain for EVERY platform, in one table.
--
-- Yesterday's 20261221050000 added meta_product_performance_daily for Meta
-- alone. Google Shopping was measured the same day and wants exactly the same
-- shape, and Snapchat already returns breakdowns the sync discards, so Blake
-- chose one table over a second one while Meta's was a day old:
-- "one shared table for Google and Meta, with a platform column".
--
-- WHAT WAS MEASURED ON A LIVE GOOGLE ADS ACCOUNT before this was written
-- (customer 7373491765, 2026-11-21..12-20, read-only probe, PRs #1902-#1905):
--   * $68,396 of $194,609 account spend (35%) carries a product. SEARCH
--     ($93,424) returns nothing under the segment and never will; the product
--     view covers Shopping, Performance Max and Demand Gen.
--   * segments.product_item_id is REFUSED on the campaign resource
--     (PROHIBITED_SEGMENT_IN_SELECT_OR_WHERE_CLAUSE), so it must be a separate
--     query against shopping_performance_view -- a third call, as Meta needed.
--   * Google's item id is "shopify_us_<shopifyProductId>_<shopifyVariantId>".
--     All 833 product ids parsed out of one account's ids matched
--     shopify_product_skus: a 100% hit rate, cleaner than Meta's comma-split
--     "<variant id>, <title>".
--   * 539 ids (4%, $2,729) are bare 19-20 digit numbers that match nothing.
--     They carry real titles, but each of those titles exists in SILO under up
--     to ELEVEN different product ids across as many shop domains, so matching
--     on title would charge one shop's spend to another shop's product. They
--     are KEPT with a null product id, never guessed at -- money is never
--     silently dropped and never misattributed.
--
-- NEVER REPORT SPEND PER VARIANT. Meta charges a catalog ad's spend to
-- whichever size rendered (89% of one product's spend landed on XL alone), and
-- Google's feed is per variant too. The variant id is stored because it is a
-- join key; everything a person reads rolls to the PRODUCT.
--
-- Written by the nightly ad-platforms sync (service role); read-only to
-- clients, scoped to the active company like every marketing table.

create table if not exists public.ad_product_performance_daily (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  connection_id uuid references public.ad_platform_connections(id) on delete set null,
  -- 'meta_ads', 'google_ads', and whatever comes next. The whole point of the
  -- table: a new platform is a sync function and a value here, never another
  -- copy of this shape.
  platform text not null,
  account_id text,
  day_date date not null,
  campaign_id text,
  campaign_name text,
  -- The platform's own product id, verbatim, so a row is always traceable to
  -- what the platform said. Meta: "<variant id>, <title>". Google: the
  -- Merchant Center item id.
  product_ref text not null,
  -- The numeric Shopify ids parsed out of product_ref, or NULL when it is not
  -- one. Never guessed at. Google supplies both halves; Meta supplies only the
  -- variant, which is why both columns exist and either may be null.
  product_id text,
  product_variant_id text,
  -- What the platform's catalog called it that day. Nothing JOINS on this: the
  -- catalog's wording drifts from Shopify's. It is what to show when no id
  -- matches a product SILO has synced.
  product_label text,
  impressions bigint not null default 0,
  clicks bigint not null default 0,
  spend numeric(14,2) not null default 0,
  conversions numeric(14,2) not null default 0,
  conversion_value numeric(14,2) not null default 0,
  -- Identity only: metrics are excluded so a platform's restated numbers
  -- update in place.
  row_hash text not null unique,
  source text not null default 'ads_api',
  synced_at timestamptz not null default now(),
  sync_batch_id text
);

create index if not exists idx_ad_product_perf_co_day
  on public.ad_product_performance_daily (company_entity_id, day_date);
create index if not exists idx_ad_product_perf_co_plat_day
  on public.ad_product_performance_daily (company_entity_id, platform, day_date);
create index if not exists idx_ad_product_perf_co_variant_day
  on public.ad_product_performance_daily (company_entity_id, product_variant_id, day_date);
create index if not exists idx_ad_product_perf_co_product_day
  on public.ad_product_performance_daily (company_entity_id, product_id, day_date);

-- Carry Meta's day-old rows across, then retire its table. The copy runs
-- BEFORE the drop in the same transaction (the applier's single request is one
-- transaction), so a failed copy leaves yesterday's table untouched rather
-- than losing it. row_hash is already unique per Meta row, so re-running this
-- migration after the table is gone is a no-op rather than a duplicate.
do $$
begin
  if to_regclass('public.meta_product_performance_daily') is not null then
    insert into public.ad_product_performance_daily (
      company_entity_id, connection_id, platform, account_id, day_date,
      campaign_id, campaign_name, product_ref, product_id, product_variant_id,
      product_label, impressions, clicks, spend, conversions, conversion_value,
      row_hash, source, synced_at, sync_batch_id
    )
    select
      m.company_entity_id, m.connection_id, 'meta_ads', m.account_id, m.day_date,
      m.campaign_id, m.campaign_name, m.product_ref, null, m.product_variant_id,
      m.product_label, m.impressions, m.clicks, m.spend, m.conversions, m.conversion_value,
      m.row_hash, m.source, m.synced_at, m.sync_batch_id
    from public.meta_product_performance_daily m
    on conflict (row_hash) do nothing;

    -- cascade takes meta_product_performance_v with it; it is recreated below
    -- over the new table, with the same columns, so its readers do not change.
    drop table public.meta_product_performance_daily cascade;
  end if;
end $$;

alter table public.ad_product_performance_daily enable row level security;
revoke all on public.ad_product_performance_daily from public, anon;
grant select on public.ad_product_performance_daily to authenticated;

drop policy if exists ad_product_performance_daily_active_select on public.ad_product_performance_daily;
create policy ad_product_performance_daily_active_select
  on public.ad_product_performance_daily for select
  to authenticated
  using (company_entity_id = public.active_company_id());

-- One spend row with the product it belongs to, for every platform.
-- security_invoker, so RLS on the base table is the tenant boundary here too.
--
-- READ IT AS A SIGNED-IN USER, NOT AS THE SERVICE ROLE. The catalogue passes
-- below are de-duplicated over whatever rows the reader can see: under RLS
-- that is one company (measured on production, 311 ms for 65,030 rows), and
-- without RLS it is every company at once -- the same explain, run as the
-- service role, had not finished after a minute. A report or a sync that needs
-- these rows reads the base table with its own company filter.
drop view if exists public.ad_product_performance_v;
create view public.ad_product_performance_v
with (security_invoker = true) as
select
  p.company_entity_id,
  p.platform,
  p.day_date,
  p.account_id,
  p.campaign_id,
  p.campaign_name,
  p.product_ref,
  p.product_variant_id,
  -- The product id the platform supplied, else the one its variant resolves
  -- to. Google gives the first, Meta only ever the second.
  coalesce(pp.shopify_product_id, s.shopify_product_id) as shopify_product_id,
  coalesce(pp.shop_domain, s.shop_domain) as shop_domain,
  coalesce(pp.sku, s.sku) as sku,
  -- Shopify's title where SILO knows the product, else what the platform
  -- called it.
  coalesce(pp.product_title, s.product_title, p.product_label) as product_title,
  s.variant_title,
  p.product_label,
  p.impressions,
  p.clicks,
  p.spend,
  p.conversions,
  p.conversion_value
from public.ad_product_performance_daily p
left join (
  -- ONE DE-DUPLICATED PASS OVER THE CATALOGUE, hash-joined -- deliberately not
  -- a per-row LATERAL, and deliberately not a lookup per id.
  --
  -- Measured on production: shopify_product_skus has no index leading with the
  -- variant id or the product id without shop_domain
  -- (UNIQUE (company_entity_id, shop_domain, shopify_variant_id) and
  -- (company_entity_id, shop_domain, shopify_product_id)), so every such
  -- lookup walks all of a company's shops: 865 ms COLD for ten product ids,
  -- and a lateral of 5,000 variant probes hits the 8s authenticated timeout.
  -- Three read-only probe runs died on exactly that before this was written.
  --
  -- DISTINCT ON keeps the 1:1 a lateral gave: an id is unique within a shop,
  -- but a duplicated catalogue row would otherwise multiply the SPEND across
  -- every product it touched.
  select distinct on (company_entity_id, shopify_variant_id)
         company_entity_id, shopify_variant_id, shopify_product_id, shop_domain,
         sku, product_title, variant_title
    from public.shopify_product_skus
   where shopify_variant_id is not null
   order by company_entity_id, shopify_variant_id, last_seen_at desc nulls last, id
) s on s.company_entity_id = p.company_entity_id
   and s.shopify_variant_id = p.product_variant_id
left join (
  select distinct on (company_entity_id, shopify_product_id)
         company_entity_id, shopify_product_id, shop_domain, sku, product_title
    from public.shopify_product_skus
   where shopify_product_id is not null
   order by company_entity_id, shopify_product_id, last_seen_at desc nulls last, id
) pp on pp.company_entity_id = p.company_entity_id
    and pp.shopify_product_id = p.product_id;

revoke all on public.ad_product_performance_v from public, anon;
grant select on public.ad_product_performance_v to authenticated;

-- Kept so nothing that reads Meta's view has to change, and so a workspace
-- mid-deploy keeps working. Same columns as 20261221050000 gave it.
drop view if exists public.meta_product_performance_v;
create view public.meta_product_performance_v
with (security_invoker = true) as
select company_entity_id, day_date, account_id, campaign_id, campaign_name,
       product_ref, product_variant_id, shopify_product_id, shop_domain, sku,
       product_title, variant_title, product_label, impressions, clicks, spend,
       conversions, conversion_value
  from public.ad_product_performance_v
 where platform = 'meta_ads';

revoke all on public.meta_product_performance_v from public, anon;
grant select on public.meta_product_performance_v to authenticated;

-- Ranked products for a window: every platform's spend beside the product's
-- OWN sales.
--
-- Why a function and not a view: the sales half has to be read for the same
-- window, and a view cannot be told one. SECURITY INVOKER, so every read
-- inside it is still the caller's, scoped by RLS to their active company.
--
-- platform_spend is a jsonb object ({"meta_ads": 8524.98, "google_ads": 311.4})
-- rather than one column per platform, so a new platform needs no migration
-- and no page change -- which is the same reason the table has a platform
-- column at all.
--
-- net_sales/units_sold are SILO's own numbers from sales_by_day, joined on the
-- SKUs of the product. What the PLATFORMS say they earned is returned ONLY as
-- platform_claimed, per platform, and never as a total: each credits a product
-- that appeared in its own ad, and two platforms count the same order.
drop function if exists public.ad_product_spend(date, date, integer);
create function public.ad_product_spend(p_start date, p_end date, p_limit integer default 200)
returns table (
  shopify_product_id text,
  product_title text,
  product_type text,
  variants integer,
  spend numeric,
  platform_spend jsonb,
  impressions bigint,
  clicks bigint,
  -- There is NO combined claim column, on purpose. Impressions and clicks add
  -- across platforms; a claim does not -- each platform credits a product that
  -- appeared in its own ad, so one $100 order claimed by two platforms would
  -- read as $200. The claim is returned per platform and nowhere else, so no
  -- consumer of this RPC can read a total that cannot be true.
  platform_claimed jsonb,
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
  -- Every row of the window, already carrying the product it belongs to.
  --
  -- A row that resolved to a Shopify product groups on THAT, so every platform
  -- and every account buying it is one row. A row that did not resolve groups
  -- on the platform, the account and the platform's own product_ref, which is
  -- the same identity the writer's row_hash keeps: two connected accounts can
  -- each use the same bare feed item id for different products, and rolling
  -- those together would merge two products' spend under one of their titles.
  rows_in as (
    select
      v.shopify_product_id,
      coalesce(
        v.shopify_product_id,
        'unmatched:' || v.platform || ':' || coalesce(v.account_id, '-') || ':' || v.product_ref
      ) as group_key,
      v.platform, v.product_title, v.product_variant_id, v.product_ref,
      v.spend, v.impressions, v.clicks, v.conversion_value
    from public.ad_product_performance_v v, span
    where v.day_date between span.d0 and span.d1
  ),
  -- Spend rolled to the product. A row no platform could tie to a product
  -- keeps its own identity rather than vanishing.
  spend_rows as (
    select
      r.shopify_product_id,
      r.group_key,
      max(r.product_title) as product_title,
      count(distinct coalesce(r.product_variant_id, r.product_ref)) as variants,
      sum(r.spend) as spend,
      sum(r.impressions) as impressions,
      sum(r.clicks) as clicks
    from rows_in r
    group by 1, 2
  ),
  by_platform as (
    select r.group_key,
           jsonb_object_agg(r.platform, r.spend) as platform_spend,
           jsonb_object_agg(r.platform, r.claimed) as platform_claimed
      from (select group_key, platform,
                   round(sum(spend)::numeric, 2) as spend,
                   round(sum(conversion_value)::numeric, 2) as claimed
              from rows_in group by 1, 2) r
     group by 1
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
    coalesce(bp.platform_spend, '{}'::jsonb),
    t.impressions,
    t.clicks,
    coalesce(bp.platform_claimed, '{}'::jsonb),
    coalesce(sa.units_sold, 0)::bigint,
    coalesce(sa.net_sales, 0)
  from top_rows t
  left join by_platform bp on bp.group_key = t.group_key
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
-- holds in its own right -- the hole 20261218 had to close twice on
-- mfa_requirement_status, and again on meta_product_spend. Without this line a
-- signed-out caller could run this function; the verify fragment fails if the
-- line is ever dropped.
revoke all on function public.ad_product_spend(date, date, integer) from public, anon;
grant execute on function public.ad_product_spend(date, date, integer) to authenticated;

-- Yesterday's function is gone: its one caller moves to ad_product_spend() in
-- the same PR, and leaving a second ranking function behind is how two
-- versions of the same number start disagreeing.
drop function if exists public.meta_product_spend(date, date, integer);

select public.attach_stamp_company_entity_id_triggers();

-- Ask SILO's map of the schema, so the new table and both views are
-- answerable. Guarded: the function exists on production, not in the test
-- harness that applies this file to an empty database.
do $$
begin
  if to_regprocedure('public.refresh_chat_schema_catalog()') is not null then
    perform public.refresh_chat_schema_catalog();
  end if;
end $$;
