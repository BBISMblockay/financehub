-- ── Today, the business cycle (20261214235000) ──
-- The hand-offs are declared SELECTs run as the reader; only a migration may write
-- them. Reads catalogs only: a plain table reference resolves at PLAN time and
-- would abort this file between a merge and its apply.
select
  case
    when to_regclass('public.silo_area_handoffs') is null
      then 'MISSING: silo_area_handoffs (20261214235000 not applied)'
    when not (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.silo_area_handoffs'))
      then 'BROKEN: silo_area_handoffs has RLS off'
    when exists (select 1 from pg_policy p where p.polrelid = to_regclass('public.silo_area_handoffs') and p.polcmd <> 'r')
      then 'BROKEN: a write policy on silo_area_handoffs'
    when has_table_privilege('authenticated', to_regclass('public.silo_area_handoffs'), 'insert')
      or has_table_privilege('authenticated', to_regclass('public.silo_area_handoffs'), 'update')
      or has_table_privilege('authenticated', to_regclass('public.silo_area_handoffs'), 'delete')
      then 'BROKEN: authenticated can write silo_area_handoffs -- a hand-off query runs on every reader''s page'
    when has_table_privilege('anon', to_regclass('public.silo_area_handoffs'), 'select')
      then 'BROKEN: anon can read silo_area_handoffs'
    when not exists (select 1 from pg_constraint k
                      where k.conrelid = to_regclass('public.silo_area_handoffs') and k.conname = 'silo_area_handoffs_query_shape')
      then 'BROKEN: silo_area_handoffs lost its query guard'
    else 'ok'
  end as silo_area_handoffs;
