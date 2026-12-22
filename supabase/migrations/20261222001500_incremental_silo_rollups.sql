-- 20261222001500 -- Rebuild the SILO daily rollups by DAY, not from scratch every sync.
--
-- WHY. Measured on production 2026-12-21, while Blake was watching Attribution
-- time out: the instance's DISK IO BALANCE was 0% -- the burst credits fully
-- spent since 2026-12-14 -- with CPU at 99% and 512 MB of shared_buffers against
-- an 18 GB database. Every browser read was therefore reading cold, and a page
-- whose plan is correct still met the 8s cap.
--
-- What was spending the disk, apart from the warm cron that 20261221230000
-- bounded: EVERY sync run (the orchestrator runs every 2 hours, and each
-- integration bootstrap runs it again) rewrote three whole rollup tables and
-- five whole materialized views, from all of history, to fold in one day of new
-- orders.
--
--   * `refresh_silo_daily_rollups()` ran `delete from silo_sales_day where true`
--     and `delete from silo_orders_day where true`, then re-aggregated ALL of
--     `sales_by_day` (1.6M rows, 3.0 GB) and ALL of `shopify_orders` (1.1M rows)
--     joined to a FULL aggregation of `shopify_order_lines` (3.2M rows, 3.6 GB).
--   * `refresh_silo_product_day()` ran `delete from silo_product_day where true`
--     and re-inserted 874,451 rows, ordered, every time.
--
-- That is ~7 GB read and most of a gigabyte rewritten per sync to add one day.
-- It also evicts the cache every two hours, which is why nothing a page needs is
-- ever warm, and it bloats the rollups with dead tuples that autovacuum then has
-- to read back.
--
-- WHAT THIS CHANGES. The same functions, under the SAME ZERO-ARGUMENT SIGNATURES
-- (`verify_v2_schema.sql`'s frozen base probes `to_regprocedure('public.refresh_
-- silo_daily_rollups()')`, and `to_regprocedure` matches the argument list
-- exactly -- a `p_full boolean default false` would make that probe return null
-- and turn the daily drift check red for ever), now rebuild only the keys whose
-- source rows have changed:
--
--   * silo_sales_day and silo_product_day are keyed from `sales_by_day.synced_at`,
--     which is NOT NULL on every one of the 1.6M rows and already carries
--     `sales_by_day_synced_at_idx`. A watermark row per rollup records how far
--     the last run read.
--   * silo_orders_day is keyed the same way, on `shopify_orders.synced_at`. That
--     column had NO index, and the first draft of this migration avoided adding
--     one by taking the company-local days of orders PROCESSED in the last 45
--     days instead. That draft was wrong, and the test suite caught it: a
--     history backfill, or any sync that imports an older order, moves a day
--     OUTSIDE that window, and the rollup then ignored it until the weekly full
--     rebuild. A bounded-by-age window answers "what is recent", not "what
--     changed", and those are not the same question. The index is built here
--     instead -- one full scan of a 970 MB table, once, at apply time.
--
-- WHAT THE INCREMENT CANNOT SEE, said plainly:
--
--   1. A day whose source rows are all DELETED leaves its rollup row behind: the
--      change detection reads the source, and a row that is gone is not there to
--      be read.
--   2. An order processed more than 45 days ago but EDITED today (a late refund,
--      a cancellation) moves a day outside the orders window.
--   3. A clock skew or a transaction that commits after this run read -- covered
--      by re-reading the last `v_lag` (SIX HOURS) on every run, which is cheap
--      because it is the same keys the next run would touch anyway. Six and not
--      fifteen minutes because `synced_at` is not commit time: the sync stamps
--      every row of a run with the moment the run STARTED, and a run takes up
--      to 75 minutes.
--
-- (1) and (2) are what `rebuild_silo_rollups_full()` is for: it clears the
-- watermarks and does exactly what these functions used to do every two hours,
-- and it is scheduled WEEKLY. So the worst staleness this can introduce is one
-- week on a backdated edit, against a rollup that was previously rebuilt from
-- scratch 12 times a day. Run it by hand after any history backfill.
--
-- The tie-out checks (`report-tieouts-nightly.yml`) compare these rollups against
-- their base tables every night, so a drift this does not catch is caught there
-- rather than quietly reported to somebody.

