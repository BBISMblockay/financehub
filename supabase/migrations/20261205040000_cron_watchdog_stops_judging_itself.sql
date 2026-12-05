-- The watchdog stops judging itself, and stops pretending to be fresh.
--
-- 20261205030000 stopped the watchdog belling every platform admin about its
-- own silence, by having it record its own run. That worked, but it worked for
-- the wrong reason: the run was CLOSED before the lateness loop, so the
-- watchdog's own `last_good` was always `now()`. It could never be reported as
-- stopped -- not because anything proved it was alive, but because the row it
-- had just written said so. That is the same blindness as before, only harder
-- to see, and a monitor whose health is self-asserted is not monitored.
--
-- So, two changes:
--
--   * The self-run is closed at the END, with the result, like every other
--     job's row. The row now describes a tick that finished.
--   * The lateness loop SKIPS silo_cron_watchdog by name. A watchdog cannot
--     witness its own silence, and the honest thing is to say so in the one
--     place that would otherwise fake it.
--
-- What does witness it is outside the database's own clock:
-- `verify_v2_schema.sql` fails BROKEN when the newest silo_cron_watchdog run is
-- older than its overdue window, and `deployment-drift-check.yml` runs that
-- against production every day and on every push under `supabase/`. A watchdog
-- that stopped therefore turns a check red instead of going quiet.
--
-- 20261205030000 was applied to production by hand on 2026-12-05, ahead of the
-- 02:07 UTC run that would have sent the false alarm, so the merge that carries
-- this PR skips that version. This file is how the correction reaches
-- production at all.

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
       -- Itself, by name, and this is the actual fix. A watchdog cannot
       -- witness its own silence: if it does not run, nothing notices that it
       -- did not. Skipping itself says that limit out loud. What watches THIS
       -- one is verify_v2_schema.sql, run against production daily by
       -- deployment-drift-check.yml.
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

  -- Keep the log readable. 30 days is far more than any limit above and keeps
  -- the table small enough to query without an index scan mattering.
  delete from public.silo_cron_runs
   where started_at < now() - interval '30 days';

  if v_self is not null then
    perform public.silo_cron_run_finish(
      v_self, 'ok', jsonb_array_length(v_late),
      jsonb_build_object('self', true, 'late', v_late, 'notified', v_sent)
    );
  end if;

  return jsonb_build_object('late', v_late, 'notified', v_sent);
end;
$$;

-- `create or replace` keeps the grants, but Supabase's default privileges are
-- the reason this line exists at all: state it rather than rely on inheritance.
revoke all on function public.silo_cron_watchdog() from public, anon, authenticated;
