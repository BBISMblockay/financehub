-- The shipped sales pulse ran in 8.5 s as a signed-in reader and the API
-- cancels every request at 8 s (the authenticated role's statement_timeout;
-- chat_run_readonly_query's own `set local statement_timeout = '30s'` only
-- reaches the NEXT statement, never the one already running). So on
-- production the band never drew: the read failed, and a first read with no
-- figures drew nothing at all.
--
-- Why it was slow: both scans took their day from a CTE joined in with
-- `cross join d`. Under RLS the planner could not push a value from a joined
-- CTE into the index condition, so it read every sales_by_day row (1.29M)
-- and every shopify_orders row (855K) of the workspace and filtered after.
-- An uncorrelated scalar subquery is an InitPlan, which the planner CAN use
-- as an index bound. Same numbers, 21 ms instead of 8,545 ms (measured as a
-- reader on production, 2026-12-14).
--
-- Rule for any declared query on a big table: take the day/company bound from
-- a scalar subquery in the WHERE clause, never from a CTE joined into the scan.

insert into public.silo_today_pulses (area_key, company_entity_id, slot, query) values
('sales', null, 10, $q$
with d as (select (select public.silo_business_today()) as today, (select public.silo_business_timezone()) as tz),
s as (
  select x.day_date, sum(x.total_net_sales) as net, max(x.synced_at) as at
    from public.sales_by_day x
   where x.company_entity_id = {{company}}
     and x.day_date in ((select public.silo_business_today()), (select public.silo_business_today()) - 1, (select public.silo_business_today()) - 364)
   group by x.day_date
),
o as (
  select count(*)::numeric as n, max(o.shopify_processed_at) as at
    from public.shopify_orders o
   where o.company_entity_id = {{company}}
     and o.cancelled_at is null
     and o.shopify_processed_at >= ((select public.silo_business_today())::timestamp at time zone (select public.silo_business_timezone()))
     and o.shopify_processed_at < (((select public.silo_business_today()) + 1)::timestamp at time zone (select public.silo_business_timezone()))
),
t as (select (select net from s, d where s.day_date = d.today) as now_net,
             (select at from s, d where s.day_date = d.today) as now_at,
             (select net from s, d where s.day_date = d.today - 364) as ly_net,
             (select net from s, d where s.day_date = d.today - 1) as y_net)
select 1 as sort, 'Net sales today' as label, t.now_net as value, 'usd' as format,
       case when t.now_net is null then 'Not read yet today'
            when t.ly_net > 0 and t.now_net >= t.ly_net then round(100 * (t.now_net / t.ly_net - 1)) || '% past all of the same day last year'
            when t.ly_net > 0 then '$' || to_char(round(t.ly_net - t.now_net), 'FM999,999,999') || ' to match the same day last year'
       end as note,
       t.now_at as at, 'net sales' as banner_word
  from t
union all
select 2, 'Orders', o.n, 'count', null, o.at, 'orders' from o
union all
select 3, 'Same day last year', t.ly_net, 'usd', to_char(d.today - 364, 'Dy Mon FMDD, YYYY') || ' · whole day', null::timestamptz, null from t, d
union all
select 4, 'Yesterday', t.y_net, 'usd', to_char(d.today - 1, 'Dy Mon FMDD') || ' · whole day', null::timestamptz, null from t, d
order by 1
$q$)
on conflict (area_key, coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid))
do update set query = excluded.query, slot = excluded.slot, active = true;
