-- Marketing MER: let a day filter reach the tables.
--
-- MEASURED 2026-12-08 on production as `authenticated`, with a profile whose
-- active company is the biggest tenant, which is how /v2/marketing-overview.html
-- runs it -- 90 days, the page's own column list:
--
--     v_marketing_mer_daily, before   16,922 ms   (1,280,685 sales rows read)
--     v_marketing_mer_daily, after       250 ms   (   97,795 sales rows read)
--
-- WHY. The view FULL OUTER JOINs a spend aggregate to an online-revenue
-- aggregate, and its day_date is `coalesce(sp.day_date, r.day_date)`. A filter
-- on that output column cannot be pushed through a full join -- either side may
-- be the NULL one -- so the planner applied it ABOVE the join:
--
--     Hash Full Join … Filter: (COALESCE(day_date, r.day_date) >= …)
--       Rows Removed by Filter: 2688
--       -> HashAggregate (Group Key: s.day_date)
--            -> Index Only Scan … sales_by_day  (actual rows=1280685)
--
-- Every read aggregated the WHOLE history of sales_by_day for that workspace,
-- then threw away all but 90 days of the result. 16.9 s against an 8 s
-- `authenticated` statement_timeout, so this read was only ever one busy moment
-- from cancelling.
--
-- THE FIX IS THE SHAPE, not an index, not a cache. The same two sides are
-- UNION ALL'd and aggregated once, so day_date is a real grouping column of a
-- plain aggregate: the planner pushes a qual on a grouping key down into each
-- branch, and both become index conditions --
--
--     Index Cond: (company_entity_id = … AND day_date >= …)
--
-- on `idx_marketing_kpis_daily_co_day` and `sales_by_day_co_day_cover_idx`.
-- A consumer that asks for no day range still reads everything, as before.
--
-- IDENTICAL ROWS, proved on production before this was written: across every
-- company and all history, the old definition and this one return 4,758 rows
-- each, with `except` empty in both directions. The column names, order and
-- types are unchanged (`create or replace view` would refuse otherwise), the
-- zero-fill is unchanged, and a (company, day) present on only one side still
-- appears -- which is what the full join was for, and what a UNION ALL plus
-- GROUP BY does by construction.
--
-- Nothing else changes: no new table, no new grant, and no page edit --
-- /v2/marketing-overview.html reads the same name, the same columns, with the
-- same filter.

create or replace view public.v_marketing_mer_daily
with (security_invoker = true) as
select
  t.company_entity_id,
  t.day_date,
  -- The coalesce keeps a (company, day) that exists on only one side reporting
  -- 0 rather than NULL, exactly as the full join's coalesce did. sum() over a
  -- branch that contributed only zeros is 0, so these never see NULL in
  -- practice; they are kept because the column types and the contract are
  -- "0, not NULL" and a reader divides by ad_spend.
  coalesce(sum(t.ad_spend), 0)                     as ad_spend,
  coalesce(sum(t.platform_conversions), 0)         as platform_conversions,
  coalesce(sum(t.platform_conv_value), 0)          as platform_conv_value,
  coalesce(sum(t.online_net_sales), 0)             as online_net_sales,
  -- sum(bigint) is numeric in PostgreSQL; the column was and stays bigint.
  coalesce(sum(t.online_order_lines), 0)::bigint   as online_order_lines
from (
  -- Blended paid spend: ad platforms only, GA4 excluded (it is directional,
  -- not billed).
  select
    k.company_entity_id,
    k.day_date,
    k.spend::numeric            as ad_spend,
    k.conversions::numeric      as platform_conversions,
    k.conversion_value::numeric as platform_conv_value,
    0::numeric                  as online_net_sales,
    0::bigint                   as online_order_lines
  from public.marketing_kpis_daily k
  where k.platform <> 'ga4'

  union all

  -- Shopify ONLINE net revenue. Both sides are ledgers -- platforms bill what
  -- was spent, Shopify records actual orders -- so online_net_sales / ad_spend
  -- is a true MER, immune to platform attribution inflation. Channel-level
  -- credit stays in marketing_kpis_daily (platform-attributed) and GA4 rows.
  --
  -- sales_by_day.location_tag is written by the Shopify sync as
  -- slugify(location_code || location_name) (see shopify-sync-core.mjs), so the
  -- join applies the same slugification to the locations side -- a raw
  -- location_code match only works when the code already happens to be
  -- slug-form.
  --
  -- sales_by_day is one row per ORDER LINE (order x SKU; total_orders = 1 on
  -- sale rows), so online_order_lines counts lines, not distinct orders (~2.8
  -- SKUs per order baseline, ~6x during sales). True order counts are not
  -- derivable from this table's grain -- named accordingly.
  select
    s.company_entity_id,
    s.day_date,
    0::numeric,
    0::numeric,
    0::numeric,
    s.total_net_sales::numeric,
    s.total_orders::bigint
  from public.sales_by_day s
  join public.locations l
    on l.company_entity_id = s.company_entity_id
   and l.store_type = 'online'
   -- slugify(), in SQL: lowercase, non-alphanumeric runs → '_', trim '_'
   and nullif(btrim(regexp_replace(lower(coalesce(nullif(l.location_code, ''), l.location_name)), '[^a-z0-9]+', '_', 'g'), '_'), '')
       = s.location_tag
) t (
  company_entity_id, day_date, ad_spend, platform_conversions,
  platform_conv_value, online_net_sales, online_order_lines
)
group by t.company_entity_id, t.day_date;

-- MEASURED on production 2026-12-08: this view's ACL is
-- `{postgres=…,anon=…,authenticated=…,service_role=…}` -- `anon` has held
-- SELECT since 20260810230000, which granted nothing and so took Supabase's
-- defaults, and `create or replace view` keeps an existing relation's ACL. No
-- row reaches `anon` through it (it is security_invoker, and the policies under
-- it answer the caller), but every comparable view in this schema revokes anon
-- by hand, the drift fragment beside this file says CRITICAL when it has not
-- been, and a public role holding SELECT on a revenue view is not a thing to
-- leave to a default. Revoked here; the two roles that read it are granted by
-- name, idempotently.
-- The same default also handed `authenticated` and `service_role` the whole
-- `arwdDxtm` set, which is why this revokes from them too before granting back
-- the one privilege they use. DML on an aggregate view is rejected anyway, so
-- nothing is being taken away -- what changes is that reading this file tells
-- the truth about the ACL.
revoke all on public.v_marketing_mer_daily from public, anon, authenticated, service_role;
grant select on public.v_marketing_mer_daily to authenticated, service_role;

comment on view public.v_marketing_mer_daily is
  'Blended paid ad spend (marketing_kpis_daily, ad platforms only -- GA4 '
  'excluded) beside Shopify ONLINE net revenue (sales_by_day rows whose '
  'location is store_type = ''online''), per company per day. A day present on '
  'only one side still appears, with 0 on the other. Shaped as UNION ALL plus '
  'GROUP BY, not a FULL OUTER JOIN, so a filter on day_date reaches both base '
  'tables as an index condition: 16,922 ms to 250 ms for 90 days on the biggest '
  'tenant (20261208110000).';
