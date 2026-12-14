-- ── Today, loops inside loops (20261214100000) ──
-- The loops are declared SELECTs run as the reader; only a migration may write
-- them. Reads catalogs only: a plain table reference resolves at PLAN time and
-- would abort this file between a merge and its apply.
select
  case
    when to_regclass('public.silo_area_loops') is null
      then 'MISSING: silo_area_loops (20261214100000 not applied)'
    when not (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.silo_area_loops'))
      then 'BROKEN: silo_area_loops has RLS off'
    when exists (select 1 from pg_policy p where p.polrelid = to_regclass('public.silo_area_loops') and p.polcmd <> 'r')
      then 'BROKEN: a write policy on silo_area_loops'
    when has_table_privilege('authenticated', to_regclass('public.silo_area_loops'), 'insert')
      or has_table_privilege('authenticated', to_regclass('public.silo_area_loops'), 'update')
      or has_table_privilege('authenticated', to_regclass('public.silo_area_loops'), 'delete')
      then 'BROKEN: authenticated can write silo_area_loops -- a loop query runs on every reader''s page'
    when has_table_privilege('anon', to_regclass('public.silo_area_loops'), 'select')
      then 'BROKEN: anon can read silo_area_loops'
    when not exists (select 1 from pg_constraint k
                      where k.conrelid = to_regclass('public.silo_area_loops') and k.conname = 'silo_area_loops_items_shape')
      or not exists (select 1 from pg_constraint k
                      where k.conrelid = to_regclass('public.silo_area_loops') and k.conname = 'silo_area_loops_stages_shape')
      then 'BROKEN: silo_area_loops lost its query guard'
    else 'ok'
  end as silo_area_loops;
