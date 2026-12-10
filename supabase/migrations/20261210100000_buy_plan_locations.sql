-- Buy plan: locations. Where the stock sits against where it sells, and a
-- workspace setting for stock that should stop counting as coverage.
--
-- WHY THIS EXISTS. The buy plan answers one question company-wide, which is
-- the right grain for buying: a purchase order lands in one place and is
-- distributed afterwards. The first question asked of it was whether it could
-- be filtered by location, and the honest answer is that two of its three
-- numbers can be and the third cannot -- po_headers and po_lines carry no
-- destination at all, so there is nothing to divide 406,577 open units by.
-- Filtering the whole page by location would therefore drop every unit in
-- flight and make every location read short.
--
-- So location is not a filter here. It is its own question: MOVE WHAT YOU
-- ALREADY OWN. Measured on production 2026-12-10 over 90 days (21 location
-- tags, one tenant):
--
--     online          370,347 units sold    278,021 on hand
--     field_of_dreams  11,365               23,971
--     scottsdale        4,192               14,097
--     cooperstown         591               19,356   (eight years of cover)
--     college_world_series  0               27,476
--     wholesale             0               78,556
--
-- One location is 92% of the units sold and holds 55% of the stock; three
-- locations hold 125,388 units against 591 sales between them. That is a
-- placement problem, and no amount of buying fixes it.
--
-- WHAT IT REFUSES TO DO. It does not suggest the transfer. A move has a cost
-- and a lead time per leg and SILO holds neither, so this says what is long
-- and what is light and stops there. It does not divide what is on order:
-- that number appears once, company-wide, labelled as unallocated. And it
-- does not split the PLAN by location either -- projections carry a
-- locations.id while stock and sales carry a location_tag, and the two do not
-- line up (33 location rows against 21 tags; 3 match exactly, 4 after
-- normalising case and spaces, so 546 of 6,202 projection rows could be
-- placed at all). A location's demand here is its own sales over the mix
-- window, which is measured rather than mapped, and the view says so.
--
-- THE SETTING. `buy_plan_settings.excluded_location_tags` holds the locations
-- whose stock does not count as coverage. It is STOCK ONLY: those locations'
-- sales still count as demand, because a store that sells is demand whether
-- or not its count can be trusted. A category whose only stock sits at an
-- excluded location stays stocked and gets an open to buy; it does not fall
-- into "not stocked" and go quiet. buy_plan_v reports what it held out, as
-- on_hand_excluded, so the page can say what it is not counting.
--
-- ONE LABEL FOR AN UNTAGGED ROW. `location_tag` is nullable on the sales
-- series, so every view here reads it through `coalesce(location_tag,
-- '(unassigned)')` -- including the exclusion test inside buy_plan_v, because
-- `null = any(array)` is null rather than true and an untagged row could
-- otherwise never be excluded at all. The Locations section offers that label
-- for exclusion, so the two have to agree or the box does nothing.
--
-- Generic by construction: no location, company or id appears here. The tags
-- are whatever the workspace's own stock and sales rows carry.

-- ---------------------------------------------------------------------------
-- 1. The setting.
-- ---------------------------------------------------------------------------
alter table public.buy_plan_settings
  add column if not exists excluded_location_tags text[] not null default '{}'::text[];

alter table public.buy_plan_settings
  drop constraint if exists buy_plan_settings_excluded_sane;
alter table public.buy_plan_settings
  add constraint buy_plan_settings_excluded_sane check (
    array_ndims(excluded_location_tags) is null
    or (array_ndims(excluded_location_tags) = 1
        and coalesce(array_length(excluded_location_tags, 1), 0) <= 200
        and array_position(excluded_location_tags, null) is null
        and not ('' = any(excluded_location_tags)))
  );

comment on column public.buy_plan_settings.excluded_location_tags is
  'Location tags whose STOCK does not count as coverage in buy_plan_v. Their sales still count as demand. Empty = every location counts.';

