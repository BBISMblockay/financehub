-- ── Today, watch or not (20261215120000) ──
-- Offers are read-only to readers; start/stop are admin-gated definers that
-- anon cannot call; pauses are personal rows whose date alone changes.
-- Reads catalogs only.
select
  case
    when to_regclass('public.silo_today_watch_offers') is null or to_regclass('public.silo_today_watch_mutes') is null
      then 'MISSING: silo_today_watch tables (20261215120000 not applied)'
    when not (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.silo_today_watch_offers'))
      or not (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.silo_today_watch_mutes'))
      then 'BROKEN: silo_today_watch tables have RLS off'
    when has_table_privilege('authenticated', to_regclass('public.silo_today_watch_offers'), 'insert')
      or has_table_privilege('authenticated', to_regclass('public.silo_today_watch_offers'), 'update')
      then 'BROKEN: a reader can write watcher offers -- their SQL runs on every Today'
    when has_table_privilege('anon', to_regclass('public.silo_today_watch_mutes'), 'select')
      or has_table_privilege('anon', to_regclass('public.silo_today_watch_offers'), 'select')
      then 'BROKEN: anon can read Today watch tables'
    when has_column_privilege('authenticated', to_regclass('public.silo_today_watch_mutes'), 'check_key', 'update')
      then 'BROKEN: a pause can be re-pointed at another check'
    when to_regprocedure('public.silo_today_watch_start(text)') is null or to_regprocedure('public.silo_today_watch_stop(text)') is null
      then 'MISSING: silo_today_watch_start/stop'
    when has_function_privilege('anon', to_regprocedure('public.silo_today_watch_start(text)'), 'execute')
      or has_function_privilege('anon', to_regprocedure('public.silo_today_watch_stop(text)'), 'execute')
      then 'BROKEN: anon can start or stop a watch'
    else 'ok'
  end as silo_today_watch;
