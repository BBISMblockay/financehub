-- ── The sales rollup rebuilds a company's whole day (20261229160000) ──────────
-- Keyed by location, a day whose sales moved to another location tag keeps the
-- old tag's row and is counted twice in every report that sums the day.
select 'sales rollup rebuilds whole days' as check_name,
  case
    when to_regprocedure('public.refresh_silo_daily_rollups()') is null
      then 'MISSING — refresh_silo_daily_rollups() is gone, so no daily rollup is rebuilt'
    when coalesce(position('select distinct s.company_entity_id, s.day_date' in
            pg_get_functiondef(to_regprocedure('public.refresh_silo_daily_rollups()'))), 0) = 0
      or coalesce(position('t.location_tag' in
            pg_get_functiondef(to_regprocedure('public.refresh_silo_daily_rollups()'))), 0) > 0
      then 'BROKEN — the sales rollup is keyed by location again: a day re-fetched under a new location is counted under both; run 20261229160000'
    else 'ok'
  end as status;
