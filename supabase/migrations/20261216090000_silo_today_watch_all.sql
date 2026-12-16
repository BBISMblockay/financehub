-- Today: every area watchable (20261216090000).
--
-- Blake, 2026-12-16: "it should be watching all things", then "Watchable":
-- every area OFFERS a watcher, and nothing is switched on by itself. Plan and
-- mockup signed off ("Good"): https://claude.ai/artifact/6vDJESUfecQu1vM5whikEH
--
-- 20261215120000 shipped one offer (Returns). Eight areas had none:
-- purchasing, seo, affiliates, customers, cash, cost, close, team. Each now
-- gets one, written once over SILO's own tables, so it works for any
-- workspace that has the data. A workspace row with the same offer_key still
-- overrides the shipped one.
--
-- An offer is only worth showing where its data exists FOR THIS READER, so an
-- offer may carry:
--   ready_query    one row when the reader's workspace has the data (run as
--                  the reader, under RLS); no row = show connect_label instead
--   connect_label  the one step that brings the data ("Needs Search Console
--                  connected"); connect_href is the SILO page for it
-- Cash's ready_query reads plaid_accounts, which a member without bank access
-- cannot see under RLS: the offer appears only to people who can see the bank
-- (Blake, question 2 on the plan), and a member is told what it needs rather
-- than shown a watcher that would always read "no bank".
--
-- Rules were chosen so a watcher does not fire every week (measured on
-- production 2026-12-16 as a member, 12 weeks): search clicks vs their own
-- 4-week average fired 2 of 12 (against last year it fired 12 of 12, which is
-- noise); tasks that went past due in the week fired 4 of 12 (any task past
-- due: 12 of 12). Purchasing, cash, cost and close read state SILO keeps no
-- history of, so their test is the reading NOW, never a reconstructed past.
--
-- New customers per week needs an index on shopify_customers (company,
-- created): 4.3 s as a member without it, against an 8 s statement timeout.

alter table public.silo_today_watch_offers add column if not exists ready_query text;
alter table public.silo_today_watch_offers add column if not exists connect_label text;
alter table public.silo_today_watch_offers add column if not exists connect_href text;

alter table public.silo_today_watch_offers drop constraint if exists silo_today_watch_offers_ready_shape;
alter table public.silo_today_watch_offers add constraint silo_today_watch_offers_ready_shape check (
  ready_query is null or (
    length(ready_query) between 20 and 2000
    and ready_query ~* '^\s*(select|with)\s'
    and position(';' in ready_query) = 0
    and position('{{company}}' in ready_query) > 0
    and ready_query !~* '\y(insert|update|delete|drop|alter|grant|revoke|create|truncate|copy|call|merge|vacuum|analyze|refresh|execute|prepare|listen|notify|lock|dblink|pg_sleep|pg_read_file|pg_write|lo_import|lo_export)\y'
  )
);
alter table public.silo_today_watch_offers drop constraint if exists silo_today_watch_offers_connect_shape;
alter table public.silo_today_watch_offers add constraint silo_today_watch_offers_connect_shape check (
  (connect_label is null or length(btrim(connect_label)) between 4 and 80)
  and (connect_href is null or connect_href ~ '^/v2/[a-z0-9_/.-]+\.html$')
);

create index if not exists shopify_customers_co_created_idx
  on public.shopify_customers (company_entity_id, shopify_created_at);

insert into public.silo_today_watch_offers (offer_key, company_entity_id, area_key, rule, cadence, check_title, check_query, backtest_query, ready_query, connect_label, connect_href)
values ('purchasing.late_share', null, 'purchasing',
  'Tell me when a quarter or more of open purchase orders are past their expected date.',
  'every day', 'Purchase orders past their date',
$q$with d as (select (select public.silo_business_today()) as today),
o as (
  select distinct lower(btrim(so.name)) as s
    from public.po_status_options so
   where so.company_entity_id = {{company}} and so.is_active and coalesce(so.is_open, false)
),
p as (
  select h.po_name, h.status, h.expected_arrival_date as eta, d.today - h.expected_arrival_date as late
    from public.po_headers h, d
   where h.company_entity_id = {{company}}
     and lower(btrim(coalesce(h.status, ''))) in (select s from o)
),
t as (select (count(*) filter (where late > 0))::int as n, count(*)::int as open from p),
top as (select * from p where late > 0 order by late desc, po_name limit 8),
k as (select jsonb_agg(jsonb_build_object('type', 'po', 'key', po_name) order by late desc, po_name) as recs from (select * from top limit 2) x)
select top.po_name as po, coalesce(nullif(btrim(top.status), ''), 'open') as status,
       to_char(top.eta, 'Mon FMDD') as was_due, top.late as days_late,
       t.n || ' of ' || t.open || ' open purchase orders are past their expected date, the oldest by ' || public.silo_day_count((select max(late) from p)::int) || '.' as headline,
       null::numeric as stake_usd, t.n || ' past date' as stake_label, now() as as_of,
       coalesce(k.recs, '[]'::jsonb) as records, t.n || '|' || t.open as watch, '/v2/po-report.html' as open_href
  from top cross join t cross join k
 where t.n > 0 and t.n * 4 >= t.open
 order by top.late desc, top.po_name$q$,
$q$with o as (
  select distinct lower(btrim(so.name)) as s
    from public.po_status_options so
   where so.company_entity_id = {{company}} and so.is_active and coalesce(so.is_open, false)
),
t as (
  select (count(*) filter (where h.expected_arrival_date < (select public.silo_business_today())))::int as n, count(*)::int as open
    from public.po_headers h
   where h.company_entity_id = {{company}}
     and lower(btrim(coalesce(h.status, ''))) in (select s from o)
)
select 'Now' as label, t.n as value, t.open as last_year, 'open POs' as base_label,
       t.n > 0 and t.n * 4 >= t.open as fired, t.n || ' of ' || t.open as note
  from t$q$,
$q$select 1 as ok from public.po_headers where company_entity_id = {{company}} limit 1$q$,
  'Needs purchase orders in SILO', '/v2/po-builder.html')
on conflict (offer_key, coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid))
do update set rule = excluded.rule, cadence = excluded.cadence, check_title = excluded.check_title,
              check_query = excluded.check_query, backtest_query = excluded.backtest_query, area_key = excluded.area_key,
              ready_query = excluded.ready_query, connect_label = excluded.connect_label, connect_href = excluded.connect_href,
              active = true;