-- `sales_by_day_synced_at_idx` exists on production but NO migration in this
-- repo creates it -- it was made by hand at some point, which means a rebuilt
-- database would not have it and both sales increments would scan 3.0 GB twice
-- per run. Named here so it is part of the schema rather than part of the
-- folklore.
create index if not exists sales_by_day_synced_at_idx
  on public.sales_by_day (synced_at);

-- Change detection for the orders rollup needs this: `shopify_orders` carries
-- `synced_at` and had no index on it. One scan of a 970 MB table at apply time
-- buys every later sync the right to read only what moved.
--
-- THIS BLOCKS WRITES TO `shopify_orders` WHILE IT BUILDS. `create index` takes a
-- SHARE lock, and CONCURRENTLY cannot run inside a migration's transaction. On
-- 1.1M rows this is seconds rather than minutes, and the orders sync runs every
-- two hours and retries, so a merge that lands mid-sync costs that run a retry,
-- not data. If that is not acceptable on the day, build the index by hand with
-- CONCURRENTLY first -- `create index if not exists` then finds it and does
-- nothing.
create index if not exists shopify_orders_synced_at_idx
  on public.shopify_orders (synced_at);

create table if not exists public.silo_rollup_watermark (
  rollup         text primary key,
  synced_through timestamptz not null,
  rebuilt_at     timestamptz not null default now()
);

-- What the canonical product titles looked like at the last rebuild. Not a
-- timestamp: see refresh_silo_product_day().
alter table public.silo_rollup_watermark
  add column if not exists source_fingerprint text;

comment on table public.silo_rollup_watermark is
  'How far each SILO daily rollup has folded its source in. No company column on purpose: the rollups are rebuilt for every company at once, and a per-company watermark would let one company''s failure strand another''s. Written only by the rebuild functions, which are definer.';

alter table public.silo_rollup_watermark enable row level security;
revoke all on public.silo_rollup_watermark from anon, authenticated;

-- The full rebuild: what both functions used to do on every sync, now the repair
-- path and a weekly schedule. Clearing the watermarks is what makes the next
-- incremental run start from a known-good base.
create or replace function public.rebuild_silo_rollups_full()
returns void
language plpgsql
security definer
set search_path to 'public'
set statement_timeout to '900s'
as $function$
begin
  delete from public.silo_rollup_watermark where true;
  perform public.refresh_silo_daily_rollups();
  perform public.refresh_silo_product_day();
end;
$function$;

revoke all on function public.rebuild_silo_rollups_full() from public, anon, authenticated;
-- service_role, like its two siblings in 20261204214500: "run it by hand after a
-- backfill" is an rpc call, and without this it is permission denied.
grant execute on function public.rebuild_silo_rollups_full() to service_role;

create or replace function public.refresh_silo_daily_rollups()
returns void
language plpgsql
security definer
set search_path to 'public'
set statement_timeout to '900s'
as $function$
declare
  -- SIX HOURS, not the fifteen minutes this started with. `synced_at` is not
  -- commit time: the Shopify sync stamps every row of a run with ONE timestamp
  -- taken when the run STARTED (shopify-sync-core.mjs), and a run takes up to
  -- 75 minutes -- so a row can be committed well over an hour after the moment
  -- it is stamped with. Any overlap shorter than the longest run loses those
  -- rows until the weekly rebuild. Six hours covers a long run plus a bootstrap
  -- running beside the orchestrator, and costs only the re-aggregation of the
  -- days that already moved.
  v_lag          constant interval := interval '6 hours';
  v_cut          timestamptz := clock_timestamp();
  v_sales_wm     timestamptz;
  v_orders_wm    timestamptz;
