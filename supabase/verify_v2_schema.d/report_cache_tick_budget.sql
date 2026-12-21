-- ── The report warm loop's bounds (20261221230000) ──
-- One callable signature (pg_cron calls it with no arguments), bounded
-- defaults, and no client role able to call it. Reads catalogs only.
select
  case
    -- `> 1`, not `<> 1`: at zero the honest answer is the MISSING branch below,
    -- and a CASE stops at its first match.
    when (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname = 'silo_report_cache_tick') > 1
      then 'BROKEN: silo_report_cache_tick has ' ||
           (select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'silo_report_cache_tick') ||
           ' signatures -- pg_cron calls it with no arguments, so more than one is an ambiguous call every minute'
    when to_regprocedure('public.silo_report_cache_tick(integer, integer, integer)') is null
      then 'MISSING: silo_report_cache_tick(integer, integer, integer) (20261221230000 not applied)'
    when has_function_privilege('anon', 'public.silo_report_cache_tick(integer, integer, integer)', 'execute')
      or has_function_privilege('authenticated', 'public.silo_report_cache_tick(integer, integer, integer)', 'execute')
      then 'BROKEN: a client role can run the warm loop -- it impersonates whoever asked for each entry'
    when (select pg_get_functiondef(to_regprocedure('public.silo_report_cache_tick(integer, integer, integer)')))
           not like '%p_budget_seconds integer DEFAULT 12%'
      then 'BROKEN: the warm loop''s budget is not 12 seconds -- it runs every minute and holds the instance while it runs'
    when (select pg_get_functiondef(to_regprocedure('public.silo_report_cache_tick(integer, integer, integer)')))
           not like '%interval ''2 days''%'
      then 'BROKEN: the warm loop is recomputing boards nobody has opened -- the 2-day want window is gone'
    when (select pg_get_functiondef(to_regprocedure('public.silo_report_cache_tick(integer, integer, integer)')))
           not like '%j.duration_ms / 1000.0%'
      then 'BROKEN: the warm loop starts an entry without pricing it against the budget left'
    -- NOT CHECKED HERE: that the scheduler's command still sets the timeout
    -- ahead of the tick, which is where the ceiling actually lives. A fragment
    -- in this file may not read a ROW -- a plain table reference resolves at
    -- PLAN time and aborts the whole file between a merge and its apply -- so
    -- `cron.job` is out of reach. The suite pins it instead.
    else 'ok: report cache tick is bounded'
  end as report_cache_tick_budget;
