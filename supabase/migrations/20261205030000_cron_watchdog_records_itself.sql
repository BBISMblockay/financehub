-- The watchdog was the one job it could not see.
--
-- 20261205020000 gave every job a run row through silo_cron_call_once, but the
-- watchdog's own cron entry calls silo_cron_watchdog() directly, so it wrote
-- none. It is still a row in silo_cron_jobs with overdue_minutes 180, so at
-- 02:07 UTC on 2026-12-05 -- three hours after the manifest row was created --
-- it was about to bell every platform admin that `silo_cron_watchdog` had
-- stopped running. It had run, on the minute, every hour.
--
-- A monitor that cries wolf about itself teaches people to ignore it, which is
-- the one thing a monitor must never do. The fix is for the watchdog to record
-- its own run like everything else.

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
  -- The watchdog records its OWN run, FIRST, and closes it before looking at
  -- anything else.
  --
  -- Why first and not last: its cron entry calls this function directly rather
  -- than through silo_cron_call_once, so it wrote no run row at all -- and it
  -- is in silo_cron_jobs like every other job, with an overdue window of its
  -- own. Three hours after the migration landed it would have found ITSELF
  -- silent and belled every platform admin about the one job that was
  -- demonstrably working. Measured on production 2026-12-05: the 02:07 run was
  -- due to do exactly that, and nothing else was late.
  --
  -- Closing the row before the loop is what keeps the first run after this
  -- migration quiet too: the job is alive, and it is alive now, not once the
  -- next hour proves it.
  v_self := public.silo_cron_run_start('silo_cron_watchdog');
  if v_self is not null then
    perform public.silo_cron_run_finish(v_self, 'ok', 0, jsonb_build_object('self', true));
  end if;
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
