-- SILO's five built-in dashboards, rebuilt to the mockup signed off 2026-12-23.
--
-- Overview, Sales, Marketing, Inventory and Purchasing each answer one question:
-- a row of numbers, a lead row, then tables ranked by what is at stake. Five new
-- system reports hold their queries; the reports the old tiles read stay in the
-- library. Copies people made are their own and are not touched.
--
-- "On order" is one definition here: every status a company marks as open
-- (po_status_options.is_open), less the units already received.
--
-- Re-runnable: views are replaced, reports and tiles upserted by fixed id, and
-- tiles a board no longer has are deleted by board.

create or replace view public.open_po_lines_v with (security_invoker = true) as
select h.company_entity_id,
       h.id as po_header_id,
       h.po_name,
       f.factory_name,
       h.status,
       h.order_date,
       coalesce(p.eta, h.expected_arrival_date) as arrives,
       l.id as po_line_id,
       l.title_snapshot as product_title,
       nullif(btrim(l.product_type_snapshot), '') as product_type,
       l.sku_snapshot as sku,
       coalesce(l.qty, 0)::numeric as units_ordered,
       greatest(coalesce(l.qty, 0) - coalesce(r.units, 0), 0)::numeric as units_open,
       greatest(coalesce(l.qty, 0) - coalesce(r.units, 0), 0) * nullif(l.unit_cost, 0) as cost_open
  from public.po_headers h
  left join public.factories f on f.id = h.factory_id
  left join public.po_lines l on l.po_header_id = h.id
  left join (
    select sl.po_line_id, sum(coalesce(sl.qty, pl.qty, 0)) as units
      from public.incoming_shipment_lines sl
      join public.incoming_shipments s on s.id = sl.shipment_id
      join public.po_lines pl on pl.id = sl.po_line_id -- no quantity means the whole line
     where s.received_date is not null or s.shipment_status in ('Received', 'Delivered')
     group by sl.po_line_id
  ) r on r.po_line_id = l.id
  left join (
    select s.po_header_id, max(coalesce(b.ata, b.eta, s.eta)) as eta
      from public.incoming_shipments s
      left join public.shipment_bookings b on b.id = s.booking_id
     where s.received_date is null and coalesce(s.shipment_status, '') not in ('Received', 'Delivered')
     group by s.po_header_id
  ) p on p.po_header_id = h.id
 where exists (select 1 from public.po_status_options o
                where o.company_entity_id = h.company_entity_id
                  and lower(btrim(o.name)) = lower(btrim(h.status))
                  and o.is_open);
comment on view public.open_po_lines_v is
  'One row per line of an open purchase order, open being any status the company marks open. units_open and cost_open are what is still to come; arrives is the undelivered shipments'' latest ETA, else the order''s own date. An order with no lines has one row with po_line_id null.';

-- The choices a dashboard's Platform, Factory and Product type pickers offer.
create or replace view public.silo_report_options_v with (security_invoker = true) as
select company_entity_id, 'platform'::text as source, platform as value,
       replace(initcap(replace(regexp_replace(platform, '_ads$', ''), '_', ' ')), 'Tiktok', 'TikTok') as label
  from public.marketing_kpis_daily
 where platform <> 'ga4'
 group by company_entity_id, platform
union all
select company_entity_id, 'factory', coalesce(factory_name, 'No factory'), coalesce(factory_name, 'No factory')
  from public.open_po_lines_v
 group by company_entity_id, coalesce(factory_name, 'No factory')
union all
select company_entity_id, 'product_type', product_type, product_type
  from public.inventory_on_hand_current_v
 where nullif(btrim(product_type), '') is not null
 group by company_entity_id, product_type;
comment on view public.silo_report_options_v is
  'What a dashboard picker offers: source is platform, factory or product_type.';

revoke all on public.open_po_lines_v, public.silo_report_options_v from public, anon, authenticated;
grant select on public.open_po_lines_v, public.silo_report_options_v to authenticated, service_role;

-- ── Reports ────────────────────────────────────────────────────────────────

insert into public.silo_chat_saved_reports (id, company_entity_id, created_by, title, description, queries_run, parameters, columns_metadata, source, visibility) values
('b0a4d000-0000-4000-a000-000000000001', null, null, 'Business Overview', 'Sales, orders and average order against last year, what needs attention, best sellers with the stock left, and the next arrivals. Last year is 364 days earlier, so weekdays line up.',
array[
$q$with s as materialized (
  select sum(total_net_sales) filter (where day_date between {{date_from}} and {{date_to}}) as net_sales,
         sum(total_net_sales) filter (where day_date between {{date_from}} - 364 and {{date_to}} - 364) as net_sales_ly
    from silo_sales_day_v
   where day_date between {{date_from}} and {{date_to}} or day_date between {{date_from}} - 364 and {{date_to}} - 364
), o as materialized (
  select sum(orders) filter (where day_date between {{date_from}} and {{date_to}}) as orders,
         sum(orders) filter (where day_date between {{date_from}} - 364 and {{date_to}} - 364) as orders_ly
    from silo_orders_day_v
   where not is_cancelled
     and (day_date between {{date_from}} and {{date_to}} or day_date between {{date_from}} - 364 and {{date_to}} - 364)
)
select round(s.net_sales, 2) as net_sales, round(s.net_sales_ly, 2) as net_sales_ly,
       o.orders::bigint as orders, o.orders_ly::bigint as orders_ly,
       round(s.net_sales / nullif(o.orders, 0), 2) as average_order,
       round(s.net_sales_ly / nullif(o.orders_ly, 0), 2) as average_order_ly
  from s cross join o
 where s.net_sales is not null or o.orders is not null$q$,
$q$with days as (
  select d::date as day_date from generate_series({{date_from}}, {{date_to}}, interval '1 day') d
), now_days as materialized (
  select day_date, sum(total_net_sales) as net_sales from silo_sales_day_v
   where day_date between {{date_from}} and {{date_to}}
   group by day_date
), ly_days as materialized (
  select day_date + 364 as day_date, sum(total_net_sales) as net_sales from silo_sales_day_v
   where day_date between {{date_from}} - 364 and {{date_to}} - 364
   group by day_date
)
select d.day_date, round(n.net_sales, 2) as net_sales, round(l.net_sales, 2) as net_sales_ly
  from days d
  left join now_days n using (day_date)
  left join ly_days l using (day_date)
 where n.net_sales is not null or l.net_sales is not null
 order by d.day_date$q$,
$q$with today as (
  select (select silo_business_today()) as d
), sold as materialized (
  select v.product_title,
         sum(v.units_sold) filter (where v.day_date >= (select d from today) - 21) as units_21d,
         sum(v.net_sales) filter (where v.day_date >= (select d from today) - 21) as net_21d,
         sum(v.units_sold) as units_90d
    from silo_product_day_v v
   where v.day_date between (select d from today) - 90 and (select d from today) - 1
   group by v.product_title
), stock as materialized (
  select product_title, min(nullif(product_type, '')) as product_type, sum(total_available_quantity) as units_on_hand
    from inventory_on_hand_current_v
   where nullif(btrim(product_title), '') is not null
     and lower(btrim(product_title)) not in ('x-redo', 'shipping')
     and product_title not ilike '%package protection%'
   group by product_title
)
, coming as materialized (
  select product_title, sum(units_open) as units_on_order,
         min(arrives) filter (where arrives >= (select d from today) and units_open > 0) as arrives
    from open_po_lines_v group by product_title
), leads as materialized (
  select product_title, lead_days_used, company_median_lead_days from product_lead_time_v
), best as materialized (
  select k.product_title, k.product_type, s.net_21d / 3 as weekly_sales, greatest(k.units_on_hand, 0) as units_on_hand,
         greatest(k.units_on_hand, 0) / nullif(s.units_21d / 3.0, 0) as weeks_left,
         nullif(c.units_on_order, 0) as units_on_order, c.arrives,
         coalesce(l.lead_days_used, (select max(company_median_lead_days) from leads)) / 7.0 as lead_weeks
    from stock k
    join sold s using (product_title)
    left join coming c using (product_title)
    left join leads l using (product_title)
   where s.units_21d > 0 and s.net_21d > 0
     and not exists (select 1 from product_type_profile p
                      where p.company_entity_id = (select active_company_id())
                        and p.product_type = k.product_type and p.is_forecastable is false)
   order by s.net_21d desc, k.product_title
   limit 100
)
, orders as materialized (
  select po_header_id, max(arrives) as arrives, sum(units_open) as units, sum(cost_open) as cost
    from open_po_lines_v group by po_header_id
  having sum(units_open) > 0 or count(po_line_id) = 0
), late as (
  select count(*) as orders, sum(units) as units, sum(cost) as cost, max((select d from today) - arrives) as oldest
    from orders where arrives < (select d from today)
), short as (
  select count(*) as products, sum(weekly_sales) as weekly_sales from best where weeks_left < lead_weeks and units_on_order is null
), still as (
  select count(*) as products, sum(k.units_on_hand) as units
    from stock k left join sold s using (product_title)
   where k.units_on_hand > 0 and coalesce(s.units_90d, 0) <= 0
), visits as (
  select 100.0 * sum(sessions_that_completed_checkout) filter (where day_date between {{date_from}} and {{date_to}})
           / nullif(sum(sessions) filter (where day_date between {{date_from}} and {{date_to}}), 0) as now,
         100.0 * sum(sessions_that_completed_checkout) filter (where day_date between {{date_from}} - 364 and {{date_to}} - 364)
           / nullif(sum(sessions) filter (where day_date between {{date_from}} - 364 and {{date_to}} - 364), 0) as ly
    from shopify_sessions_daily
   where day_date between {{date_from}} and {{date_to}} or day_date between {{date_from}} - 364 and {{date_to}} - 364
), spend as (
  select sum(spend) filter (where day_date between {{date_from}} and {{date_to}}) as now,
         sum(spend) filter (where day_date between {{date_from}} - 364 and {{date_to}} - 364) as ly
    from marketing_kpis_daily
   where platform <> 'ga4'
     and (day_date between {{date_from}} and {{date_to}} or day_date between {{date_from}} - 364 and {{date_to}} - 364)
), online as (
  select sum(total_net_sales) filter (where day_date between {{date_from}} and {{date_to}}) as now,
         sum(total_net_sales) filter (where day_date between {{date_from}} - 364 and {{date_to}} - 364) as ly
    from silo_sales_day_v
   where location_tag = any((select silo_channel_location_tags('online'))::text[])
     and (day_date between {{date_from}} and {{date_to}} or day_date between {{date_from}} - 364 and {{date_to}} - 364)
), ads as (
  select online.now / nullif(spend.now, 0) as now, online.ly / nullif(spend.ly, 0) as ly from online cross join spend
)
select a.headline, a.detail, a.figure, a.board_id
  from (
    select 1 as ord, orders || case when orders = 1 then ' order is late' else ' orders are late' end as headline,
           to_char(units, 'FM999,999,990') || ' units, oldest ' || oldest || ' days' as detail,
           case when cost > 0 then '$' || to_char(cost, 'FM999,999,990') else '' end as figure,
           '5110da5b-0000-4000-a000-000000000014' as board_id
      from late where orders > 0
    union all
    select 2, products || case when products = 1 then ' best seller has' else ' best sellers have' end || ' nothing on order',
           'They sell out before a reorder can land', '$' || to_char(weekly_sales, 'FM999,999,990') || ' a week',
           '5110da5b-0000-4000-a000-000000000013'
      from short where products > 0
    union all
    select 3, 'Site conversion is down', round(now, 2) || '% now, ' || round(ly, 2) || '% last year',
           round(now - ly, 2) || ' pts', '5110da5b-0000-4000-a000-000000000012'
      from visits where now < 0.95 * ly
    union all
    select 4, 'Ads return less', '$' || round(now, 2) || ' online sales per ad dollar, $' || round(ly, 2) || ' last year',
           round(100 * (now / ly - 1)) || '%', '5110da5b-0000-4000-a000-000000000012'
      from ads where now < 0.95 * ly
    union all
    select 5, to_char(units, 'FM999,999,990') || ' units sold nothing in 90 days',
           to_char(products, 'FM999,999,990') || case when products = 1 then ' product' else ' products' end,
           '', '5110da5b-0000-4000-a000-000000000013'
      from still where products > 0
  ) a
 order by a.ord$q$,
$q$with sold as materialized (
  select product_title, sum(net_sales) as net_sales, sum(units_sold) as units_sold
    from silo_product_day_v
   where day_date between {{date_from}} and {{date_to}}
     and lower(product_title) <> 'x-redo'
     and product_title not ilike '%package protection%'
   group by product_title
   order by net_sales desc nulls last
   limit 100
), stock as materialized (
  select product_title, min(nullif(product_type, '')) as product_type, sum(total_available_quantity) as units_on_hand
    from inventory_on_hand_current_v
   where product_title in (select product_title from sold)
   group by product_title
)
select s.product_title, k.product_type, round(s.net_sales, 2) as net_sales, s.units_sold, k.units_on_hand
  from sold s left join stock k using (product_title)
 order by s.net_sales desc nulls last, s.product_title$q$,
$q$with today as (
  select (select silo_business_today()) as d
), orders as materialized (
  select po_header_id, max(po_name) as po_name, coalesce(max(factory_name), 'No factory') as factory_name,
         max(arrives) as arrives, sum(units_open) as units, round(sum(cost_open)) as cost
    from open_po_lines_v
   group by po_header_id
  having sum(units_open) > 0 or count(po_line_id) = 0
)
select po_name, factory_name, arrives, units, cost
  from orders cross join today
 where arrives >= d
 order by arrives, units desc, po_name
 limit 100$q$
],
$j$[{"key": "date_from", "type": "date", "label": "From", "default": "today-28d", "date_basis": "company"}, {"key": "date_to", "type": "date", "label": "Through", "default": "today-1d", "date_basis": "company"}]$j$::jsonb,
$j${"net_sales": {"label": "Net sales", "semantic": "currency"}, "net_sales_ly": {"label": "Last year", "semantic": "currency"}, "orders": {"label": "Orders", "semantic": "count"}, "orders_ly": {"label": "Orders, last year", "semantic": "count"}, "average_order": {"label": "Average order", "semantic": "currency"}, "average_order_ly": {"label": "Average order, last year", "semantic": "currency"}, "day_date": {"label": "Day", "semantic": "date"}, "headline": {"label": "Headline", "semantic": "category", "record": "dashboard", "record_key": "board_id"}, "detail": {"label": "Detail", "semantic": "category"}, "figure": {"label": "Figure", "semantic": "category"}, "board_id": {"label": "Dashboard", "semantic": "category"}, "product_title": {"label": "Product", "semantic": "category", "record": "product"}, "product_type": {"label": "Type", "semantic": "category"}, "units_sold": {"label": "Units", "semantic": "count"}, "units_on_hand": {"label": "On hand", "semantic": "count"}, "po_name": {"label": "Order", "semantic": "category", "record": "po"}, "factory_name": {"label": "Factory", "semantic": "category"}, "arrives": {"label": "Arrives", "semantic": "date"}, "units": {"label": "Units", "semantic": "count"}, "cost": {"label": "Cost", "semantic": "currency"}, "_queries": [{"index": 0, "title": "Headline numbers", "chart": false}, {"index": 1, "title": "Net sales by day", "chart": true}, {"index": 2, "title": "Needs attention", "chart": false}, {"index": 3, "title": "Best sellers and stock left", "chart": false}, {"index": 4, "title": "Arriving next", "chart": false}]}$j$::jsonb, 'system', 'company')
on conflict (id) do update set company_entity_id = null, created_by = null, title = excluded.title, description = excluded.description,
  queries_run = excluded.queries_run, parameters = excluded.parameters, columns_metadata = excluded.columns_metadata,
  source = excluded.source, visibility = excluded.visibility;