begin
  -- One rebuild at a time. The orchestrator and an integration bootstrap can run
  -- together (see the header), and two runs whose touched sets share a day would
  -- each delete under their own snapshot and then both insert, so one fails that
  -- sync's rpc on silo_sales_day_key. The old `delete where true` raced the same
  -- way; it is worth closing now that a rebuild is cheap enough to wait for.
  perform pg_advisory_xact_lock(hashtext('silo_rollup_rebuild'));
  perform set_config('work_mem', '256MB', true);

  select w.synced_through into v_sales_wm
    from public.silo_rollup_watermark w where w.rollup = 'silo_sales_day';
  select w.synced_through into v_orders_wm
    from public.silo_rollup_watermark w where w.rollup = 'silo_orders_day';

  -- A WATERMARK OVER AN EMPTY TABLE IS A LIE, and it is the realistic way this
  -- goes wrong: somebody truncates a rollup to force a rebuild, the watermark
  -- survives, and every later run rebuilds only yesterday into an empty table.
  -- Treat an empty target as never built, which is also what it is.
  -- PER COMPANY, not globally. The realistic repair in a multi-tenant database
  -- is to delete ONE company's rollup rows and let the next sync rebuild them;
  -- a global `not exists` sees the other twenty companies' rows and trusts the
  -- watermark, leaving that company partial until the weekly rebuild. There are
  -- 21 companies and both sides are index lookups, so this is cheap.
  if exists (
    select 1 from public.entities e
     where e.entity_type = 'company'
       and exists (select 1 from public.sales_by_day s where s.company_entity_id = e.id)
       and not exists (select 1 from public.silo_sales_day r where r.company_entity_id = e.id)
  ) then v_sales_wm := null; end if;

  if exists (
    select 1 from public.entities e
     where e.entity_type = 'company'
       -- `shopify_processed_at is not null` is the rollup's own condition: a
       -- company whose orders are all drafts has orders and no rollup rows for
       -- ever, and a bare existence test would then force a FULL rebuild on
       -- every single run.
       and exists (select 1 from public.shopify_orders o
                    where o.company_entity_id = e.id and o.shopify_processed_at is not null)
       and not exists (select 1 from public.silo_orders_day r where r.company_entity_id = e.id)
  ) then v_orders_wm := null; end if;

  -- ---------------------------------------------------------------- sales ---
  -- The touched keys first, materialised, because the same set drives both the
  -- delete and the insert and a CTE cannot span two statements.
  drop table if exists _silo_touched_sales;
  create temp table _silo_touched_sales on commit drop as
  select distinct s.company_entity_id, s.location_tag, s.day_date
    from public.sales_by_day s
     -- On a FULL rebuild this is every key, so the insert below can be one
     -- statement driven from this table rather than two near-identical ones.
     -- `synced_at is null` is not dead code: production has none, but a row
     -- imported by a path that forgets the stamp would otherwise be invisible
     -- to every incremental run until the weekly full rebuild.
   where v_sales_wm is null
      or s.synced_at is null
      or (s.synced_at > v_sales_wm - v_lag and s.synced_at <= v_cut);

  if v_sales_wm is null then
    -- `where true` is not decoration: Supabase preloads pg_safeupdate for API
    -- sessions, which refuses a DELETE with no WHERE even inside a definer
    -- function -- and the sync calls this through the API (rpc). A keyed delete
    -- would also do on this path, but it would read the rollup through the
    -- touched set for every key in it, which is the whole table in a different
    -- order.
    delete from public.silo_sales_day where true;
  else
    delete from public.silo_sales_day d
     using _silo_touched_sales t
     where d.company_entity_id =  t.company_entity_id
       and d.day_date          =  t.day_date
       and d.location_tag      is not distinct from t.location_tag;
  end if;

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
     -- DRIVEN from the touched keys through sales_by_day_company_day_idx, not
     -- filtered above the table. `is not distinct from` is neither an index qual
     -- nor a join key, so the obvious `exists (... is not distinct from ...)`
     -- leaves no plan that can reach the table by key and every run sequentially
     -- scans 1.6M rows -- the same mistake, in the same file, that the orders
     -- read was fixed for. company_entity_id is NOT NULL; only location_tag is
     -- nullable, so only it needs the null-safe test, and it is applied after
     -- the index has already cut the rows down to one company-day.
     join _silo_touched_sales t
       on t.company_entity_id = s.company_entity_id
      and t.day_date          = s.day_date
      and t.location_tag is not distinct from s.location_tag
   where
     -- Unchanged: a better_reports row is dropped where the same key also has a
     -- shopify_api row. Both rows are inside the key being rebuilt, so this
     -- decides the same way per key as it did over the whole table.
     not (s.source = 'better_reports' and exists (
           select 1 from public.sales_by_day api
            where api.company_entity_id = s.company_entity_id
              and api.location_tag      = s.location_tag
              and api.day_date          = s.day_date
              and api.source            = 'shopify_api'))
   group by s.company_entity_id, s.location_tag, s.day_date;

  -- --------------------------------------------------------------- orders ---
  -- The company-local DAYS that the changed orders fall on. An order whose
  -- `shopify_processed_at` was itself edited moves between days, and the day it
  -- LEFT is not in this set -- that one the weekly full rebuild repairs.
  drop table if exists _silo_touched_orders;
  create temp table _silo_touched_orders on commit drop as
  with tz as materialized (
    -- From `entities` (21 rows), not `select distinct company_entity_id from
    -- shopify_orders`, which walks 1.1M index entries in a function whose whole
    -- purpose is to stop reading whole tables.
    select e.id as company_entity_id, public.silo_company_timezone(e.id) as tz
      from public.entities e where e.entity_type = 'company'
  )
  select distinct o.company_entity_id,
         (o.shopify_processed_at at time zone t.tz)::date as day_date
    from public.shopify_orders o
    join tz t on t.company_entity_id = o.company_entity_id
   where o.shopify_processed_at is not null
     and (v_orders_wm is null
          or o.synced_at is null
          or (o.synced_at > v_orders_wm - v_lag and o.synced_at <= v_cut));

  if v_orders_wm is null then
    delete from public.silo_orders_day where true;
  else
    delete from public.silo_orders_day d
     using _silo_touched_orders t
     where d.company_entity_id = t.company_entity_id
       and d.day_date          = t.day_date;
  end if;

  insert into public.silo_orders_day (
    company_entity_id, shop_domain, source_name, day_date, is_cancelled,
    orders, units, subtotal_price, total_discounts, total_tax,
    total_shipping, total_price)
  with tz as materialized (
    -- Once per company, never per row. silo_company_timezone() is the one
    -- definition of a company's calendar (and of the fallback when a company has
    -- no setting), so this must not be inlined as a column read.
    select e.id as company_entity_id, public.silo_company_timezone(e.id) as tz
      from public.entities e where e.entity_type = 'company'
  ), scoped as materialized (
    -- Every order on a touched DAY, not only the orders that changed: the row
    -- being rebuilt is the day's total, so a day must be re-aggregated whole.
    --
    -- REACHED THROUGH THE DAY, not filtered after reading the table. A first
    -- draft of this put the day-date expression in a `materialized` CTE and
    -- tested the touched set above it: materialized is an optimisation FENCE,
    -- so every incremental run still read and spooled all 1.1M orders before
    -- anything was filtered -- exactly the IO this migration exists to stop.
    -- Driving from _silo_touched_orders instead turns it into one index range
    -- scan per touched day on shopify_orders_co_processed_idx. The +/- 1 day
    -- bracket is because the key is a COMPANY-LOCAL date and the index is on a
    -- UTC timestamp; no zone is more than a day from UTC, and the exact local
    -- date is then re-tested per row.
    select o.company_entity_id, o.shop_domain, o.order_id, o.source_name,
           o.cancelled_at, o.subtotal_price, o.total_discounts, o.total_tax,
           o.total_shipping, o.total_price,
           (o.shopify_processed_at at time zone t.tz)::date as day_date
      from _silo_touched_orders d
      join tz t on t.company_entity_id = d.company_entity_id
      join public.shopify_orders o
        on o.company_entity_id = d.company_entity_id
       and o.shopify_processed_at >= (d.day_date - 1)::timestamp at time zone 'UTC'
       and o.shopify_processed_at <  (d.day_date + 2)::timestamp at time zone 'UTC'
     where (o.shopify_processed_at at time zone t.tz)::date = d.day_date
  ), lines as materialized (
    -- Bounded by the orders actually being rebuilt. Unbounded, this read every
    -- one of 3.2M order lines on every sync.
    select l.company_entity_id, l.shop_domain, l.order_id, sum(l.quantity) as units
      from public.shopify_order_lines l
     where v_orders_wm is null
        or exists (select 1 from scoped s
                    where s.company_entity_id = l.company_entity_id
                      and s.shop_domain       = l.shop_domain
                      and s.order_id          = l.order_id)
     group by l.company_entity_id, l.shop_domain, l.order_id
  )
  select s.company_entity_id,
         s.shop_domain,
         s.source_name,
         s.day_date,
         (s.cancelled_at is not null),
         count(*)::bigint,
         sum(li.units)::bigint,
         sum(s.subtotal_price),
         sum(s.total_discounts),
         sum(s.total_tax),
         sum(s.total_shipping),
         sum(s.total_price)
    from scoped s
    left join lines li
      on li.company_entity_id = s.company_entity_id
     and li.shop_domain       = s.shop_domain
     and li.order_id          = s.order_id
   group by s.company_entity_id, s.shop_domain, s.source_name, s.day_date,
            (s.cancelled_at is not null);

  -- The watermark is v_cut, taken BEFORE either read, never max(synced_at) of
  -- what was read: a row committed between the read and now would otherwise be
  -- skipped for ever. The v_lag re-read above covers the other direction.
  insert into public.silo_rollup_watermark (rollup, synced_through, rebuilt_at)
  values ('silo_sales_day', v_cut, now()), ('silo_orders_day', v_cut, now())
  on conflict (rollup) do update
    set synced_through = excluded.synced_through, rebuilt_at = excluded.rebuilt_at;