insert into public.silo_today_watch_offers (offer_key, company_entity_id, area_key, rule, cadence, check_title, check_query, backtest_query, ready_query, connect_label, connect_href)
values ('seo.clicks_drop', null, 'seo',
  'Tell me when search clicks for a full week fall 20% under their 4-week average.',
  'every week', 'Search clicks dropped',
$q$with b as (select date_trunc('week', (select public.silo_business_today()))::date - 7 as last_wk),
w as (
  select date_trunc('week', s.day_date)::date as wk, sum(s.clicks) as n, count(distinct s.day_date) as days
    from public.search_console_site_daily s
   where s.company_entity_id = {{company}}
     and s.day_date >= (select last_wk - 105 from b) and s.day_date < (select last_wk + 7 from b)
   group by 1
),
s as (select b.last_wk - 7 * g as wk from b, generate_series(0, 11) g),
x as (
  select s.wk, coalesce(t.n, 0) as n, coalesce(t.days, 0) as days,
         (select round(sum(coalesce(p.n, 0)) / 4.0) from generate_series(1, 4) k left join w p on p.wk = s.wk - 7 * k) as avg4
    from s left join w t on t.wk = s.wk
),
y as (select x.*, x.days = 7 and x.avg4 >= 100 and x.n <= 0.8 * x.avg4 as fired from x)
select y.wk as day, y.n as value, y.avg4 as last_year,
       'Search clicks ran ' || to_char(f.n, 'FM999,999,999') || ' last week, ' || round(100.0 * (f.avg4 - f.n) / f.avg4) || '% under their 4-week average of ' || to_char(f.avg4, 'FM999,999,999') || '.' as headline,
       null::numeric as stake_usd, '-' || round(100.0 * (f.avg4 - f.n) / f.avg4) || '% vs 4 weeks' as stake_label, now() as as_of,
       '[]'::jsonb as records, f.wk::text || '|' || f.n as watch, '/v2/seo-overview.html' as open_href
  from y, (select y.* from y, b where y.wk = b.last_wk) f
 where f.fired
 order by y.wk$q$,
$q$with b as (select date_trunc('week', (select public.silo_business_today()))::date - 7 as last_wk),
w as (
  select date_trunc('week', s.day_date)::date as wk, sum(s.clicks) as n, count(distinct s.day_date) as days
    from public.search_console_site_daily s
   where s.company_entity_id = {{company}}
     and s.day_date >= (select last_wk - 105 from b) and s.day_date < (select last_wk + 7 from b)
   group by 1
),
s as (select b.last_wk - 7 * g as wk from b, generate_series(0, 11) g),
x as (
  select s.wk, coalesce(t.n, 0) as n, coalesce(t.days, 0) as days,
         (select round(sum(coalesce(p.n, 0)) / 4.0) from generate_series(1, 4) k left join w p on p.wk = s.wk - 7 * k) as avg4
    from s left join w t on t.wk = s.wk
),
y as (select x.*, x.days = 7 and x.avg4 >= 100 and x.n <= 0.8 * x.avg4 as fired from x)
select to_char(y.wk, 'Mon FMDD') as label, y.n as value, y.avg4 as last_year, '4-week average' as base_label, y.fired
  from y order by y.wk$q$,
$q$select 1 as ok from public.search_console_site_daily where company_entity_id = {{company}} limit 1$q$,
  'Needs Search Console connected', '/v2/seo-overview.html')
