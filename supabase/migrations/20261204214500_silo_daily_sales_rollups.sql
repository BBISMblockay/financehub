-- Long date ranges on the SILO reports: stop re-adding a million rows per load.
--
-- Blake 2026-12-04: "some of our /v3/dashboards.html?tab=silo seem to be timing
-- out or not making it to the dashboard and receiving errors", "mainly large
-- date ranges". Measured on production the same morning, as `authenticated`
-- with his own JWT, through chat_run_readonly_query -- which is how the page
-- runs them -- over 2024-12-05 .. 2026-12-03:
--
--     Daily Sales                     47,167 ms
--     Attribution vs Sales (q1)       15,213 ms   (q2 7,994 ms)
--     Top Products                    14,908 ms
--     Marketing Efficiency            10,657 ms
--     Sales vs Last Year              cancelled (> 9,500 ms)
--     Sales by Channel                cancelled (> 9,500 ms)
--     Sales by Location                5,460 ms
--
-- `authenticated` has an 8s statement_timeout, so anything above that is not
-- slow, it is a hard failure: the report draws an error instead of a number.
-- Sales vs Last Year fails WITHOUT a long range picked, because its window is
-- derived (last year's start .. as_of) and is ~23 months by construction.
--
-- THE SHARED COST, measured: two reads, both proportional to row count rather
-- than to days.
--
--   * `sales_by_day_verification_v` summed by day over 2 years is an index-only
--     scan of 898,445 rows -- 5,159 ms warm, 11,204 ms cold. sales_by_day is
--     one row per SKU per location per day: 1,453,359 rows.
--   * orders per day from `shopify_orders_v` over the same window reads 653,482
--     of the company's 819k order rows (162,033 buffers, 1.3 GB) in 15,285 ms.
--     The planner picks (company_entity_id, source_name) and filters by date,
--     and forcing the (company, processed_at) index is WORSE (24,415 ms,
--     393,591 heap fetches) because only 15,566 of 51,754 pages are all-visible
--     -- the sync upserts constantly, so the visibility map always lags.
--
-- No index fixes that: the work itself has to shrink. The cardinality collapse
-- is the whole argument.
--
--     sales_by_day                                    1,453,359
--     distinct (company, location, day)                  17,027      85x
--
--     shopify_orders                                  1,024,627
--     distinct (company, shop, channel, day, state)      19,854      52x
--
-- So this adds two rollups at exactly those grains, and the reports read them.
-- A 2-year window goes from ~900k rows to ~9k.
--
-- WHY THE ROLLUPS ARE EXACT. Every measure carried is a SUM or a COUNT, and
-- summing a partition of a set then summing the partials is the same number.
-- Nothing is averaged and no distinct counts are carried, because those do NOT
-- survive pre-aggregation (AOV is therefore still divided at read time, from
-- the two sums). The dedup `sales_by_day_verification_v` performs -- drop a
-- `better_reports` row where a `shopify_api` row exists for the same company,
-- location and day -- is resolved at exactly this grain, so applying it before
-- the sum gives the same rows the view would have returned. The migration
-- proves both rollups against their base tables below rather than asserting it.
--
-- WHY TABLES AND NOT MATERIALIZED VIEWS. Three reasons, all of them practical:
-- a plain `refresh materialized view` holds an AccessExclusiveLock for the
-- whole rebuild (9.6s and 30.4s measured here), which would stall every reader
-- mid-sync; `refresh ... concurrently` cannot appear in a migration at all,
-- because auto-apply-migrations.yml refuses the word (it cannot run inside the
-- applier's transaction); and a real table carries RLS, so the tenant boundary
-- is the same `company_entity_id = active_company_id()` policy as everywhere
-- else instead of a thirteenth `security_invoker = false` wrapper. delete +
-- insert inside one transaction blocks no reader: MVCC shows them the previous
-- contents until it commits.
--
-- FRESHNESS. The rollups are rebuilt during every Shopify sales sync, each
-- chained inside the refresh of the thing it is derived from -- the same reason
-- inventory_workboard_mv chains inside its sources' refreshes rather than at a
-- call site. The sales and orders rollups read the base tables, so they chain
-- inside refresh_wow_sales_daily_mv(); the product copy reads a matview the
-- sync refreshes LATER in the run, so it chains inside
-- refresh_sales_by_product_title_mv() instead. Chaining it to the first would
-- copy the previous sync's matview and leave Top Products a sync behind. Between syncs a
-- new day would otherwise read as having no sales at all, so the two reader
-- views UNION the rolled-up days with a LIVE aggregate of any day AFTER the
-- last rolled-up one, straight from the base tables. That tail is one or two
-- days, which both base tables answer in milliseconds, and it is strictly
-- newer than the rollup, so nothing is counted twice.
--
-- Generic by construction: no company, entity_key or id appears anywhere here,
-- and every day boundary comes from the company's own timezone through
-- silo_company_timezone(), called once per company rather than once per row
-- (per-row it was the single biggest cost in the build -- 1M security-definer
-- calls).

-- ---------------------------------------------------------------------------
-- 1. Sales by company, location and day.
-- ---------------------------------------------------------------------------
create table if not exists public.silo_sales_day (
  company_entity_id   uuid not null,
  location_tag        text,
  day_date            date not null,
  total_gross_sales   numeric,
  total_discounts     numeric,
  total_refunds       numeric,
  total_net_sales     numeric,
  total_sales         numeric,
  taxes               numeric,
  shipping            numeric,
  total_quantity_sold bigint,
  total_orders        bigint,
  sku_rows            bigint not null,
  refreshed_at        timestamptz not null default now()
);

-- NULLS NOT DISTINCT: location_tag is nullable on the base table (no NULL rows
-- today, 2026-12-04, but the column allows them) and a plain unique index would
-- treat every null-location day as distinct from itself, which would let the
-- same day land twice. Keeping nulls as nulls matters because coalescing to ''
-- here would invent a location that does not exist.
create unique index if not exists silo_sales_day_key
  on public.silo_sales_day (company_entity_id, day_date, location_tag)
  nulls not distinct;

alter table public.silo_sales_day enable row level security;

do $$
begin
  if not exists (select 1 from pg_policy p
                  where p.polrelid = 'public.silo_sales_day'::regclass
                    and p.polname = 'silo_sales_day_select_company') then
    create policy silo_sales_day_select_company on public.silo_sales_day
      for select to authenticated
      using (company_entity_id = (select public.active_company_id()));
  end if;
end $$;

-- No write policy at all, the same stance as silo_report_tieouts and the
-- system reports: the only writer is refresh_silo_daily_rollups(), which is
-- definer-owned and called by the sync. A browser that could write here could
-- publish any number it liked under a verified report's name.
-- authenticated is revoked and then granted SELECT only. Supabase's default
-- privileges grant every new public table to authenticated, so without the
-- revoke the role holds INSERT on it -- refused by RLS today (there is no
-- write policy) and one forgotten policy away from not being.
revoke all on public.silo_sales_day from public, anon, authenticated;
grant select on public.silo_sales_day to authenticated;

comment on table public.silo_sales_day is
  'Sales rolled up to (company, location, day) from sales_by_day WITH sales_by_day_verification_v''s better_reports/shopify_api dedup applied -- 17k rows against 1.45M. Exists because a 2-year window over the base table takes 5-11s against the 8s authenticated statement_timeout. Every measure is a SUM so re-summing partials is exact; AOV and other ratios must still be divided at read time. Rebuilt by refresh_silo_daily_rollups(), chained inside refresh_wow_sales_daily_mv() at the end of every Shopify sales sync. Read silo_sales_day_v, not this table, unless you deliberately want the rolled-up days without the live tail.';

-- ---------------------------------------------------------------------------
-- 2. Orders by company, store, channel, day and cancelled state.
-- ---------------------------------------------------------------------------
-- `is_cancelled` is part of the KEY rather than a filtered measure so that a
-- reader can ask for either population without the rollup having to guess
-- which one matters. Every report that exists today excludes cancelled orders.
create table if not exists public.silo_orders_day (
  company_entity_id uuid not null,
  shop_domain       text,
  source_name       text,
  day_date          date not null,
  is_cancelled      boolean not null,
  orders            bigint not null,
  units             bigint,
  subtotal_price    numeric,
  total_discounts   numeric,
  total_tax         numeric,
  total_shipping    numeric,
  total_price       numeric,
  refreshed_at      timestamptz not null default now()
);

create unique index if not exists silo_orders_day_key
  on public.silo_orders_day (company_entity_id, day_date, shop_domain, source_name, is_cancelled)
  nulls not distinct;

alter table public.silo_orders_day enable row level security;

do $$
begin
  if not exists (select 1 from pg_policy p
                  where p.polrelid = 'public.silo_orders_day'::regclass
                    and p.polname = 'silo_orders_day_select_company') then
    create policy silo_orders_day_select_company on public.silo_orders_day
      for select to authenticated
      using (company_entity_id = (select public.active_company_id()));
  end if;
end $$;

-- authenticated is revoked and then granted SELECT only. Supabase's default
-- privileges grant every new public table to authenticated, so without the
-- revoke the role holds INSERT on it -- refused by RLS today (there is no
-- write policy) and one forgotten policy away from not being.
revoke all on public.silo_orders_day from public, anon, authenticated;
grant select on public.silo_orders_day to authenticated;

comment on table public.silo_orders_day is
  'Shopify orders counted to (company, store, raw source_name, day, cancelled) -- 20k rows against 1.02M. `units` is summed from shopify_order_lines through (company, shop_domain, order_id), the same key the Sales by Channel report used to join per order. The day is the company''s own calendar day via silo_company_timezone(). source_name is stored RAW and resolved to a display name at read time in silo_orders_day_v, so remapping a channel in Integrations takes effect immediately instead of at the next sync. Rebuilt by refresh_silo_daily_rollups().';

-- ---------------------------------------------------------------------------
-- 2b. Product titles by day: the same rows, narrow and in day order.
-- ---------------------------------------------------------------------------
-- Top Products measured 14,908 ms cold / 9,881 ms warm over two years, and it
-- already reads a rollup -- sales_by_product_title_daily_mv, 859,742 rows. The
-- cost is not the row count, it is HOW those rows are reached: the plan is an
-- index scan on (company_entity_id, day_date) over a 13-column matview whose
-- heap is in its build order, which is grouped by title. 519,932 rows cost
-- 511,605 buffer touches -- one random page per row, give or take.
--
-- So this is the same rows, projected to the seven columns the report reads and
-- INSERTED IN (company, day) ORDER, which is what makes the index scan read
-- pages in sequence instead of jumping. It is a copy and it is deliberately a
-- copy: the matview is shared by sales_by_product_title_daily_v,
-- product_type_forecastable_v and reorder_plan_v (the last exists only in the
-- database), so rebuilding IT in day order would mean dropping and recreating
-- those, which is a far bigger risk than 50 MB.
create table if not exists public.silo_product_day (
  company_entity_id uuid not null,
  day_date          date not null,
  location_tag      text,
  product_title     text,
  units_sold        bigint,
  orders            bigint,
  net_sales         numeric,
  refreshed_at      timestamptz not null default now()
);

create index if not exists silo_product_day_co_day_idx
  on public.silo_product_day (company_entity_id, day_date);

alter table public.silo_product_day enable row level security;

do $$
begin
  if not exists (select 1 from pg_policy p
                  where p.polrelid = 'public.silo_product_day'::regclass
                    and p.polname = 'silo_product_day_select_company') then
    create policy silo_product_day_select_company on public.silo_product_day
      for select to authenticated
      using (company_entity_id = (select public.active_company_id()));
  end if;
end $$;

revoke all on public.silo_product_day from public, anon, authenticated;
grant select on public.silo_product_day to authenticated;

comment on table public.silo_product_day is
  'sales_by_product_title_daily_mv, narrowed to the seven columns the product reports read and stored in (company, day) order. Not a further aggregation -- the grain is identical, so nothing re-sums and the two agree row for row. Exists because the wide matview costs ~511k random buffer touches for a two-year window. Rebuilt by refresh_silo_product_day(), chained inside refresh_sales_by_product_title_mv() -- the copy must be taken AFTER its source advances, which is later in the sync than the other two rollups. It is only as fresh as sales_by_product_title_daily_mv, which is itself refreshed by the Shopify sync -- so unlike silo_sales_day there is no live tail to add: its source has none either.';

create or replace view public.silo_product_day_v as
select company_entity_id, day_date, location_tag, product_title,
       units_sold, orders, net_sales
  from public.silo_product_day
 where company_entity_id = (select public.active_company_id());

comment on view public.silo_product_day_v is
  'Product-title sales by day for the active company. Same rows as sales_by_product_title_daily_v at the same grain, in day order; use this for a windowed read and the other where title_source, product_type or variant_skus are needed.';

grant select on public.silo_product_day_v to authenticated;

-- ---------------------------------------------------------------------------
-- 3. The reader views: rolled-up days, plus a live tail for anything newer.
-- ---------------------------------------------------------------------------
-- CORRECTED 2026-12-08 (20261208060000, which reads silo_orders_day_v): this
-- paragraph used to say "security_invoker stays at its default (true)". It is
-- not true -- PostgreSQL's default for security_invoker is FALSE, and these
-- three views carry no `with (...)` clause, so on production their reloptions
-- are null and they run as their OWNER. RLS on the rollups and on the base
-- tables is bypassed through them. What separates tenants here is the explicit
-- `company_entity_id = (select public.active_company_id())` filter on EVERY
-- branch of each view, and removing any one of them leaks every workspace's
-- rows into every other. Do not drop one on the grounds that RLS will catch
-- it; it will not. verify_v2_schema.d/report_channels_from_orders_day.sql
-- counts those filters on silo_orders_day_v for exactly this reason.
--
-- `is_live` says which branch a row came from. It is there so a page can say
-- "today is live, the rest is as of the last sync" instead of a reader having
-- to guess, and so a tie-out can tell the two apart.
create or replace view public.silo_sales_day_v as
with rolled as (
  select max(r.day_date) as rolled_through
    from public.silo_sales_day r
   where r.company_entity_id = (select public.active_company_id())
)
select r.company_entity_id,
       r.location_tag,
       r.day_date,
       r.total_gross_sales,
       r.total_discounts,
       r.total_refunds,
       r.total_net_sales,
       r.total_sales,
       r.taxes,
       r.shipping,
       r.total_quantity_sold,
       r.total_orders,
       false as is_live
  from public.silo_sales_day r
 where r.company_entity_id = (select public.active_company_id())
union all
select s.company_entity_id,
       s.location_tag,
       s.day_date,
       sum(s.total_gross_sales),
       sum(s.total_discounts),
       sum(s.total_refunds),
       sum(s.total_net_sales),
       sum(s.total_sales),
       sum(s.taxes),
       sum(s.shipping),
       sum(s.total_quantity_sold)::bigint,
       sum(s.total_orders)::bigint,
       true as is_live
  from public.sales_by_day s
 where s.company_entity_id = (select public.active_company_id())
   and s.day_date > coalesce((select rolled_through from rolled), '-infinity'::date)
   and not (s.source = 'better_reports' and exists (
         select 1 from public.sales_by_day api
          where api.company_entity_id = s.company_entity_id
            and api.location_tag      = s.location_tag
            and api.day_date          = s.day_date
            and api.source            = 'shopify_api'))
 group by s.company_entity_id, s.location_tag, s.day_date;

comment on view public.silo_sales_day_v is
  'Daily sales for the active company: silo_sales_day for every day the rollup covers, UNION ALL a live aggregate of sales_by_day for any day after it (normally today, nothing when the sync has just run). Totals equal sales_by_day_verification_v summed to (location, day) at all times. is_live = true marks the live tail.';

grant select on public.silo_sales_day_v to authenticated;

create or replace view public.silo_orders_day_v as
with rolled as (
  select max(r.day_date) as rolled_through
    from public.silo_orders_day r
   where r.company_entity_id = (select public.active_company_id())
)
select r.company_entity_id,
       r.shop_domain,
       r.source_name,
       coalesce(m.display_name, r.source_name) as resolved_channel_name,
       r.day_date,
       r.is_cancelled,
       r.orders,
       r.units,
       r.subtotal_price,
       r.total_discounts,
       r.total_tax,
       r.total_shipping,
       r.total_price,
       false as is_live
  from public.silo_orders_day r
  left join public.shopify_channel_map m
    on m.company_entity_id = r.company_entity_id
   and m.source_name       = r.source_name
 where r.company_entity_id = (select public.active_company_id())
union all
select o.company_entity_id,
       o.shop_domain,
       o.source_name,
       coalesce(m.display_name, o.source_name),
       (o.shopify_processed_at at time zone (select public.silo_business_timezone()))::date,
       (o.cancelled_at is not null),
       count(*)::bigint,
       sum(li.units)::bigint,
       sum(o.subtotal_price),
       sum(o.total_discounts),
       sum(o.total_tax),
       sum(o.total_shipping),
       sum(o.total_price),
       true
  from public.shopify_orders o
  left join public.shopify_channel_map m
    on m.company_entity_id = o.company_entity_id
   and m.source_name       = o.source_name
  left join lateral (
       select sum(l.quantity) as units
         from public.shopify_order_lines l
        where l.company_entity_id = o.company_entity_id
          and l.shop_domain       = o.shop_domain
          and l.order_id          = o.order_id) li on true
 where o.company_entity_id = (select public.active_company_id())
   and o.shopify_processed_at is not null
   -- Driven off the TIMESTAMP, so the (company, processed_at) index can serve
   -- it; comparing the converted date would scan the company's whole history.
   and o.shopify_processed_at >= (
         (coalesce((select rolled_through from rolled), '-infinity'::date) + 1)::timestamp
           at time zone (select public.silo_business_timezone()))
 group by o.company_entity_id, o.shop_domain, o.source_name,
          coalesce(m.display_name, o.source_name),
          (o.shopify_processed_at at time zone (select public.silo_business_timezone()))::date,
          (o.cancelled_at is not null);

comment on view public.silo_orders_day_v is
  'Daily Shopify order counts and totals for the active company: silo_orders_day for every day the rollup covers, UNION ALL a live aggregate of shopify_orders for any day after it. resolved_channel_name resolves source_name through shopify_channel_map on both branches, exactly as shopify_orders_v does. is_live = true marks the live tail.';

grant select on public.silo_orders_day_v to authenticated;

-- ---------------------------------------------------------------------------
-- 4. The rebuild.
-- ---------------------------------------------------------------------------
-- A full rebuild, not an incremental window, and deliberately: sales_by_day
-- receives corrections and re-imports for OLD days (a better_reports import
-- can land months later and the dedup then changes which row counts), so a
-- trailing window would leave a corrected day wrong until someone noticed.
-- Measured on production 2026-12-04 at work_mem 256MB: 9,584 ms for the sales
-- rollup, 30,359 ms for the orders rollup. That is once per sales sync, inside
-- a transaction that blocks no reader.
--
-- work_mem is raised for the duration because the orders rollup hash-joins
-- 1.02M orders against a 1.02M-group line aggregate; at the cluster's 5MB it
-- spills and takes minutes. SET LOCAL is scoped to this function's transaction.
create or replace function public.refresh_silo_daily_rollups()
returns void
language plpgsql
security definer
set search_path = public
set statement_timeout to '600s'
as $$
begin
  perform set_config('work_mem', '256MB', true);

  -- `where true` is not decoration: Supabase preloads pg_safeupdate for API
  -- sessions, which refuses a DELETE with no WHERE even inside a definer
  -- function -- and the sync calls this through the API (rpc). An unqualified
  -- delete here applies fine through the Management API and then fails every
  -- nightly refresh with "DELETE requires a WHERE clause".
  delete from public.silo_sales_day where true;
  insert into public.silo_sales_day (
    company_entity_id, location_tag, day_date,
    total_gross_sales, total_discounts, total_refunds, total_net_sales,
    total_sales, taxes, shipping, total_quantity_sold, total_orders, sku_rows)
  select s.company_entity_id,
         s.location_tag,
         s.day_date,
         sum(s.total_gross_sales),
         sum(s.total_discounts),
         sum(s.total_refunds),
         sum(s.total_net_sales),
         sum(s.total_sales),
         sum(s.taxes),
         sum(s.shipping),
         sum(s.total_quantity_sold)::bigint,
         sum(s.total_orders)::bigint,
         count(*)::bigint
    from public.sales_by_day s
   where not (s.source = 'better_reports' and exists (
           select 1 from public.sales_by_day api
            where api.company_entity_id = s.company_entity_id
              and api.location_tag      = s.location_tag
              and api.day_date          = s.day_date
              and api.source            = 'shopify_api'))
   group by s.company_entity_id, s.location_tag, s.day_date;

  -- `where true` is not decoration: Supabase preloads pg_safeupdate for API
  -- sessions, which refuses a DELETE with no WHERE even inside a definer
  -- function -- and the sync calls this through the API (rpc). An unqualified
  -- delete here applies fine through the Management API and then fails every
  -- nightly refresh with "DELETE requires a WHERE clause".
  delete from public.silo_orders_day where true;
  insert into public.silo_orders_day (
    company_entity_id, shop_domain, source_name, day_date, is_cancelled,
    orders, units, subtotal_price, total_discounts, total_tax,
    total_shipping, total_price)
  with tz as materialized (
    -- Once per company, never per row. silo_company_timezone() is the one
    -- definition of a company's calendar (and of the fallback when a company
    -- has no setting), so this must not be inlined as a column read.
    select c.company_entity_id, public.silo_company_timezone(c.company_entity_id) as tz
      from (select distinct o.company_entity_id from public.shopify_orders o) c
  ), lines as materialized (
    select l.company_entity_id, l.shop_domain, l.order_id, sum(l.quantity) as units
      from public.shopify_order_lines l
     group by l.company_entity_id, l.shop_domain, l.order_id
  )
  select o.company_entity_id,
         o.shop_domain,
         o.source_name,
         (o.shopify_processed_at at time zone t.tz)::date,
         (o.cancelled_at is not null),
         count(*)::bigint,
         sum(li.units)::bigint,
         sum(o.subtotal_price),
         sum(o.total_discounts),
         sum(o.total_tax),
         sum(o.total_shipping),
         sum(o.total_price)
    from public.shopify_orders o
    join tz t on t.company_entity_id = o.company_entity_id
    left join lines li
      on li.company_entity_id = o.company_entity_id
     and li.shop_domain       = o.shop_domain
     and li.order_id          = o.order_id
   where o.shopify_processed_at is not null
   group by o.company_entity_id, o.shop_domain, o.source_name,
            (o.shopify_processed_at at time zone t.tz)::date,
            (o.cancelled_at is not null);

end;
$$;

revoke execute on function public.refresh_silo_daily_rollups() from public, anon, authenticated;
grant execute on function public.refresh_silo_daily_rollups() to service_role;

comment on function public.refresh_silo_daily_rollups() is
  'Rebuilds silo_sales_day and silo_orders_day in full, from the base tables. Chained at the end of refresh_wow_sales_daily_mv() so every Shopify sales sync path refreshes it; do not wire it into a call site instead. The product copy has its OWN function (refresh_silo_product_day) because its source is a different matview refreshed at a different point in the sync.';

-- The product copy is rebuilt by its own function, chained inside
-- refresh_sales_by_product_title_mv() rather than here.
--
-- It cannot ride along with the two rollups above, and the reason is an
-- ORDERING one. scripts/shopify-sync.mjs calls, in this order:
--
--     refresh_wow_sales_daily_mv()            <- the sales rollups chain here
--     apply_canonical_product_titles()
--     refresh_sales_by_product_title_mv()     <- the product copy's SOURCE
--
-- A copy taken during the first call is a copy of the PREVIOUS sync's matview:
-- a new sale, or a title that apply_canonical_product_titles() has just
-- rewritten, would not reach Top Products until the sync after next. The two
-- rollups above read sales_by_day and shopify_orders directly, which the sync
-- has already written by then, so they are correct where they are. This one
-- belongs behind its own source, which is also the project rule: anything
-- derived from a matview refreshes INSIDE that matview's refresh function.
create or replace function public.refresh_silo_product_day()
returns void
language plpgsql
security definer
set search_path = public
set statement_timeout to '600s'
as $$
begin
  perform set_config('work_mem', '256MB', true);

  -- The ORDER BY is the point of this table, not decoration: it is what puts
  -- the heap in the order the (company, day) index reads it.
  -- `where true` is not decoration: Supabase preloads pg_safeupdate for API
  -- sessions, which refuses a DELETE with no WHERE even inside a definer
  -- function -- and the sync calls this through the API (rpc). An unqualified
  -- delete here applies fine through the Management API and then fails every
  -- nightly refresh with "DELETE requires a WHERE clause".
  delete from public.silo_product_day where true;
  insert into public.silo_product_day (
    company_entity_id, day_date, location_tag, product_title,
    units_sold, orders, net_sales)
  select m.company_entity_id, m.day_date, m.location_tag, m.product_title,
         m.units_sold::bigint, m.orders::bigint, m.net_sales
    from public.sales_by_product_title_daily_mv m
   order by m.company_entity_id, m.day_date;
end;
$$;

revoke execute on function public.refresh_silo_product_day() from public, anon, authenticated;
grant execute on function public.refresh_silo_product_day() to service_role;

comment on function public.refresh_silo_product_day() is
  'Rebuilds silo_product_day from sales_by_product_title_daily_mv in (company, day) order. Chained at the end of refresh_sales_by_product_title_mv(), which is the only thing that advances its source -- taking the copy any earlier in the sync leaves Top Products one sync behind. Do not wire it into a call site instead.';

-- ---------------------------------------------------------------------------
-- 5. Chain the rebuild into the sync's existing sales refresh.
-- ---------------------------------------------------------------------------
-- Patched in place rather than retyped, for two reasons. The deployed body of
-- refresh_wow_sales_daily_mv() contains a CONCURRENT refresh, and
-- auto-apply-migrations.yml refuses any migration containing that word (it
-- cannot run inside the applier's transaction) -- so this file must not carry
-- a copy of it. And a definition that has drifted from the repo must not be
-- silently replaced by the repo's idea of it: this appends one call to
-- whatever is actually deployed, and raises rather than guessing if the shape
-- is not what it expects.
--
-- It is chained there, not called from scripts/shopify-sync.mjs, because the
-- rollups are DERIVED from what the sales sync writes -- the same rule that
-- puts inventory_workboard_mv's refresh inside its sources' refresh functions.
-- A call site is one place to forget.
do $mig$
declare
  def    text;
  newdef text;
begin
  select pg_get_functiondef(p.oid) into def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'refresh_wow_sales_daily_mv'
     and pg_get_function_identity_arguments(p.oid) = '';
  if not found then
    raise exception 'silo daily rollups: refresh_wow_sales_daily_mv() not found; apply 20260901140000 first';
  end if;

  if position('refresh_silo_daily_rollups' in def) > 0 then
    raise notice 'silo daily rollups: refresh_wow_sales_daily_mv() already chained -- skipping';
  else
    newdef := regexp_replace(
      def,
      'end;(\s*)\$function\$(\s*)$',
      E'  perform public.refresh_silo_daily_rollups();\nend;\\1$function$\\2');
    if newdef = def then
      raise exception 'silo daily rollups: could not find the tail of refresh_wow_sales_daily_mv() -- refusing to guess';
    end if;
    execute newdef;
    raise notice 'silo daily rollups: refresh_wow_sales_daily_mv() now rebuilds the daily rollups';
  end if;
end
$mig$;

-- The same patch, for the product copy's own source. Its deployed body also
-- contains a CONCURRENT refresh, so it cannot be retyped here either.
do $mig$
declare
  def    text;
  newdef text;
begin
  select pg_get_functiondef(p.oid) into def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'refresh_sales_by_product_title_mv'
     and pg_get_function_identity_arguments(p.oid) = '';
  if not found then
    raise exception 'silo daily rollups: refresh_sales_by_product_title_mv() not found; apply 20260907120000 first';
  end if;

  if position('refresh_silo_product_day' in def) > 0 then
    raise notice 'silo daily rollups: refresh_sales_by_product_title_mv() already chained -- skipping';
  else
    newdef := regexp_replace(
      def,
      'end;(\s*)\$function\$(\s*)$',
      E'  perform public.refresh_silo_product_day();\nend;\\1$function$\\2');
    if newdef = def then
      raise exception 'silo daily rollups: could not find the tail of refresh_sales_by_product_title_mv() -- refusing to guess';
    end if;
    execute newdef;
    raise notice 'silo daily rollups: refresh_sales_by_product_title_mv() now rebuilds silo_product_day';
  end if;
end
$mig$;

-- The insert backstop every company-scoped table carries. Nothing in a browser
-- can write these tables, and the rebuild always supplies company_entity_id
-- explicitly, so this never fires in practice -- it is here because a table
-- with company_entity_id and no stamp trigger is exactly the gap check 6 of
-- verify_v2_schema.sql exists to catch.
select public.attach_stamp_company_entity_id_triggers();

-- ---------------------------------------------------------------------------
-- 6. Populate, then prove it.
-- ---------------------------------------------------------------------------
select public.refresh_silo_daily_rollups();
select public.refresh_silo_product_day();

-- The proof is bounded to the last 60 days per company rather than all of
-- history, because the whole point of the rollup is that an unbounded pass
-- over the base tables is slow, and this runs inside the applier's one
-- transaction. The exhaustive, per-row, every-column equality proof lives in
-- scripts/tests/silo-daily-rollups-database.test.mjs, which runs the real
-- migration against a real Postgres on every CI run; the nightly report
-- tie-outs then re-reconcile the reports themselves against the base tables
-- every morning. What this block is for is the thing a unit test cannot see:
-- that the rollup standing in the production database right now agrees with
-- the production rows it was built from.
do $chk$
declare
  bad record;
  n   integer := 0;
begin
  -- BOTH sides are restricted to the same window. A full join between a
  -- windowed base aggregate and the WHOLE rollup reports every older day as a
  -- missing row, which is how the first draft of this block "failed" against
  -- correct data -- the test suite caught it, which is the argument for having
  -- one.
  for bad in
    with base as (
      select s.company_entity_id, s.location_tag, s.day_date,
             sum(s.total_net_sales)             as net,
             sum(s.total_refunds)               as refunds,
             sum(s.total_quantity_sold)::bigint as units,
             count(*)::bigint                   as rows_in
        from public.sales_by_day s
       where s.day_date >= (current_date - 60)
         and not (s.source = 'better_reports' and exists (
               select 1 from public.sales_by_day api
                where api.company_entity_id = s.company_entity_id
                  and api.location_tag      = s.location_tag
                  and api.day_date          = s.day_date
                  and api.source            = 'shopify_api'))
       group by 1, 2, 3
    ), rolled as (
      select * from public.silo_sales_day r where r.day_date >= (current_date - 60)
    )
    select coalesce(b.company_entity_id, r.company_entity_id) as company_entity_id,
           coalesce(b.day_date, r.day_date)                   as day_date,
           b.net, r.total_net_sales, b.units, r.total_quantity_sold,
           b.rows_in, r.sku_rows
      from base b
      full join rolled r
        on  r.company_entity_id = b.company_entity_id
        and r.day_date          = b.day_date
        and r.location_tag is not distinct from b.location_tag
     where r.company_entity_id is null
        or b.company_entity_id is null
        or coalesce(r.total_net_sales, 0)     <> coalesce(b.net, 0)
        or coalesce(r.total_refunds, 0)       <> coalesce(b.refunds, 0)
        or coalesce(r.total_quantity_sold, 0) <> coalesce(b.units, 0)
        or r.sku_rows                         <> b.rows_in
     limit 5
  loop
    n := n + 1;
    raise warning 'silo_sales_day mismatch: company % day % net %/% units %/% rows %/%',
      bad.company_entity_id, bad.day_date, bad.net, bad.total_net_sales,
      bad.units, bad.total_quantity_sold, bad.rows_in, bad.sku_rows;
  end loop;
  if n > 0 then
    raise exception 'silo_sales_day does not agree with sales_by_day over the last 60 days (% rows shown)', n;
  end if;
  raise notice 'silo daily rollups: silo_sales_day agrees with sales_by_day over the last 60 days';
end
$chk$;

do $chk$
declare
  bad record;
  n   integer := 0;
begin
  for bad in
    with tz as materialized (
      select c.company_entity_id, public.silo_company_timezone(c.company_entity_id) as tz
        from (select distinct o.company_entity_id from public.shopify_orders o) c
    ), windowed as (
      -- The window is a company-local DATE on both sides, and the timestamp
      -- predicate is only a prefilter -- deliberately 4 days wider, so the
      -- (company, processed_at) index still does the reading while no local day
      -- inside the compared window can be partial.
      --
      -- This is the mistake the first production apply of this file caught, and
      -- it was in the CHECK, not in the rollup: cutting the base side at
      -- `now() - 60 days` while the rollup side was cut at a date means the
      -- oldest day in the window holds only the orders placed after that
      -- instant on the base side, and all of them in the rollup. It reported
      -- exactly the 4 groups whose day straddled the cut, and refused to apply
      -- -- correctly, on its own terms, against correct data.
      select o.company_entity_id, o.shop_domain, o.source_name,
             (o.shopify_processed_at at time zone t.tz)::date as day_date,
             (o.cancelled_at is not null)                     as is_cancelled,
             o.subtotal_price,
             li.units
        from public.shopify_orders o
        join tz t on t.company_entity_id = o.company_entity_id
        left join lateral (
             select sum(l.quantity) as units
               from public.shopify_order_lines l
              where l.company_entity_id = o.company_entity_id
                and l.shop_domain       = o.shop_domain
                and l.order_id          = o.order_id) li on true
       where o.shopify_processed_at >= (now() - interval '64 days')
    ), base as (
      select w.company_entity_id, w.shop_domain, w.source_name, w.day_date,
             w.is_cancelled,
             count(*)::bigint        as orders,
             sum(w.subtotal_price)   as subtotal,
             sum(w.units)::bigint    as units
        from windowed w
       where w.day_date >= (current_date - 60)
       group by 1, 2, 3, 4, 5
    ), rolled as (
      select * from public.silo_orders_day r
       where r.day_date >= (current_date - 60)
    )
    select b.company_entity_id, b.day_date, b.orders, r.orders as rollup_orders,
           b.subtotal, r.subtotal_price, b.units, r.units as rollup_units
      from base b
      join rolled r
        on  r.company_entity_id = b.company_entity_id
        and r.day_date          = b.day_date
        and r.is_cancelled      = b.is_cancelled
        and r.shop_domain  is not distinct from b.shop_domain
        and r.source_name  is not distinct from b.source_name
     where r.orders                       <> b.orders
        or coalesce(r.subtotal_price, 0)   <> coalesce(b.subtotal, 0)
        or coalesce(r.units, 0)            <> coalesce(b.units, 0)
     limit 5
  loop
    n := n + 1;
    raise warning 'silo_orders_day mismatch: company % day % orders %/% subtotal %/% units %/%',
      bad.company_entity_id, bad.day_date, bad.orders, bad.rollup_orders,
      bad.subtotal, bad.subtotal_price, bad.units, bad.rollup_units;
  end loop;
  if n > 0 then
    raise exception 'silo_orders_day does not agree with shopify_orders over the last 60 days (% rows shown)', n;
  end if;
  -- Separately: every base group must EXIST in the rollup. The join above can
  -- only compare the groups both sides have.
  select count(*) into n from (
    with tz as materialized (
      select c.company_entity_id, public.silo_company_timezone(c.company_entity_id) as tz
        from (select distinct o.company_entity_id from public.shopify_orders o) c
    )
    select o.company_entity_id, o.shop_domain, o.source_name,
           (o.shopify_processed_at at time zone t.tz)::date as day_date,
           (o.cancelled_at is not null) as is_cancelled
      from public.shopify_orders o
      join tz t on t.company_entity_id = o.company_entity_id
     -- Same prefilter-then-window-by-local-date shape as the block above, and
     -- for the same reason: a day the base side only half covers is not a
     -- missing group.
     where o.shopify_processed_at >= (now() - interval '64 days')
     group by 1, 2, 3, 4, 5
    having (o.shopify_processed_at at time zone t.tz)::date >= (current_date - 60)
  ) b
   where not exists (
     select 1 from public.silo_orders_day r
      where r.company_entity_id = b.company_entity_id
        and r.day_date          = b.day_date
        and r.is_cancelled      = b.is_cancelled
        and r.shop_domain  is not distinct from b.shop_domain
        and r.source_name  is not distinct from b.source_name);
  if n > 0 then
    raise exception 'silo_orders_day is missing % order group(s) the last 60 days of shopify_orders carry', n;
  end if;
  raise notice 'silo daily rollups: silo_orders_day agrees with shopify_orders over the last 60 days';
end
$chk$;

do $chk$
declare
  n integer;
begin
  select count(*) into n from (
    select m.company_entity_id, m.day_date, m.location_tag, m.product_title,
           m.units_sold::bigint u, m.orders::bigint o, m.net_sales ns
      from public.sales_by_product_title_daily_mv m
     where m.day_date >= (current_date - 60)
    except all
    select r.company_entity_id, r.day_date, r.location_tag, r.product_title,
           r.units_sold, r.orders, r.net_sales
      from public.silo_product_day r
     where r.day_date >= (current_date - 60)
  ) z;
  if n > 0 then
    raise exception 'silo_product_day is missing or disagrees on % row(s) of sales_by_product_title_daily_mv', n;
  end if;
  select count(*) into n from (
    select r.company_entity_id, r.day_date, r.location_tag, r.product_title,
           r.units_sold, r.orders, r.net_sales
      from public.silo_product_day r
     where r.day_date >= (current_date - 60)
    except all
    select m.company_entity_id, m.day_date, m.location_tag, m.product_title,
           m.units_sold::bigint, m.orders::bigint, m.net_sales
      from public.sales_by_product_title_daily_mv m
     where m.day_date >= (current_date - 60)
  ) z;
  if n > 0 then
    raise exception 'silo_product_day carries % row(s) sales_by_product_title_daily_mv does not', n;
  end if;
  raise notice 'silo daily rollups: silo_product_day agrees with sales_by_product_title_daily_mv row for row';
end
$chk$;

-- Ask SILO's schema map: three new tables and three new views it may be asked about.
select public.refresh_chat_schema_catalog();