-- ---------------------------------------------------------------------------
-- 2. The buy plan, recreated: the same view, with excluded stock held out of
--    the coverage number and reported as on_hand_excluded.
-- ---------------------------------------------------------------------------
drop view if exists public.buy_plan_v;
create view public.buy_plan_v as
with co as (select public.active_company_id() as cid),
today as (select public.silo_business_today() as d),
cfg as (
  select coalesce(s.horizon_days, 90)::integer    as horizon_days,
         coalesce(s.mix_window_days, 90)::integer as mix_window_days,
         -- Locations whose stock the workspace has said not to count as
         -- coverage. Stock only: their sales still count as demand, because a
         -- store that sells is demand whether or not its count is trusted.
         coalesce(s.excluded_location_tags, '{}'::text[]) as excluded_tags
    from co
    left join public.buy_plan_settings s on s.company_entity_id = co.cid
),
-- The window the plan covers, and how much of it the workspace has projected.
proj as (
  select coalesce(sum(p.projected_sales), 0)::numeric       as proj_sales,
         (count(distinct p.projection_date))::integer       as proj_days
    from public.revenue_projections p, co, today t, cfg
   where p.company_entity_id = co.cid
     and coalesce(p.scenario, 'active') = 'active'
     and p.projection_date >= t.d
     and p.projection_date <  t.d + cfg.horizon_days
),
-- Each category's own share of actual sales over the trailing window, the
-- price those sales actually realised, and the previous equal window for
-- momentum -- all from ONE index range over the sales series. Two separate
-- ranges measured 404 ms and ~400 ms against 2.2 M daily rows; one range of
-- twice the length, split by filters, does the same work once.
sales_win as (
  select s.product_type,
         sum(s.units_sold) filter (where s.day_date >= t.d - cfg.mix_window_days)::numeric as units_window,
         sum(s.net_sales)  filter (where s.day_date >= t.d - cfg.mix_window_days)::numeric as net_window,
         sum(s.units_sold) filter (where s.day_date <  t.d - cfg.mix_window_days)::numeric as units_prior
    from public.sales_by_product_title_daily_v s, co, today t, cfg
   where s.company_entity_id = co.cid
     and s.product_type is not null
     and s.day_date >= t.d - (2 * cfg.mix_window_days)
     and s.day_date <  t.d
   group by s.product_type
),
mix as (
  select product_type, units_window, net_window
    from sales_win
   where coalesce(units_window, 0) > 0 or coalesce(net_window, 0) <> 0
),
mix_total as (select nullif(sum(net_window), 0) as net_all from mix),
-- What the hand-set shares already claim, and the sales behind the categories
-- that have none. A category with an override takes exactly its own number;
-- the rest divide WHAT IS LEFT between them in proportion to their own sales,
-- so one dollar of projection is never allocated twice. With no overrides at
-- all this is arithmetically the plain share of actual sales.
mix_claimed as (
  select coalesce(sum(o.share_pct), 0)::numeric as override_pct_total,
         -- Defence in depth, and the reason the plan is right even if the
         -- write path is ever wrong: a stored set adding up past 100% is
         -- scaled back to 100% HERE, so no arrangement of rows can make the
         -- view plan the same projected dollar twice. The row says it was
         -- scaled rather than showing a number nobody typed as if it were
         -- theirs.
         case when coalesce(sum(o.share_pct), 0) > 100
              then 100 / sum(o.share_pct) else 1 end as override_scale
    from public.buy_plan_mix_overrides o, co
   where o.company_entity_id = co.cid
),
mix_unclaimed as (
  select coalesce(sum(m.net_window), 0)::numeric as net_unclaimed
    from mix m
    left join public.buy_plan_mix_overrides o
           on o.product_type = m.product_type
          and o.company_entity_id = (select cid from co)
   where o.product_type is null
),
mix_prior as (select product_type, units_prior from sales_win),
-- The frozen forecast: the method picked for this category BEFORE the window
-- it governs, at the most recent cutoff that has one.
sel as (
  select distinct on (f.sku_category) f.sku_category, f.selected_method, f.horizon_months
    from public.forecast_method_selections f, co, cfg
   where f.company_entity_id = co.cid
     and f.horizon_months = case when cfg.horizon_days > 120 then 6 else 3 end
   order by f.sku_category, f.effective_from_cutoff desc
),
frozen as (
  select distinct on (l.sku_category)
         l.sku_category,
         l.candidate_id,
         l.forecast_qty::numeric as forecast_qty,
         greatest(l.horizon_days, 1)::numeric as forecast_horizon_days,
         l.cutoff_date
    from public.forecast_candidate_ledger l
    join sel s on s.sku_category = l.sku_category and s.selected_method = l.candidate_id
       , co, cfg
   where l.company_entity_id = co.cid
     and l.voided_at is null
     and l.horizon_days between case when cfg.horizon_days > 120 then 170 else 85 end
                            and case when cfg.horizon_days > 120 then 190 else 95 end
   order by l.sku_category, l.cutoff_date desc
),
-- Stock, with the excluded locations held out of the coverage number and
-- reported on their own. `stock_rows` still counts EVERY location, so a
-- category whose only stock sits at an excluded location stays a category
-- this workspace stocks -- it gets an open to buy rather than falling
-- silently into "not stocked", which is the whole point of excluding it.
-- The tag is compared through the SAME coalesce the location views label a
-- row with. Without it an untagged row can never match an excluded tag --
-- `null = any(...)` is null, not true -- so a person ticking the box the
-- Locations section showed them would have seen nothing happen: the units
-- would go on covering the plan and on_hand_excluded would report zero.
onhand as (
  select i.product_type,
         (count(*))::integer as stock_rows,
         sum(case when coalesce(i.location_tag, '(unassigned)') = any(cfg.excluded_tags) then 0
                  else coalesce(i.total_available_quantity, 0) end)::numeric        as on_hand,
         sum(case when coalesce(i.location_tag, '(unassigned)') = any(cfg.excluded_tags) then 0
                  else coalesce(i.total_available_inventory_value, 0) end)::numeric as on_hand_retail,
         sum(case when coalesce(i.location_tag, '(unassigned)') = any(cfg.excluded_tags)
                  then coalesce(i.total_available_quantity, 0) else 0 end)::numeric as on_hand_excluded
    from public.inventory_on_hand_current_v i, co, cfg
   where i.company_entity_id = co.cid
     and i.product_type is not null
   group by i.product_type
),
-- Every PO line this workspace has, with the category it belongs to, read
-- ONCE. A line keeps the type it was ordered under; where it carries none the
-- catalog answers for its SKU, and the lookup is skipped where it does -- 3 of
-- 4,221 lines on production carry no type, and running the lookup on all of
-- them measured 710 ms a pass. Three CTEs used to take this same pass
-- separately, which was most of the view's cost.
po_cat as (
  select coalesce(l.product_type_snapshot, pm.product_type) as product_type,
         coalesce(l.qty, 0)::numeric as qty,
         h.status,
         h.order_date,
         h.expected_arrival_date,
         h.factory_id
    from public.po_lines l
    join public.po_headers h on h.id = l.po_header_id
    -- The condition sits INSIDE the lateral, not on the join: as a join
    -- filter the planner ran the lookup for all 4,221 lines and discarded the
    -- answer afterwards (232 ms of index scans). Inside, it is a one-time
    -- filter and the scan is skipped for the 4,218 lines that carry a type.
    left join lateral (
      select min(m.product_type) as product_type
        from public.products_master m
       where l.product_type_snapshot is null
         and m.company_entity_id = h.company_entity_id
         and m.sku = l.sku_snapshot
    ) pm on true, co
   where h.company_entity_id = co.cid
     and coalesce(l.product_type_snapshot, pm.product_type) is not null
),
-- Units past their ETA COUNT as coverage, and are reported separately so the
-- page can say to chase them. The plan this was built from said to deduct
-- them; the measurement says otherwise and the measurement wins. On
-- production 2026-12-10, of the open POs: 93 due in future for 219,528 units,
-- 53 late by under 60 days for 101,933, 31 late by 60-180 days for 85,116,
-- and NOTHING later than that. So late units are 46% of everything on order,
-- they are real shipments in flight rather than stale rows, and deducting
-- them would have manufactured an open to buy four times the real one.
onorder as (
  select p.product_type,
         sum(p.qty)::numeric as on_order,
         sum(p.qty) filter (
           where p.expected_arrival_date is not null
             and p.expected_arrival_date < (select d from today))::numeric as on_order_late
    from po_cat p
   where coalesce(p.status, '') not in ('Draft', 'Cancelled', 'Closed', 'Received')
   group by 1
),
-- A category SILO can actually buy: it holds stock rows, or somebody has put
-- it on a purchase order at some point. Without this the plan asks for 38,699
-- units of the checkout's package-protection line, which is a service, has no
-- stock and has never been on a PO. Measured on production 2026-12-10: that
-- one row was the largest open to buy on the page.
ever_ordered as (
  select distinct product_type from po_cat
),
-- The factory a category was last ordered from, and that factory's own lead
-- time where it has enough receipts to have one.
cat_factory as (
  select distinct on (p.product_type) p.product_type, p.factory_id
    from po_cat p
   where p.order_date is not null
   order by p.product_type, p.order_date desc
),
lead_factory as (
  select l.factory_id, l.received_pos, l.received_median_days, l.planned_median_days
    from public.demand_lead_time_v l where l.scope = 'factory'
),
lead_co as (
  select max(coalesce(l.received_median_days, l.planned_median_days)) as days,
         max(case when l.received_pos >= 3 and l.received_median_days is not null
                  then 'received' else 'planned' end) as basis
    from public.demand_lead_time_v l
   where l.scope = 'company'
),
-- A launch inside the window is demand no method has ever seen.
launches as (
  select l.product_type,
         count(*)::integer as launches_in_window,
         min(l.launch_date) as next_launch_date
    from public.launch_calendar l, co, today t, cfg
   where l.company_entity_id = co.cid
     and l.product_type is not null
     and l.archived_at is null
     and l.launch_date >= t.d
     and l.launch_date <  t.d + cfg.horizon_days
   group by l.product_type
),
not_planned as (
  select p.product_type, p.classification_note
    from public.product_type_profile p, co
   where p.company_entity_id = co.cid
     and p.is_forecastable is false
),
universe as (
  select product_type from mix
  union select product_type from onhand
  union select product_type from onorder
),
base as (
  select u.product_type,
         cfg.horizon_days,
         cfg.mix_window_days,
         t.d as as_of,
         coalesce(m.units_window, 0)  as units_window,
         coalesce(m.net_window, 0)    as net_window,
         coalesce(mp.units_prior, 0)  as units_prior,
         -- The share BEFORE any hand-set share is taken out of it. Not
         -- reported: it is kept because the difference between it and
         -- share_remainder_pct is the whole of the double-allocation fault,
         -- and a test proves that difference.
         case when mt.net_all is not null and m.net_window is not null
              then 100 * m.net_window / mt.net_all end as share_actual_pct,
         case when nullif(mu.net_unclaimed, 0) is not null and m.net_window is not null
              then greatest(100 - least(mc.override_pct_total, 100), 0)
                   * m.net_window / mu.net_unclaimed
         end                          as share_remainder_pct,
         (o.share_pct * mc.override_scale) as share_override_pct,
         (mc.override_scale < 1)       as override_was_scaled,
         case when coalesce(m.units_window, 0) > 0
              then m.net_window / m.units_window end as price_per_unit,
         p.proj_sales,
         least(p.proj_days, cfg.horizon_days) as proj_days,
         fz.candidate_id as forecast_method,
         fz.forecast_qty,
         fz.forecast_horizon_days,
         fz.cutoff_date as forecast_cutoff,
         coalesce(oh.stock_rows, 0)     as stock_rows,
         eo.product_type is not null    as ever_ordered,
         coalesce(oh.on_hand, 0)          as on_hand,
         coalesce(oh.on_hand_retail, 0)   as on_hand_retail,
         coalesce(oh.on_hand_excluded, 0) as on_hand_excluded,
         coalesce(oo.on_order, 0)       as on_order,
         coalesce(oo.on_order_late, 0)  as on_order_late,
         cf.factory_id,
         lf.received_pos      as factory_received_pos,
         lf.received_median_days as factory_received_days,
         lf.planned_median_days  as factory_planned_days,
         lc.days  as company_lead_days,
         lc.basis as company_lead_basis,
         coalesce(lw.launches_in_window, 0) as launches_in_window,
         lw.next_launch_date,
         np.product_type is not null as not_planned,
         np.classification_note
    from universe u
    cross join cfg
    cross join today t
    cross join proj p
    cross join mix_total mt
    cross join mix_claimed mc
    cross join mix_unclaimed mu
    cross join lead_co lc
    left join mix       m  on m.product_type  = u.product_type
    left join mix_prior mp on mp.product_type = u.product_type
    left join public.buy_plan_mix_overrides o
           on o.product_type = u.product_type
          and o.company_entity_id = (select cid from co)
    left join frozen    fz on fz.sku_category = u.product_type
    left join onhand    oh on oh.product_type = u.product_type
    left join ever_ordered eo on eo.product_type = u.product_type
    left join onorder   oo on oo.product_type = u.product_type
    left join cat_factory cf on cf.product_type = u.product_type
    left join lead_factory lf on lf.factory_id = cf.factory_id
    left join launches  lw on lw.product_type = u.product_type
    left join not_planned np on np.product_type = u.product_type
),
-- The lead time falls through three steps and the step it stopped at is
-- reported, never hidden.
leaded as (
  select b.*,
         case when b.factory_received_pos >= 2 and b.factory_received_days is not null
                then b.factory_received_days
              when b.factory_planned_days is not null then b.factory_planned_days
              else b.company_lead_days end as lead_days,
         case when b.factory_received_pos >= 2 and b.factory_received_days is not null
                then 'this factory''s receipts'
              when b.factory_planned_days is not null then 'this factory''s planned dates'
              else 'company median' end as lead_source,
         case when b.factory_received_pos >= 2 and b.factory_received_days is not null
                then 'received'
              when b.factory_planned_days is not null then 'planned'
              else coalesce(b.company_lead_basis, 'planned') end as lead_basis
    from base b
),
-- The two halves of the plan. The projected half exists only for the days the
-- workspace actually projected, and only where the category has a price to
-- turn dollars into units.
planned as (
  select l.*,
         coalesce(l.share_override_pct, l.share_remainder_pct) as share_pct,
         case when l.share_override_pct is null then 'actuals'
              when l.override_was_scaled then 'override, scaled to fit'
              else 'override' end as mix_source,
         greatest(l.horizon_days - l.proj_days, 0) as history_days,
         case when l.forecast_qty is not null
              then l.forecast_qty / l.forecast_horizon_days
              when l.mix_window_days > 0 then l.units_window / l.mix_window_days
         end as history_daily_rate,
         case when l.forecast_qty is not null then 'frozen forecast' else 'run rate' end as history_basis
    from leaded l
),
computed as (
  select p.*,
         -- No day fraction here. `proj_sales` already sums ONLY the projected
         -- dates inside the window, so prorating it again by proj_days /
         -- horizon_days discarded about 77% of the projected half on a
         -- 90-day window with 21 projected days -- understating the plan and
         -- able to hide an open to buy outright. The unprojected days are
         -- covered by history_units_raw below, and the two halves are the
         -- whole window.
         case when p.proj_days > 0 and p.price_per_unit > 0 and p.share_pct is not null
              then p.proj_sales * (p.share_pct / 100.0) / p.price_per_unit
         end as projection_units_raw,
         (coalesce(p.history_daily_rate, 0) * p.history_days) as history_units_raw
    from planned p
)
select c.product_type,
       c.as_of,
       c.horizon_days,
       c.mix_window_days,

       -- the plan
       (not c.not_planned
        and (c.stock_rows > 0 or c.ever_ordered)
        and (c.projection_units_raw is not null or c.history_units_raw > 0)) as has_plan,
       case when c.not_planned then null
            else round(coalesce(c.projection_units_raw, 0) + c.history_units_raw) end as plan_units,
       case when c.not_planned then 'not planned'
            when not (c.stock_rows > 0 or c.ever_ordered) then 'not stocked'
            when c.projection_units_raw is null and c.history_units_raw = 0 then 'no plan'
            when c.projection_units_raw is null then 'history'
            when c.history_days = 0 then 'projection'
            else 'hybrid' end as plan_source,
       (c.proj_days)::integer    as projection_days,
       (c.history_days)::integer as history_days,
       round(coalesce(c.projection_units_raw, 0)) as projection_units,
       round(c.history_units_raw)                 as history_units,
       round(c.share_pct, 2)        as mix_share_pct,
       c.mix_source,
       round(c.price_per_unit, 2)   as price_per_unit,
       c.history_basis,
       c.forecast_method,
       c.forecast_cutoff,

       -- the position
       c.on_hand::bigint,
       c.on_order::bigint,
       c.on_order_late::bigint,
       (c.on_hand + c.on_order)::bigint as position_units,
       round(c.on_hand_retail)          as on_hand_retail,
       -- Units this workspace owns at a location it told the plan to ignore.
       -- Not part of on_hand, on_order or position_units: named so the page
       -- can say what it is not counting instead of quietly losing it.
       c.on_hand_excluded::bigint,

       -- the decision
       (c.stock_rows > 0 or c.ever_ordered) as is_stocked,
       case when c.not_planned or not (c.stock_rows > 0 or c.ever_ordered) then null
            else greatest(round(coalesce(c.projection_units_raw, 0) + c.history_units_raw)
                          - (c.on_hand + c.on_order), 0) end as open_to_buy,
       case when coalesce(c.projection_units_raw, 0) + c.history_units_raw > 0
            then round((c.on_hand + c.on_order)
                       / (coalesce(c.projection_units_raw, 0) + c.history_units_raw), 2) end as cover_x,
       case when coalesce(c.projection_units_raw, 0) + c.history_units_raw > 0
            then round((c.on_hand + c.on_order)
                       / ((coalesce(c.projection_units_raw, 0) + c.history_units_raw)
                          / nullif(c.horizon_days, 0))) end as cover_days,
       c.lead_days::integer,
       c.lead_source,
       c.lead_basis,
       -- The day an order has to be placed to land before the shelf is empty.
       -- Never before today: a date in the past is not an instruction.
       case when coalesce(c.projection_units_raw, 0) + c.history_units_raw > 0
             and c.lead_days is not null
            then greatest(
                   c.as_of + (round((c.on_hand + c.on_order)
                        / ((coalesce(c.projection_units_raw, 0) + c.history_units_raw)
                           / nullif(c.horizon_days, 0))) - c.lead_days)::integer,
                   c.as_of)
       end as order_by_date,

       -- the context a buyer judges it on
       c.units_window::bigint,
       c.units_prior::bigint,
       case when c.units_prior > 0
            then round(100 * (c.units_window - c.units_prior) / c.units_prior, 1) end as momentum_pct,
       c.launches_in_window,
       c.next_launch_date,
       c.not_planned,
       c.classification_note as not_planned_because
  from computed c
 where c.product_type is not null;

