-- Demand plan: the buy plan behind the Inventory Manager's Demand plan tab.
--
-- WHY THIS EXISTS. SILO has computed a reorder plan since 20261104193000
-- (reorder_plan_v) and NOTHING reads it -- no page, no report, no v3 tile. It
-- is in the Ask SILO catalog and nowhere else. Measured on production as
-- `authenticated` for the biggest tenant on 2026-12-09:
--
--     reorder_plan_v, whole view            389 ms
--     status = ORDER NOW                    953 titles
--     revenue those cover over 30 days      $1,918,346
--     the 112 titles worth >= $5,000 each   $1,080,675  (56% of the risk)
--     the 423 titles worth < $500 each         $36,264  (2% of the risk)
--
-- So a flat list of 953 rows is not a plan, and the work here is not more
-- modelling: it is ranking by money, naming the weak inputs, and refusing to
-- answer where the data cannot. Three faults in the flat list, all measured:
--
--   * 916 of the 953 suggestions rest on ONE company-wide lead time of 78 days
--     because reorder_plan_v goes straight from "this title's own POs" to the
--     company median. 13 factories have enough history for their own number.
--   * That 78 days is the PLANNED gap (expected_arrival_date - order_date). Of
--     the 41 POs with a real receipt, 37 ARRIVED LATE: median actual 92 days
--     against a planned 73.5. Planning on the plan buys about 19 days late.
--   * Nothing asks whether demand still exists when the units land, so on
--     9 December the flat list asks for 15,368 Halloween drawstring bags at a
--     78-day lead time, and a Christmas tee to land in late February. Both
--     sold ZERO units in that arrival window a year ago.
--
-- WHAT THIS ADDS, and what it deliberately does not touch. reorder_plan_v is
-- left exactly as it is: it answers Ask SILO questions today and changing it
-- would change those answers in the same breath as shipping a page. The new
-- demand_plan_v is the page's engine and may diverge from it on purpose.
--
-- HONEST BY CONSTRUCTION. Every suggestion carries where its lead time came
-- from (a title's own receipts, its factory, or the company) and whether that
-- came from real receipts or from planned dates. A title with less than a
-- year of selling history gets NO seasonal verdict -- 541 of the 953 are in
-- that position -- because a confident quantity there is a guess wearing a
-- number. The product-TYPE seasonal shape was measured as a fallback and
-- REJECTED: for one type the arrival window holds 8.7% of annual units
-- against 0.6% now, so the type contradicts the item it would speak for.
--
-- COST OF THE READ, measured while designing this: the four bounded sales
-- windows this view needs total 246 ms. The same figures from one 760-day
-- scan were 4,432 ms. The windows stay bounded for that reason -- do not
-- widen them into a single range.
--
-- Generic by construction: no company, entity_key or id appears anywhere here.

-- ---------------------------------------------------------------------------
-- 1. The numbers a workspace may set for itself.
-- ---------------------------------------------------------------------------
-- A row per company, created only when somebody changes something. Every
-- reader coalesces to these defaults, so a workspace with no row plans on the
-- same numbers reorder_plan_v has always used (90/30/28) and nothing has to
-- backfill.
create table if not exists public.demand_plan_settings (
  company_entity_id uuid primary key,
  velocity_days     integer not null default 90  check (velocity_days between 14 and 365),
  review_days       integer not null default 30  check (review_days between 0 and 180),
  safety_days       integer not null default 28  check (safety_days between 0 and 180),
  risk_threshold    numeric not null default 500 check (risk_threshold >= 0),
  seasonal_window_days integer not null default 30 check (seasonal_window_days between 7 and 90),
  updated_at        timestamptz not null default now(),
  updated_by        uuid
);

alter table public.demand_plan_settings enable row level security;

do $$
begin
  if not exists (select 1 from pg_policy p
                  where p.polrelid = 'public.demand_plan_settings'::regclass
                    and p.polname = 'demand_plan_settings_select_company') then
    create policy demand_plan_settings_select_company on public.demand_plan_settings
      for select to authenticated
      using (company_entity_id = (select public.active_company_id()));
  end if;
  if not exists (select 1 from pg_policy p
                  where p.polrelid = 'public.demand_plan_settings'::regclass
                    and p.polname = 'demand_plan_settings_write_admin') then
    create policy demand_plan_settings_write_admin on public.demand_plan_settings
      for all to authenticated
      using (company_entity_id = (select public.active_company_id())
             and public.is_admin_user())
      with check (company_entity_id = (select public.active_company_id())
                  and public.is_admin_user());
  end if;
end $$;

revoke all on public.demand_plan_settings from public, anon;
grant select, insert, update, delete on public.demand_plan_settings to authenticated;

comment on table public.demand_plan_settings is
  'Per-company planning numbers for the Demand plan tab: the sales window velocity is measured over, the review cycle and safety days that go into the reorder point, the money threshold below which a title is not a decision, and how wide the seasonal arrival window is. A company with no row plans on the defaults (90/30/28/500/30), which are the numbers reorder_plan_v has always used.';

-- ---------------------------------------------------------------------------
-- 2. Titles a person has taken out of the buy plan.
-- ---------------------------------------------------------------------------
-- product_type_profile.is_forecastable already excludes whole TYPES by hand
-- (231 titles on the biggest tenant). This is the same decision one title at a
-- time, which is what the page's "Don't buy" action writes.
create table if not exists public.demand_plan_exclusions (
  id                uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null,
  product_title     text not null,
  reason            text,
  excluded_by       uuid,
  created_at        timestamptz not null default now(),
  constraint demand_plan_exclusions_title_uq unique (company_entity_id, product_title)
);

alter table public.demand_plan_exclusions enable row level security;

do $$
begin
  if not exists (select 1 from pg_policy p
                  where p.polrelid = 'public.demand_plan_exclusions'::regclass
                    and p.polname = 'demand_plan_exclusions_select_company') then
    create policy demand_plan_exclusions_select_company on public.demand_plan_exclusions
      for select to authenticated
      using (company_entity_id = (select public.active_company_id()));
  end if;
  if not exists (select 1 from pg_policy p
                  where p.polrelid = 'public.demand_plan_exclusions'::regclass
                    and p.polname = 'demand_plan_exclusions_write_admin') then
    create policy demand_plan_exclusions_write_admin on public.demand_plan_exclusions
      for all to authenticated
      using (company_entity_id = (select public.active_company_id())
             and public.is_admin_user())
      with check (company_entity_id = (select public.active_company_id())
                  and public.is_admin_user());
  end if;
end $$;

revoke all on public.demand_plan_exclusions from public, anon;
grant select, insert, update, delete on public.demand_plan_exclusions to authenticated;

comment on table public.demand_plan_exclusions is
  'One product title a person has taken out of the buy plan, with their reason. The type-wide equivalent is product_type_profile.is_forecastable = false.';

-- ---------------------------------------------------------------------------
-- 3. Lead time, with its source named.
-- ---------------------------------------------------------------------------
-- Rows for every level the plan can fall back through, so the Settings tab can
-- show what each factory's number rests on and the plan can say which one it
-- used. A RECEIVED observation is a real shipment receipt against the PO; a
-- PLANNED one is the PO's own expected arrival date, which the measurement
-- above shows runs about 19 days optimistic.
create or replace view public.demand_lead_time_v as
with co as (select public.active_company_id() as cid),
po as (
  select h.id                as po_header_id,
         h.factory_id,
         h.order_date,
         h.expected_arrival_date,
         (select min(s.received_date)
            from public.incoming_shipments s
           where s.po_header_id = h.id
             and s.received_date is not null) as received_date
    from public.po_headers h, co
   where h.company_entity_id = co.cid
     and h.order_date is not null
     and coalesce(h.status, '') not in ('Cancelled', 'Draft')
),
obs as (
  select po_header_id,
         factory_id,
         case when received_date is not null
                   and (received_date - order_date) between 7 and 400
              then (received_date - order_date) end as received_days,
         case when expected_arrival_date is not null
                   and (expected_arrival_date - order_date) between 7 and 365
              then (expected_arrival_date - order_date) end as planned_days
    from po
),
titles as (
  select distinct l.title_snapshot as product_title, o.po_header_id, o.factory_id,
         o.received_days, o.planned_days
    from obs o
    join public.po_lines l on l.po_header_id = o.po_header_id
   where l.title_snapshot is not null
)
select 'title'::text as scope,
       t.product_title as scope_key,
       null::uuid as factory_id,
       (count(*) filter (where t.received_days is not null))::integer as received_pos,
       (count(*) filter (where t.planned_days is not null))::integer as planned_pos,
       round(percentile_cont(0.5) within group (order by t.received_days))::integer as received_median_days,
       round(percentile_cont(0.5) within group (order by t.planned_days))::integer as planned_median_days
  from titles t
 group by t.product_title
union all
select 'factory',
       coalesce(f.factory_name, 'Unnamed factory'),
       o.factory_id,
       (count(*) filter (where o.received_days is not null))::integer,
       (count(*) filter (where o.planned_days is not null))::integer,
       round(percentile_cont(0.5) within group (order by o.received_days))::integer,
       round(percentile_cont(0.5) within group (order by o.planned_days))::integer
  from obs o
  left join public.factories f on f.id = o.factory_id
 where o.factory_id is not null
 group by o.factory_id, f.factory_name
union all
select 'company',
       'company',
       null::uuid,
       (count(*) filter (where o.received_days is not null))::integer,
       (count(*) filter (where o.planned_days is not null))::integer,
       round(percentile_cont(0.5) within group (order by o.received_days))::integer,
       round(percentile_cont(0.5) within group (order by o.planned_days))::integer
  from obs o;

alter view public.demand_lead_time_v set (security_invoker = true);
revoke all on public.demand_lead_time_v from public, anon;
grant select on public.demand_lead_time_v to authenticated;

comment on view public.demand_lead_time_v is
  'Lead time in days at three levels -- one title, one factory, the whole company -- each split into what real shipment receipts say (received_median_days) and what the POs planned (planned_median_days), with the number of observations behind each. Measured on the biggest tenant 2026-12-09: 41 received POs, median actual 92 days against a planned 73.5, and 37 of the 41 arrived late.';

-- ---------------------------------------------------------------------------
-- 4. The buy plan, one row per product title.
-- ---------------------------------------------------------------------------
-- Reading order: settings -> stock -> demand in four BOUNDED windows -> open
-- POs -> lead time with its source -> the arithmetic -> the verdict. The four
-- windows are the whole reason this is 246 ms instead of 4.4 s; each is an
-- index range on (company_entity_id, day_date).
create or replace view public.demand_plan_v as
with co as (select public.active_company_id() as cid),
cfg as (
  select coalesce(s.velocity_days, 90)::numeric        as velocity_days,
         coalesce(s.review_days, 30)::numeric          as review_days,
         coalesce(s.safety_days, 28)::numeric          as safety_days,
         coalesce(s.risk_threshold, 500)::numeric      as risk_threshold,
         coalesce(s.seasonal_window_days, 30)::integer as seasonal_window_days
    from co
    left join public.demand_plan_settings s on s.company_entity_id = co.cid
),
today as (select public.silo_business_today() as d),
lead_co as (
  select max(coalesce(l.received_median_days, l.planned_median_days)) as days,
         max(case when l.received_pos >= 3 and l.received_median_days is not null
                  then 'received' else 'planned' end) as basis
    from public.demand_lead_time_v l
   where l.scope = 'company'
),
onhand as (
  select i.product_title,
         min(i.product_type) as product_type,
         sum(coalesce(i.total_available_quantity, 0))::numeric as on_hand,
         sum(coalesce(i.total_available_inventory_value, 0))::numeric as on_hand_retail
    from public.inventory_on_hand_current_v i, co
   where i.product_title is not null
     and i.company_entity_id = co.cid
   group by i.product_title
),
recent as (
  select s.product_title,
         min(s.product_type) as product_type,
         sum(s.units_sold)::numeric as units_window,
         sum(s.net_sales)::numeric  as net_window,
         (count(distinct s.day_date))::integer as days_with_sales,
         max(s.day_date) as last_sold_date
    from public.sales_by_product_title_daily_v s, cfg, today t, co
   where s.company_entity_id = co.cid
     and s.day_date >= t.d - cfg.velocity_days::integer
     and s.day_date <  t.d
   group by s.product_title
),
-- Was this title selling at all a year ago? Bounded on purpose: it separates
-- "sold nothing in that window last year" (evidence) from "did not exist yet"
-- (no evidence), which is the difference between a verdict and silence.
a_year_ago as (
  select s.product_title, sum(s.units_sold)::numeric as units
    from public.sales_by_product_title_daily_v s, today t, co
   where s.company_entity_id = co.cid
     and s.day_date between t.d - 395 and t.d - 350
   group by s.product_title
),
onorder as (
  select l.title_snapshot as product_title,
         sum(coalesce(l.qty, 0))::numeric as on_order,
         min(h.expected_arrival_date) filter (where h.expected_arrival_date >= (select d from today)) as next_arrival,
         sum(coalesce(l.qty, 0)) filter (where h.expected_arrival_date is not null
                                           and h.expected_arrival_date < (select d from today))::numeric as on_order_past_due
    from public.po_lines l
    join public.po_headers h on h.id = l.po_header_id, co
   where h.company_entity_id = co.cid
     and l.title_snapshot is not null
     and coalesce(h.status, '') not in ('Draft', 'Cancelled', 'Closed', 'Received')
   group by l.title_snapshot
),
last_factory as (
  select distinct on (l.title_snapshot)
         l.title_snapshot as product_title,
         h.factory_id,
         f.factory_name
    from public.po_lines l
    join public.po_headers h on h.id = l.po_header_id
    left join public.factories f on f.id = h.factory_id, co
   where h.company_entity_id = co.cid
     and l.title_snapshot is not null
     and h.order_date is not null
   order by l.title_snapshot, h.order_date desc
),
lead_title as (
  select l.scope_key as product_title, l.received_pos, l.planned_pos,
         l.received_median_days, l.planned_median_days
    from public.demand_lead_time_v l where l.scope = 'title'
),
lead_factory as (
  select l.factory_id, l.received_pos, l.planned_pos,
         l.received_median_days, l.planned_median_days
    from public.demand_lead_time_v l where l.scope = 'factory'
),
not_planned as (
  select p.product_type, p.classification_note
    from public.product_type_profile p, co
   where p.company_entity_id = co.cid
     and p.is_forecastable is false
),
universe as (
  select product_title from onhand
  union select product_title from recent
  union select product_title from onorder
),
-- The lead time falls through six steps, best evidence first, and the step it
-- stopped at is reported rather than hidden. It is resolved HERE, before the
-- seasonal windows, because each title's own lead decides which window its
-- units would land in -- one company-wide window judged a 30-day title on a
-- 90-day arrival and could call it out of season on evidence from the wrong
-- two months.
title_lead as (
  select u.product_title,
         lf.factory_id,
         lf.factory_name,
         lt.received_pos as title_received_pos,
         lt.planned_pos as title_planned_pos,
         lfac.received_pos as factory_received_pos,
         lfac.planned_pos as factory_planned_pos,
         case
           when lt.received_pos >= 2   then lt.received_median_days
           when lfac.received_pos >= 2 then lfac.received_median_days
           when lt.planned_pos >= 2    then lt.planned_median_days
           when lfac.planned_pos >= 2  then lfac.planned_median_days
           else (select days from lead_co)
         end as lead_days,
         case
           when lt.received_pos >= 2   then 'this title''s own receipts'
           when lfac.received_pos >= 2 then 'this factory''s receipts'
           when lt.planned_pos >= 2    then 'this title''s planned dates'
           when lfac.planned_pos >= 2  then 'this factory''s planned dates'
           else 'company median'
         end as lead_source,
         case
           when lt.received_pos >= 2 or lfac.received_pos >= 2 then 'received'
           when lt.planned_pos >= 2 or lfac.planned_pos >= 2   then 'planned'
           else (select basis from lead_co)
         end as lead_basis
    from universe u
    left join last_factory lf on lf.product_title = u.product_title
    left join lead_title lt   on lt.product_title = u.product_title
    left join lead_factory lfac on lfac.factory_id = lf.factory_id
),
-- Leads are rounded into 7-day buckets so the windows below stay a handful of
-- bounded index ranges rather than one range per title. The rounding moves a
-- window by at most 3 days inside a window that is 30 days wide by default,
-- and the bucket's own dates are what the view reports as the window it read.
bucketed as (
  select tl.*, (round(tl.lead_days / 7.0) * 7)::integer as lead_bucket
    from title_lead tl
),
buckets as materialized (
  select distinct lead_bucket from bucketed where lead_bucket is not null
),
-- ONE index range per window, not one per bucket. Measured on production
-- (2026-12-10): nine buckets read as nine 61-day ranges cost 1.5s warm and
-- 6.2s cold for the last-year window alone; read as a single span of the
-- days any bucket can reach, and joined to the buckets in memory, the same
-- answer is ~0.6s. The span is bounded by the buckets themselves, so it is
-- still an index range and never a scan of the history.
span as (
  select (select min(lead_bucket) from buckets) as lo,
         (select max(lead_bucket) from buckets) as hi
),
ly_days as materialized (
  select s.product_title, s.day_date, s.units_sold
    from public.sales_by_product_title_daily_v s, span, cfg, today t
   where s.company_entity_id = (select cid from co)
     and s.day_date between (t.d + span.lo - 365 - cfg.seasonal_window_days)
                        and (t.d + span.hi - 365 + cfg.seasonal_window_days)
),
two_year_days as materialized (
  select s.product_title, s.day_date, s.units_sold
    from public.sales_by_product_title_daily_v s, span, cfg, today t
   where s.company_entity_id = (select cid from co)
     and s.day_date between (t.d + span.lo - 730 - cfg.seasonal_window_days)
                        and (t.d + span.hi - 730 + cfg.seasonal_window_days)
),
window_ly as (
  select b.lead_bucket, d.product_title, sum(d.units_sold)::numeric as units
    from buckets b
    join ly_days d
      on d.day_date between ((select d from today) + b.lead_bucket - 365 - (select seasonal_window_days from cfg))
                        and ((select d from today) + b.lead_bucket - 365 + (select seasonal_window_days from cfg))
   group by b.lead_bucket, d.product_title
),
window_2y as (
  select b.lead_bucket, d.product_title, sum(d.units_sold)::numeric as units
    from buckets b
    join two_year_days d
      on d.day_date between ((select d from today) + b.lead_bucket - 730 - (select seasonal_window_days from cfg))
                        and ((select d from today) + b.lead_bucket - 730 + (select seasonal_window_days from cfg))
   group by b.lead_bucket, d.product_title
),
base as (
  select u.product_title,
         coalesce(oh.product_type, r.product_type) as product_type,
         oh.on_hand,
         coalesce(oh.on_hand_retail, 0) as on_hand_retail,
         (oh.product_title is not null) as has_inventory_row,
         r.units_window,
         r.net_window,
         r.days_with_sales,
         r.last_sold_date,
         coalesce(oo.on_order, 0) as on_order,
         oo.next_arrival,
         nullif(coalesce(oo.on_order_past_due, 0), 0) as on_order_past_due,
         bk.factory_id,
         bk.factory_name,
         bk.lead_days,
         bk.lead_source,
         bk.lead_basis,
         bk.lead_bucket,
         bk.title_received_pos,
         bk.title_planned_pos,
         bk.factory_received_pos,
         bk.factory_planned_pos,
         wl.units as window_units_last_year,
         w2.units as window_units_two_years,
         ya.units as units_a_year_ago,
         ex.reason as excluded_reason,
         (ex.product_title is not null) as excluded
    from universe u
    left join onhand oh      on oh.product_title = u.product_title
    left join recent r       on r.product_title = u.product_title
    left join onorder oo     on oo.product_title = u.product_title
    left join bucketed bk    on bk.product_title = u.product_title
    left join window_ly wl   on wl.product_title = u.product_title
                            and wl.lead_bucket = bk.lead_bucket
    left join window_2y w2   on w2.product_title = u.product_title
                            and w2.lead_bucket = bk.lead_bucket
    left join a_year_ago ya  on ya.product_title = u.product_title
    left join public.demand_plan_exclusions ex
           on ex.product_title = u.product_title
          and ex.company_entity_id = (select cid from co)
),
calc as (
  select l.*,
         c.velocity_days, c.review_days, c.safety_days, c.risk_threshold,
         c.seasonal_window_days,
         t.d as as_of,
         -- When this title's units would land, from ITS OWN lead time.
         (t.d + l.lead_days::integer) as arrival_date,
         -- And the window actually read a year ago, which is its bucket's.
         (t.d + l.lead_bucket) as window_center,
         case when l.units_window > 0 then l.units_window / c.velocity_days end as daily_velocity,
         case when coalesce(l.units_window, 0) > 0 then l.net_window / l.units_window end as price_per_unit
    from base l, cfg c, today t
),
planned as (
  select c.*,
         case when c.daily_velocity > 0 and c.on_hand is not null
              then c.on_hand / c.daily_velocity end as days_of_cover,
         case when c.daily_velocity > 0 and c.lead_days is not null
              then c.daily_velocity * (c.lead_days::numeric + c.review_days + c.safety_days) end as reorder_point,
         case when c.daily_velocity > 0 and c.price_per_unit is not null
              then c.daily_velocity * 30 * c.price_per_unit end as risk_30d,
         -- A year of evidence means the title was selling a year ago. Without
         -- that, the arrival window says nothing and the plan says so.
         (coalesce(c.units_a_year_ago, 0) > 0
          or coalesce(c.window_units_last_year, 0) > 0
          or coalesce(c.window_units_two_years, 0) > 0) as has_year_of_history
    from calc c
),
-- The seasonal verdict is decided ONCE here, because the status and the
-- quantity have to agree: a title the plan says not to order must not also
-- carry a number to order.
seasonal as (
  select p.*,
         p.has_year_of_history
         and coalesce(p.window_units_last_year, 0) = 0
         and coalesce(p.window_units_two_years, 0) = 0 as out_of_season
    from planned p
)
select
  (select cid from co) as company_entity_id,
  p.as_of,
  p.arrival_date,
  p.product_title,
  p.product_type,
  p.factory_id,
  p.factory_name,
  p.on_hand,
  p.has_inventory_row,
  round(p.on_hand_retail) as on_hand_retail,
  p.on_order,
  p.next_arrival,
  p.on_order_past_due,
  p.units_window,
  p.days_with_sales,
  p.last_sold_date,
  round(p.daily_velocity, 2) as daily_velocity,
  round(p.daily_velocity * 7, 1) as weekly_velocity,
  round(p.price_per_unit, 2) as price_per_unit,
  round(p.risk_30d) as risk_30d,
  p.lead_days,
  p.lead_source,
  p.lead_basis,
  round(p.days_of_cover) as days_of_cover,
  round(p.reorder_point) as reorder_point,
  case
    when p.excluded or np.product_type is not null then null::numeric
    when p.reorder_point is null then null::numeric
    -- A title whose units would land after its season gets NO quantity. The
    -- flat arithmetic still has one, and it is reported separately, because
    -- "15,368 units the flat maths would have asked for" is the point of the
    -- refusal -- but nothing ordering by suggested_order_qty can pick it up.
    when p.out_of_season then null::numeric
    else greatest(0, round(p.reorder_point - coalesce(p.on_hand, 0) - p.on_order))
  end as suggested_order_qty,
  case
    when p.reorder_point is null then null::numeric
    else greatest(0, round(p.reorder_point - coalesce(p.on_hand, 0) - p.on_order))
  end as would_have_ordered_qty,
  case
    when p.days_of_cover is null or p.lead_days is null then null::date
    else p.as_of + (greatest(0, floor(p.days_of_cover - p.lead_days::numeric - p.safety_days)))::integer
  end as order_by_date,
  p.has_year_of_history,
  p.window_units_last_year,
  p.window_units_two_years,
  -- The window actually read: the same weeks a YEAR AGO that this title's
  -- units would land in, which is the evidence behind an out_of_season
  -- verdict and is reported as the dates it covers.
  (p.window_center - 365 - p.seasonal_window_days) as window_start,
  (p.window_center - 365 + p.seasonal_window_days) as window_end,
  p.excluded,
  p.excluded_reason,
  np.classification_note as not_planned_because,
  case
    when p.excluded then 'excluded'
    when np.product_type is not null then 'type_excluded'
    when p.daily_velocity is null then 'no_demand'
    when p.lead_days is null then 'no_lead_time'
    when p.out_of_season then 'out_of_season'
    when p.on_order > 0
         and p.next_arrival is not null
         and p.days_of_cover is not null
         and p.next_arrival > p.as_of + (p.days_of_cover)::integer then 'at_risk'
    when (coalesce(p.on_hand, 0) + p.on_order) <= p.reorder_point then 'order_now'
    when (p.as_of + (greatest(0, floor(p.days_of_cover - p.lead_days::numeric - p.safety_days)))::integer)
         <= p.as_of + 30 then 'order_soon'
    else 'ok'
  end as status,
  case
    when p.title_received_pos >= 2 or p.factory_received_pos >= 2 then 'measured'
    when not p.has_year_of_history then 'first year, no window history'
    else 'planned dates only'
  end as confidence,
  (coalesce(p.risk_30d, 0) >= p.risk_threshold) as above_threshold,
  p.velocity_days,
  p.review_days,
  p.safety_days,
  p.risk_threshold,
  p.seasonal_window_days
from seasonal p
left join not_planned np on np.product_type = p.product_type;

alter view public.demand_plan_v set (security_invoker = true);
revoke all on public.demand_plan_v from public, anon;
grant select on public.demand_plan_v to authenticated;

comment on view public.demand_plan_v is
  'The buy plan, one row per product title, for the Inventory Manager''s Demand plan tab. Ranked by risk_30d (daily velocity x 30 x the price actually realised over the velocity window, so discounts are in it). status is one of order_now / at_risk (it runs dry before its own PO lands) / order_soon / out_of_season / no_demand / no_lead_time / excluded / type_excluded / ok. lead_source and lead_basis say where the lead time came from and whether real receipts or planned dates are behind it. A title with no selling history from a year ago gets confidence "first year, no window history" and NEVER an out_of_season verdict. reorder_plan_v is the older, unranked version of the same idea and is left alone because Ask SILO answers from it.';

-- ---------------------------------------------------------------------------
-- 5. The same plan one level down, per variant SKU.
-- ---------------------------------------------------------------------------
-- The decision is made on the title, because that is how a PO is placed and
-- how lead time is measured, and the quantity is split across SKUs by their
-- share of demand in the same window.
--
-- GROUPED BY SKU, NEVER BY VARIANT TITLE. Measured on production: one SKU
-- appears under several variant titles across stores -- YS-...-Youth is both
-- "YS" and "Youth Small" over 20 locations -- so grouping by the name splits
-- each size in two and half of it reads as covered.
create or replace view public.demand_plan_variants_v as
with co as (select public.active_company_id() as cid),
cfg as (
  select coalesce(s.velocity_days, 90)::numeric as velocity_days
    from co left join public.demand_plan_settings s on s.company_entity_id = co.cid
),
-- The size mix is read over the SAME window the title plan uses. The
-- workboard keeps 7 / 30 / 90 / 120 / 365-day columns, so velocity_days picks
-- the nearest of them: a workspace that sets 14 days to catch a mix that just
-- moved would otherwise split its quantity by last quarter's mix.
window_pick as (
  select case
           when velocity_days < 19  then 7
           when velocity_days < 60  then 30
           when velocity_days < 105 then 90
           when velocity_days < 243 then 120
           else 365
         end as days
    from cfg
),
stock as (
  select w.product_title,
         w.variant_sku,
         min(w.variant_title) as variant_title,
         sum(coalesce(w.total_available_quantity, 0))::numeric as on_hand,
         sum(case (select days from window_pick)
               when 7   then coalesce(w.qty_7d, 0)
               when 30  then coalesce(w.sold_30, 0)
               when 90  then coalesce(w.qty_90d, 0)
               when 120 then coalesce(w.qty_120d, 0)
               else          coalesce(w.qty_365d, 0)
             end)::numeric as units_window,
         sum(case (select days from window_pick)
               when 7   then coalesce(w.avg_day_7, 0)
               when 30  then coalesce(w.avg_day_30, 0)
               when 90  then coalesce(w.avg_day_90, 0)
               when 120 then coalesce(w.avg_day_120, 0)
               else          coalesce(w.avg_day_365, 0)
             end)::numeric as daily_velocity,
         bool_or(w.velocity_matched) as velocity_matched,
         max(w.last_sold_date) as last_sold_date,
         (count(distinct w.location_tag))::integer as locations
    from public.inventory_workboard_v w, co
   where w.company_entity_id = co.cid
     and w.variant_sku is not null
     and w.product_title is not null
   group by w.product_title, w.variant_sku
),
onorder as (
  select l.title_snapshot as product_title,
         l.sku_snapshot as variant_sku,
         sum(coalesce(l.qty, 0))::numeric as on_order
    from public.po_lines l
    join public.po_headers h on h.id = l.po_header_id, co
   where h.company_entity_id = co.cid
     and l.sku_snapshot is not null
     and coalesce(h.status, '') not in ('Draft', 'Cancelled', 'Closed', 'Received')
   group by l.title_snapshot, l.sku_snapshot
),
joined as (
  select coalesce(s.product_title, o.product_title) as product_title,
         coalesce(s.variant_sku, o.variant_sku) as variant_sku,
         s.variant_title,
         coalesce(s.on_hand, 0) as on_hand,
         coalesce(s.units_window, 0) as units_window,
         s.daily_velocity,
         s.velocity_matched,
         s.last_sold_date,
         coalesce(s.locations, 0) as locations,
         coalesce(o.on_order, 0) as on_order
    from stock s
    full join onorder o
      on o.product_title = s.product_title and o.variant_sku = s.variant_sku
)
select
  (select cid from co) as company_entity_id,
  j.product_title,
  j.variant_sku,
  j.variant_title,
  j.locations,
  j.on_hand,
  j.on_order,
  j.units_window,
  (select days from window_pick) as window_days,
  round(j.daily_velocity, 2) as daily_velocity,
  j.velocity_matched,
  j.last_sold_date,
  case when sum(j.units_window) over (partition by j.product_title) > 0
       then round(100 * j.units_window / sum(j.units_window) over (partition by j.product_title), 1)
  end as demand_share_pct,
  case when j.daily_velocity > 0 then round(j.on_hand / j.daily_velocity) end as days_of_cover,
  case when sum(j.units_window) over (partition by j.product_title) > 0
       then round(p.suggested_order_qty * j.units_window / sum(j.units_window) over (partition by j.product_title))
  end as suggested_order_qty
from joined j
left join public.demand_plan_v p on p.product_title = j.product_title;

alter view public.demand_plan_variants_v set (security_invoker = true);
revoke all on public.demand_plan_variants_v from public, anon;
grant select on public.demand_plan_variants_v to authenticated;

comment on view public.demand_plan_variants_v is
  'The demand plan one level down: a row per (product title, variant SKU) with its own stock, demand share of the title over the velocity window, cover, units on order and its slice of the title''s suggested quantity. Grouped by SKU, never by variant title, because one SKU carries several variant names across stores.';

-- ---------------------------------------------------------------------------
-- 6. Company stamping for the two new tables.
-- ---------------------------------------------------------------------------
select public.attach_stamp_company_entity_id_triggers();