insert into public.silo_chat_saved_reports (id, company_entity_id, created_by, title, description, queries_run, parameters, columns_metadata, source, visibility) values
('b0a4d000-0000-4000-a000-000000000002', null, null, 'Sales Headlines', 'Gross to net, orders, stores, channels and products for a period, against the same weekdays last year. Order value is the order subtotal by channel, so it differs from net sales by refunds.',
array[
$q$with days as materialized (
  select 'now' as period, total_gross_sales, total_discounts, total_refunds, total_net_sales
    from silo_sales_day_v
   where day_date between {{date_from}} and {{date_to}}
     and ({{location}} = 'all' or location_tag = {{location}})
  union all
  select 'ly', total_gross_sales, total_discounts, total_refunds, total_net_sales
    from silo_sales_day_v
   where day_date between {{date_from}} - 364 and {{date_to}} - 364
     and ({{location}} = 'all' or location_tag = {{location}})
), t as (
  select sum(total_gross_sales) filter (where period = 'now') as gross_sales,
         sum(total_gross_sales) filter (where period = 'ly') as gross_sales_ly,
         sum(total_discounts) filter (where period = 'now') as discounts,
         sum(total_discounts) filter (where period = 'ly') as discounts_ly,
         sum(total_refunds) filter (where period = 'now') as refunds,
         sum(total_refunds) filter (where period = 'ly') as refunds_ly,
         sum(total_net_sales) filter (where period = 'now') as net_sales,
         sum(total_net_sales) filter (where period = 'ly') as net_sales_ly
    from days
)
select round(gross_sales, 2) as gross_sales, round(gross_sales_ly, 2) as gross_sales_ly,
       round(discounts, 2) as discounts, round(discounts_ly, 2) as discounts_ly,
       round(refunds, 2) as refunds, round(refunds_ly, 2) as refunds_ly,
       round(net_sales, 2) as net_sales, round(net_sales_ly, 2) as net_sales_ly,
       round(100 * discounts / nullif(gross_sales, 0), 1) || '% of gross'
         || coalesce(', ' || round(100 * discounts_ly / nullif(gross_sales_ly, 0), 1) || '% last year', '') as discount_share,
       round(100 * refunds / nullif(gross_sales, 0), 1) || '% of gross'
         || coalesce(', ' || round(100 * refunds_ly / nullif(gross_sales_ly, 0), 1) || '% last year', '') as refund_share
  from t
 where net_sales is not null or net_sales_ly is not null$q$,
$q$with t as (
  select sum(orders) filter (where day_date between {{date_from}} and {{date_to}}) as orders,
         sum(orders) filter (where day_date between {{date_from}} - 364 and {{date_to}} - 364) as orders_ly
    from silo_orders_day_v
   where not is_cancelled
     and (day_date between {{date_from}} and {{date_to}} or day_date between {{date_from}} - 364 and {{date_to}} - 364)
     and ({{channel}} = 'all' or resolved_channel_name = {{channel}})
)
select orders::bigint as orders, orders_ly::bigint as orders_ly from t where orders is not null or orders_ly is not null$q$,
$q$with days as (
  select d::date as day_date from generate_series({{date_from}}, {{date_to}}, interval '1 day') d
), now_days as materialized (
  select day_date, sum(total_net_sales) as net_sales from silo_sales_day_v
   where day_date between {{date_from}} and {{date_to}}
     and ({{location}} = 'all' or location_tag = {{location}})
   group by day_date
), ly_days as materialized (
  select day_date + 364 as day_date, sum(total_net_sales) as net_sales from silo_sales_day_v
   where day_date between {{date_from}} - 364 and {{date_to}} - 364
     and ({{location}} = 'all' or location_tag = {{location}})
   group by day_date
)
select d.day_date, round(n.net_sales, 2) as net_sales, round(l.net_sales, 2) as net_sales_ly
  from days d
  left join now_days n using (day_date)
  left join ly_days l using (day_date)
 where n.net_sales is not null or l.net_sales is not null
 order by d.day_date$q$,
$q$with t as materialized (
  select sum(total_gross_sales) as gross, sum(total_discounts) as discounts,
         sum(total_refunds) as refunds, sum(total_net_sales) as net
    from silo_sales_day_v
   where day_date between {{date_from}} and {{date_to}}
     and ({{location}} = 'all' or location_tag = {{location}})
)
select s.step, round(s.amount, 2) as amount
  from t cross join lateral (values
    (1, 'Gross', t.gross), (2, 'Discounts', -t.discounts), (3, 'Refunds', -t.refunds),
    (4, 'Other', t.net - (t.gross - t.discounts - t.refunds)), (5, 'Net', t.net)
  ) s(ord, step, amount)
 where t.net is not null and (s.ord <> 4 or round(s.amount, 2) <> 0)
 order by s.ord$q$,
$q$with days as materialized (
  select location_tag, total_net_sales as net_sales, null::numeric as net_sales_ly from silo_sales_day_v
   where day_date between {{date_from}} and {{date_to}} and ({{location}} = 'all' or location_tag = {{location}})
  union all
  select location_tag, null, total_net_sales from silo_sales_day_v
   where day_date between {{date_from}} - 364 and {{date_to}} - 364 and ({{location}} = 'all' or location_tag = {{location}})
), stores as materialized (
  select location_tag, sum(net_sales) as net_sales, sum(net_sales_ly) as net_sales_ly,
         location_tag = any((select silo_channel_location_tags('online'))::text[]) as online
    from days group by location_tag
   having coalesce(sum(net_sales), 0) <> 0 or coalesce(sum(net_sales_ly), 0) <> 0
)
select coalesce(l.label, initcap(replace(s.location_tag, '_', ' ')), 'Unknown') as store,
       round(coalesce(s.net_sales, 0), 2) as net_sales,
       round(s.net_sales_ly, 2) as net_sales_ly,
       round(s.net_sales / nullif(s.net_sales_ly, 0) - 1, 4) as change_pct
  from stores s
  left join silo_report_locations_v l on l.location_tag = s.location_tag
 where not coalesce(s.online, false)
    or not exists (select 1 from stores x where not coalesce(x.online, false) and x.net_sales > 0)
 order by net_sales desc$q$,
$q$select resolved_channel_name as channel,
       sum(orders)::bigint as orders,
       round(sum(subtotal_price), 2) as order_value,
       round(sum(subtotal_price) / nullif(sum(orders), 0), 2) as average_order
  from silo_orders_day_v
 where day_date between {{date_from}} and {{date_to}}
   and not is_cancelled
   and ({{channel}} = 'all' or resolved_channel_name = {{channel}})
 group by 1
 order by order_value desc$q$,
$q$with sold as materialized (
  select product_title, sum(net_sales) as net_sales, sum(units_sold) as units_sold
    from silo_product_day_v
   where day_date between {{date_from}} and {{date_to}}
     and ({{location}} = 'all' or location_tag = {{location}})
     and lower(product_title) <> 'x-redo'
     and product_title not ilike '%package protection%'
   group by product_title
   order by net_sales desc nulls last
   limit 100
), stock as materialized (
  select product_title, min(nullif(product_type, '')) as product_type, sum(total_available_quantity) as units_on_hand
    from inventory_on_hand_current_v
   where product_title in (select product_title from sold)
     and ({{location}} = 'all' or location_tag = {{location}})
   group by product_title
)
select s.product_title, k.product_type, round(s.net_sales, 2) as net_sales, s.units_sold, k.units_on_hand
  from sold s left join stock k using (product_title)
 order by s.net_sales desc nulls last, s.product_title$q$
],
$j$[{"key": "date_from", "type": "date", "label": "From", "default": "today-28d", "date_basis": "company"}, {"key": "date_to", "type": "date", "label": "Through", "default": "today-1d", "date_basis": "company"}, {"key": "location", "type": "text", "label": "Location", "default": "all", "options_source": "location"}, {"key": "channel", "type": "text", "label": "Channel", "default": "all", "options_source": "channel"}]$j$::jsonb,
$j${"gross_sales": {"label": "Gross sales", "semantic": "currency"}, "gross_sales_ly": {"label": "Gross sales, last year", "semantic": "currency"}, "discounts": {"label": "Discounts", "semantic": "currency"}, "discounts_ly": {"label": "Discounts, last year", "semantic": "currency"}, "refunds": {"label": "Refunds", "semantic": "currency"}, "refunds_ly": {"label": "Refunds, last year", "semantic": "currency"}, "net_sales": {"label": "Net sales", "semantic": "currency"}, "net_sales_ly": {"label": "Last year", "semantic": "currency"}, "discount_share": {"label": "Discount share", "semantic": "category"}, "refund_share": {"label": "Refund share", "semantic": "category"}, "orders": {"label": "Orders", "semantic": "count"}, "orders_ly": {"label": "Orders, last year", "semantic": "count"}, "day_date": {"label": "Day", "semantic": "date"}, "step": {"label": "Step", "semantic": "category"}, "amount": {"label": "Amount", "semantic": "currency"}, "store": {"label": "Store", "semantic": "category"}, "change_pct": {"label": "Change", "semantic": "fraction"}, "channel": {"label": "Channel", "semantic": "category"}, "order_value": {"label": "Order value", "semantic": "currency"}, "average_order": {"label": "Average order", "semantic": "currency"}, "product_title": {"label": "Product", "semantic": "category", "record": "product"}, "product_type": {"label": "Type", "semantic": "category"}, "units_sold": {"label": "Units", "semantic": "count"}, "units_on_hand": {"label": "On hand", "semantic": "count"}, "_queries": [{"index": 0, "title": "Gross to net", "chart": false}, {"index": 1, "title": "Orders", "chart": false}, {"index": 2, "title": "Net sales by day", "chart": true}, {"index": 3, "title": "Gross to net, step by step", "chart": true}, {"index": 4, "title": "Stores", "chart": true}, {"index": 5, "title": "Channels", "chart": true}, {"index": 6, "title": "Products", "chart": false}]}$j$::jsonb, 'system', 'company')
on conflict (id) do update set company_entity_id = null, created_by = null, title = excluded.title, description = excluded.description,
  queries_run = excluded.queries_run, parameters = excluded.parameters, columns_metadata = excluded.columns_metadata,
  source = excluded.source, visibility = excluded.visibility;

