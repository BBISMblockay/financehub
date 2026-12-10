-- Buy plan: demand planning against a PLAN, by category.
--
-- WHY THIS EXISTS. 20261210003000 shipped a per-title buy plan and the first
-- person to use it rejected it in one sitting, correctly. It judges every
-- title against its own reorder point, so the only sentence it can form is
-- "restock what ran out". It never adds anything up, so it cannot say whether
-- the business is over- or under-bought. Measured on production 2026-12-10
-- for the biggest tenant, against the frozen 3-month forecast at the 1 Dec
-- cutoff:
--
--     the plan, 46 categories that have one       300,171 units
--     on hand + on order for those categories     664,489 units  (2.2x)
--     categories holding more than 2x the quarter      24 of 46
--     categories SHORT against the plan                11, by 3,696 units
--     what the per-title page says to buy          $1.64M over 510 titles
--     ... of which sits in categories already covered   $1.44M, 474 rows
--
-- So the per-title page asks for $1.44M of stock the business does not need
-- this quarter, and stays silent on the categories that are actually short --
-- Toddler, Shoe, Headband, Necklace -- because every one of them has nothing
-- on order and nothing to "restock".
--
-- WHAT A PLAN IS HERE. Three sources, in this order, and every row says which
-- it used:
--
--   1. The workspace's own Revenue Projections, where they cover the window.
--      They are dollars by day and location with no category and no units
--      (projected_units is 0 on every row), so the dollars are split to
--      categories by each category's own share of actual sales over a
--      trailing window and converted at that category's realised price. The
--      share is re-derived on every read, so a growing category takes a
--      bigger share than it had last quarter.
--   2. The frozen per-category forecast where the projections run out, which
--      is the monthly competition already running in forecast_candidate_ledger
--      -- three methods, the winner picked per category BEFORE the window it
--      governs (forecast_method_selections).
--   3. That category's own trailing run rate where it has no frozen forecast.
--      103 of 149 categories are in this position; saying so is the point.
--
-- A 90-day window today is 21 days of projection and 69 of history, so hybrid
-- is the normal answer, not the exception.
--
-- WHAT IT REFUSES TO DO. No MOQ or pack rounding: min_order_units and
-- pack_size are null on all 21,598 catalog rows. No money at cost: unit_cost
-- is set on 3 of them. No stockout correction: SILO keeps ONE on-hand
-- snapshot day, so a sellout reads as low demand and nothing here can undo
-- that -- it biases every method down and the page says so rather than
-- inventing a lift. No launch units: 43 launches are dated inside the next
-- six months and no method knows anything about a product that has never
-- sold, so a launch is FLAGGED on its category and never forecast.
--
-- Stock is counted as SILO reads it, every location. Where a count is wrong
-- upstream that is the workspace's data to fix at the source; this view
-- carries no machinery for distrusting it.
--
-- Generic by construction: no company, entity_key or id appears here, and
-- wholesale is simply one more location tag in the sales series.
--
-- COST, measured on production under `authenticated` for the biggest tenant
-- (143 categories): 880 ms for the whole view, of which 760 ms is one bounded
-- index range over 180 days of daily title sales (138,257 rows) that answers
-- the trailing window, the realised price and the previous window together.
-- Every window is a bounded range on (company_entity_id, day_date) for the
-- same reason as 20261210003000 -- one unbounded scan of the same series
-- measured 4.4 s against 246 ms. Two earlier shapes were measured and
-- rejected: separate trailing and prior windows (two scans, 404 + ~400 ms),
-- and three separate passes over po_lines for what is on order, what has ever
-- been ordered and which factory last shipped it (710 ms each, 249 ms even
-- after the catalog lookup was gated, against 31 ms for one pass).

