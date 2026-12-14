-- ── A scheduled job's own HTTP timeout (20261214180000) ─────────────────────
-- shopify_live_refresh rebuilds a whole day inside one call, which can outlast
-- the 25s every other job is capped at. The rebuild finishes either way, but a
-- caller that hung up records status 0, so a working run is logged as an error
-- and the watchdog reads that. The limit lives in the manifest and reaches
-- silo_cron_http through a transaction-local setting; if either half goes, the
-- cap silently falls back to 25s and the false errors return.
select
  case
    when to_regclass('public.silo_cron_jobs') is null
      then 'MISSING: silo_cron_jobs; the scheduler manifest is not applied'
    when not exists (
      select 1 from pg_attribute a
       where a.attrelid = to_regclass('public.silo_cron_jobs')
         and a.attname = 'timeout_ms' and a.attnum > 0 and not a.attisdropped)
      then 'MISSING: silo_cron_jobs.timeout_ms (20261214180000 not applied); every job is capped at 25s and a long run is logged as an error'
    when pg_get_functiondef(to_regprocedure('public.silo_cron_call_once(text, text, jsonb)'))
         not like '%silo.cron_timeout_ms%'
      then 'BROKEN: silo_cron_call_once no longer publishes the job''s timeout, so silo_cron_jobs.timeout_ms does nothing'
    when pg_get_functiondef(to_regprocedure('public.silo_cron_http(text, jsonb, jsonb)'))
         not like '%silo.cron_timeout_ms%'
      then 'BROKEN: silo_cron_http no longer reads the job''s timeout, so every call is capped at 25s again'
    when pg_get_functiondef(to_regprocedure('public.silo_cron_http(text, jsonb, jsonb)'))
         not like '%least(greatest(v_timeout%'
      then 'BROKEN: silo_cron_http no longer clamps the timeout it was handed; a worker can be held for as long as the setting says'
    else 'OK: a scheduled job can carry its own HTTP timeout (20261214180000)'
  end as silo_cron_timeout_check;