on conflict (offer_key, coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid))
do update set rule = excluded.rule, cadence = excluded.cadence, check_title = excluded.check_title,
              check_query = excluded.check_query, backtest_query = excluded.backtest_query, area_key = excluded.area_key,
              ready_query = excluded.ready_query, connect_label = excluded.connect_label, connect_href = excluded.connect_href,
              active = true;

insert into public.silo_today_watch_offers (offer_key, company_entity_id, area_key, rule, cadence, check_title, check_query, backtest_query, ready_query, connect_label, connect_href)
values ('affiliates.orders_vs_avg', null, 'affiliates',
  'Tell me when affiliate orders for a week fall 30% under their 8-week average.',
  'every week', 'Affiliate orders under their average',
$q$with b as (select date_trunc('week', (select public.silo_business_today()))::date - 7 as last_wk),
w as (
  select date_trunc('week', a.order_day)::date as wk, count(*) as n
    from public.affiliate_attributions a
   where a.company_entity_id = {{company}}
     and coalesce(a.commissionable_cents, 0) > 0
     and a.order_day >= (select last_wk - 140 from b) and a.order_day < (select last_wk + 7 from b)
   group by 1
),
s as (select b.last_wk - 7 * g as wk from b, generate_series(0, 11) g),
x as (
  select s.wk, coalesce(t.n, 0) as n,
         (select round(sum(coalesce(p.n, 0)) / 8.0) from generate_series(1, 8) k left join w p on p.wk = s.wk - 7 * k) as avg8
    from s left join w t on t.wk = s.wk
),
y as (select x.*, x.avg8 >= 10 and x.n <= 0.7 * x.avg8 as fired from x)
select y.wk as day, y.n as value, y.avg8 as last_year,
       'Affiliates brought ' || to_char(f.n, 'FM999,999') || ' orders last week, ' || round(100.0 * (f.avg8 - f.n) / f.avg8) || '% under their 8-week average of ' || to_char(f.avg8, 'FM999,999') || '.' as headline,
       null::numeric as stake_usd, f.n || ' vs ' || f.avg8 || ' a week' as stake_label, now() as as_of,
       '[]'::jsonb as records, f.wk::text || '|' || f.n as watch, '/v2/affiliates/index.html' as open_href
  from y, (select y.* from y, b where y.wk = b.last_wk) f
 where f.fired
 order by y.wk$q$,
$q$with b as (select date_trunc('week', (select public.silo_business_today()))::date - 7 as last_wk),
w as (
  select date_trunc('week', a.order_day)::date as wk, count(*) as n
    from public.affiliate_attributions a
   where a.company_entity_id = {{company}}
     and coalesce(a.commissionable_cents, 0) > 0
     and a.order_day >= (select last_wk - 140 from b) and a.order_day < (select last_wk + 7 from b)
   group by 1
),
s as (select b.last_wk - 7 * g as wk from b, generate_series(0, 11) g),
x as (
  select s.wk, coalesce(t.n, 0) as n,
         (select round(sum(coalesce(p.n, 0)) / 8.0) from generate_series(1, 8) k left join w p on p.wk = s.wk - 7 * k) as avg8
    from s left join w t on t.wk = s.wk
),
y as (select x.*, x.avg8 >= 10 and x.n <= 0.7 * x.avg8 as fired from x)
select to_char(y.wk, 'Mon FMDD') as label, y.n as value, y.avg8 as last_year, '8-week average' as base_label, y.fired
  from y order by y.wk$q$,
$q$select 1 as ok from public.affiliate_attributions where company_entity_id = {{company}} limit 1$q$,
  'Needs an affiliate program in Affiliate Studio', '/v2/affiliates/index.html')