-- ---------------------------------------------------------------------------
-- 1. What a workspace may set for itself.
-- ---------------------------------------------------------------------------
-- A row per company, written only when somebody changes something. Readers
-- coalesce to these defaults, so nothing needs backfilling.
create table if not exists public.buy_plan_settings (
  company_entity_id uuid primary key references public.entities(id) on delete cascade,
  horizon_days      integer not null default 90,
  mix_window_days   integer not null default 90,
  updated_at        timestamptz not null default now(),
  updated_by        uuid references auth.users(id),
  constraint buy_plan_settings_horizon_sane check (horizon_days between 14 and 365),
  constraint buy_plan_settings_mix_sane     check (mix_window_days between 14 and 365)
);

alter table public.buy_plan_settings enable row level security;

drop policy if exists buy_plan_settings_select on public.buy_plan_settings;
create policy buy_plan_settings_select on public.buy_plan_settings
  for select to authenticated
  using (company_entity_id = public.active_company_id());

drop policy if exists buy_plan_settings_write on public.buy_plan_settings;
create policy buy_plan_settings_write on public.buy_plan_settings
  for all to authenticated
  using (company_entity_id = public.active_company_id() and public.is_admin_user())
  with check (company_entity_id = public.active_company_id() and public.is_admin_user());

revoke all on public.buy_plan_settings from public, anon;
grant select, insert, update, delete on public.buy_plan_settings to authenticated;

comment on table public.buy_plan_settings is
  'Per-workspace buy plan numbers. horizon_days is the window the plan covers (90 default); mix_window_days is the trailing window whose actual sales decide each category share of a projected dollar. Absent row = the defaults.';

-- ---------------------------------------------------------------------------
-- 2. A category share a person sets by hand.
-- ---------------------------------------------------------------------------
-- The mix normally comes from actuals and moves with them. This is the
-- exception a buyer knows about and the actuals do not -- a category being
-- pushed, one being walked away from. It is reported on the row as the
-- person's own number, never silently.
create table if not exists public.buy_plan_mix_overrides (
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  product_type      text not null,
  share_pct         numeric(6,3) not null,
  note              text,
  updated_at        timestamptz not null default now(),
  updated_by        uuid references auth.users(id),
  primary key (company_entity_id, product_type),
  constraint buy_plan_mix_share_sane check (share_pct >= 0 and share_pct <= 100)
);

-- A per-row CHECK cannot see the other rows, and two categories each set to
-- 100% would each take the whole projected total. The invariant is over the
-- SET, so it needs a constraint trigger: deferrable, so a buyer can move a
-- share from one category to another inside one transaction without the
-- intermediate state being refused.
--
-- The lock is the other half of it, and without it the check does not hold at
-- all: under READ COMMITTED two sessions inserting 60% for two different
-- categories each see only their own uncommitted row, each sum to 60%, and
-- both commit -- 120%. There is no row for the other writer to have locked,
-- because the conflict is between rows that do not exist yet, so a
-- transaction-scoped advisory lock on the COMPANY is what serialises them.
-- It is taken before the sum, and released when the transaction ends either
-- way.
create or replace function public.buy_plan_mix_overrides_total_ok()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  -- new is always assigned here: the trigger fires on insert and update only.
  -- A delete can only lower the total, so it needs no check -- and reading
  -- old on an insert is an error in plpgsql, not a null.
  v_company uuid := new.company_entity_id;
  v_total numeric;
begin
  -- The two-key form takes integers, which is what hashtext returns; the
  -- one-key form takes a bigint and casting into it would be a second way to
  -- spell the same lock.
  perform pg_advisory_xact_lock(
    hashtext('public.buy_plan_mix_overrides'),
    hashtext(v_company::text));
  select coalesce(sum(share_pct), 0) into v_total
    from public.buy_plan_mix_overrides
   where company_entity_id = v_company;
  if v_total > 100 then
    raise exception 'buy_plan_mix_overrides_total_exceeded: the shares set by hand add up to % percent for this workspace, and they cannot exceed 100 percent of projected sales', v_total
      using errcode = 'check_violation';
  end if;
  return null;
end
$$;

