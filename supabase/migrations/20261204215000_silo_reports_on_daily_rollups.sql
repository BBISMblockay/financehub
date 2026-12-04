-- Point the six long-range SILO reports at the daily rollups.
--
-- Companion to 20261204214500, which built silo_sales_day / silo_orders_day and
-- their reader views and carries the measurements. This file changes only which
-- relation each report reads and regenerates its tie-outs, because an edit to a
-- system report blanks the md5 guard on its checks and report-tieouts-nightly
-- would otherwise go amber the next morning.
--
-- Every edit is a source swap at the same grain. The grouping, the window, the
-- column names, the column order and the output types are unchanged, which is
-- what keeps the saved dashboards, the scheduled emails and the columns_metadata
-- of each report valid. Two deliberate exceptions, both stated in place:
--
--   * Sales by Channel no longer joins shopify_order_lines per order -- the
--     rollup carries the same sum through the same (company, shop, order) key.
--     Its `aov` changes from avg(subtotal_price) to sum(subtotal)/sum(orders),
--     which is the same number (the mean of a column IS its sum over its count)
--     and is the pooled form the project requires of every ratio.
--   * The reports that counted orders with count(*) over shopify_orders_v now
--     sum a stored count. A sum of counts is the count.
--
-- Cancelled orders stay excluded exactly as before, now by `not is_cancelled`
-- instead of `cancelled_at is null` -- the rollup keeps that flag in its key
-- rather than filtering it away, so the exclusion is still the reader's choice.

-- ---------------------------------------------------------------------------
-- Daily Sales
-- ---------------------------------------------------------------------------
update public.silo_chat_saved_reports set
  queries_run = array[$q$with sales as materialized (
 select day_date, sum(total_net_sales) net_sales, sum(total_quantity_sold)::bigint units_sold
 from silo_sales_day_v where day_date between {{date_from}} and {{date_to}} group by 1
), ord as materialized (
 select day_date, sum(orders)::bigint orders
 from silo_orders_day_v where day_date between {{date_from}} and {{date_to}} and not is_cancelled group by 1
)
select coalesce(s.day_date,o.day_date) day_date, round(s.net_sales,2) net_sales,s.units_sold,o.orders
from sales s full join ord o using(day_date) order by 1$q$]
where id = '5110de50-0000-4000-a000-000000000001'
  and source = 'system' and company_entity_id is null;

