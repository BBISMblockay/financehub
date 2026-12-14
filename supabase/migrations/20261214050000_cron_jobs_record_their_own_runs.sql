-- A scheduled job that runs inside the database records its run, and one
-- ongoing failure is one bell item.
--
-- WHAT WENT WRONG
--
-- Every platform admin was told, twice a day, that two jobs had "stopped
-- running":
--
--   product_price_ref_refresh   (40 9 * * *, since 2026-12-08)
--   product_cost_cache_refresh  (50 9 * * *, since 2026-12-08)
--
-- Both ran. Both succeeded, every single day -- `cron.job_run_details` shows
-- six and five consecutive `succeeded` ticks for them in the seven days to
-- 2026-12-13, and `silo_cron_runs` holds ZERO rows for either. That gap is the
-- whole bug, and it is structural, not a typo:
--
--   * `silo_cron_watchdog()` judges a job by the newest `ok`/`skipped` row in
--     `silo_cron_runs`, falling back to `silo_cron_jobs.created_at`.
--   * A row only gets written by `silo_cron_call_once()` -- the helper for a
--     job whose work is an edge function call.
--   * A job whose work is plain SQL was scheduled with that SQL as its cron
--     command (`select public.product_cost_cache_warm_all();`). Nothing in that
--     path writes a run row, so `last_good` is forever null and the job is
--     permanently, incurably overdue.
--
-- Both migrations that did this said in their own comments that they went
-- through `silo_cron_define` "so the cron watchdog reports a rebuild that
-- stops". They were defining a job the watchdog could only ever report as
-- stopped. The manifest row and the cron entry were right; the one thing
-- missing was the record of a run, and nothing refused a job that could not
-- make one.
--
-- So, three changes, in the order they matter:
--
--   1. `silo_cron_run_sql(job_key, sql)` runs a job whose work is SQL and
--      records it -- `ok`, or `error` with the sqlstate, which is also the
--      first time a SQL job's FAILURE is visible at all (today it raises into
--      `cron.job_run_details`, which nothing reads and no bell watches).
--   2. `silo_cron_define` WRAPS any command that does not record itself, so
--      the next job defined with plain SQL is reported correctly without
--      anybody remembering this. Being generic is the point: the fault was not
--      these two jobs, it was that a job could be defined with no way to say it
--      had run.
--   3. The watchdog's event key stops carrying today's date and carries the
--      STALL instead (the job's last good run, or `never`). A failure that goes
--      on for a week is then one bell item, not seven: the key does not change
--      until the job runs well again, and `silo_notify`'s unique index
--      collapses every repeat onto the first. A fresh item still arrives for a
--      NEW stall, because a good run moves the key.
--
-- Nothing here is specific to any company or to these two jobs.

-- ── 1. A job that records its own run says so ───────────────────────────────
-- Two jobs do their own bookkeeping inside their body: silo_cron_watchdog
-- (which must, because it is the thing that would otherwise report itself) and
-- silo_routines_tick. Wrapping those would open a second run row around the one
-- they write, and the outer row -- always 'ok', because the body swallows its
-- own errors -- would be what the watchdog reads. So the manifest carries the
-- fact, and the flag is STICKY: once true it stays true, because the migration
-- that defines such a job calls the five-argument silo_cron_define and must not
-- silently clear it on re-apply.
alter table public.silo_cron_jobs
  add column if not exists records_itself boolean not null default false;

comment on column public.silo_cron_jobs.records_itself is
  'True when the job body itself calls silo_cron_run_start/finish. silo_cron_define then leaves its command alone instead of wrapping it in silo_cron_run_sql. Sticky: never set back to false by define.';

update public.silo_cron_jobs
   set records_itself = true
 where job_key in ('silo_cron_watchdog', 'silo_routines_due')
   and not records_itself;

-- ── 2. Running a SQL job and recording what happened ────────────────────────
-- The argument carries no new authority: pg_cron already ran this exact SQL as
-- the same role, from a command string in cron.job that only a migration
-- writes. What is new is that the run is recorded either way -- so a rebuild
-- that starts failing is reported by the watchdog within its own window,
-- instead of raising into a log nothing reads.
--
-- A failure is caught, not re-raised, and it HAS to be: pg_cron runs each job in
-- its own transaction, so re-raising would roll back the run row and the finish
-- update along with the work and leave nothing to report. The cost is that
-- pg_cron's own log now records the tick as `succeeded` where a raw command
-- would have been `failed` -- so from here on, silo_cron_runs is where a SQL
-- job's failure is, and cron.job_run_details is not.
create or replace function public.silo_cron_run_sql(p_job_key text, p_sql text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_run uuid := public.silo_cron_run_start(p_job_key);
begin
  -- Switched off in the manifest. Same answer as every other job: nothing runs.
  if v_run is null then return jsonb_build_object('skipped', 'inactive'); end if;

  begin
    execute p_sql;
  exception when others then
    perform public.silo_cron_run_finish(
      v_run, 'error', 0,
      jsonb_build_object('sqlstate', sqlstate, 'message', left(coalesce(sqlerrm, ''), 500))
    );
    return jsonb_build_object('outcome', 'error', 'sqlstate', sqlstate);
  end;

  perform public.silo_cron_run_finish(
    v_run, 'ok', 1, jsonb_build_object('sql', left(coalesce(p_sql, ''), 200))
  );
  return jsonb_build_object('outcome', 'ok');
end;
$$;

revoke all on function public.silo_cron_run_sql(text, text) from public, anon, authenticated;

-- ── 3. Defining a job that cannot say it ran is no longer possible ──────────
-- Everything else about define is unchanged and restated only because this is a
-- `create or replace`.
create or replace function public.silo_cron_define(
  p_job_key         text,
  p_purpose         text,
  p_schedule        text,
  p_command         text,
  p_overdue_minutes integer
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_command text := p_command;
  v_records boolean;
begin
  insert into public.silo_cron_jobs (job_key, purpose, schedule, overdue_minutes)
  values (p_job_key, p_purpose, p_schedule, p_overdue_minutes)
  on conflict (job_key) do update
    set purpose         = excluded.purpose,
        schedule        = excluded.schedule,
        overdue_minutes = excluded.overdue_minutes,
        updated_at      = now();

  select j.records_itself into v_records
    from public.silo_cron_jobs j where j.job_key = p_job_key;

  -- A command that goes through one of the two helpers already writes a run
  -- row, and a job flagged as doing its own bookkeeping writes one inside its
  -- body. Anything else is plain SQL, and is wrapped so that it does -- which
  -- is what the watchdog reads, and the only reason a job can be reported as
  -- stopped at all.
  if coalesce(v_records, false) = false
     and coalesce(v_command, '') !~ 'silo_cron_(call_once|run_sql)'
  then
    v_command := format('select public.silo_cron_run_sql(%L, %L);', p_job_key, p_command);
  end if;

  perform cron.schedule(p_job_key, p_schedule, v_command);
end;
$$;

revoke all on function public.silo_cron_define(text, text, text, text, integer) from public, anon, authenticated;

-- ── 4. The two jobs that were being reported as stopped ─────────────────────
-- Defined again with the SAME arguments their own migrations use, so the wrap
-- above is what changes their cron command, and re-applying either of those
-- files produces exactly this.
select public.silo_cron_define(
  'product_price_ref_refresh',
  'Recomputes the ticket price per SKU that the cost-above-price guard judges against',
  '40 9 * * *',
  'select public.refresh_product_price_ref();',
  1560
);

select public.silo_cron_define(
  'product_cost_cache_refresh',
  'Rebuilds the resolved product cost cache the Margin page reads',
  '50 9 * * *',
  'select public.product_cost_cache_warm_all();',
  1560
);

-- ── 5. What already ran, taken from the scheduler's own log ─────────────────
-- Without this the two jobs above stay overdue until their next 09:40/09:50
-- tick, and the watchdog raises one more item for a job that has been working
-- all along. pg_cron recorded every one of those ticks; this reads the newest
-- success and writes the run row that was never written, for ANY active job
-- that has no run row at all. Idempotent: once a job has a row of its own this
-- inserts nothing.
do $$
begin
  if to_regclass('cron.job_run_details') is not null then
    insert into public.silo_cron_runs (job_key, started_at, finished_at, outcome, steps, detail)
    select j.job_key, d.start_time, d.end_time, 'ok', 1,
           jsonb_build_object('backfilled', true, 'source', 'cron.job_run_details')
      from public.silo_cron_jobs j
      cross join lateral (
        select r.start_time, r.end_time
          from cron.job_run_details r
          join cron.job c on c.jobid = r.jobid
         where c.jobname = j.job_key
           and r.status = 'succeeded'
           and r.end_time > now() - interval '30 days'
         order by r.end_time desc
         limit 1
      ) d
     where j.is_active
       and not exists (select 1 from public.silo_cron_runs x where x.job_key = j.job_key);
  end if;
end $$;

-- ── 6. One ongoing failure is one bell item ─────────────────────────────────
-- The only change to the watchdog is the event key. Everything else is restated
-- because this is a `create or replace`: it skips ITSELF in the lateness loop (a
-- watchdog cannot witness its own silence -- verify_v2_schema.sql, run against
-- production daily by deployment-drift-check.yml, is what does), it closes its
-- own run row at the END with the result, and it keeps the run log at least as
-- long as the widest active overdue window plus a week.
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
             -- THE STALL, not the day. While the job stays broken its last good
             -- run does not move, so this key does not move either and every
             -- later tick collapses onto the first item. A job that recovers
             -- and stalls again has a new last good run, so that is a new item,
             -- which is the one case worth telling somebody about twice.
             'cron_overdue:' || r_job.job_key || ':' ||
               coalesce(to_char(r_job.last_good at time zone 'UTC', 'YYYYMMDDHH24MISS'), 'never')
           ) is not null
        then
          v_sent := v_sent + 1;
        end if;
      end loop;
    end if;
  end loop;

  -- Keep the log at least as long as the widest window it has to answer, plus
  -- a week. Never shorter than the 30 days it kept before: a prune shorter than
  -- a window turns a correctly silent monthly job into a false alarm, and does
  -- it only once a month, which is the hardest kind of bug to see.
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