drop trigger if exists buy_plan_mix_overrides_total on public.buy_plan_mix_overrides;
create constraint trigger buy_plan_mix_overrides_total
  after insert or update on public.buy_plan_mix_overrides
  deferrable initially immediate
  for each row execute function public.buy_plan_mix_overrides_total_ok();

alter table public.buy_plan_mix_overrides enable row level security;

drop policy if exists buy_plan_mix_overrides_select on public.buy_plan_mix_overrides;
create policy buy_plan_mix_overrides_select on public.buy_plan_mix_overrides
  for select to authenticated
  using (company_entity_id = public.active_company_id());

drop policy if exists buy_plan_mix_overrides_write on public.buy_plan_mix_overrides;
create policy buy_plan_mix_overrides_write on public.buy_plan_mix_overrides
  for all to authenticated
  using (company_entity_id = public.active_company_id() and public.is_admin_user())
  with check (company_entity_id = public.active_company_id() and public.is_admin_user());

revoke all on public.buy_plan_mix_overrides from public, anon;
grant select, insert, update, delete on public.buy_plan_mix_overrides to authenticated;

comment on table public.buy_plan_mix_overrides is
  'A category share of projected sales set by a person, in percent, replacing the share derived from actual sales. buy_plan_v reports mix_source = override on those rows so the number is never mistaken for a measurement.';

-- ---------------------------------------------------------------------------
-- 3. The buy plan, one row per category.
-- ---------------------------------------------------------------------------
-- Reading order: settings -> the window -> the plan (projection, then frozen
-- forecast, then run rate) -> the position (stock, open POs, what is late)
-- -> lead time -> open to buy and the date it has to be ordered by.
-- Dropped first, not replaced in place: a LATER migration adds a column to
-- this view (20261210100000 adds on_hand_excluded), and `create or replace
-- view` refuses to hand back a view with fewer columns than the one standing.
-- Without the drop, re-running the whole chain over a database that already
-- has the later migration fails here with "cannot drop columns from view".
--
-- CASCADE because later migrations BUILD ON this view: 20261210170000's
-- buy_plan_titles_v reads the category plan from it, and buy_plan_sizes_v
-- reads that. Both are recreated by their own file, which the composed
-- rebuild runs after this one, in version order -- so a re-run drops them
-- here and puts them back there, inside the same transaction. Without
-- cascade the re-run stops at "cannot drop view buy_plan_v because other
-- objects depend on it".
drop view if exists public.buy_plan_v cascade;
create view public.buy_plan_v as
with co as (select public.active_company_id() as cid),
today as (select public.silo_business_today() as d),
cfg as (
  select coalesce(s.horizon_days, 90)::integer    as horizon_days,
         coalesce(s.mix_window_days, 90)::integer as mix_window_days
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
onhand as (
  select i.product_type,
         (count(*))::integer                                          as stock_rows,
         sum(coalesce(i.total_available_quantity, 0))::numeric        as on_hand,
         sum(coalesce(i.total_available_inventory_value, 0))::numeric as on_hand_retail
    from public.inventory_on_hand_current_v i, co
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
         coalesce(oh.on_hand, 0)        as on_hand,
         coalesce(oh.on_hand_retail, 0) as on_hand_retail,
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
  'The buy plan, one row per product category: what the workspace plans to sell over its window (Revenue Projections split by each category own share of actual sales, then the frozen per-category forecast, then that category run rate -- plan_source says which), what it already holds (on hand plus open POs; units past their ETA count as coverage and are reported separately so a buyer can chase them), the resulting open to buy, and the date an order has to be placed by at that category factory lead time. Measured on production 2026-12-10: the 46 categories with a frozen plan called for 300,171 units over the quarter against 664,489 on hand and on order.';

-- ---------------------------------------------------------------------------
-- 4. House-keeping.
-- ---------------------------------------------------------------------------
-- Both new tables carry company_entity_id, so the insert backstop applies.
select public.attach_stamp_company_entity_id_triggers();

-- Ask SILO's schema map must know about the new relations.
select public.refresh_chat_schema_catalog();
