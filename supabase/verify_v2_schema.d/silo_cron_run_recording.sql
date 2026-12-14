-- ── Every scheduled job can say that it ran (20261214050000) ────────────────
-- The watchdog judges a job by the newest ok/skipped row in silo_cron_runs. A
-- job whose cron command neither goes through silo_cron_call_once /
-- silo_cron_run_sql nor records itself inside its body can never write one, so
-- it is reported as stopped forever while working perfectly -- which is what
-- happened to product_price_ref_refresh and product_cost_cache_refresh from
-- 2026-12-08, twice a day to every platform admin, for six days.
--
-- Checked here rather than only in a test because the cron command is live
-- state: cron.schedule is the only writer, a dashboard edit leaves no trace in
-- the repo, and a re-applied older migration could put a raw command back.
select
  case
    when to_regclass('public.silo_cron_jobs') is null
      then 'MISSING: silo_cron_jobs; the scheduler manifest is not applied'
    when to_regprocedure('public.silo_cron_run_sql(text, text)') is null
      then 'MISSING: silo_cron_run_sql (20261214050000 not applied); a job whose work is SQL records no run and the watchdog reports it as stopped every day'
    when has_function_privilege('anon', to_regprocedure('public.silo_cron_run_sql(text, text)'), 'execute')
      or has_function_privilege('authenticated', to_regprocedure('public.silo_cron_run_sql(text, text)'), 'execute')
      then 'CRITICAL — silo_cron_run_sql is callable from the browser. It executes its argument as the definer. Run: revoke all on function public.silo_cron_run_sql(text, text) from public, anon, authenticated;'
    when not exists (
      select 1 from pg_attribute a
       where a.attrelid = to_regclass('public.silo_cron_jobs')
         and a.attname = 'records_itself' and a.attnum > 0 and not a.attisdropped)
      then 'MISSING: silo_cron_jobs.records_itself (20261214050000 not applied whole)'
    when pg_get_functiondef(to_regprocedure('public.silo_cron_define(text, text, text, text, integer)'))
         not like '%silo_cron_run_sql%'
      then 'BROKEN: silo_cron_define no longer wraps a plain-SQL command, so the next job defined that way is reported as stopped from the day it is added'
    when pg_get_functiondef(to_regprocedure('public.silo_cron_watchdog()')) like '%(now() at time zone ''UTC'')::date::text%'
      then 'BROKEN: silo_cron_watchdog keys its notification on today''s date again; one ongoing failure becomes one bell item a day'
    else coalesce((xpath('/row/s/text()', query_to_xml($dyn$
      select coalesce(
        -- A plain reference to cron.job resolves at PLAN time, so the whole
        -- check is wrapped rather than written inline.
        (select 'CRITICAL — a scheduled job cannot record that it ran, so the watchdog will report it as stopped every day while it works: '
                || string_agg(j.job_key, ', ' order by j.job_key)
           from public.silo_cron_jobs j
           join cron.job c on c.jobname = j.job_key
          where j.is_active
            and not j.records_itself
            and coalesce(c.command, '') !~ 'silo_cron_(call_once|run_sql)'),
        (select 'BROKEN: a job whose body does its own bookkeeping is wrapped in silo_cron_run_sql, so the outer row always says ok and the watchdog reads that instead: '
                || string_agg(j.job_key, ', ' order by j.job_key)
           from public.silo_cron_jobs j
           join cron.job c on c.jobname = j.job_key
          where j.is_active
            and j.records_itself
            and coalesce(c.command, '') ~ 'silo_cron_run_sql'),
        'OK: every scheduled job can record its own run (20261214050000)') as s
    $dyn$, false, true, '')))[1]::text, 'OK: every scheduled job can record its own run (20261214050000)')
  end as silo_cron_run_recording_check;
