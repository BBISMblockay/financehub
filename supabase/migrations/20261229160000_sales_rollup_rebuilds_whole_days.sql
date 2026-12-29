-- 20261229160000: a day whose sales moved to another location is counted once.
--
-- WHAT WENT WRONG. `refresh_silo_daily_rollups()` has been incremental since
-- 20261222001500: it rebuilds the keys whose `sales_by_day` rows moved, and for
-- `silo_sales_day` that key was (company, LOCATION, day). When a company maps or
-- renames a sales location and an older day is fetched again, the sync deletes
-- that day's rows and writes them back under the new location tag. The new tag is
-- touched; the old one is not, because the rows that would have carried its
-- `synced_at` are gone. Its rollup row stays, and every report that sums the day
-- adds both. Found 2026-12-29 by the nightly tie-outs, on a day that had been
-- re-fetched after its location was mapped.
--
-- THE FIX. The key is the company-day, as it already is in `silo_orders_day` and
-- `silo_product_day` (neither has the fault). Every location of a touched day is
-- deleted and re-aggregated together. That reads somewhat more of the same days,
-- through the same (company_entity_id, day_date) index, and no additional days.
--
-- WHAT IS STILL LEFT TO THE WEEKLY FULL REBUILD: a day on which the company has
-- no source row left at all, because then nothing names the day.
--
-- Everything else in the function is 20261222001500's text, unchanged.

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
  --
  -- A COMPANY-DAY, NOT A COMPANY-LOCATION-DAY (20261229160000). A sync can move
  -- a day's sales from one location tag to another -- a location is mapped or
  -- renamed and the day is fetched again -- and it does that by deleting the old
  -- rows and inserting new ones. The old tag then has no row left to carry a
  -- `synced_at`, so a set keyed by location never names it, its rollup row
  -- survives, and the day is counted once under each name. Rebuilding the whole
  -- company-day is what makes a tag that left the day leave the rollup too.
  drop table if exists _silo_touched_sales;
  create temp table _silo_touched_sales on commit drop as
  select distinct s.company_entity_id, s.day_date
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
     where d.company_entity_id = t.company_entity_id
       and d.day_date          = t.day_date;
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
     -- DRIVEN from the touched days through (company_entity_id, day_date), not
     -- filtered above the table: every location of a touched day is re-read, and
     -- no other day is.
     join _silo_touched_sales t
       on t.company_entity_id = s.company_entity_id
      and t.day_date          = s.day_date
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

revoke all on function public.refresh_silo_daily_rollups() from public, anon, authenticated;
grant execute on function public.refresh_silo_daily_rollups() to service_role;

-- THE DAYS ALREADY COUNTED TWICE. Clearing this one watermark makes the next sync
-- rebuild `silo_sales_day` from its source in one pass, so no row has to be
-- named here and any other company in the same state is repaired with it. The
-- orders and product rollups keep theirs: they are right. Nothing in
-- `sales_by_day` is touched.
--
-- The rebuild lock comes BEFORE the row lock, in the order every other path takes
-- them (20261222013000).
select pg_advisory_xact_lock(hashtext('silo_rollup_rebuild'));
delete from public.silo_rollup_watermark where rollup = 'silo_sales_day';

insert into supabase_migrations.schema_migrations (version, name)
values ('20261229160000', 'sales_rollup_rebuilds_whole_days')
on conflict (version) do nothing;