end;
$function$;

create or replace function public.refresh_silo_product_day()
returns void
language plpgsql
security definer
set search_path to 'public'
set statement_timeout to '900s'
as $function$
declare
  v_lag    constant interval := interval '6 hours';   -- see refresh_silo_daily_rollups()
  v_cut    timestamptz := clock_timestamp();
  v_wm     timestamptz;
  v_titles text;
begin
  perform pg_advisory_xact_lock(hashtext('silo_rollup_rebuild'));
  perform set_config('work_mem', '256MB', true);

  select w.synced_through into v_wm
    from public.silo_rollup_watermark w where w.rollup = 'silo_product_day';

  -- See refresh_silo_daily_rollups(): an empty target is never built, whatever
  -- the watermark says.
  if exists (
    select 1 from public.entities e
     where e.entity_type = 'company'
       and exists (select 1 from public.sales_by_day s where s.company_entity_id = e.id)
       and not exists (select 1 from public.silo_product_day r where r.company_entity_id = e.id)
  ) then v_wm := null; end if;

  -- A RETITLED SKU MOVES EVERY DAY, not just recent ones. The matview groups on
  -- a title resolved through products_master and shopify_product_skus, so one
  -- renamed product rewrites that product's rows across all of history, and a
  -- day-scoped copy would show the new title for recent days and the old one for
  -- older days until the weekly rebuild.
  --
  -- A FINGERPRINT, NOT A TIMESTAMP, and that distinction is the whole fix. The
  -- first version of this guard asked whether `products_master.updated_at` or
  -- `shopify_product_skus.last_seen_at` had moved inside the window. The catalog
  -- stage of the same sync upserts EVERY row of both with `now` on every run, so
  -- the guard was true every time and this function never ran incrementally at
  -- all -- it did the full 874k-row rewrite it exists to avoid, while reading
  -- as if it were bounded. Measured 2026-12-22: 10,081 of 30,081
  -- `products_master` rows and 12,737 of 74,538 sku rows carried a stamp from
  -- the last six hours, with no title having changed.
  --
  -- So the question is asked of the TITLES themselves. ~105k short rows hashed
  -- per run, against a 309 MB ordered re-insert avoided -- and it is exact: it
  -- is true when a title changed and false when a row was merely touched.
  select md5(string_agg(x, '|' order by x)) into v_titles from (
    select pm.company_entity_id::text || '/' || coalesce(pm.sku, '')
             || '=' || coalesce(pm.product_title, '')
             || '/' || coalesce(pm.product_type, '') as x
      from public.products_master pm
    union all
    select ps.company_entity_id::text || '#' || coalesce(ps.sku, '')
             || '=' || coalesce(ps.product_title, '')
      from public.shopify_product_skus ps
     where ps.product_title is not null
  ) t;

  if v_wm is not null and v_titles is distinct from (
       select w.source_fingerprint from public.silo_rollup_watermark w
        where w.rollup = 'silo_product_day') then
    v_wm := null;
  end if;

  -- Which (company, day) pairs moved is decided from sales_by_day, the matview's
  -- own source, not from the matview: a matview carries no change marker, and
  -- the refresh that fills it runs immediately before this in the same sync.
  drop table if exists _silo_touched_product;
  create temp table _silo_touched_product on commit drop as
  select distinct s.company_entity_id, s.day_date
    from public.sales_by_day s
   where v_wm is null
      or s.synced_at is null
      or (s.synced_at > v_wm - v_lag and s.synced_at <= v_cut);

  if v_wm is null then
    -- `where true`: see the note in refresh_silo_daily_rollups().
    delete from public.silo_product_day where true;
  else
    delete from public.silo_product_day d
     using _silo_touched_product t
     where d.company_entity_id = t.company_entity_id
       and d.day_date          = t.day_date;
  end if;

  -- The ORDER BY is the point of this table, not decoration: it is what puts the
  -- heap in the order the (company, day) index reads it. On an incremental run
  -- it orders only the days being re-inserted, so the clustering DECAYS over the
  -- week: re-inserted days are appended at the end rather than placed among
  -- their neighbours. That is a known, bounded cost -- the weekly full rebuild
  -- restores the order, and a week of appended days is a few thousand rows
  -- against 874k -- but it is the thing to measure first if Top Products starts
  -- reading slower towards the end of a week.
  insert into public.silo_product_day (
    company_entity_id, day_date, location_tag, product_title,
    units_sold, orders, net_sales)
  select m.company_entity_id, m.day_date, m.location_tag, m.product_title,
         m.units_sold::bigint, m.orders::bigint, m.net_sales
    from public.sales_by_product_title_daily_mv m
     -- Driven from the touched days through
     -- sales_by_product_title_daily_mv_day_idx (company, day), for the same
     -- reason the sales insert is: an `exists` with `is not distinct from`
     -- cannot be an index qual, and the fallback is a scan of all 874k rows.
     join _silo_touched_product t
       on t.company_entity_id = m.company_entity_id
      and t.day_date          = m.day_date
   order by m.company_entity_id, m.day_date;

  insert into public.silo_rollup_watermark (rollup, synced_through, rebuilt_at, source_fingerprint)
  values ('silo_product_day', v_cut, now(), v_titles)
  on conflict (rollup) do update
    set synced_through = excluded.synced_through, rebuilt_at = excluded.rebuilt_at,
        source_fingerprint = excluded.source_fingerprint;
end;
$function$;

revoke all on function public.refresh_silo_daily_rollups() from public, anon, authenticated;
revoke all on function public.refresh_silo_product_day() from public, anon, authenticated;

-- The weekly full rebuild: what catches a wholly deleted day and a backdated
-- order edit. 10:00 UTC on Sunday, after the daily syncs and before the US day.
select public.silo_cron_define(
  'silo_rollups_full_rebuild',
  'Rebuild silo_sales_day, silo_orders_day and silo_product_day from scratch, so a deleted day or a backdated order edit cannot stay in a rollup for longer than a week',
  '0 10 * * 0',
  'select public.rebuild_silo_rollups_full();',
  180);

insert into supabase_migrations.schema_migrations (version, name)
values ('20261222001500', 'incremental_silo_rollups')
on conflict (version) do nothing;
