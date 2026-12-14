-- ── Today, live figures (20261214160000) ──
-- The pulses are declared SELECTs run as the reader; only a migration may write
-- them. Reads catalogs only: a plain table reference resolves at PLAN time and
-- would abort this file between a merge and its apply.
select
  case
    when to_regclass('public.silo_today_pulses') is null
      then 'MISSING: silo_today_pulses (20261214160000 not applied)'
    when not (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.silo_today_pulses'))
      then 'BROKEN: silo_today_pulses has RLS off'
    when exists (select 1 from pg_policy p where p.polrelid = to_regclass('public.silo_today_pulses') and p.polcmd <> 'r')
      then 'BROKEN: a write policy on silo_today_pulses'
    when has_table_privilege('authenticated', to_regclass('public.silo_today_pulses'), 'insert')
      or has_table_privilege('authenticated', to_regclass('public.silo_today_pulses'), 'update')
      or has_table_privilege('authenticated', to_regclass('public.silo_today_pulses'), 'delete')
      then 'BROKEN: authenticated can write silo_today_pulses -- a pulse query runs on every reader''s page'
    when has_table_privilege('anon', to_regclass('public.silo_today_pulses'), 'select')
      then 'BROKEN: anon can read silo_today_pulses'
    when not exists (select 1 from pg_constraint k
                      where k.conrelid = to_regclass('public.silo_today_pulses') and k.conname = 'silo_today_pulses_query_shape')
      then 'BROKEN: silo_today_pulses lost its query guard'
    else 'ok'
  end as silo_today_pulses;