on conflict (offer_key, coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid))
do update set rule = excluded.rule, cadence = excluded.cadence, check_title = excluded.check_title,
              check_query = excluded.check_query, backtest_query = excluded.backtest_query, area_key = excluded.area_key,
              ready_query = excluded.ready_query, connect_label = excluded.connect_label, connect_href = excluded.connect_href,
              active = true;

insert into public.silo_today_watch_offers (offer_key, company_entity_id, area_key, rule, cadence, check_title, check_query, backtest_query, ready_query, connect_label, connect_href)
values ('customers.new_vs_ly', null, 'customers',
  'Tell me when new customers for a week run 25% under the same week last year.',
  'every week', 'New customers under last year',
$q$with b as (select date_trunc('week', (select public.silo_business_today()))::date - 7 as last_wk),
w as (
  select date_trunc('week', c.shopify_created_at)::date as wk, count(*) as n
    from public.shopify_customers c
   where c.company_entity_id = {{company}}
     and ((c.shopify_created_at >= (select last_wk - 77 from b) and c.shopify_created_at < (select last_wk + 7 from b))
       or (c.shopify_created_at >= (select last_wk - 441 from b) and c.shopify_created_at < (select last_wk - 357 from b)))
   group by 1
),
x as (
  select s.wk, coalesce(t.n, 0) as n, coalesce(l.n, 0) as ly,
         coalesce(l.n, 0) >= 50 and coalesce(t.n, 0) <= 0.75 * l.n as fired
    from (select b.last_wk - 7 * g as wk from b, generate_series(0, 11) g) s
    left join w t on t.wk = s.wk
    left join w l on l.wk = s.wk - 364
)
select x.wk as day, x.n as value, x.ly as last_year,
       to_char(f.n, 'FM999,999') || ' new customers last week, ' || round(100.0 * (f.ly - f.n) / f.ly) || '% under the same week last year.' as headline,
       null::numeric as stake_usd, '-' || round(100.0 * (f.ly - f.n) / f.ly) || '% vs last year' as stake_label, now() as as_of,
       '[]'::jsonb as records, f.wk::text || '|' || f.n as watch, '/v2/customers.html' as open_href
  from x, (select x.* from x, b where x.wk = b.last_wk) f
 where f.fired
 order by x.wk$q$,
$q$with b as (select date_trunc('week', (select public.silo_business_today()))::date - 7 as last_wk),
w as (
  select date_trunc('week', c.shopify_created_at)::date as wk, count(*) as n
    from public.shopify_customers c
   where c.company_entity_id = {{company}}
     and ((c.shopify_created_at >= (select last_wk - 77 from b) and c.shopify_created_at < (select last_wk + 7 from b))
       or (c.shopify_created_at >= (select last_wk - 441 from b) and c.shopify_created_at < (select last_wk - 357 from b)))
   group by 1
),
x as (
  select s.wk, coalesce(t.n, 0) as n, coalesce(l.n, 0) as ly,
         coalesce(l.n, 0) >= 50 and coalesce(t.n, 0) <= 0.75 * l.n as fired
    from (select b.last_wk - 7 * g as wk from b, generate_series(0, 11) g) s
    left join w t on t.wk = s.wk
    left join w l on l.wk = s.wk - 364
)
select to_char(x.wk, 'Mon FMDD') as label, x.n as value, x.ly as last_year, x.fired
  from x order by x.wk$q$,
$q$select 1 as ok from public.shopify_customers where company_entity_id = {{company}} limit 1$q$,
  'Needs a Shopify store connected', '/v2/integrations.html')
on conflict (offer_key, coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid))
do update set rule = excluded.rule, cadence = excluded.cadence, check_title = excluded.check_title,
              check_query = excluded.check_query, backtest_query = excluded.backtest_query, area_key = excluded.area_key,
              ready_query = excluded.ready_query, connect_label = excluded.connect_label, connect_href = excluded.connect_href,
              active = true;