-- ---------------------------------------------------------------------------
-- Sales vs Last Year
-- ---------------------------------------------------------------------------
-- The one report that failed on its DEFAULT parameters: its window is derived
-- (the earlier of last year's January 1st and a year before the trailing week)
-- and is therefore ~23 months wide however the picker is set.
update public.silo_chat_saved_reports set
  queries_run = array[$q$with asof as (select {{as_of}} as d),
span as (select least((date_trunc('year', d)::date - interval '1 year')::date,
                     ((d - 6) - interval '1 year')::date) as from_d from asof),
daily as materialized (
  select day_date, sum(total_net_sales) as net_sales, sum(total_quantity_sold) as units,
         sum(total_refunds) as refunds
    from silo_sales_day_v
   where day_date >= (select from_d from span) and day_date <= (select d from asof)
   group by 1
),
daily_orders as materialized (
  select day_date, sum(orders)::bigint as orders
    from silo_orders_day_v
   where day_date >= (select from_d from span) and day_date <= (select d from asof)
     and not is_cancelled
   group by 1
),
periods as (
  select 'Yesterday' as period, 1 as ord, d as start_d, d as end_d from asof
  union all select 'Last 7 days',   2, d - 6, d from asof
  union all select 'Month to date', 3, date_trunc('month', d)::date, d from asof
  union all select 'Year to date',  4, date_trunc('year', d)::date, d from asof
)
select p.period,
       round(dc.net_sales,2)  as net_sales,
       round(dl.net_sales,2)  as net_sales_ly,
       round((dc.net_sales / nullif(dl.net_sales,0) - 1) * 100, 1) as vs_last_year,
       o.orders,
       round(dc.net_sales / nullif(o.orders,0), 2) as aov,
       dc.units::bigint     as units,
       round(dc.refunds,2)    as refunds
  from periods p
  left join lateral (select sum(net_sales) net_sales, sum(units) units, sum(refunds) refunds
                       from daily where day_date between p.start_d and p.end_d) dc on true
  left join lateral (select sum(net_sales) net_sales from daily
                      where day_date between (p.start_d - interval '1 year')::date
                                         and (p.end_d   - interval '1 year')::date) dl on true
  left join lateral (select sum(orders) orders from daily_orders
                      where day_date between p.start_d and p.end_d) o on true
 order by p.ord$q$]
where id = 'c3000000-0000-4000-a000-000000000001'
  and source = 'system' and company_entity_id is null;

-- ---------------------------------------------------------------------------
-- Sales by Location
-- ---------------------------------------------------------------------------
update public.silo_chat_saved_reports set
  queries_run = array[$q$select coalesce(location_tag,'Unknown') location_tag,
round(sum(total_net_sales),2) net_sales, sum(total_quantity_sold)::bigint units_sold
from silo_sales_day_v where day_date between {{date_from}} and {{date_to}}
and ({{location}} = 'all' or location_tag = {{location}}) group by 1 order by net_sales desc$q$]
where id = '5110de50-0000-4000-a000-000000000003'
  and source = 'system' and company_entity_id is null;

-- ---------------------------------------------------------------------------
-- Marketing Efficiency
-- ---------------------------------------------------------------------------
-- The online-location test is unchanged, including its inline slug match: the
-- rollup keeps company_entity_id and location_tag at the same grain, so the
-- same EXISTS selects the same locations.
update public.silo_chat_saved_reports set
  queries_run = array[$q$with spend as materialized (
select day_date,sum(spend) ad_spend,sum(conversion_value) claimed
from marketing_kpis_daily where platform <> 'ga4' and day_date between {{date_from}} and {{date_to}} group by 1
), online as materialized (
select s.day_date,sum(s.total_net_sales) online_net_sales
from silo_sales_day_v s where s.day_date between {{date_from}} and {{date_to}}
and exists (select 1 from locations l where l.company_entity_id=s.company_entity_id
and l.store_type='online' and nullif(btrim(regexp_replace(lower(coalesce(nullif(l.location_code,''),l.location_name)),
'[^a-z0-9]+','_','g'),'_'),'')=s.location_tag) group by 1
)
select coalesce(sp.day_date,o.day_date) day_date,round(sp.ad_spend,2) ad_spend,
round(o.online_net_sales,2) online_net_sales,
round(o.online_net_sales/nullif(sp.ad_spend,0),2) mer
from spend sp full join online o using(day_date) order by 1$q$]
where id = 'c3000000-0000-4000-a000-000000000006'
  and source = 'system' and company_entity_id is null;

-- ---------------------------------------------------------------------------
-- Attribution vs Sales (both parts)
-- ---------------------------------------------------------------------------
update public.silo_chat_saved_reports set
  queries_run = array[$q$with plat as materialized (
  select platform, sum(spend) spend, sum(conversion_value) credited, sum(conversions) conversions,
         count(distinct day_date) days_reported
    from marketing_kpis_daily
   where platform <> 'ga4' and day_date between {{date_from}} and {{date_to}}
   group by platform
), spend_days as materialized (
  select distinct day_date from marketing_kpis_daily
   where platform <> 'ga4' and day_date between {{date_from}} and {{date_to}}
), online as materialized (
  select s.day_date, sum(s.total_net_sales) online_net_sales
    from silo_sales_day_v s
   where s.day_date between {{date_from}} and {{date_to}}
     and s.location_tag = any ((select public.silo_channel_location_tags('online'))::text[])
   group by s.day_date
), cover as (
  select bool_and(sd.day_date is not null and o.day_date is not null) complete,
         sum(o.online_net_sales) online_net_sales
    from spend_days sd full join online o using (day_date)
), tot as (select sum(credited) all_claims from plat)
select p.platform,
       round(p.spend, 2) as spend,
       round(p.credited, 2) as platform_credited_revenue,
       round(p.credited / nullif(p.spend, 0), 2) as claimed_roas,
       round(p.conversions, 1) as claimed_conversions,
       round(p.credited / nullif(t.all_claims, 0), 4) as share_of_platform_claims,
       case when c.complete then round(p.credited / nullif(c.online_net_sales, 0), 4) end as claim_as_pct_of_online_sales,
       p.days_reported
  from plat p cross join tot t cross join cover c
 order by p.spend desc, p.platform$q$,
$q$with spend as materialized (
  select day_date, sum(spend) ad_spend, sum(conversion_value) claimed
    from marketing_kpis_daily
   where platform <> 'ga4' and day_date between {{date_from}} and {{date_to}}
   group by day_date
), online as materialized (
  select s.day_date, sum(s.total_net_sales) online_net_sales
    from silo_sales_day_v s
   where s.day_date between {{date_from}} and {{date_to}}
     and s.location_tag = any ((select public.silo_channel_location_tags('online'))::text[])
   group by s.day_date
)
select round(sum(sp.ad_spend), 2) as ad_spend,
       round(sum(sp.claimed), 2) as platforms_claim,
       round(sum(o.online_net_sales), 2) as online_net_sales,
       round(sum(sp.claimed) / nullif(sum(sp.ad_spend), 0), 2) as claimed_roas,
       case when bool_and(sp.day_date is not null and o.day_date is not null)
            then round(sum(o.online_net_sales) / nullif(sum(sp.ad_spend), 0), 2) end as online_sales_per_ad_dollar,
       case when bool_and(sp.day_date is not null and o.day_date is not null)
            then round(sum(sp.claimed) / nullif(sum(o.online_net_sales), 0), 2) end as claim_ratio,
       count(*) filter (where sp.day_date is null or o.day_date is null) as days_missing_a_source
  from spend sp full join online o using (day_date)$q$]
where id = 'c3000000-0000-4000-a000-000000000005'
  and source = 'system' and company_entity_id is null;

-- ---------------------------------------------------------------------------
-- Sales by Channel
-- ---------------------------------------------------------------------------
update public.silo_chat_saved_reports set
  queries_run = array[$q$select resolved_channel_name as channel,
       sum(orders)::bigint             as orders,
       sum(units)::bigint              as units,
       round(sum(subtotal_price), 2)   as merch_revenue,
       round(sum(subtotal_price) / nullif(sum(orders), 0), 2) as aov
  from silo_orders_day_v
 where day_date between {{date_from}} and {{date_to}}
   and not is_cancelled
   and ({{channel}} = 'all' or resolved_channel_name = {{channel}})
 group by 1 order by merch_revenue desc$q$]
where id = 'c3000000-0000-4000-a000-000000000003'
  and source = 'system' and company_entity_id is null;

-- ---------------------------------------------------------------------------
-- Top Products
-- ---------------------------------------------------------------------------
-- Same rows, same grain, read from the narrow day-ordered copy. Nothing else
-- about the report changes -- including the two merchandise exclusions, which
-- are the reason a plain "top 50 by units" would otherwise be led by Package
-- Protection.
update public.silo_chat_saved_reports set
  queries_run = array[$q$select product_title,
            sum(units_sold) as units_sold,
            round(sum(net_sales),2) as net_sales,
            sum(orders)     as orders
       from silo_product_day_v
      where day_date between {{date_from}} and {{date_to}}
        and ({{location}} = 'all' or location_tag = {{location}})
        and lower(product_title) <> 'x-redo'
        and product_title not ilike '%package protection%'
      group by product_title
      order by units_sold desc
      limit 50$q$]
where id = '5110de50-0000-4000-a000-000000000002'
  and source = 'system' and company_entity_id is null;

-- ---------------------------------------------------------------------------
-- Tie-outs, regenerated.
-- ---------------------------------------------------------------------------
-- Each check embeds the report's own SQL with its DEFAULTS substituted, behind
-- an md5 of (queries_run || parameters) so a check whose report has since
-- changed reports NO DATA instead of a stale pass. Editing a report therefore
-- invalidates its guard, which is why these are rebuilt here, in the same
-- migration, rather than left for report-tieouts-nightly to go amber on.
--
-- Every right_value still reads a BASE table (sales_by_day, shopify_orders,
-- shopify_order_lines, marketing_kpis_daily, or the shared MER view) by a
-- different route from the report. That is what makes them worth running at
-- all -- and now that the reports read rollups, each of these checks is also a
-- daily, per-company proof that the rollup and its live tail still equal the
-- rows they were built from.
do $$
declare
  note  constant text := 'Uses deployed default SQL. NO DATA can mean no source rows or a changed '
                         'definition requiring a refreshed check; never a certification of completeness.';
  today constant text := '(select public.silo_business_today())';
  r     record;
  q     text;
  guard text;
begin
  ------------------------------------------------------------------ Daily Sales
  select * into r from public.silo_chat_saved_reports
   where id = '5110de50-0000-4000-a000-000000000001' and source = 'system' and company_entity_id is null;
  if not found then
    raise exception 'Daily Sales (5110de50-0000-4000-a000-000000000001) is missing; run the seed migrations first';
  end if;
  q := replace(replace(r.queries_run[1],
         '{{date_from}}', '(' || today || ' - 60)'), '{{date_to}}', '(' || today || ' - 1)');
  guard := format('(select md5(queries_run::text || parameters::text) = %L from public.silo_chat_saved_reports where id = %L)',
                  md5(r.queries_run::text || r.parameters::text), r.id);
  delete from public.silo_report_tieouts where report_id = r.id;
  insert into public.silo_report_tieouts (report_id, name, kind, check_sql, tolerance, note) values
  (r.id, 'Daily sales agree with canonical total', 'reconciliation',
   format('with report as materialized (%s) select case when %s then sum(net_sales) end as left_value, '
     || '(select sum(total_net_sales) from public.sales_by_day_verification_v '
     || 'where day_date between %s - 60 and %s - 1) as right_value from report',
     q, guard, today, today),
   0.01, note),
  -- New with the rollup: the order count has to agree with the orders table
  -- counted on the company's own calendar date. Zero tolerance -- a count is
  -- a count, and this is the check that catches a wrong day boundary, a
  -- double-counted store or a live tail that overlaps the rolled-up days.
  (r.id, 'Daily orders reconcile by company-local date', 'reconciliation',
   format('with report as materialized (%s) select case when %s then sum(orders) end as left_value, '
     || '(select count(*) from public.shopify_orders o '
     || 'where o.company_entity_id = (select public.active_company_id()) and o.cancelled_at is null '
     || 'and (o.shopify_processed_at at time zone (select public.silo_business_timezone()))::date '
     || 'between %s - 60 and %s - 1) as right_value from report',
     q, guard, today, today),
   0, note);

  ----------------------------------------------------------- Sales vs Last Year
  select * into r from public.silo_chat_saved_reports
   where id = 'c3000000-0000-4000-a000-000000000001' and source = 'system' and company_entity_id is null;
  if not found then
    raise exception 'Sales vs Last Year (c3000000-0000-4000-a000-000000000001) is missing; run the seed migrations first';
  end if;
  q := replace(r.queries_run[1], '{{as_of}}', '(' || today || ' - 1)');
  guard := format('(select md5(queries_run::text || parameters::text) = %L from public.silo_chat_saved_reports where id = %L)',
                  md5(r.queries_run::text || r.parameters::text), r.id);
  delete from public.silo_report_tieouts where report_id = r.id;
  insert into public.silo_report_tieouts (report_id, name, kind, check_sql, tolerance, note) values
  (r.id, 'Yesterday orders reconcile by company-local date', 'reconciliation',
   format('with report as materialized (%s) select case when %s then max(orders) filter (where period = ''Yesterday'') end as left_value, '
     || '(select count(distinct order_id) from public.shopify_orders '
     || 'where company_entity_id = (select public.active_company_id()) and cancelled_at is null '
     || 'and (shopify_processed_at at time zone (select public.silo_business_timezone()))::date = %s - 1) as right_value from report',
     q, guard, today),
   0, note),
  -- New with the rollup: Year to date net sales against the base view over the
  -- same company-local window. The derived ~23-month read is what used to time
  -- out, so the number it now publishes is worth reconciling daily.
  (r.id, 'Year to date net sales agree with the sales base view', 'reconciliation',
   format('with report as materialized (%s) select case when %s then max(net_sales) filter (where period = ''Year to date'') end as left_value, '
     || '(select round(sum(total_net_sales), 2) from public.sales_by_day_verification_v '
     || 'where day_date between date_trunc(''year'', (%s - 1)::date)::date and %s - 1) as right_value from report',
     q, guard, today, today),
   0.01, note);

  ----------------------------------------------------------- Sales by Location
  select * into r from public.silo_chat_saved_reports
   where id = '5110de50-0000-4000-a000-000000000003' and source = 'system' and company_entity_id is null;
  if not found then
    raise exception 'Sales by Location (5110de50-0000-4000-a000-000000000003) is missing; run the seed migrations first';
  end if;
  q := replace(replace(replace(r.queries_run[1],
         '{{date_from}}', '(' || today || ' - 30)'), '{{date_to}}', '(' || today || ' - 1)'),
         '{{location}}', '''all''');
  guard := format('(select md5(queries_run::text || parameters::text) = %L from public.silo_chat_saved_reports where id = %L)',
                  md5(r.queries_run::text || r.parameters::text), r.id);
  delete from public.silo_report_tieouts where report_id = r.id;
  insert into public.silo_report_tieouts (report_id, name, kind, check_sql, tolerance, note) values
  (r.id, 'Locations agree with canonical total', 'reconciliation',
   format('with report as materialized (%s) select case when %s then sum(net_sales) end as left_value, '
     || '(select sum(total_net_sales) from public.sales_by_day_verification_v '
     || 'where day_date between %s - 30 and %s - 1) as right_value from report',
     q, guard, today, today),
   0.01, note),
  -- Units as well as money: the rollup stores them as a separate sum, and a
  -- report that agreed on revenue while disagreeing on units would still be
  -- wrong on every per-unit figure anyone derives from it.
  (r.id, 'Location units agree with canonical total', 'reconciliation',
   format('with report as materialized (%s) select case when %s then sum(units_sold) end as left_value, '
     || '(select sum(total_quantity_sold) from public.sales_by_day_verification_v '
     || 'where day_date between %s - 30 and %s - 1) as right_value from report',
     q, guard, today, today),
   0, note);

  ------------------------------------------------------- Marketing Efficiency
  select * into r from public.silo_chat_saved_reports
   where id = 'c3000000-0000-4000-a000-000000000006' and source = 'system' and company_entity_id is null;
  if not found then
    raise exception 'Marketing Efficiency (c3000000-0000-4000-a000-000000000006) is missing; run the seed migrations first';
  end if;
  q := replace(replace(r.queries_run[1],
         '{{date_from}}', '(' || today || ' - 28)'), '{{date_to}}', '(' || today || ' - 1)');
  guard := format('(select md5(queries_run::text || parameters::text) = %L from public.silo_chat_saved_reports where id = %L)',
                  md5(r.queries_run::text || r.parameters::text), r.id);
  delete from public.silo_report_tieouts where report_id = r.id;
  insert into public.silo_report_tieouts (report_id, name, kind, check_sql, tolerance, note) values
  (r.id, 'Paid spend agrees with shared marketing view', 'reconciliation',
   format('with report as materialized (%s) select case when %s then sum(ad_spend) end as left_value, '
     || '(select sum(ad_spend) from public.v_marketing_mer_daily '
     || 'where day_date between %s - 28 and %s - 1) as right_value from report',
     q, guard, today, today),
   0.01, note),
  -- New with the rollup: MER's numerator. The same online-location test, run
  -- against the base view instead of the rollup.
  (r.id, 'Online net sales agree with the sales base view', 'reconciliation',
   format('with report as materialized (%s) select case when %s then round(sum(online_net_sales), 2) end as left_value, '
     || '(select round(sum(s.total_net_sales), 2) from public.sales_by_day_verification_v s '
     || 'where s.day_date between %s - 28 and %s - 1 '
     || 'and exists (select 1 from public.locations l where l.company_entity_id = s.company_entity_id '
     || 'and l.store_type = ''online'' and nullif(btrim(regexp_replace(lower(coalesce(nullif(l.location_code, ''''), l.location_name)), '
     || '''[^a-z0-9]+'', ''_'', ''g''), ''_''), '''') = s.location_tag)) as right_value from report',
     q, guard, today, today),
   0.01, note);

  -------------------------------------------------------- Attribution vs Sales
  select * into r from public.silo_chat_saved_reports
   where id = 'c3000000-0000-4000-a000-000000000005' and source = 'system' and company_entity_id is null;
  if not found then
    raise exception 'Attribution vs Sales (c3000000-0000-4000-a000-000000000005) is missing; run the seed migrations first';
  end if;
  guard := format('(select md5(queries_run::text || parameters::text) = %L from public.silo_chat_saved_reports where id = %L)',
                  md5(r.queries_run::text || r.parameters::text), r.id);
  delete from public.silo_report_tieouts where report_id = r.id;
  -- Part 1 is the per-platform table, part 2 the combined totals. Each check
  -- names which part it reads.
  q := replace(replace(r.queries_run[1],
         '{{date_from}}', '(' || today || ' - 28)'), '{{date_to}}', '(' || today || ' - 1)');
  insert into public.silo_report_tieouts (report_id, name, kind, check_sql, tolerance, note) values
  (r.id, 'Platform spend agrees with the marketing base table', 'reconciliation',
   format('with report as materialized (%s) select case when %s then sum(spend) end as left_value, '
     || '(select round(sum(spend), 2) from public.marketing_kpis_daily '
     || 'where company_entity_id = (select public.active_company_id()) and platform <> ''ga4'' '
     || 'and day_date between %s - 28 and %s - 1) as right_value from report',
     q, guard, today, today),
   0.05, note || ' Each platform row is rounded to the cent.');

  q := replace(replace(r.queries_run[2],
         '{{date_from}}', '(' || today || ' - 28)'), '{{date_to}}', '(' || today || ' - 1)');
  insert into public.silo_report_tieouts (report_id, name, kind, check_sql, tolerance, note) values
  -- The right side reads sales_by_day_verification_v, not raw sales_by_day as
  -- it did before 20261204215000. That was a latent fault in the check rather
  -- than a change of intent: the report has always published DEDUPED sales (a
  -- better_reports row is dropped where a shopify_api row covers the same
  -- company, location and day), so comparing it to the undeduped table
  -- disagreed by the whole duplicate whenever one existed in the window. The
  -- rollup test suite seeds exactly that case, which is how it was found.
  (r.id, 'Online net sales agree with the sales base table', 'reconciliation',
   format('with s as materialized (%s) select case when %s then (select online_net_sales from s) end as left_value, '
     || '(select round(sum(total_net_sales), 2) from public.sales_by_day_verification_v '
     || 'where company_entity_id = (select public.active_company_id()) '
     || 'and day_date between %s - 28 and %s - 1 '
     || 'and location_tag = any ((select public.silo_channel_location_tags(''online''))::text[])) as right_value',
     q, guard, today, today),
   0.01, note),
  (r.id, 'Platform claims add up to the combined claim', 'sanity',
   format('with s as materialized (%s), b as materialized (%s) '
     || 'select case when %s then (select sum(platform_credited_revenue) from b) end as left_value, '
     || '(select platforms_claim from s) as right_value',
     q,
     replace(replace(r.queries_run[1],
       '{{date_from}}', '(' || today || ' - 28)'), '{{date_to}}', '(' || today || ' - 1)'),
     guard),
   0.05, note);

  ------------------------------------------------------------ Sales by Channel
  select * into r from public.silo_chat_saved_reports
   where id = 'c3000000-0000-4000-a000-000000000003' and source = 'system' and company_entity_id is null;
  if not found then
    raise exception 'Sales by Channel (c3000000-0000-4000-a000-000000000003) is missing; run the seed migrations first';
  end if;
  q := replace(replace(replace(r.queries_run[1],
         '{{date_from}}', '(' || today || ' - 28)'), '{{date_to}}', '(' || today || ' - 1)'),
         '{{channel}}', '''all''');
  guard := format('(select md5(queries_run::text || parameters::text) = %L from public.silo_chat_saved_reports where id = %L)',
                  md5(r.queries_run::text || r.parameters::text), r.id);
  delete from public.silo_report_tieouts where report_id = r.id;
  insert into public.silo_report_tieouts (report_id, name, kind, check_sql, tolerance, note) values
  (r.id, 'Channel orders reconcile by company-local date', 'reconciliation',
   format('with report as materialized (%s) select case when %s then sum(orders) end as left_value, '
     || '(select count(distinct o.order_id) from public.shopify_orders o '
     || 'where o.company_entity_id = (select public.active_company_id()) and o.cancelled_at is null '
     || 'and (o.shopify_processed_at at time zone (select public.silo_business_timezone()))::date '
     || 'between %s - 28 and %s - 1) as right_value from report',
     q, guard, today, today),
   0, note),
  -- Still zero tolerance, and now it is the check that proves the rollup's
  -- stored `units` against the line rows themselves: both sides reach the
  -- lines through (company, shop_domain, order_id), so any gap is the join
  -- losing or duplicating orders -- the failure a multi-store company hits
  -- first if shop_domain is ever dropped from that key.
  (r.id, 'Channel units reconcile with order lines', 'reconciliation',
   format('with report as materialized (%s) select case when %s then sum(units) end as left_value, '
     || '(select sum(l.quantity) from public.shopify_order_lines l '
     || 'join public.shopify_orders o on o.company_entity_id = l.company_entity_id '
     || 'and o.shop_domain = l.shop_domain and o.order_id = l.order_id '
     || 'where o.company_entity_id = (select public.active_company_id()) and o.cancelled_at is null '
     || 'and (o.shopify_processed_at at time zone (select public.silo_business_timezone()))::date '
     || 'between %s - 28 and %s - 1) as right_value from report',
     q, guard, today, today),
   0, note);

  --------------------------------------------------------------- Top Products
  select * into r from public.silo_chat_saved_reports
   where id = '5110de50-0000-4000-a000-000000000002' and source = 'system' and company_entity_id is null;
  if not found then
    raise exception 'Top Products (5110de50-0000-4000-a000-000000000002) is missing; run the seed migrations first';
  end if;
  q := replace(replace(replace(r.queries_run[1],
         '{{date_from}}', '(' || today || ' - 30)'), '{{date_to}}', '(' || today || ' - 1)'),
         '{{location}}', '''all''');
  guard := format('(select md5(queries_run::text || parameters::text) = %L from public.silo_chat_saved_reports where id = %L)',
                  md5(r.queries_run::text || r.parameters::text), r.id);
  delete from public.silo_report_tieouts where report_id = r.id;
  insert into public.silo_report_tieouts (report_id, name, kind, check_sql, tolerance, note) values
  -- Unchanged in substance from 20260920075344: the WHOLE product rollup over
  -- the window, before any top-N or merchandise exclusion, against canonical
  -- sales. It now reads the narrow copy, so it is also the daily proof that
  -- the copy did not lose or duplicate a row.
  (r.id, 'Product rollup completeness vs canonical sales', 'reconciliation',
   format('select case when %s then (select sum(net_sales) from public.silo_product_day_v '
     || 'where day_date between %s - 30 and %s - 1) end as left_value, '
     || '(select sum(total_net_sales) from public.sales_by_day_verification_v '
     || 'where day_date between %s - 30 and %s - 1) as right_value',
     guard, today, today, today, today),
   0.01, 'Full source coverage before top-N/merchandise exclusions. Mismatch exposes stale rollups, '
         'catalog fan-out or historical source overlap; no large tolerance masks it.'),
  -- New: the narrow copy against the matview it is copied from, at the grain
  -- the report groups by. The completeness check above compares TOTALS, which
  -- a copy that moved units between titles would still pass.
  (r.id, 'Top product units agree with the shared title rollup', 'reconciliation',
   format('with report as materialized (%s) select case when %s then sum(units_sold) end as left_value, '
     || '(select sum(units_sold) from (select product_title, sum(units_sold) units_sold '
     || 'from public.sales_by_product_title_daily_v '
     || 'where day_date between %s - 30 and %s - 1 '
     || 'and lower(product_title) <> ''x-redo'' and product_title not ilike ''%%package protection%%'' '
     || 'group by product_title order by sum(units_sold) desc limit 50) t) as right_value from report',
     q, guard, today, today),
   0, note);
end $$;

-- Ask SILO cites the report text it answers from.
select public.refresh_chat_schema_catalog();