insert into public.silo_chat_saved_reports (id, company_entity_id, created_by, title, description, queries_run, parameters, columns_metadata, source, visibility) values
('b0a4d000-0000-4000-a000-000000000003', null, null, 'Marketing Headlines', 'Ad spend, online net sales and site conversion against last year, each platform, and the products getting the most ad spend with the stock left. Credited is what the platforms claim, and claims overlap.',
array[
$q$with spend as materialized (
  select sum(spend) filter (where day_date between {{date_from}} and {{date_to}}) as ad_spend,
         sum(spend) filter (where day_date between {{date_from}} - 364 and {{date_to}} - 364) as ad_spend_ly
    from marketing_kpis_daily
   where platform <> 'ga4'
     and (day_date between {{date_from}} and {{date_to}} or day_date between {{date_from}} - 364 and {{date_to}} - 364)
), online as materialized (
  select sum(total_net_sales) filter (where day_date between {{date_from}} and {{date_to}}) as online_net_sales,
         sum(total_net_sales) filter (where day_date between {{date_from}} - 364 and {{date_to}} - 364) as online_net_sales_ly
    from silo_sales_day_v
   where location_tag = any((select silo_channel_location_tags('online'))::text[])
     and (day_date between {{date_from}} and {{date_to}} or day_date between {{date_from}} - 364 and {{date_to}} - 364)
)
select round(ad_spend, 2) as ad_spend, round(ad_spend_ly, 2) as ad_spend_ly,
       round(online_net_sales, 2) as online_net_sales, round(online_net_sales_ly, 2) as online_net_sales_ly,
       round(online_net_sales / nullif(ad_spend, 0), 2) as sales_per_ad_dollar,
       round(online_net_sales_ly / nullif(ad_spend_ly, 0), 2) as sales_per_ad_dollar_ly
  from spend cross join online
 where ad_spend is not null or online_net_sales is not null$q$,
$q$with t as (
  select sum(sessions) filter (where day_date between {{date_from}} and {{date_to}}) as sessions,
         sum(sessions_that_completed_checkout) filter (where day_date between {{date_from}} and {{date_to}}) as checkouts,
         sum(sessions) filter (where day_date between {{date_from}} - 364 and {{date_to}} - 364) as sessions_ly,
         sum(sessions_that_completed_checkout) filter (where day_date between {{date_from}} - 364 and {{date_to}} - 364) as checkouts_ly
    from shopify_sessions_daily
   where day_date between {{date_from}} and {{date_to}} or day_date between {{date_from}} - 364 and {{date_to}} - 364
)
select sessions::bigint as sessions, sessions_ly::bigint as sessions_ly,
       round(checkouts::numeric / nullif(sessions, 0), 5) as site_conversion,
       round(checkouts_ly::numeric / nullif(sessions_ly, 0), 5) as site_conversion_ly
  from t where sessions > 0$q$,
$q$with spend as materialized (
  select day_date, sum(spend) as ad_spend from marketing_kpis_daily
   where platform <> 'ga4' and day_date between {{date_from}} and {{date_to}} group by day_date
), online as materialized (
  select day_date, sum(total_net_sales) as online_net_sales from silo_sales_day_v
   where location_tag = any((select silo_channel_location_tags('online'))::text[])
     and day_date between {{date_from}} and {{date_to}} group by day_date
)
select sp.day_date, round(sp.ad_spend, 2) as ad_spend, round(o.online_net_sales, 2) as online_net_sales,
       round(o.online_net_sales / nullif(sp.ad_spend, 0), 2) as sales_per_ad_dollar
  from spend sp left join online o using (day_date)
 where sp.ad_spend > 0
 order by sp.day_date$q$,
$q$with days as materialized (
  select platform, day_date, spend, conversion_value from marketing_kpis_daily
   where platform <> 'ga4'
     and ({{platform}} = 'all' or platform = {{platform}})
     and day_date between {{date_from}} - ({{date_to}} - {{date_from}} + 1) and {{date_to}}
)
select replace(initcap(replace(regexp_replace(d.platform, '_ads$', ''), '_', ' ')), 'Tiktok', 'TikTok') as platform,
       round(sum(d.spend) filter (where d.day_date >= {{date_from}}), 2) as spend,
       round(sum(d.spend) filter (where d.day_date < {{date_from}}), 2) as spend_before,
       round(sum(d.conversion_value) filter (where d.day_date >= {{date_from}}), 2) as credited,
       round(sum(d.conversion_value) filter (where d.day_date >= {{date_from}})
             / nullif(sum(d.spend) filter (where d.day_date >= {{date_from}}), 0), 2) as ad_return
  from days d
 group by 1
having sum(d.spend) > 0
 order by spend desc nulls last$q$,
$q$with ads as materialized (
  select product_title, sum(spend) as spend, sum(conversion_value) as credited
    from ad_product_performance_v
   where day_date between {{date_from}} and {{date_to}}
     and ({{platform}} = 'all' or platform = {{platform}})
     and nullif(btrim(product_title), '') is not null
   group by product_title
  having sum(spend) > 0
   order by spend desc
   limit 40
), sold as materialized (
  select product_title, sum(units_sold) / 3.0 as weekly_units
    from silo_product_day_v
   where day_date between (select silo_business_today()) - 21 and (select silo_business_today()) - 1
     and product_title in (select product_title from ads)
   group by product_title
), stock as materialized (
  select product_title, sum(total_available_quantity) as units_on_hand
    from inventory_on_hand_current_v where product_title in (select product_title from ads) group by product_title
), coming as materialized (
  select product_title, sum(units_open) as units_on_order,
         min(arrives) filter (where arrives >= (select silo_business_today()) and units_open > 0) as arrives
    from open_po_lines_v where product_title in (select product_title from ads) group by product_title
)
select a.product_title, round(a.spend, 2) as spend, round(a.credited, 2) as credited,
       round(a.credited / nullif(a.spend, 0), 2) as ad_return,
       k.units_on_hand,
       case when s.weekly_units > 0 and k.units_on_hand is not null
            then round(greatest(k.units_on_hand, 0) / s.weekly_units, 1) end as weeks_left,
       nullif(c.units_on_order, 0) as units_on_order, c.arrives
  from ads a
  left join sold s using (product_title)
  left join stock k using (product_title)
  left join coming c using (product_title)
 order by a.spend desc, a.product_title$q$
],
$j$[{"key": "date_from", "type": "date", "label": "From", "default": "today-28d", "date_basis": "company"}, {"key": "date_to", "type": "date", "label": "Through", "default": "today-1d", "date_basis": "company"}, {"key": "platform", "type": "text", "label": "Platform", "default": "all", "options_source": "platform"}]$j$::jsonb,
$j${"ad_spend": {"label": "Ad spend", "semantic": "currency"}, "ad_spend_ly": {"label": "Ad spend, last year", "semantic": "currency"}, "online_net_sales": {"label": "Online net sales", "semantic": "currency"}, "online_net_sales_ly": {"label": "Online net sales, last year", "semantic": "currency"}, "sales_per_ad_dollar": {"label": "Online sales per ad dollar", "semantic": "currency"}, "sales_per_ad_dollar_ly": {"label": "Last year", "semantic": "currency"}, "sessions": {"label": "Visits", "semantic": "count"}, "sessions_ly": {"label": "Visits, last year", "semantic": "count"}, "site_conversion": {"label": "Site conversion", "semantic": "fraction"}, "site_conversion_ly": {"label": "Site conversion, last year", "semantic": "fraction"}, "day_date": {"label": "Day", "semantic": "date"}, "platform": {"label": "Platform", "semantic": "category"}, "spend": {"label": "Spend", "semantic": "currency"}, "spend_before": {"label": "Period before", "semantic": "currency"}, "credited": {"label": "Credited", "semantic": "currency"}, "ad_return": {"label": "Return", "semantic": "number"}, "product_title": {"label": "Product", "semantic": "category", "record": "product"}, "units_on_hand": {"label": "On hand", "semantic": "count"}, "weeks_left": {"label": "Weeks left", "semantic": "number"}, "units_on_order": {"label": "On order", "semantic": "count"}, "arrives": {"label": "Arrives", "semantic": "date"}, "_queries": [{"index": 0, "title": "Spend and online sales", "chart": false}, {"index": 1, "title": "Site conversion", "chart": false}, {"index": 2, "title": "By day", "chart": true}, {"index": 3, "title": "Platforms", "chart": true}, {"index": 4, "title": "Products getting the most ad spend", "chart": true}]}$j$::jsonb, 'system', 'company')
on conflict (id) do update set company_entity_id = null, created_by = null, title = excluded.title, description = excluded.description,
  queries_run = excluded.queries_run, parameters = excluded.parameters, columns_metadata = excluded.columns_metadata,
  source = excluded.source, visibility = excluded.visibility;