insert into public.silo_today_watch_offers (offer_key, company_entity_id, area_key, rule, cadence, check_title, check_query, backtest_query, ready_query, connect_label, connect_href)
values ('cash.below_bills', null, 'cash',
  'Tell me when the bank holds less than the bills due in the next 14 days.',
  'every day', 'Bank below the bills due',
$q$with d as (select (select public.silo_business_today()) as today),
a as (
  select count(*)::int as accounts, sum(current_balance) as bank, (count(*) filter (where current_balance is null))::int as unstated
    from public.plaid_accounts
   where company_entity_id = {{company}} and type = 'depository'
),
o as (
  select p.amount_due, p.due_date
    from public.payment_requests p, d
   where p.company_entity_id = {{company}}
     and coalesce(p.workflow_status, '') not in ('paid', 'cancelled', 'rejected')
     and coalesce(p.completed, false) = false
     and p.due_date between d.today and d.today + 13
),
t as (select coalesce(sum(amount_due), 0) as bills, count(*)::int as n from o),
f as (select a.*, t.*, a.accounts > 0 and a.unstated = 0 and t.n > 0 and a.bank < t.bills as fired from a, t),
x as (
  select g::date as day, coalesce((select sum(o.amount_due) from o where o.due_date = g::date), 0) as amount
    from d, generate_series(d.today, d.today + 13, interval '1 day') g
)
select x.day, round(x.amount) as amount,
       'The bank holds $' || to_char(round(f.bank), 'FM999,999,999') || ' and $' || to_char(round(f.bills), 'FM999,999,999') || ' of bills fall due in the next 14 days.' as headline,
       round(f.bills - f.bank) as stake_usd, '$' || to_char(round(f.bills - f.bank), 'FM999,999,999') || ' short' as stake_label, now() as as_of,
       '[]'::jsonb as records, f.n || '|' || round(f.bank / 10000) || '|' || round(f.bills / 10000) as watch, '/v2/transactions.html' as open_href
  from x cross join f
 where f.fired
 order by x.day$q$,
$q$with d as (select (select public.silo_business_today()) as today),
a as (
  select count(*)::int as accounts, sum(current_balance) as bank, (count(*) filter (where current_balance is null))::int as unstated
    from public.plaid_accounts
   where company_entity_id = {{company}} and type = 'depository'
),
o as (
  select p.amount_due, p.due_date
    from public.payment_requests p, d
   where p.company_entity_id = {{company}}
     and coalesce(p.workflow_status, '') not in ('paid', 'cancelled', 'rejected')
     and coalesce(p.completed, false) = false
     and p.due_date between d.today and d.today + 13
),
t as (select coalesce(sum(amount_due), 0) as bills, count(*)::int as n from o),
f as (select a.*, t.*, a.accounts > 0 and a.unstated = 0 and t.n > 0 and a.bank < t.bills as fired from a, t)
select 'Now' as label, round(f.bank) as value, round(f.bills) as last_year, 'bills due in 14 days' as base_label, f.fired,
       '$' || to_char(round(f.bank), 'FM999,999,999') || ' vs $' || to_char(round(f.bills), 'FM999,999,999') as note
  from f$q$,
$q$select 1 as ok from public.plaid_accounts where company_entity_id = {{company}} and type = 'depository' limit 1$q$,
  'Needs a bank account you can see', '/v2/transactions.html')
on conflict (offer_key, coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid))
do update set rule = excluded.rule, cadence = excluded.cadence, check_title = excluded.check_title,
              check_query = excluded.check_query, backtest_query = excluded.backtest_query, area_key = excluded.area_key,
              ready_query = excluded.ready_query, connect_label = excluded.connect_label, connect_href = excluded.connect_href,
              active = true;

