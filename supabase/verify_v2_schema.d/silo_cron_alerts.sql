-- ── Job alerts follow the schedule and clear (20261222190000) ───────────────
select
  case
    when to_regprocedure('public.silo_cron_next_turn(text, timestamptz)') is null
      then 'MISSING: silo_cron_next_turn (20261222190000 not applied); a weekly job is reported as stopped before its first turn'
    when has_function_privilege('anon', to_regprocedure('public.silo_cron_next_turn(text, timestamptz)'), 'execute')
      or has_function_privilege('authenticated', to_regprocedure('public.silo_cron_next_turn(text, timestamptz)'), 'execute')
      then 'BROKEN: silo_cron_next_turn is callable from the browser'
    when pg_get_functiondef(to_regprocedure('public.silo_cron_watchdog()')) not like '%silo_cron_next_turn%'
      then 'BROKEN: silo_cron_watchdog no longer reads the schedule; a job is called late before its turn'
    when pg_get_functiondef(to_regprocedure('public.silo_cron_watchdog()')) not like '%resolved_at = now()%'
      then 'BROKEN: silo_cron_watchdog no longer clears alerts for jobs that recovered'
    when pg_get_viewdef(to_regclass('public.silo_notifications_v')) not like '%resolved_at IS NULL%'
      then 'BROKEN: silo_notifications_v lists resolved alerts again. Re-apply 20261222190000'
    when not coalesce((select 'security_invoker=true' = any (c.reloptions) from pg_class c
                        where c.oid = to_regclass('public.silo_notifications_v')), false)
      then 'CRITICAL: silo_notifications_v is not security_invoker; it would show other people''s notifications'
    -- Wrapped because the function resolves at PLAN time before the apply.
    else coalesce((xpath('/row/s/text()', query_to_xml($dyn$
      select coalesce(
        (select 'WARN: the watchdog cannot read these schedules and judges them by window alone: '
                || string_agg(j.job_key, ', ' order by j.job_key)
           from public.silo_cron_jobs j
          where j.is_active and public.silo_cron_next_turn(j.schedule, now()) is null),
        'ok') as s
    $dyn$, false, true, '')))[1]::text, 'ok')
  end as silo_cron_alerts_check;
