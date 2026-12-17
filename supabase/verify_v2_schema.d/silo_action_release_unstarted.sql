-- ── A card stopped before its run is released (20261217013000) ──
-- Catalog reads only: a plain table reference resolves at PLAN time.
select
  case
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                      where n.nspname = 'public' and p.proname = 'silo_action_release_unstarted')
      then 'MISSING: silo_action_release_unstarted (20261217013000 not applied) -- a send refused before it started blocks every retry of the same message'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                      where n.nspname = 'public' and p.proname = 'silo_action_run_start'
                        and pg_get_functiondef(p.oid) like '%not_open%')
      then 'BROKEN: silo_action_run_start does not refuse a released card (20261217013000)'
    when has_function_privilege('anon', 'public.silo_action_release_unstarted(uuid, text)', 'execute')
      then 'CRITICAL: anon may release action cards'
    else 'ok'
  end as silo_action_release_unstarted;