insert into public.silo_today_watch_offers (offer_key, company_entity_id, area_key, rule, cadence, check_title, check_query, backtest_query, ready_query, connect_label, connect_href)
values ('cost.costed_share', null, 'cost',
  'Tell me when less than 80% of last week’s sales have a known cost.',
  'every day', 'Sales without a cost',
$q$with s as (
  select x.sku, sum(x.total_net_sales) as rev
    from public.sales_by_day x
   where x.company_entity_id = {{company}}
     and x.day_date between (select public.silo_business_today()) - 7 and (select public.silo_business_today()) - 1
     and coalesce(x.sku, '') <> ''
   group by x.sku
  having sum(x.total_net_sales) > 0
),
c as (
  select s.sku, s.rev, coalesce(v.cost_unit, 0) > 0 as costed
    from s left join public.v_product_cost v on v.sku = s.sku and v.company_entity_id = {{company}}
),
t as (select coalesce(sum(rev), 0) as rev, coalesce(sum(rev) filter (where costed), 0) as rev_costed, (count(*) filter (where not costed))::int as missing from c),
top as (select sku, rev from c where not costed order by rev desc, sku limit 8)
select top.sku, round(top.rev) as net_sales,
       'SILO has a cost for ' || round(100 * t.rev_costed / t.rev) || '% of last week''s $' || to_char(round(t.rev), 'FM999,999,999') || ' of sales, and ' || t.missing || case when t.missing = 1 then ' product' else ' products' end || ' sold without one.' as headline,
       round(t.rev - t.rev_costed) as stake_usd, '$' || to_char(round(t.rev - t.rev_costed), 'FM999,999,999') || ' without a cost' as stake_label, now() as as_of,
       '[]'::jsonb as records, t.missing || '|' || round(100 * t.rev_costed / t.rev) as watch, '/v2/product-margin.html' as open_href
  from top cross join t
 where t.rev > 0 and t.rev_costed < 0.8 * t.rev
 order by top.rev desc, top.sku$q$,
$q$with s as (
  select x.sku, sum(x.total_net_sales) as rev
    from public.sales_by_day x
   where x.company_entity_id = {{company}}
     and x.day_date between (select public.silo_business_today()) - 7 and (select public.silo_business_today()) - 1
     and coalesce(x.sku, '') <> ''
   group by x.sku
  having sum(x.total_net_sales) > 0
),
c as (
  select s.sku, s.rev, coalesce(v.cost_unit, 0) > 0 as costed
    from s left join public.v_product_cost v on v.sku = s.sku and v.company_entity_id = {{company}}
),
t as (select coalesce(sum(rev), 0) as rev, coalesce(sum(rev) filter (where costed), 0) as rev_costed, (count(*) filter (where not costed))::int as missing from c)
select 'Now' as label, round(100 * t.rev_costed / nullif(t.rev, 0)) as value, 80 as last_year, 'the 80% line' as base_label,
       t.rev > 0 and t.rev_costed < 0.8 * t.rev as fired,
       coalesce(round(100 * t.rev_costed / nullif(t.rev, 0)) || '% costed', 'no sales last week') as note
  from t$q$,
$q$select 1 as ok from public.sales_by_day where company_entity_id = {{company}} and coalesce(sku, '') <> '' limit 1$q$,
  'Needs sales by product in SILO', '/v2/integrations.html')
on conflict (offer_key, coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid))
do update set rule = excluded.rule, cadence = excluded.cadence, check_title = excluded.check_title,
              check_query = excluded.check_query, backtest_query = excluded.backtest_query, area_key = excluded.area_key,
              ready_query = excluded.ready_query, connect_label = excluded.connect_label, connect_href = excluded.connect_href,
              active = true;