alter view public.buy_plan_v set (security_invoker = true);
revoke all on public.buy_plan_v from public, anon;
grant select on public.buy_plan_v to authenticated;

comment on view public.buy_plan_v is
  'The buy plan, one row per product category: what the workspace plans to sell over its window (Revenue Projections split by each category own share of actual sales, then the frozen per-category forecast, then that category run rate -- plan_source says which), what it already holds (on hand plus open POs; units past their ETA count as coverage and are reported separately so a buyer can chase them), the resulting open to buy, and the date an order has to be placed by at that category factory lead time. Stock at a location named in buy_plan_settings.excluded_location_tags does NOT count as coverage and is reported as on_hand_excluded.';

-- ---------------------------------------------------------------------------
-- 3. One row per location: its demand, its stock, and how far apart they are.
-- ---------------------------------------------------------------------------
-- Demand is that location's own sales over the mix window, which is the only
-- per-location demand SILO can measure. `plan_units` is that run rate carried
-- over the plan window, so it is comparable with the company plan's horizon
-- without claiming to be a forecast.
--
-- COST: one bounded index range over the mix window of the daily sales series
-- (62,699 rows over 90 days on production) plus one pass over the current
-- on-hand snapshot. Both are the same ranges the category plan already reads.
create or replace view public.buy_plan_locations_v as
with co as (select public.active_company_id() as cid),
today as (select public.silo_business_today() as d),
cfg as (
  select coalesce(s.horizon_days, 90)::integer    as horizon_days,
         coalesce(s.mix_window_days, 90)::integer as mix_window_days,
         coalesce(s.excluded_location_tags, '{}'::text[]) as excluded_tags
    from co
    left join public.buy_plan_settings s on s.company_entity_id = co.cid
),
sold as (
  select coalesce(s.location_tag, '(unassigned)') as location_tag,
         sum(coalesce(s.units_sold, 0))::numeric  as units_window,
         sum(coalesce(s.net_sales, 0))::numeric   as net_window
    from public.sales_by_product_title_daily_v s, co, today t, cfg
   where s.company_entity_id = co.cid
     and s.day_date >= t.d - cfg.mix_window_days
     and s.day_date <  t.d
   group by 1
),
stock as (
  select coalesce(i.location_tag, '(unassigned)') as location_tag,
         min(i.location_name)                     as location_name,
         (count(*))::integer                      as stock_rows,
         sum(coalesce(i.total_available_quantity, 0))::numeric        as on_hand,
         sum(coalesce(i.total_available_inventory_value, 0))::numeric as on_hand_retail
    from public.inventory_on_hand_current_v i, co
   where i.company_entity_id = co.cid
   group by 1
),
universe as (
  select location_tag from sold
  union select location_tag from stock
),
tot as (
  select nullif(sum(units_window), 0) as units_all,
         nullif(sum(net_window), 0)   as net_all
    from sold
),
base as (
  select u.location_tag,
         st.location_name,
         t.d as as_of,
         cfg.horizon_days,
         cfg.mix_window_days,
         coalesce(sd.units_window, 0) as units_window,
         coalesce(sd.net_window, 0)   as net_window,
         coalesce(st.stock_rows, 0)   as stock_rows,
         coalesce(st.on_hand, 0)      as on_hand,
         coalesce(st.on_hand_retail, 0) as on_hand_retail,
         (u.location_tag = any(cfg.excluded_tags)) as is_excluded,
         case when tot.units_all is not null
              then 100 * coalesce(sd.units_window, 0) / tot.units_all end as share_units_pct,
         case when tot.net_all is not null
              then 100 * coalesce(sd.net_window, 0) / tot.net_all end as share_net_pct,
         case when cfg.mix_window_days > 0
              then coalesce(sd.units_window, 0) / cfg.mix_window_days end as daily_rate
    from universe u
    cross join cfg
    cross join today t
    cross join tot
    left join sold  sd on sd.location_tag = u.location_tag
    left join stock st on st.location_tag = u.location_tag
)
select b.location_tag,
       b.location_name,
       b.as_of,
       b.horizon_days,
       b.mix_window_days,
       b.units_window::bigint,
       round(b.net_window, 2) as net_window,
       round(b.share_units_pct, 2) as share_units_pct,
       round(b.share_net_pct, 2)   as share_net_pct,
       b.stock_rows,
       b.on_hand::bigint,
       round(b.on_hand_retail) as on_hand_retail,
       -- This location's own run rate carried over the plan window.
       case when b.daily_rate > 0 then round(b.daily_rate * b.horizon_days) end as plan_units,
       -- Positive = more stock than its own window needs. Negative = less.
       -- Nothing on order is allocated here, so a negative number is a
       -- placement reading and never an instruction to buy.
       case when b.daily_rate > 0
            then (b.on_hand - round(b.daily_rate * b.horizon_days))::bigint end as gap_units,
       case when b.daily_rate > 0 then round(b.on_hand / b.daily_rate) end as cover_days,
       b.is_excluded,
       case
         when b.is_excluded                              then 'excluded'
         when b.units_window <= 0 and b.on_hand > 0      then 'no sales'
         when b.units_window <= 0                        then 'nothing here'
         when b.on_hand <= 0                             then 'out of stock'
         when b.daily_rate > 0
          and b.on_hand / b.daily_rate >= 3 * b.horizon_days then 'stranded'
         when b.daily_rate > 0
          and b.on_hand / b.daily_rate > b.horizon_days      then 'heavy'
         when b.daily_rate > 0
          and b.on_hand / b.daily_rate < b.horizon_days / 2.0 then 'light'
         else 'balanced'
       end as placement
  from base b
 where b.location_tag is not null;

