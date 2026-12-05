-- The run log must outlive the longest overdue window, or a long window is a
-- lie.
--
-- `silo_cron_watchdog()` pruned `silo_cron_runs` at a flat 30 days, chosen when
-- the widest window in the manifest was three hours. 20261205130000 adds a job
-- that runs ONCE A MONTH, with a 32-day window, and that combination cannot
-- work: the 3 January run row would be deleted on 2 February, `last_good`
-- would fall back to `silo_cron_jobs.created_at` -- always older than any
-- window -- and on 3 February every platform admin would be told the forecast
-- candidate run had stopped. It had not. It was waiting for the 3rd, correctly,
-- exactly as asked.
--
-- So the prune now keeps whatever the widest ACTIVE window needs, plus seven
-- days, and never less than the 30 days it kept before. Nothing has to be
-- remembered when a job is added: define a job with a 90-day window and the
-- log keeps 97 days by itself. The retention is derived from the thing it has
-- to support rather than set beside it and kept in step by hand.
--
-- Found in review of the PR that added the monthly job, before it ran once.
--
-- Everything else about the watchdog is unchanged and is restated here only
-- because this is a `create or replace`: it skips ITSELF in the lateness loop
-- (a watchdog cannot witness its own silence -- `verify_v2_schema.sql`, run
-- against production daily by `deployment-drift-check.yml`, which deliberately
-- stays on GitHub's clock, is what does), and it closes its own run row at the
-- END with the result rather than before the loop.

create or replace function public.silo_cron_watchdog()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r_job  record;
  r_adm  record;
  v_late jsonb := '[]'::jsonb;
  v_sent integer := 0;
  v_self uuid;
  v_keep interval;
begin
  -- Open its own run row. It is CLOSED AT THE END, with the result, so the row
  -- says what this tick did rather than that it started.
  v_self := public.silo_cron_run_start('silo_cron_watchdog');
  for r_job in
    select j.job_key,
           j.purpose,
           j.overdue_minutes,
           (select max(x.finished_at)
              from public.silo_cron_runs x
             where x.job_key = j.job_key
               and x.outcome in ('ok', 'skipped')) as last_good
      from public.silo_cron_jobs j
     where j.is_active
       -- Itself, by name. A watchdog cannot witness its own silence: if it does
       -- not run, nothing notices that it did not. Skipping itself says that
       -- limit out loud. What watches THIS one is verify_v2_schema.sql, run
       -- against production daily by deployment-drift-check.yml.
       and j.job_key <> 'silo_cron_watchdog'
     order by j.job_key
  loop
    -- A job whose first run has not happened yet is judged from when it was
    -- added, so a job that never ran once is caught as well as one that
    -- stopped.
    if coalesce(
         r_job.last_good,
         (select j2.created_at from public.silo_cron_jobs j2 where j2.job_key = r_job.job_key)
       ) < now() - make_interval(mins => r_job.overdue_minutes)
    then
      v_late := v_late || jsonb_build_object(
        'job_key', r_job.job_key,
        'last_good', r_job.last_good,
        'overdue_minutes', r_job.overdue_minutes
      );

      for r_adm in
        select pa.user_id, p.active_company_id
          from public.platform_admins pa
          join public.profiles p on p.id = pa.user_id
         where p.active_company_id is not null
      loop
        if public.silo_notify(
             r_adm.active_company_id,
             'cron_job_overdue',
             'A scheduled job has stopped running: ' || r_job.job_key,
             '/v2/backend.html',
             'silo_cron_jobs',
             null,
             r_adm.user_id,
             'warn',
             null,
             'cron_overdue:' || r_job.job_key || ':' || (now() at time zone 'UTC')::date::text
           ) is not null
        then
          v_sent := v_sent + 1;
        end if;
      end loop;
    end if;
  end loop;

  -- Keep the log at least as long as the widest window it has to answer, plus
  -- a week. Never shorter than the 30 days it kept before. THIS IS THE FIX: a
  -- prune shorter than a window turns a correctly silent monthly job into a
  -- false alarm, and does it only once a month, which is the hardest kind of
  -- bug to see.
  select greatest(
           interval '30 days',
           coalesce(make_interval(mins => max(j.overdue_minutes)), interval '0') + interval '7 days'
         )
    into v_keep
    from public.silo_cron_jobs j
   where j.is_active;

  delete from public.silo_cron_runs
   where started_at < now() - coalesce(v_keep, interval '30 days');

  if v_self is not null then
    perform public.silo_cron_run_finish(
      v_self, 'ok', jsonb_array_length(v_late),
      jsonb_build_object('self', true, 'late', v_late, 'notified', v_sent)
    );
  end if;

  return jsonb_build_object(
    'late', v_late,
    'notified', v_sent,
    -- Days, not an interval: `make_interval(mins => 46080)` prints as
    -- "768:00:00" and justify_interval would turn 30 days into "1 mon", whose
    -- length depends on the month. A number of days says the one thing worth
    -- reading without either trap.
    'kept_days', round(extract(epoch from v_keep) / 86400)
  );
end;
$$;

revoke all on function public.silo_cron_watchdog() from public, anon, authenticated;
