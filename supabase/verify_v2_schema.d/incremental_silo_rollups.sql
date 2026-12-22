-- ── The SILO daily rollups rebuild by day, not from scratch (20261222001500) ──
-- A rebuild that goes back to "delete everything and re-aggregate all of
-- history" does not break a number -- it quietly spends the instance's whole IO
-- budget every two hours, which is what 2026-12-21 looked like from a browser.
-- So the bounds are checked here, where losing one turns the drift check red.
select 'incremental silo rollups' as check_name,
  case
    when to_regclass('public.silo_rollup_watermark') is null
      then 'MISSING — run 20261222001500; without the watermark every sync rebuilds all of history'
    when to_regprocedure('public.rebuild_silo_rollups_full()') is null
      then 'MISSING — the full rebuild is gone, so a deleted day can never be repaired'
    when has_table_privilege('authenticated', 'public.silo_rollup_watermark', 'UPDATE')
      then 'BROKEN — authenticated can move the watermark, which decides what every rollup re-reads'
    when has_function_privilege('authenticated', 'public.rebuild_silo_rollups_full()', 'EXECUTE')
      then 'BROKEN — authenticated can run the full rebuild; revoke it (it rewrites every company''s rows)'
    when coalesce(position('silo_rollup_watermark' in
            pg_get_functiondef(to_regprocedure('public.refresh_silo_daily_rollups()'))), 0) = 0
      then 'BROKEN — refresh_silo_daily_rollups() no longer reads or writes a watermark, so it is rebuilding every company''s whole history on every sync'
    when coalesce(position('silo_rollup_watermark' in
            pg_get_functiondef(to_regprocedure('public.refresh_silo_product_day()'))), 0) = 0
      then 'BROKEN — refresh_silo_product_day() is back to rewriting all 874k rows on every sync'
    when coalesce(position('exists (select 1 from scoped s' in
            pg_get_functiondef(to_regprocedure('public.refresh_silo_daily_rollups()'))), 0) = 0
      then 'BROKEN — the order-lines aggregate is unbounded again: every one of 3.2M lines read to add one day'
    when coalesce(position('then v_sales_wm := null' in
            pg_get_functiondef(to_regprocedure('public.refresh_silo_daily_rollups()'))), 0) = 0
      then 'BROKEN — the never-built guard is gone, so clearing a rollup leaves it permanently partial'
    when coalesce(position('from _silo_touched_orders d' in
            pg_get_functiondef(to_regprocedure('public.refresh_silo_daily_rollups()'))), 0) = 0
      then 'BROKEN — the orders read is no longer driven from the touched days: a filter above a materialized CTE is a fence, and every sync then spools all 1.1M orders'
    when coalesce(position('source_fingerprint' in
            pg_get_functiondef(to_regprocedure('public.refresh_silo_product_day()'))), 0) = 0
      then 'BROKEN — a retitled SKU no longer forces a full product copy, so Top Products shows the new title for recent days and the old one for older days'
    when coalesce(position('pm.updated_at >' in
            pg_get_functiondef(to_regprocedure('public.refresh_silo_product_day()'))), 0) > 0
      then 'BROKEN — the title guard is back on a timestamp; the catalog sync restamps every row every run, so the product copy is never incremental'
    when coalesce(position('pg_advisory_xact_lock' in
            pg_get_functiondef(to_regprocedure('public.rebuild_silo_rollups_full()'))), 0) = 0
      -- Both positions, or the comparison is against a 0 that means "absent".
      or (coalesce(position('delete from public.silo_rollup_watermark' in
            pg_get_functiondef(to_regprocedure('public.rebuild_silo_rollups_full()'))), 0) > 0
        and coalesce(position('pg_advisory_xact_lock' in
            pg_get_functiondef(to_regprocedure('public.rebuild_silo_rollups_full()'))), 0)
          > coalesce(position('delete from public.silo_rollup_watermark' in
            pg_get_functiondef(to_regprocedure('public.rebuild_silo_rollups_full()'))), 0))
      then 'MISSING — run 20261222013000; the weekly rebuild locks in the opposite order to an incremental run and the two deadlock'
    when coalesce(position('pg_advisory_xact_lock' in
            pg_get_functiondef(to_regprocedure('public.refresh_silo_daily_rollups()'))), 0) = 0
      then 'BROKEN — two rebuilds can run together again, and the one that loses fails its sync on the rollup''s unique key'
    when coalesce(position('join _silo_touched_sales t' in
            pg_get_functiondef(to_regprocedure('public.refresh_silo_daily_rollups()'))), 0) = 0
      then 'BROKEN — the sales insert is no longer driven from the touched keys, so every run scans all 1.6M sales_by_day rows'
    when not has_function_privilege('service_role', 'public.rebuild_silo_rollups_full()', 'EXECUTE')
      then 'BROKEN — service_role cannot run the repair the runbook tells people to run after a backfill'
    when (select count(*) from cron.job where jobname = 'silo_rollups_full_rebuild') = 0
      then 'BROKEN — the weekly full rebuild is not scheduled; a deleted day or a backdated edit would stay in a rollup for ever'
    else 'ok'
  end as status;
