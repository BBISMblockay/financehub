// Generated from production 2026-12-04: the seven system reports as they were
// BEFORE 20261204215000, so the test can prove the rewritten SQL returns the
// same rows. Do not edit by hand.
export const PRE_ROLLUP_REPORTS = [
  {
    key: "daily_sales",
    id: "5110de50-0000-4000-a000-000000000001",
    title: "Daily Sales",
    parameters: "[{\"key\": \"date_from\", \"type\": \"date\", \"label\": \"From\", \"default\": \"today-60d\", \"date_basis\": \"company\"}, {\"key\": \"date_to\", \"type\": \"date\", \"label\": \"Through\", \"default\": \"today-1d\", \"date_basis\": \"company\"}]",
    queries: [
      "with sales as materialized (\r\n select day_date, sum(total_net_sales) net_sales, sum(total_quantity_sold) units_sold\r\n from sales_by_day_verification_v where day_date between {{date_from}} and {{date_to}} group by 1\r\n), ord as materialized (\r\n select (shopify_processed_at at time zone (select public.silo_business_timezone()))::date day_date, count(*) orders\r\n from shopify_orders_v where shopify_processed_at >= ({{date_from}}::timestamp at time zone (select public.silo_business_timezone()))\r\n and shopify_processed_at < (({{date_to}} + 1)::timestamp at time zone (select public.silo_business_timezone())) and cancelled_at is null group by 1\r\n)\r\nselect coalesce(s.day_date,o.day_date) day_date, round(s.net_sales,2) net_sales,s.units_sold,o.orders\r\nfrom sales s full join ord o using(day_date) order by 1",
    ],
  },
  {
    key: "sales_vs_ly",
    id: "c3000000-0000-4000-a000-000000000001",
    title: "Sales vs Last Year",
    parameters: "[{\"key\": \"as_of\", \"type\": \"date\", \"label\": \"As of\", \"default\": \"today-1d\", \"date_basis\": \"company\"}]",
    queries: [
      "with asof as (select {{as_of}} as d),\r\nspan as (select least((date_trunc('year', d)::date - interval '1 year')::date,\r\n                     ((d - 6) - interval '1 year')::date) as from_d from asof),\r\ndaily as materialized (\r\n  select day_date, sum(total_net_sales) as net_sales, sum(total_quantity_sold) as units,\r\n         sum(total_refunds) as refunds\r\n    from sales_by_day_verification_v\r\n   where day_date >= (select from_d from span) and day_date <= (select d from asof)\r\n   group by 1\r\n),\r\ndaily_orders as materialized (\r\n  select (o.shopify_processed_at at time zone (select public.silo_business_timezone()))::date as day_date, count(*) as orders\r\n    from shopify_orders_v o\r\n   where o.shopify_processed_at >= ((select from_d from span)::timestamp at time zone (select public.silo_business_timezone()))\r\n     and o.shopify_processed_at <  (((select d from asof) + 1)::timestamp at time zone (select public.silo_business_timezone()))\r\n     and o.cancelled_at is null\r\n   group by 1\r\n),\r\nperiods as (\r\n  select 'Yesterday' as period, 1 as ord, d as start_d, d as end_d from asof\r\n  union all select 'Last 7 days',   2, d - 6, d from asof\r\n  union all select 'Month to date', 3, date_trunc('month', d)::date, d from asof\r\n  union all select 'Year to date',  4, date_trunc('year', d)::date, d from asof\r\n)\r\nselect p.period,\r\n       round(dc.net_sales,2)  as net_sales,\r\n       round(dl.net_sales,2)  as net_sales_ly,\r\n       round((dc.net_sales / nullif(dl.net_sales,0) - 1) * 100, 1) as vs_last_year,\r\n       o.orders,\r\n       round(dc.net_sales / nullif(o.orders,0), 2) as aov,\r\n       dc.units::bigint     as units,\r\n       round(dc.refunds,2)    as refunds\r\n  from periods p\r\n  left join lateral (select sum(net_sales) net_sales, sum(units) units, sum(refunds) refunds\r\n                       from daily where day_date between p.start_d and p.end_d) dc on true\r\n  left join lateral (select sum(net_sales) net_sales from daily\r\n                      where day_date between (p.start_d - interval '1 year')::date\r\n                                         and (p.end_d   - interval '1 year')::date) dl on true\r\n  left join lateral (select sum(orders) orders from daily_orders\r\n                      where day_date between p.start_d and p.end_d) o on true\r\n order by p.ord",
    ],
  },
  {
    key: "by_location",
    id: "5110de50-0000-4000-a000-000000000003",
    title: "Sales by Location",
    parameters: "[{\"key\": \"date_from\", \"type\": \"date\", \"label\": \"From\", \"default\": \"today-30d\", \"date_basis\": \"company\"}, {\"key\": \"date_to\", \"type\": \"date\", \"label\": \"Through\", \"default\": \"today-1d\", \"date_basis\": \"company\"}, {\"key\": \"location\", \"type\": \"text\", \"label\": \"Location\", \"default\": \"all\", \"options_source\": \"location\"}]",
    queries: [
      "select coalesce(location_tag,'Unknown') location_tag,\r\nround(sum(total_net_sales),2) net_sales, sum(total_quantity_sold) units_sold\r\nfrom sales_by_day_verification_v where day_date between {{date_from}} and {{date_to}}\r\nand ({{location}} = 'all' or location_tag = {{location}}) group by 1 order by net_sales desc",
    ],
  },
  {
    key: "mer",
    id: "c3000000-0000-4000-a000-000000000006",
    title: "Marketing Efficiency",
    parameters: "[{\"key\": \"date_from\", \"type\": \"date\", \"label\": \"From\", \"default\": \"today-28d\", \"date_basis\": \"company\"}, {\"key\": \"date_to\", \"type\": \"date\", \"label\": \"Through\", \"default\": \"today-1d\", \"date_basis\": \"company\"}]",
    queries: [
      "with spend as materialized (\r\nselect day_date,sum(spend) ad_spend,sum(conversion_value) claimed\r\nfrom marketing_kpis_daily where platform <> 'ga4' and day_date between {{date_from}} and {{date_to}} group by 1\r\n), online as materialized (\r\nselect s.day_date,sum(s.total_net_sales) online_net_sales\r\nfrom sales_by_day_verification_v s where s.day_date between {{date_from}} and {{date_to}}\r\nand exists (select 1 from locations l where l.company_entity_id=s.company_entity_id\r\nand l.store_type='online' and nullif(btrim(regexp_replace(lower(coalesce(nullif(l.location_code,''),l.location_name)),\r\n'[^a-z0-9]+','_','g'),'_'),'')=s.location_tag) group by 1\r\n)\r\nselect coalesce(sp.day_date,o.day_date) day_date,round(sp.ad_spend,2) ad_spend,\r\nround(o.online_net_sales,2) online_net_sales,\r\nround(o.online_net_sales/nullif(sp.ad_spend,0),2) mer\r\nfrom spend sp full join online o using(day_date) order by 1",
    ],
  },
  {
    key: "attribution",
    id: "c3000000-0000-4000-a000-000000000005",
    title: "Attribution vs Sales",
    parameters: "[{\"key\": \"date_from\", \"type\": \"date\", \"label\": \"From\", \"default\": \"today-28d\", \"date_basis\": \"company\"}, {\"key\": \"date_to\", \"type\": \"date\", \"label\": \"Through\", \"default\": \"today-1d\", \"date_basis\": \"company\"}]",
    queries: [
      "with plat as materialized (\n  select platform, sum(spend) spend, sum(conversion_value) credited, sum(conversions) conversions,\n         count(distinct day_date) days_reported\n    from marketing_kpis_daily\n   where platform <> 'ga4' and day_date between {{date_from}} and {{date_to}}\n   group by platform\n), spend_days as materialized (\n  select distinct day_date from marketing_kpis_daily\n   where platform <> 'ga4' and day_date between {{date_from}} and {{date_to}}\n), online as materialized (\n  select s.day_date, sum(s.total_net_sales) online_net_sales\n    from sales_by_day_verification_v s\n   where s.day_date between {{date_from}} and {{date_to}}\n     and s.location_tag = any ((select public.silo_channel_location_tags('online'))::text[])\n   group by s.day_date\n), cover as (\n  select bool_and(sd.day_date is not null and o.day_date is not null) complete,\n         sum(o.online_net_sales) online_net_sales\n    from spend_days sd full join online o using (day_date)\n), tot as (select sum(credited) all_claims from plat)\nselect p.platform,\n       round(p.spend, 2) as spend,\n       round(p.credited, 2) as platform_credited_revenue,\n       round(p.credited / nullif(p.spend, 0), 2) as claimed_roas,\n       round(p.conversions, 1) as claimed_conversions,\n       round(p.credited / nullif(t.all_claims, 0), 4) as share_of_platform_claims,\n       case when c.complete then round(p.credited / nullif(c.online_net_sales, 0), 4) end as claim_as_pct_of_online_sales,\n       p.days_reported\n  from plat p cross join tot t cross join cover c\n order by p.spend desc, p.platform",
      "with spend as materialized (\n  select day_date, sum(spend) ad_spend, sum(conversion_value) claimed\n    from marketing_kpis_daily\n   where platform <> 'ga4' and day_date between {{date_from}} and {{date_to}}\n   group by day_date\n), online as materialized (\n  select s.day_date, sum(s.total_net_sales) online_net_sales\n    from sales_by_day_verification_v s\n   where s.day_date between {{date_from}} and {{date_to}}\n     and s.location_tag = any ((select public.silo_channel_location_tags('online'))::text[])\n   group by s.day_date\n)\nselect round(sum(sp.ad_spend), 2) as ad_spend,\n       round(sum(sp.claimed), 2) as platforms_claim,\n       round(sum(o.online_net_sales), 2) as online_net_sales,\n       round(sum(sp.claimed) / nullif(sum(sp.ad_spend), 0), 2) as claimed_roas,\n       case when bool_and(sp.day_date is not null and o.day_date is not null)\n            then round(sum(o.online_net_sales) / nullif(sum(sp.ad_spend), 0), 2) end as online_sales_per_ad_dollar,\n       case when bool_and(sp.day_date is not null and o.day_date is not null)\n            then round(sum(sp.claimed) / nullif(sum(o.online_net_sales), 0), 2) end as claim_ratio,\n       count(*) filter (where sp.day_date is null or o.day_date is null) as days_missing_a_source\n  from spend sp full join online o using (day_date)",
    ],
  },
  {
    key: "by_channel",
    id: "c3000000-0000-4000-a000-000000000003",
    title: "Sales by Channel",
    parameters: "[{\"key\": \"date_from\", \"type\": \"date\", \"label\": \"From\", \"default\": \"today-28d\", \"date_basis\": \"company\"}, {\"key\": \"date_to\", \"type\": \"date\", \"label\": \"Through\", \"default\": \"today-1d\", \"date_basis\": \"company\"}, {\"key\": \"channel\", \"type\": \"text\", \"label\": \"Channel\", \"default\": \"all\", \"options_source\": \"channel\"}]",
    queries: [
      "select v.resolved_channel_name as channel,\r\n       count(*)                as orders,\r\n       sum(li.units)           as units,\r\n       round(sum(v.subtotal_price), 2) as merch_revenue,\r\n       round(avg(v.subtotal_price), 2) as aov\r\n  from shopify_orders_v v\r\n  left join lateral (\r\n       select sum(l.quantity) as units\r\n         from shopify_order_lines l\r\n        where l.company_entity_id = v.company_entity_id\r\n          and l.shop_domain      = v.shop_domain\r\n          and l.order_id         = v.order_id) li on true\r\n where v.shopify_processed_at >= ({{date_from}}::timestamp at time zone (select public.silo_business_timezone()))\r\n   and v.shopify_processed_at < (({{date_to}} + 1)::timestamp at time zone (select public.silo_business_timezone()))\r\n   and v.cancelled_at is null\r\n   and ({{channel}} = 'all' or v.resolved_channel_name = {{channel}})\r\n group by 1 order by merch_revenue desc",
    ],
  },
  {
    key: "top_products",
    id: "5110de50-0000-4000-a000-000000000002",
    title: "Top Products",
    parameters: "[{\"key\": \"date_from\", \"type\": \"date\", \"label\": \"From\", \"default\": \"today-30d\", \"date_basis\": \"company\"}, {\"key\": \"date_to\", \"type\": \"date\", \"label\": \"Through\", \"default\": \"today-1d\", \"date_basis\": \"company\"}, {\"key\": \"location\", \"type\": \"text\", \"label\": \"Location\", \"default\": \"all\", \"options_source\": \"location\"}]",
    queries: [
      "select product_title,\r\n            sum(units_sold) as units_sold,\r\n            round(sum(net_sales),2) as net_sales,\r\n            sum(orders)     as orders\r\n       from sales_by_product_title_daily_v\r\n      where day_date between {{date_from}} and {{date_to}}\r\n        and ({{location}} = 'all' or location_tag = {{location}})\r\n        and lower(product_title) <> 'x-redo'\r\n        and product_title not ilike '%package protection%'\r\n      group by product_title\r\n      order by units_sold desc\r\n      limit 50",
    ],
  },
];