insert into public.silo_chat_saved_reports (id, company_entity_id, created_by, title, description, queries_run, parameters, columns_metadata, source, visibility) values
('b0a4d000-0000-4000-a000-000000000004', null, null, 'Stock Position', 'Units on hand and weeks of cover, best sellers that run out before a reorder can land, stock that is not moving, and each product type. On order counts every status the company marks as open, less what has arrived.',
array[
$q$with today as (
  select (select silo_business_today()) as d
), sold as materialized (
  select v.product_title,
         sum(v.units_sold) filter (where v.day_date >= (select d from today) - 21) as units_21d,
         sum(v.net_sales) filter (where v.day_date >= (select d from today) - 21) as net_21d,
         sum(v.units_sold) as units_90d
    from silo_product_day_v v
   where v.day_date between (select d from today) - 90 and (select d from today) - 1
   group by v.product_title
), stock as materialized (
  select product_title, min(nullif(product_type, '')) as product_type, sum(total_available_quantity) as units_on_hand
    from inventory_on_hand_current_v
   where nullif(btrim(product_title), '') is not null
     and lower(btrim(product_title)) not in ('x-redo', 'shipping')
     and product_title not ilike '%package protection%'
   group by product_title
)
, coming as materialized (
  select product_title, sum(units_open) as units_on_order,
         min(arrives) filter (where arrives >= (select d from today) and units_open > 0) as arrives
    from open_po_lines_v group by product_title
), leads as materialized (
  select product_title, lead_days_used, company_median_lead_days from product_lead_time_v
), best as materialized (
  select k.product_title, k.product_type, s.net_21d / 3 as weekly_sales, greatest(k.units_on_hand, 0) as units_on_hand,
         greatest(k.units_on_hand, 0) / nullif(s.units_21d / 3.0, 0) as weeks_left,
         nullif(c.units_on_order, 0) as units_on_order, c.arrives,
         coalesce(l.lead_days_used, (select max(company_median_lead_days) from leads)) / 7.0 as lead_weeks
    from stock k
    join sold s using (product_title)
    left join coming c using (product_title)
    left join leads l using (product_title)
   where s.units_21d > 0 and s.net_21d > 0
     and ({{product_type}} = 'all' or k.product_type = {{product_type}})
     and not exists (select 1 from product_type_profile p
                      where p.company_entity_id = (select active_company_id())
                        and p.product_type = k.product_type and p.is_forecastable is false)
   order by s.net_21d desc, k.product_title
   limit 100
)
select (select sum(units_on_hand) from stock where ({{product_type}} = 'all' or product_type = {{product_type}})) as units_on_hand,
       (select count(*) from best where weeks_left < lead_weeks) as running_short,
       'of ' || (select count(*) from best) || ' best sellers, '
         || (select count(*) from best where weeks_left < lead_weeks and units_on_order is null) || ' with nothing on order' as running_short_note,
       (select coalesce(sum(k.units_on_hand), 0) from stock k left join sold s using (product_title)
         where k.units_on_hand > 0 and coalesce(s.units_90d, 0) <= 0
           and ({{product_type}} = 'all' or k.product_type = {{product_type}})) as units_not_selling,
       (select to_char(count(*), 'FM999,999,990') from stock k left join sold s using (product_title)
         where k.units_on_hand > 0 and coalesce(s.units_90d, 0) <= 0
           and ({{product_type}} = 'all' or k.product_type = {{product_type}})) || ' products, no sale in 90 days' as units_not_selling_note
 where exists (select 1 from stock)$q$,
$q$with today as (
  select (select silo_business_today()) as d
), sold as materialized (
  select v.product_title,
         sum(v.units_sold) filter (where v.day_date >= (select d from today) - 21) as units_21d,
         sum(v.net_sales) filter (where v.day_date >= (select d from today) - 21) as net_21d,
         sum(v.units_sold) as units_90d
    from silo_product_day_v v
   where v.day_date between (select d from today) - 90 and (select d from today) - 1
   group by v.product_title
), stock as materialized (
  select product_title, min(nullif(product_type, '')) as product_type, sum(total_available_quantity) as units_on_hand
    from inventory_on_hand_current_v
   where nullif(btrim(product_title), '') is not null
     and lower(btrim(product_title)) not in ('x-redo', 'shipping')
     and product_title not ilike '%package protection%'
   group by product_title
)
, coming as materialized (
  select product_title, sum(units_open) as units_on_order,
         min(arrives) filter (where arrives >= (select d from today) and units_open > 0) as arrives
    from open_po_lines_v group by product_title
), leads as materialized (
  select product_title, lead_days_used, company_median_lead_days from product_lead_time_v
), best as materialized (
  select k.product_title, k.product_type, s.net_21d / 3 as weekly_sales, greatest(k.units_on_hand, 0) as units_on_hand,
         greatest(k.units_on_hand, 0) / nullif(s.units_21d / 3.0, 0) as weeks_left,
         nullif(c.units_on_order, 0) as units_on_order, c.arrives,
         coalesce(l.lead_days_used, (select max(company_median_lead_days) from leads)) / 7.0 as lead_weeks
    from stock k
    join sold s using (product_title)
    left join coming c using (product_title)
    left join leads l using (product_title)
   where s.units_21d > 0 and s.net_21d > 0
     and ({{product_type}} = 'all' or k.product_type = {{product_type}})
     and not exists (select 1 from product_type_profile p
                      where p.company_entity_id = (select active_company_id())
                        and p.product_type = k.product_type and p.is_forecastable is false)
   order by s.net_21d desc, k.product_title
   limit 100
)
select product_title, round(weekly_sales, 2) as weekly_sales, units_on_hand, round(weeks_left, 1) as weeks_left,
       units_on_order, arrives, round(lead_weeks, 1) as lead_weeks
  from best
 where weeks_left < lead_weeks
 order by weekly_sales desc, product_title$q$,
$q$with today as (
  select (select silo_business_today()) as d
), sold as materialized (
  select v.product_title,
         sum(v.units_sold) filter (where v.day_date >= (select d from today) - 21) as units_21d,
         sum(v.net_sales) filter (where v.day_date >= (select d from today) - 21) as net_21d,
         sum(v.units_sold) as units_90d
    from silo_product_day_v v
   where v.day_date between (select d from today) - 90 and (select d from today) - 1
   group by v.product_title
), stock as materialized (
  select product_title, min(nullif(product_type, '')) as product_type, sum(total_available_quantity) as units_on_hand
    from inventory_on_hand_current_v
   where nullif(btrim(product_title), '') is not null
     and lower(btrim(product_title)) not in ('x-redo', 'shipping')
     and product_title not ilike '%package protection%'
   group by product_title
)
select k.product_title, k.product_type, k.units_on_hand, greatest(coalesce(s.units_90d, 0), 0) as units_90d
  from stock k left join sold s using (product_title)
 where k.units_on_hand > 0
   and k.units_on_hand > 8 * greatest(coalesce(s.units_90d, 0), 0)
   and ({{product_type}} = 'all' or k.product_type = {{product_type}})
 order by k.units_on_hand desc, k.product_title
 limit 100$q$,
$q$with coming as materialized (
  select product_type, sum(units_open) as units_on_order from open_po_lines_v group by product_type
), types as materialized (
  select product_type, units_on_hand, units_12m from demand_coverage_by_type_v
   where nullif(product_type, '') is not null and ({{product_type}} = 'all' or product_type = {{product_type}})
), t as (
  select t.product_type, greatest(t.units_on_hand, 0) as units_on_hand, coalesce(c.units_on_order, 0) as units_on_order,
         case when t.units_12m > 0 then t.units_12m / 52.0 end as weekly_units
    from types t left join coming c using (product_type)
)
select product_type, round(weekly_units) as weekly_units, units_on_hand, nullif(units_on_order, 0) as units_on_order,
       round(units_on_hand / weekly_units, 1) as weeks_on_hand,
       round((units_on_hand + units_on_order) / weekly_units, 1) as weeks_with_incoming
  from t
 where units_on_hand > 0 or units_on_order > 0
 order by weekly_units desc nulls last, units_on_hand desc, product_type$q$,
$q$with coming as materialized (
  select product_type, sum(units_open) as units_on_order from open_po_lines_v group by product_type
), t as materialized (
  select sum(greatest(t.units_on_hand, 0)) as units_on_hand, sum(coalesce(c.units_on_order, 0)) as units_on_order,
         sum(t.units_12m) / 52.0 as weekly_units
    from demand_coverage_by_type_v t left join coming c using (product_type)
   where t.units_12m > 0 and ({{product_type}} = 'all' or t.product_type = {{product_type}})
)
select round((units_on_hand + units_on_order) / nullif(weekly_units, 0), 1) as weeks_of_cover,
       round(units_on_hand / nullif(weekly_units, 0), 1) || ' without what is on order' as weeks_of_cover_note
  from t where weekly_units > 0$q$
],
$j$[{"key": "product_type", "type": "text", "label": "Product type", "default": "all", "options_source": "product_type"}]$j$::jsonb,
$j${"units_on_hand": {"label": "On hand", "semantic": "count"}, "running_short": {"label": "Best sellers running short", "semantic": "count"}, "running_short_note": {"label": "Of best sellers", "semantic": "category"}, "units_not_selling": {"label": "Units not selling", "semantic": "count"}, "units_not_selling_note": {"label": "Products not selling", "semantic": "category"}, "product_title": {"label": "Product", "semantic": "category", "record": "product"}, "product_type": {"label": "Type", "semantic": "category"}, "weekly_sales": {"label": "Sales a week", "semantic": "currency"}, "weeks_left": {"label": "Weeks left", "semantic": "number"}, "units_on_order": {"label": "On order", "semantic": "count"}, "arrives": {"label": "Arrives", "semantic": "date"}, "lead_weeks": {"label": "Lead time, weeks", "semantic": "number"}, "units_90d": {"label": "Sold, 90 days", "semantic": "count"}, "weekly_units": {"label": "Sold a week", "semantic": "count"}, "weeks_on_hand": {"label": "Weeks left", "semantic": "number"}, "weeks_with_incoming": {"label": "With incoming", "semantic": "number"}, "weeks_of_cover": {"label": "Weeks of cover", "semantic": "number"}, "weeks_of_cover_note": {"label": "Without incoming", "semantic": "category"}, "_queries": [{"index": 0, "title": "Headline numbers", "chart": false}, {"index": 1, "title": "Selling out before a reorder can land", "chart": false}, {"index": 2, "title": "Stock that isn't moving", "chart": false}, {"index": 3, "title": "Product types", "chart": true}, {"index": 4, "title": "Weeks of cover", "chart": false}]}$j$::jsonb, 'system', 'company')
on conflict (id) do update set company_entity_id = null, created_by = null, title = excluded.title, description = excluded.description,
  queries_run = excluded.queries_run, parameters = excluded.parameters, columns_metadata = excluded.columns_metadata,
  source = excluded.source, visibility = excluded.visibility;