alter view public.buy_plan_locations_v set (security_invoker = true);
revoke all on public.buy_plan_locations_v from public, anon;
grant select on public.buy_plan_locations_v to authenticated;

comment on view public.buy_plan_locations_v is
  'One row per location tag: its own sales over the mix window, its share of company demand, the stock standing there, that run rate carried over the plan window, and how far apart the two are. `placement` names the reading (stranded, heavy, balanced, light, no sales, out of stock, nothing here, excluded). Nothing on order is allocated to a location, because purchase orders carry no destination.';

-- ---------------------------------------------------------------------------
-- 4. The drill-down: location x category.
-- ---------------------------------------------------------------------------
-- Up to (locations x categories) rows, which is ~3,000 on production, so a
-- reader filters by location_tag. Each row also carries the company-wide
-- numbers for its category, so "long here while the company is short" is one
-- row rather than two reads.
create or replace view public.buy_plan_location_categories_v as
with co as (select public.active_company_id() as cid),
today as (select public.silo_business_today() as d),
cfg as (
  select coalesce(s.horizon_days, 90)::integer    as horizon_days,
         coalesce(s.mix_window_days, 90)::integer as mix_window_days,
         coalesce(s.excluded_location_tags, '{}'::text[]) as excluded_tags
    from co
    left join public.buy_plan_settings s on s.company_entity_id = co.cid
),
sold as (
  select coalesce(s.location_tag, '(unassigned)') as location_tag,
         s.product_type,
         sum(coalesce(s.units_sold, 0))::numeric  as units_window,
         sum(coalesce(s.net_sales, 0))::numeric   as net_window
    from public.sales_by_product_title_daily_v s, co, today t, cfg
   where s.company_entity_id = co.cid
     and s.product_type is not null
     and s.day_date >= t.d - cfg.mix_window_days
     and s.day_date <  t.d
   group by 1, 2
),
stock as (
  select coalesce(i.location_tag, '(unassigned)') as location_tag,
         i.product_type,
         sum(coalesce(i.total_available_quantity, 0))::numeric        as on_hand,
         sum(coalesce(i.total_available_inventory_value, 0))::numeric as on_hand_retail
    from public.inventory_on_hand_current_v i, co
   where i.company_entity_id = co.cid
     and i.product_type is not null
   group by 1, 2
),
universe as (
  select location_tag, product_type from sold
  union select location_tag, product_type from stock
),
base as (
  select u.location_tag,
         u.product_type,
         t.d as as_of,
         cfg.horizon_days,
         cfg.mix_window_days,
         (u.location_tag = any(cfg.excluded_tags)) as is_excluded,
         coalesce(sd.units_window, 0)   as units_window,
         coalesce(sd.net_window, 0)     as net_window,
         coalesce(st.on_hand, 0)        as on_hand,
         coalesce(st.on_hand_retail, 0) as on_hand_retail,
         case when cfg.mix_window_days > 0
              then coalesce(sd.units_window, 0) / cfg.mix_window_days end as daily_rate,
         sum(coalesce(sd.units_window, 0)) over (partition by u.product_type) as category_units_window,
         sum(coalesce(st.on_hand, 0))    over (partition by u.product_type) as category_on_hand
    from universe u
    cross join cfg
    cross join today t
    left join sold  sd on sd.location_tag = u.location_tag and sd.product_type = u.product_type
    left join stock st on st.location_tag = u.location_tag and st.product_type = u.product_type
)
select b.location_tag,
       b.product_type,
       b.as_of,
       b.horizon_days,
       b.mix_window_days,
       b.is_excluded,
       b.units_window::bigint,
       round(b.net_window, 2) as net_window,
       b.on_hand::bigint,
       round(b.on_hand_retail) as on_hand_retail,
       case when b.daily_rate > 0 then round(b.daily_rate * b.horizon_days) end as plan_units,
       case when b.daily_rate > 0
            then (b.on_hand - round(b.daily_rate * b.horizon_days))::bigint end as gap_units,
       case when b.daily_rate > 0 then round(b.on_hand / b.daily_rate) end as cover_days,
       b.category_units_window::bigint,
       b.category_on_hand::bigint,
       -- What share of this category's stock stands at this location, and
       -- what share of its sales came from here. A category that is 60% of
       -- its stock here and 2% of its sales here is the misplacement.
       case when b.category_on_hand > 0
            then round(100 * b.on_hand / b.category_on_hand, 1) end as stock_share_pct,
       case when b.category_units_window > 0
            then round(100 * b.units_window / b.category_units_window, 1) end as sales_share_pct
  from base b
 where b.product_type is not null
   and (b.on_hand <> 0 or b.units_window <> 0);

alter view public.buy_plan_location_categories_v set (security_invoker = true);
revoke all on public.buy_plan_location_categories_v from public, anon;
grant select on public.buy_plan_location_categories_v to authenticated;

comment on view public.buy_plan_location_categories_v is
  'Location x category: what that location sold over the mix window, what it holds, that run rate over the plan window, the gap between them, and the same category company-wide so one row says long here while short overall. Filter by location_tag; it is one row per location and category that has either stock or sales.';

-- ---------------------------------------------------------------------------
-- 5. House-keeping.
-- ---------------------------------------------------------------------------
select public.refresh_chat_schema_catalog();