insert into public.silo_today_watch_offers (offer_key, company_entity_id, area_key, rule, cadence, check_title, check_query, backtest_query, ready_query, connect_label, connect_href)
values ('close.month_unlocked', null, 'close',
  'Tell me when last month is still open on the 10th.',
  'every day', 'Last month still open',
$q$with d as (select (select public.silo_business_today()) as today),
m as (select (date_trunc('month', d.today) - interval '1 day')::date as last_month_end, extract(day from d.today)::int as dom from d),
l as (select max(locked_through) as thru from public.accounting_period_locks where company_entity_id = {{company}}),
f as (select m.*, l.thru, m.dom >= 10 and (l.thru is null or l.thru < m.last_month_end) as fired from m, l)
select to_char(f.last_month_end, 'FMMonth YYYY') as month, coalesce(to_char(f.thru, 'Mon FMDD, YYYY'), 'never') as locked_through,
       to_char(f.last_month_end, 'FMMonth') || ' is still open on the ' || f.dom || case when f.dom in (11, 12, 13) then 'th' when f.dom % 10 = 1 then 'st' when f.dom % 10 = 2 then 'nd' when f.dom % 10 = 3 then 'rd' else 'th' end
         || coalesce(', and the books are locked only through ' || to_char(f.thru, 'Mon FMDD') || '.', ', and no month has been locked yet.') as headline,
       null::numeric as stake_usd, coalesce('locked through ' || to_char(f.thru, 'Mon FMDD'), 'never locked') as stake_label, now() as as_of,
       '[]'::jsonb as records, f.last_month_end::text || '|' || coalesce(f.thru::text, '') as watch, '/v2/accounting-month-end.html' as open_href
  from f where f.fired$q$,
$q$with d as (select (select public.silo_business_today()) as today),
m as (select (date_trunc('month', d.today) - interval '1 day')::date as last_month_end, extract(day from d.today)::int as dom from d),
l as (select max(locked_through) as thru from public.accounting_period_locks where company_entity_id = {{company}}),
f as (select m.*, l.thru, m.dom >= 10 and (l.thru is null or l.thru < m.last_month_end) as fired from m, l)
select 'Now' as label, f.dom as value, 10 as last_year, 'the 10th' as base_label, f.fired,
       coalesce('locked through ' || to_char(f.thru, 'Mon FMDD'), 'never locked') as note
  from f$q$,
$q$select 1 as ok from public.accounting_journal_register where company_entity_id = {{company}} limit 1$q$,
  'Needs journals posted from SILO', '/v2/accounting-month-end.html')
on conflict (offer_key, coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid))
do update set rule = excluded.rule, cadence = excluded.cadence, check_title = excluded.check_title,
              check_query = excluded.check_query, backtest_query = excluded.backtest_query, area_key = excluded.area_key,
              ready_query = excluded.ready_query, connect_label = excluded.connect_label, connect_href = excluded.connect_href,
              active = true;

insert into public.silo_today_watch_offers (offer_key, company_entity_id, area_key, rule, cadence, check_title, check_query, backtest_query, ready_query, connect_label, connect_href)
values ('team.tasks_overdue', null, 'team',
  'Tell me when a task goes past its due date.',
  'every day', 'Tasks gone past due',
$q$with d as (select (select public.silo_business_today()) as today),
t as (
  select v.task_title, v.assigned_to_name, v.due_date, d.today - v.due_date as late
    from public.tasks_v v, d
   where v.company_entity_id = {{company}} and v.completed_at is null
     and v.due_date < d.today and v.due_date >= d.today - 7
),
n as (select count(*)::int as n,
             (select count(*)::int from public.tasks_v v, d where v.company_entity_id = {{company}} and v.completed_at is null and v.due_date < d.today) as all_late
        from t)
select x.task_title as task, coalesce(x.assigned_to_name, 'nobody') as owner, to_char(x.due_date, 'Mon FMDD') as was_due, x.late as days_late,
       n.n || case when n.n = 1 then ' task went' else ' tasks went' end || ' past due this week, ' || n.all_late || ' past due in all.' as headline,
       null::numeric as stake_usd, n.n || ' this week' as stake_label, now() as as_of,
       '[]'::jsonb as records, n.n || '|' || n.all_late as watch, '/v2/tasks.html' as open_href
  from (select * from t order by late desc, task_title limit 8) x cross join n
 order by x.late desc, x.task_title$q$,
$q$with b as (select date_trunc('week', (select public.silo_business_today()))::date - 7 as last_wk),
s as (select b.last_wk - 7 * g as wk from b, generate_series(0, 11) g),
x as (
  select s.wk, (select count(*) from public.tasks_v v
                 where v.company_entity_id = {{company}} and v.due_date >= s.wk and v.due_date < s.wk + 7
                   and (v.completed_at is null or v.completed_at >= s.wk + 7))::int as n
    from s
)
select to_char(x.wk, 'Mon FMDD') as label, x.n as value, null::int as last_year, x.n > 0 as fired
  from x order by x.wk$q$,
$q$select 1 as ok from public.tasks_v where company_entity_id = {{company}} limit 1$q$,
  'Needs tasks in SILO', '/v2/tasks.html')
on conflict (offer_key, coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid))
do update set rule = excluded.rule, cadence = excluded.cadence, check_title = excluded.check_title,
              check_query = excluded.check_query, backtest_query = excluded.backtest_query, area_key = excluded.area_key,
              ready_query = excluded.ready_query, connect_label = excluded.connect_label, connect_href = excluded.connect_href,
              active = true;

select public.attach_stamp_company_entity_id_triggers();