insert into public.silo_chat_saved_reports (id, company_entity_id, created_by, title, description, queries_run, parameters, columns_metadata, source, visibility) values
('b0a4d000-0000-4000-a000-000000000005', null, null, 'Purchase Order Position', 'Every open order by when it arrives: late, upcoming and undated, by month and by factory. Open is each status the company marks as open, and units are what is still to come.',
array[
$q$with today as (
  select (select silo_business_today()) as d
), orders as materialized (
  select po_header_id, max(po_name) as po_name, coalesce(max(factory_name), 'No factory') as factory_name,
         max(arrives) as arrives, sum(units_open) as units, round(sum(cost_open)) as cost
    from open_po_lines_v
   where {{factory}} = 'all' or coalesce(factory_name, 'No factory') = {{factory}}
   group by po_header_id
  having sum(units_open) > 0 or count(po_line_id) = 0
)
select count(*) as open_orders, sum(units) as units_open,
       to_char(sum(units), 'FM999,999,990') || ' units' as open_orders_note,
       sum(cost) as cost_open,
       case when count(*) filter (where units > 0 and cost is null) > 0
            then count(*) filter (where units > 0 and cost is null) || ' orders have no cost' else 'At purchase order cost' end as cost_open_note,
       count(*) filter (where arrives < d) as late_orders,
       to_char(coalesce(sum(units) filter (where arrives < d), 0), 'FM999,999,990') || ' units, $'
         || to_char(coalesce(sum(cost) filter (where arrives < d), 0), 'FM999,999,990') as late_note,
       count(*) filter (where arrives between d and d + 30) as due_soon,
       to_char(coalesce(sum(units) filter (where arrives between d and d + 30), 0), 'FM999,999,990') || ' units, $'
         || to_char(coalesce(sum(cost) filter (where arrives between d and d + 30), 0), 'FM999,999,990') as due_soon_note
  from orders cross join today
having count(*) > 0$q$,
$q$with today as (
  select (select silo_business_today()) as d
), orders as materialized (
  select po_header_id, max(po_name) as po_name, coalesce(max(factory_name), 'No factory') as factory_name,
         max(arrives) as arrives, sum(units_open) as units, round(sum(cost_open)) as cost
    from open_po_lines_v
   where {{factory}} = 'all' or coalesce(factory_name, 'No factory') = {{factory}}
   group by po_header_id
  having sum(units_open) > 0 or count(po_line_id) = 0
)
, months as (
  select case when arrives < d then 0 when arrives is null then 999999
              else 1 + (extract(year from arrives)::int * 12 + extract(month from arrives)::int) end as ord,
         case when arrives < d then 'Late' when arrives is null then 'No date' else to_char(arrives, 'Mon YYYY') end as arrival,
         arrives < d as late, units
    from orders cross join today
)
select arrival, sum(units) filter (where late) as late_units, sum(units) filter (where late is not true) as upcoming_units
  from months group by ord, arrival having sum(units) > 0 order by ord$q$,
$q$with today as (
  select (select silo_business_today()) as d
), orders as materialized (
  select po_header_id, max(po_name) as po_name, coalesce(max(factory_name), 'No factory') as factory_name,
         max(arrives) as arrives, sum(units_open) as units, round(sum(cost_open)) as cost
    from open_po_lines_v
   where {{factory}} = 'all' or coalesce(factory_name, 'No factory') = {{factory}}
   group by po_header_id
  having sum(units_open) > 0 or count(po_line_id) = 0
)
select factory_name, coalesce(sum(units) filter (where arrives < d), 0) as late_units,
       coalesce(sum(units) filter (where arrives >= d or arrives is null), 0) as upcoming_units,
       sum(units) as units_open, count(*) as open_orders, count(*) filter (where arrives < d) as late_orders
  from orders cross join today
 group by factory_name having sum(units) > 0
 order by units_open desc, factory_name$q$,
$q$with today as (
  select (select silo_business_today()) as d
), orders as materialized (
  select po_header_id, max(po_name) as po_name, coalesce(max(factory_name), 'No factory') as factory_name,
         max(arrives) as arrives, sum(units_open) as units, round(sum(cost_open)) as cost
    from open_po_lines_v
   where {{factory}} = 'all' or coalesce(factory_name, 'No factory') = {{factory}}
   group by po_header_id
  having sum(units_open) > 0 or count(po_line_id) = 0
)
select po_name, factory_name, arrives, d - arrives as days_late, units, cost
  from orders cross join today
 where arrives < d
 order by cost desc nulls last, units desc, po_name$q$,
$q$with today as (
  select (select silo_business_today()) as d
), orders as materialized (
  select po_header_id, max(po_name) as po_name, coalesce(max(factory_name), 'No factory') as factory_name,
         max(arrives) as arrives, sum(units_open) as units, round(sum(cost_open)) as cost
    from open_po_lines_v
   where {{factory}} = 'all' or coalesce(factory_name, 'No factory') = {{factory}}
   group by po_header_id
  having sum(units_open) > 0 or count(po_line_id) = 0
)
select po_name, factory_name, arrives, units, cost
  from orders cross join today
 where arrives >= d
 order by arrives, units desc, po_name
 limit 100$q$
],
$j$[{"key": "factory", "type": "text", "label": "Factory", "default": "all", "options_source": "factory"}]$j$::jsonb,
$j${"open_orders": {"label": "Open orders", "semantic": "count"}, "open_orders_note": {"label": "Units still to come", "semantic": "category"}, "units_open": {"label": "Units still to come", "semantic": "count"}, "cost_open": {"label": "Cost on order", "semantic": "currency"}, "cost_open_note": {"label": "Cost basis", "semantic": "category"}, "late_orders": {"label": "Late orders", "semantic": "count"}, "late_note": {"label": "Late units and cost", "semantic": "category"}, "due_soon": {"label": "Next 30 days", "semantic": "count"}, "due_soon_note": {"label": "Due units and cost", "semantic": "category"}, "arrival": {"label": "Arrives", "semantic": "category"}, "late_units": {"label": "Late", "semantic": "count"}, "upcoming_units": {"label": "Not due yet", "semantic": "count"}, "po_name": {"label": "Order", "semantic": "category", "record": "po"}, "factory_name": {"label": "Factory", "semantic": "category"}, "arrives": {"label": "Arrives", "semantic": "date"}, "days_late": {"label": "Days late", "semantic": "count"}, "units": {"label": "Units", "semantic": "count"}, "cost": {"label": "Cost", "semantic": "currency"}, "_queries": [{"index": 0, "title": "Headline numbers", "chart": false}, {"index": 1, "title": "By arrival month", "chart": true}, {"index": 2, "title": "Factories", "chart": true}, {"index": 3, "title": "Late, largest first", "chart": false}, {"index": 4, "title": "Arriving next", "chart": false}]}$j$::jsonb, 'system', 'company')
on conflict (id) do update set company_entity_id = null, created_by = null, title = excluded.title, description = excluded.description,
  queries_run = excluded.queries_run, parameters = excluded.parameters, columns_metadata = excluded.columns_metadata,
  source = excluded.source, visibility = excluded.visibility;

-- ── Reconciliations ────────────────────────────────────────────────────────
-- Each embeds its report's deployed default SQL and answers nothing once that
-- SQL changes, so an edit cannot leave a check passing on the old text.
delete from public.silo_report_tieouts where report_id in ('b0a4d000-0000-4000-a000-000000000001', 'b0a4d000-0000-4000-a000-000000000002', 'b0a4d000-0000-4000-a000-000000000003', 'b0a4d000-0000-4000-a000-000000000004', 'b0a4d000-0000-4000-a000-000000000005');
do $checks$
declare
  t record;
  report_sql text;
  mark text;
begin
  for t in
    select * from (values
      ('b0a4d000-0000-4000-a000-000000000001'::uuid, 1, 'Net sales agree with the sales base view', 'reconciliation', 'max(net_sales)', '(select round(sum(total_net_sales), 2) from public.sales_by_day_verification_v where day_date between (select public.silo_business_today()) - 28 and (select public.silo_business_today()) - 1)', 0.01::numeric),
      ('b0a4d000-0000-4000-a000-000000000001'::uuid, 1, 'Orders reconcile by company-local date', 'reconciliation', 'max(orders)', '(select count(distinct order_id) from public.shopify_orders where company_entity_id = (select public.active_company_id()) and cancelled_at is null and (shopify_processed_at at time zone (select public.silo_business_timezone()))::date between (select public.silo_business_today()) - 28 and (select public.silo_business_today()) - 1)', 0::numeric),
      ('b0a4d000-0000-4000-a000-000000000002'::uuid, 1, 'Net sales agree with the sales base view', 'reconciliation', 'max(net_sales)', '(select round(sum(total_net_sales), 2) from public.sales_by_day_verification_v where day_date between (select public.silo_business_today()) - 28 and (select public.silo_business_today()) - 1)', 0.01::numeric),
      ('b0a4d000-0000-4000-a000-000000000002'::uuid, 4, 'Gross to net steps add up to net sales', 'sanity', 'sum(amount) filter (where step <> ''Net'')', '(select round(sum(total_net_sales), 2) from public.sales_by_day_verification_v where day_date between (select public.silo_business_today()) - 28 and (select public.silo_business_today()) - 1)', 0.01::numeric),
      ('b0a4d000-0000-4000-a000-000000000003'::uuid, 1, 'Ad spend agrees with the shared marketing view', 'reconciliation', 'max(ad_spend)', '(select sum(ad_spend) from public.v_marketing_mer_daily where day_date between (select public.silo_business_today()) - 28 and (select public.silo_business_today()) - 1)', 0.01::numeric),
      ('b0a4d000-0000-4000-a000-000000000003'::uuid, 4, 'Platforms add up to the ad spend', 'sanity', 'sum(spend)', '(select sum(ad_spend) from public.v_marketing_mer_daily where day_date between (select public.silo_business_today()) - 28 and (select public.silo_business_today()) - 1)', 0.1::numeric),
      ('b0a4d000-0000-4000-a000-000000000004'::uuid, 1, 'Units on hand agree with live inventory', 'reconciliation', 'max(units_on_hand)', '(select sum(total_available_quantity) from public.inventory_on_hand_current_v where company_entity_id = (select public.active_company_id()) and nullif(btrim(product_title), '''') is not null and lower(btrim(product_title)) not in (''x-redo'', ''shipping'') and product_title not ilike ''%package protection%'')', 0::numeric),
      ('b0a4d000-0000-4000-a000-000000000005'::uuid, 1, 'Units still to come agree with order lines less receipts', 'reconciliation', 'max(units_open)', '(select sum(greatest(coalesce(l.qty, 0) - coalesce((select sum(coalesce(sl.qty, l.qty)) from public.incoming_shipment_lines sl join public.incoming_shipments s on s.id = sl.shipment_id where sl.po_line_id = l.id and (s.received_date is not null or s.shipment_status in (''Received'', ''Delivered''))), 0), 0)) from public.po_lines l join public.po_headers h on h.id = l.po_header_id where h.company_entity_id = (select public.active_company_id()) and exists (select 1 from public.po_status_options o where o.company_entity_id = h.company_entity_id and lower(btrim(o.name)) = lower(btrim(h.status)) and o.is_open))', 0::numeric)
    ) v(report_id, query_no, name, kind, left_sql, right_sql, tolerance)
  loop
    select queries_run[t.query_no], md5(queries_run::text || parameters::text)
      into strict report_sql, mark
      from public.silo_chat_saved_reports where id = t.report_id;
    report_sql := replace(replace(report_sql,
      '{{date_from}}', '((select public.silo_business_today()) - 28)'),
      '{{date_to}}', '((select public.silo_business_today()) - 1)');
    report_sql := regexp_replace(report_sql, '\{\{(location|channel|platform|product_type|factory)\}\}', '''all''', 'g');
    if report_sql ~ '\{\{' then raise exception 'tie-out for % still holds a filter', t.report_id; end if;
    insert into public.silo_report_tieouts (report_id, name, kind, check_sql, tolerance, note)
    values (t.report_id, t.name, t.kind,
      'with report as materialized (' || report_sql || ') select case when (select md5(queries_run::text || parameters::text) = '
        || quote_literal(mark) || ' from public.silo_chat_saved_reports where id = ' || quote_literal(t.report_id) || ') then '
        || t.left_sql || ' end as left_value, ' || t.right_sql || ' as right_value from report',
      t.tolerance, 'Uses the deployed default SQL. NO DATA can mean nothing to compare or a changed definition.');
  end loop;
end $checks$;

-- ── Dashboards ─────────────────────────────────────────────────────────────
insert into public.dashboards (id, company_entity_id, created_by, name, description, visibility, filter_state, source) values
('5110da5b-0000-4000-a000-000000000001', null, null, 'Overview', 'Sales against last year, what needs attention, best sellers and what lands next. Maintained by SILO; save a copy to change it.', 'company', '{"date_from": "today-28d", "date_to": "today-1d"}'::jsonb, 'system'),
('5110da5b-0000-4000-a000-000000000011', null, null, 'Sales', 'Gross to net, stores, channels and products against last year. Maintained by SILO; save a copy to change it.', 'company', '{"date_from": "today-28d", "date_to": "today-1d", "location": "all", "channel": "all"}'::jsonb, 'system'),
('5110da5b-0000-4000-a000-000000000012', null, null, 'Marketing', 'Ad spend against online sales, platforms, and the stock behind the products being advertised. Maintained by SILO; save a copy to change it.', 'company', '{"date_from": "today-29d", "date_to": "today-2d", "platform": "all"}'::jsonb, 'system'),
('5110da5b-0000-4000-a000-000000000013', null, null, 'Inventory', 'What runs out before a reorder can land, what is not moving, and cover by product type. Maintained by SILO; save a copy to change it.', 'company', '{"product_type": "all"}'::jsonb, 'system'),
('5110da5b-0000-4000-a000-000000000014', null, null, 'Purchasing', 'Open orders by when they arrive, late ones first, by month and factory. Maintained by SILO; save a copy to change it.', 'company', '{"factory": "all"}'::jsonb, 'system')
on conflict (id) do update set company_entity_id = null, created_by = null, name = excluded.name, description = excluded.description,
  visibility = excluded.visibility, filter_state = excluded.filter_state, source = excluded.source;

delete from public.dashboard_widgets where dashboard_id in ('5110da5b-0000-4000-a000-000000000001', '5110da5b-0000-4000-a000-000000000011', '5110da5b-0000-4000-a000-000000000012', '5110da5b-0000-4000-a000-000000000013', '5110da5b-0000-4000-a000-000000000014');
insert into public.dashboard_widgets (id, dashboard_id, company_entity_id, created_by, report_id, query_index, title, visual_type, visual_config, layout, sort_order) values
('5110da5b-0000-4000-a001-000000000001', '5110da5b-0000-4000-a000-000000000001', null, null, 'b0a4d000-0000-4000-a000-000000000001', 0, 'Net sales', 'kpi', '{"y_field": "net_sales", "compare_field": "net_sales_ly", "compare_label": "last year", "abbreviate": true, "plain": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 0, "w": 3, "h": 2}'::jsonb, 0),
('5110da5b-0000-4000-a001-000000000002', '5110da5b-0000-4000-a000-000000000001', null, null, 'b0a4d000-0000-4000-a000-000000000001', 0, 'Orders', 'kpi', '{"y_field": "orders", "compare_field": "orders_ly", "compare_label": "last year", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 3, "y": 0, "w": 3, "h": 2}'::jsonb, 1),
('5110da5b-0000-4000-a001-000000000003', '5110da5b-0000-4000-a000-000000000001', null, null, 'b0a4d000-0000-4000-a000-000000000001', 0, 'Average order', 'kpi', '{"y_field": "average_order", "compare_field": "average_order_ly", "compare_label": "last year", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 6, "y": 0, "w": 2, "h": 2}'::jsonb, 2),
('5110da5b-0000-4000-a001-000000000004', '5110da5b-0000-4000-a000-000000000001', null, null, 'b0a4d000-0000-4000-a000-000000000003', 1, 'Site conversion', 'kpi', '{"y_field": "site_conversion", "compare_field": "site_conversion_ly", "compare_label": "last year", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 8, "y": 0, "w": 2, "h": 2}'::jsonb, 3),
('5110da5b-0000-4000-a001-000000000005', '5110da5b-0000-4000-a000-000000000001', null, null, 'b0a4d000-0000-4000-a000-000000000003', 0, 'Online sales per ad dollar', 'kpi', '{"y_field": "sales_per_ad_dollar", "compare_field": "sales_per_ad_dollar_ly", "compare_label": "last year", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 10, "y": 0, "w": 2, "h": 2}'::jsonb, 4),
('5110da5b-0000-4000-a001-000000000006', '5110da5b-0000-4000-a000-000000000001', null, null, 'b0a4d000-0000-4000-a000-000000000001', 1, 'Net sales by day', 'line', '{"x_field": "day_date", "y_field": "net_sales", "measures": ["net_sales", "net_sales_ly"], "sort": "x_asc", "limit": 0, "series_tones": {"net_sales_ly": "muted"}, "empty_message": "No sales in these dates", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 2, "w": 7, "h": 5}'::jsonb, 5),
('5110da5b-0000-4000-a001-000000000007', '5110da5b-0000-4000-a000-000000000001', null, null, 'b0a4d000-0000-4000-a000-000000000001', 2, 'Needs attention', 'table', '{"columns": ["headline", "figure"], "detail_fields": {"headline": "detail"}, "headless": true, "empty_message": "Nothing needs attention", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 7, "y": 2, "w": 5, "h": 5}'::jsonb, 6),
('5110da5b-0000-4000-a001-000000000008', '5110da5b-0000-4000-a000-000000000001', null, null, 'b0a4d000-0000-4000-a000-000000000001', 3, 'Best sellers and stock left', 'table', '{"columns": ["product_title", "net_sales", "units_sold", "units_on_hand"], "bar_columns": ["net_sales"], "rules": [{"col": "units_on_hand", "op": "lte", "value": 0, "tone": "neg"}], "limit": 100, "empty_message": "No sales in these dates", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 7, "w": 6, "h": 5}'::jsonb, 7),
('5110da5b-0000-4000-a001-000000000009', '5110da5b-0000-4000-a000-000000000001', null, null, 'b0a4d000-0000-4000-a000-000000000001', 4, 'Arriving next', 'table', '{"columns": ["po_name", "factory_name", "arrives", "units", "cost"], "limit": 100, "empty_message": "Nothing on the way", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 6, "y": 7, "w": 6, "h": 5}'::jsonb, 8),
('d0000000-0000-4000-a00b-000000000001', '5110da5b-0000-4000-a000-000000000011', null, null, 'b0a4d000-0000-4000-a000-000000000002', 0, 'Gross sales', 'kpi', '{"y_field": "gross_sales", "compare_field": "gross_sales_ly", "compare_label": "last year", "abbreviate": true, "plain": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 0, "w": 3, "h": 2}'::jsonb, 0),
('d0000000-0000-4000-a00b-000000000002', '5110da5b-0000-4000-a000-000000000011', null, null, 'b0a4d000-0000-4000-a000-000000000002', 0, 'Discounts', 'kpi', '{"y_field": "discounts", "abbreviate": true, "detail_field": "discount_share", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 3, "y": 0, "w": 3, "h": 2}'::jsonb, 1),
('d0000000-0000-4000-a00b-000000000003', '5110da5b-0000-4000-a000-000000000011', null, null, 'b0a4d000-0000-4000-a000-000000000002', 0, 'Refunds', 'kpi', '{"y_field": "refunds", "abbreviate": true, "detail_field": "refund_share", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 6, "y": 0, "w": 2, "h": 2}'::jsonb, 2),
('d0000000-0000-4000-a00b-000000000004', '5110da5b-0000-4000-a000-000000000011', null, null, 'b0a4d000-0000-4000-a000-000000000002', 0, 'Net sales', 'kpi', '{"y_field": "net_sales", "compare_field": "net_sales_ly", "compare_label": "last year", "abbreviate": true, "plain": true, "arranged": "lead"}'::jsonb, '{"x": 8, "y": 0, "w": 2, "h": 2}'::jsonb, 3),
('d0000000-0000-4000-a00b-000000000005', '5110da5b-0000-4000-a000-000000000011', null, null, 'b0a4d000-0000-4000-a000-000000000002', 1, 'Orders', 'kpi', '{"y_field": "orders", "compare_field": "orders_ly", "compare_label": "last year", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 10, "y": 0, "w": 2, "h": 2}'::jsonb, 4),
('d0000000-0000-4000-a00b-000000000006', '5110da5b-0000-4000-a000-000000000011', null, null, 'b0a4d000-0000-4000-a000-000000000002', 2, 'Net sales by day', 'line', '{"x_field": "day_date", "y_field": "net_sales", "measures": ["net_sales", "net_sales_ly"], "sort": "x_asc", "limit": 0, "series_tones": {"net_sales_ly": "muted"}, "empty_message": "No sales in these dates", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 2, "w": 7, "h": 5}'::jsonb, 5),
('d0000000-0000-4000-a00b-000000000007', '5110da5b-0000-4000-a000-000000000011', null, null, 'b0a4d000-0000-4000-a000-000000000002', 3, 'Gross to net', 'waterfall', '{"x_field": "step", "y_field": "amount", "sort": "none", "limit": 0, "total_steps": "last", "show_values": true, "empty_message": "No sales in these dates", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 7, "y": 2, "w": 5, "h": 5}'::jsonb, 6),
('d0000000-0000-4000-a00b-000000000008', '5110da5b-0000-4000-a000-000000000011', null, null, 'b0a4d000-0000-4000-a000-000000000002', 4, 'Stores', 'bar', '{"x_field": "store", "y_field": "net_sales", "target_field": "net_sales_ly", "sort": "desc", "limit": 20, "empty_message": "No sales in these dates", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 7, "w": 6, "h": 5}'::jsonb, 7),
('d0000000-0000-4000-a00b-000000000009', '5110da5b-0000-4000-a000-000000000011', null, null, 'b0a4d000-0000-4000-a000-000000000002', 5, 'Channels', 'table', '{"columns": ["channel", "orders", "order_value", "average_order"], "bar_columns": ["order_value"], "empty_message": "No orders in these dates", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 6, "y": 7, "w": 6, "h": 5}'::jsonb, 8),
('d0000000-0000-4000-a00b-00000000000a', '5110da5b-0000-4000-a000-000000000011', null, null, 'b0a4d000-0000-4000-a000-000000000002', 6, 'Products', 'table', '{"columns": ["product_title", "product_type", "net_sales", "units_sold", "units_on_hand"], "bar_columns": ["net_sales"], "rules": [{"col": "units_on_hand", "op": "lte", "value": 0, "tone": "neg"}], "limit": 100, "empty_message": "No sales in these dates", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 12, "w": 12, "h": 6}'::jsonb, 9),
('d0000000-0000-4000-a00c-000000000001', '5110da5b-0000-4000-a000-000000000012', null, null, 'b0a4d000-0000-4000-a000-000000000003', 0, 'Ad spend', 'kpi', '{"y_field": "ad_spend", "compare_field": "ad_spend_ly", "compare_label": "last year", "abbreviate": true, "good": "none", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 0, "w": 3, "h": 2}'::jsonb, 0),
('d0000000-0000-4000-a00c-000000000002', '5110da5b-0000-4000-a000-000000000012', null, null, 'b0a4d000-0000-4000-a000-000000000003', 0, 'Online net sales', 'kpi', '{"y_field": "online_net_sales", "compare_field": "online_net_sales_ly", "compare_label": "last year", "abbreviate": true, "plain": true, "arranged": "lead"}'::jsonb, '{"x": 3, "y": 0, "w": 3, "h": 2}'::jsonb, 1),
('d0000000-0000-4000-a00c-000000000003', '5110da5b-0000-4000-a000-000000000012', null, null, 'b0a4d000-0000-4000-a000-000000000003', 0, 'Online sales per ad dollar', 'kpi', '{"y_field": "sales_per_ad_dollar", "compare_field": "sales_per_ad_dollar_ly", "compare_label": "last year", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 6, "y": 0, "w": 3, "h": 2}'::jsonb, 2),
('d0000000-0000-4000-a00c-000000000004', '5110da5b-0000-4000-a000-000000000012', null, null, 'b0a4d000-0000-4000-a000-000000000003', 1, 'Site conversion', 'kpi', '{"y_field": "site_conversion", "compare_field": "site_conversion_ly", "compare_label": "last year", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 9, "y": 0, "w": 3, "h": 2}'::jsonb, 3),
('d0000000-0000-4000-a00c-000000000005', '5110da5b-0000-4000-a000-000000000012', null, null, 'b0a4d000-0000-4000-a000-000000000003', 2, 'Online sales per ad dollar, by day', 'line', '{"x_field": "day_date", "y_field": "sales_per_ad_dollar", "sort": "x_asc", "limit": 0, "empty_message": "No ad spend in these dates", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 2, "w": 7, "h": 5}'::jsonb, 4),
('d0000000-0000-4000-a00c-000000000006', '5110da5b-0000-4000-a000-000000000012', null, null, 'b0a4d000-0000-4000-a000-000000000003', 3, 'Platforms', 'table', '{"columns": ["platform", "spend", "spend_before", "credited", "ad_return"], "empty_message": "No ad spend in these dates", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 7, "y": 2, "w": 5, "h": 5}'::jsonb, 5),
('d0000000-0000-4000-a00c-000000000007', '5110da5b-0000-4000-a000-000000000012', null, null, 'b0a4d000-0000-4000-a000-000000000003', 4, 'Ad spend and return by product', 'bubble', '{"x_field": "product_title", "bubble_x": "spend", "bubble_y": "ad_return", "bubble_size": "credited", "limit": 40, "empty_message": "No ad spend in these dates", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 7, "w": 12, "h": 5}'::jsonb, 6),
('d0000000-0000-4000-a00c-000000000008', '5110da5b-0000-4000-a000-000000000012', null, null, 'b0a4d000-0000-4000-a000-000000000003', 4, 'Products getting the most ad spend', 'table', '{"columns": ["product_title", "spend", "credited", "ad_return", "units_on_hand", "weeks_left", "units_on_order", "arrives"], "bar_columns": ["spend"], "rules": [{"col": "units_on_hand", "op": "lte", "value": 0, "tone": "neg"}, {"col": "weeks_left", "op": "lt", "value": 4, "tone": "neg"}], "empty_message": "No ad spend in these dates", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 12, "w": 12, "h": 6}'::jsonb, 7),
('d0000000-0000-4000-a00c-000000000009', '5110da5b-0000-4000-a000-000000000012', null, null, null, 0, 'Email and SMS, Redo', 'section', '{"hide_empty": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 18, "w": 12, "h": 1}'::jsonb, 8),
('d0000000-0000-4000-a00c-00000000000a', '5110da5b-0000-4000-a000-000000000012', null, null, 'c3000000-0000-4000-a000-000000000009', 0, 'Credited sales by day', 'line', '{"x_field": "day_date", "y_field": "attributed_revenue", "sort": "x_asc", "limit": 0, "plain": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 19, "w": 6, "h": 5}'::jsonb, 9),
('d0000000-0000-4000-a00c-00000000000b', '5110da5b-0000-4000-a000-000000000012', null, null, 'c3000000-0000-4000-a000-000000000008', 0, 'Messages', 'table', '{"columns": ["message", "channel", "sends", "attributed_orders", "attributed_revenue"], "bar_columns": ["attributed_revenue"], "limit": 50, "plain": true, "arranged": "lead"}'::jsonb, '{"x": 6, "y": 19, "w": 6, "h": 5}'::jsonb, 10),
('d0000000-0000-4000-a00c-00000000000c', '5110da5b-0000-4000-a000-000000000012', null, null, null, 0, 'Email and SMS, Klaviyo', 'section', '{"hide_empty": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 24, "w": 12, "h": 1}'::jsonb, 11),
('d0000000-0000-4000-a00c-00000000000d', '5110da5b-0000-4000-a000-000000000012', null, null, 'c9000000-0000-4000-a000-000000000004', 0, 'Sends', 'kpi', '{"y_field": "sends", "abbreviate": true, "plain": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 25, "w": 3, "h": 2}'::jsonb, 12),
('d0000000-0000-4000-a00c-00000000000e', '5110da5b-0000-4000-a000-000000000012', null, null, 'c9000000-0000-4000-a000-000000000004', 0, 'Credited sales', 'kpi', '{"y_field": "attributed_revenue", "abbreviate": true, "plain": true, "arranged": "lead"}'::jsonb, '{"x": 3, "y": 25, "w": 3, "h": 2}'::jsonb, 13),
('d0000000-0000-4000-a00c-00000000000f', '5110da5b-0000-4000-a000-000000000012', null, null, 'c9000000-0000-4000-a000-000000000004', 0, 'Credited orders', 'kpi', '{"y_field": "attributed_orders", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 6, "y": 25, "w": 3, "h": 2}'::jsonb, 14),
('d0000000-0000-4000-a00c-000000000010', '5110da5b-0000-4000-a000-000000000012', null, null, 'c9000000-0000-4000-a000-000000000004', 0, 'Delivery rate', 'kpi', '{"y_field": "delivery_rate", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 9, "y": 25, "w": 3, "h": 2}'::jsonb, 15),
('d0000000-0000-4000-a00c-000000000011', '5110da5b-0000-4000-a000-000000000012', null, null, 'c9000000-0000-4000-a000-000000000002', 0, 'Credited flow sales by day', 'line', '{"x_field": "day_date", "y_field": "attributed_revenue", "sort": "x_asc", "limit": 0, "plain": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 27, "w": 6, "h": 5}'::jsonb, 16),
('d0000000-0000-4000-a00c-000000000012', '5110da5b-0000-4000-a000-000000000012', null, null, 'c9000000-0000-4000-a000-000000000001', 0, 'Messages', 'table', '{"columns": ["message", "channel", "sends", "attributed_orders", "attributed_revenue"], "bar_columns": ["attributed_revenue"], "limit": 50, "plain": true, "arranged": "lead"}'::jsonb, '{"x": 6, "y": 27, "w": 6, "h": 5}'::jsonb, 17),
('d0000000-0000-4000-a00c-000000000013', '5110da5b-0000-4000-a000-000000000012', null, null, null, 0, 'Search', 'section', '{"hide_empty": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 32, "w": 12, "h": 1}'::jsonb, 18),
('d0000000-0000-4000-a00c-000000000014', '5110da5b-0000-4000-a000-000000000012', null, null, 'c3000000-0000-4000-a000-00000000000b', 1, 'Search clicks by day', 'line', '{"x_field": "day_date", "y_field": "clicks", "sort": "x_asc", "limit": 0, "plain": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 33, "w": 6, "h": 5}'::jsonb, 19),
('d0000000-0000-4000-a00c-000000000015', '5110da5b-0000-4000-a000-000000000012', null, null, 'c3000000-0000-4000-a000-00000000000b', 0, 'Clicks and impressions', 'table', '{"plain": true, "arranged": "lead"}'::jsonb, '{"x": 6, "y": 33, "w": 6, "h": 5}'::jsonb, 20),
('d0000000-0000-4000-a00d-000000000001', '5110da5b-0000-4000-a000-000000000013', null, null, 'b0a4d000-0000-4000-a000-000000000004', 0, 'Units on hand', 'kpi', '{"y_field": "units_on_hand", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 0, "w": 3, "h": 2}'::jsonb, 0),
('d0000000-0000-4000-a00d-000000000002', '5110da5b-0000-4000-a000-000000000013', null, null, 'b0a4d000-0000-4000-a000-000000000004', 4, 'Weeks of cover', 'kpi', '{"y_field": "weeks_of_cover", "detail_field": "weeks_of_cover_note", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 3, "y": 0, "w": 3, "h": 2}'::jsonb, 1),
('d0000000-0000-4000-a00d-000000000003', '5110da5b-0000-4000-a000-000000000013', null, null, 'b0a4d000-0000-4000-a000-000000000004', 0, 'Best sellers running short', 'kpi', '{"y_field": "running_short", "detail_field": "running_short_note", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 6, "y": 0, "w": 3, "h": 2}'::jsonb, 2),
('d0000000-0000-4000-a00d-000000000004', '5110da5b-0000-4000-a000-000000000013', null, null, 'b0a4d000-0000-4000-a000-000000000004', 0, 'Units not selling', 'kpi', '{"y_field": "units_not_selling", "detail_field": "units_not_selling_note", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 9, "y": 0, "w": 3, "h": 2}'::jsonb, 3),
('d0000000-0000-4000-a00d-000000000005', '5110da5b-0000-4000-a000-000000000013', null, null, 'b0a4d000-0000-4000-a000-000000000004', 1, 'Selling out before a reorder can land', 'table', '{"columns": ["product_title", "weekly_sales", "units_on_hand", "weeks_left", "units_on_order", "arrives"], "rules": [{"col": "units_on_hand", "op": "lte", "value": 0, "tone": "neg"}], "empty_message": "Nothing is about to sell out", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 2, "w": 7, "h": 6}'::jsonb, 4),
('d0000000-0000-4000-a00d-000000000006', '5110da5b-0000-4000-a000-000000000013', null, null, 'b0a4d000-0000-4000-a000-000000000004', 2, 'Stock that isn''t moving', 'table', '{"columns": ["product_title", "units_on_hand", "units_90d"], "bar_columns": ["units_on_hand"], "empty_message": "All stock is moving", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 7, "y": 2, "w": 5, "h": 6}'::jsonb, 5),
('d0000000-0000-4000-a00d-000000000007', '5110da5b-0000-4000-a000-000000000013', null, null, 'b0a4d000-0000-4000-a000-000000000004', 3, 'Units on hand by product type', 'treemap', '{"x_field": "product_type", "y_field": "units_on_hand", "empty_message": "No stock", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 8, "w": 6, "h": 6}'::jsonb, 6),
('d0000000-0000-4000-a00d-000000000008', '5110da5b-0000-4000-a000-000000000013', null, null, 'b0a4d000-0000-4000-a000-000000000004', 3, 'Product types', 'table', '{"columns": ["product_type", "weekly_units", "units_on_hand", "units_on_order", "weeks_on_hand", "weeks_with_incoming"], "empty_message": "No stock", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 6, "y": 8, "w": 6, "h": 6}'::jsonb, 7),
('d0000000-0000-4000-a00e-000000000001', '5110da5b-0000-4000-a000-000000000014', null, null, 'b0a4d000-0000-4000-a000-000000000005', 0, 'Open orders', 'kpi', '{"y_field": "open_orders", "detail_field": "open_orders_note", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 0, "w": 3, "h": 2}'::jsonb, 0),
('d0000000-0000-4000-a00e-000000000002', '5110da5b-0000-4000-a000-000000000014', null, null, 'b0a4d000-0000-4000-a000-000000000005', 0, 'Cost on order', 'kpi', '{"y_field": "cost_open", "abbreviate": true, "detail_field": "cost_open_note", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 3, "y": 0, "w": 3, "h": 2}'::jsonb, 1),
('d0000000-0000-4000-a00e-000000000003', '5110da5b-0000-4000-a000-000000000014', null, null, 'b0a4d000-0000-4000-a000-000000000005', 0, 'Late orders', 'kpi', '{"y_field": "late_orders", "detail_field": "late_note", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 6, "y": 0, "w": 3, "h": 2}'::jsonb, 2),
('d0000000-0000-4000-a00e-000000000004', '5110da5b-0000-4000-a000-000000000014', null, null, 'b0a4d000-0000-4000-a000-000000000005', 0, 'Next 30 days', 'kpi', '{"y_field": "due_soon", "detail_field": "due_soon_note", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 9, "y": 0, "w": 3, "h": 2}'::jsonb, 3),
('d0000000-0000-4000-a00e-000000000005', '5110da5b-0000-4000-a000-000000000014', null, null, 'b0a4d000-0000-4000-a000-000000000005', 1, 'Units on order by arrival month', 'bar', '{"x_field": "arrival", "y_field": "late_units", "measures": ["late_units", "upcoming_units"], "stacked": true, "sort": "none", "limit": 0, "series_tones": {"late_units": "neg"}, "empty_message": "No open orders", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 2, "w": 7, "h": 5}'::jsonb, 4),
('d0000000-0000-4000-a00e-000000000006', '5110da5b-0000-4000-a000-000000000014', null, null, 'b0a4d000-0000-4000-a000-000000000005', 2, 'Units on order by factory', 'bar', '{"x_field": "factory_name", "y_field": "late_units", "measures": ["late_units", "upcoming_units"], "stacked": true, "horizontal": true, "sort": "none", "limit": 10, "series_tones": {"late_units": "neg"}, "empty_message": "No open orders", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 7, "y": 2, "w": 5, "h": 5}'::jsonb, 5),
('d0000000-0000-4000-a00e-000000000007', '5110da5b-0000-4000-a000-000000000014', null, null, 'b0a4d000-0000-4000-a000-000000000005', 3, 'Late, largest first', 'table', '{"columns": ["po_name", "factory_name", "days_late", "units", "cost"], "empty_message": "Nothing is late", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 0, "y": 7, "w": 6, "h": 6}'::jsonb, 6),
('d0000000-0000-4000-a00e-000000000008', '5110da5b-0000-4000-a000-000000000014', null, null, 'b0a4d000-0000-4000-a000-000000000005', 4, 'Arriving next', 'table', '{"columns": ["po_name", "factory_name", "arrives", "units", "cost"], "limit": 100, "empty_message": "Nothing on the way", "plain": true, "arranged": "lead"}'::jsonb, '{"x": 6, "y": 7, "w": 6, "h": 6}'::jsonb, 7);

-- Every tile reads a query its report has, or draws nothing and says nothing.
do $$ begin
  if exists (select 1 from public.dashboard_widgets w
              join public.dashboards d on d.id = w.dashboard_id and d.source = 'system'
              left join public.silo_chat_saved_reports r on r.id = w.report_id
             where w.visual_type <> 'section'
               and (r.id is null or r.company_entity_id is not null or r.queries_run[w.query_index + 1] is null)) then
    raise exception 'a built-in dashboard tile has no report query behind it';
  end if;
end $$;

select public.refresh_chat_schema_catalog();
