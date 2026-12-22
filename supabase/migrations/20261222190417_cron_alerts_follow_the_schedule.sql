-- A job is late only by its own schedule, and an alert goes when it stops being
-- true.
--
-- Blake, 2026-12-22, looking at the bell: "this feed annoying me if its even
-- right". It was wrong three ways, all measured on production that day:
--
--   * silo_rollups_full_rebuild runs on Sundays and was added on a Tuesday with
--     a 180 minute window. The watchdog compared that window with the age of the
--     job and nothing else, so it reported a job that had missed no turn, and
--     would have again three hours after every good Sunday.
--   * The same stall was told twice to one person: silo_notify's unique key
--     includes the workspace, and the admin had switched workspace.
--   * Nothing ever took an alert down. silo_build_run had recovered at 17:20 and
--     six false alarms from 8 December were still on the list.

-- 1. When a schedule next fires -----------------------------------------------
-- One cron field as the set of values it allows, or NULL if it is not one.
create or replace function public.silo_cron_field(
  p_field text, p_lo integer, p_hi integer, p_names text[] default null
)
returns integer[]
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_part text;
  v_base text;
  v_step integer;
  v_from integer;
  v_to   integer;
  v_out  integer[] := '{}';
  i      integer;
begin
  foreach v_part in array string_to_array(lower(p_field), ',') loop
    if p_names is not null then
      for i in 1 .. array_length(p_names, 1) loop
        v_part := replace(v_part, p_names[i], (p_lo + i - 1)::text);
      end loop;
    end if;
    if v_part !~ '^([*]|[0-9]+-[0-9]+)/[0-9]+$' and v_part !~ '^([*]|[0-9]+(-[0-9]+)?)$' then
      return null;
    end if;
    v_base := split_part(v_part, '/', 1);
    v_step := coalesce(nullif(split_part(v_part, '/', 2), '')::integer, 1);
    if v_base = '*' then
      v_from := p_lo; v_to := p_hi;
    else
      v_from := split_part(v_base, '-', 1)::integer;
      v_to   := coalesce(nullif(split_part(v_base, '-', 2), ''), v_from::text)::integer;
    end if;
    if v_step < 1 or v_from < p_lo or v_to > p_hi or v_from > v_to then return null; end if;
    v_out := v_out || array(select generate_series(v_from, v_to, v_step));
  end loop;
  return v_out;
end;
$$;

revoke all on function public.silo_cron_field(text, integer, integer, text[]) from public, anon, authenticated;

-- The first turn strictly after p_after, read the way pg_cron reads it: in
-- cron.timezone, Sunday as 0 or 7, '$' as the last day of the month, and either
-- day field being enough when both are restricted. NULL when the schedule cannot
-- be read, which the watchdog treats as "judge by the window alone".
create or replace function public.silo_cron_next_turn(p_schedule text, p_after timestamptz)
returns timestamptz
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_s     text := lower(btrim(regexp_replace(coalesce(p_schedule, ''), '\s+', ' ', 'g')));
  v_tz    text := coalesce(nullif(current_setting('cron.timezone', true), ''), 'GMT');
  v_f     text[];
  v_min   integer[];
  v_hour  integer[];
  v_dom   integer[];
  v_mon   integer[];
  v_dow   integer[];
  v_start timestamp;
  v_day   date;
  v_at    integer;
  v_in_dom boolean;
  v_in_dow boolean;
begin
  if p_after is null then return null; end if;
  if v_s ~ '^[0-9]+ seconds?$' then
    return p_after + make_interval(secs => split_part(v_s, ' ', 1)::integer);
  end if;
  v_s := case v_s
    when '@yearly'  then '0 0 1 1 *' when '@annually' then '0 0 1 1 *'
    when '@monthly' then '0 0 1 * *' when '@weekly'   then '0 0 * * 0'
    when '@daily'   then '0 0 * * *' when '@midnight' then '0 0 * * *'
    when '@hourly'  then '0 * * * *' else v_s end;

  v_f := string_to_array(v_s, ' ');
  if array_length(v_f, 1) is distinct from 5 then return null; end if;
  v_min  := public.silo_cron_field(v_f[1], 0, 59);
  v_hour := public.silo_cron_field(v_f[2], 0, 23);
  v_dom  := case when v_f[3] = '$' then '{}'::integer[] else public.silo_cron_field(v_f[3], 1, 31) end;
  v_mon  := public.silo_cron_field(v_f[4], 1, 12,
              array['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec']);
  v_dow  := public.silo_cron_field(v_f[5], 0, 7, array['sun','mon','tue','wed','thu','fri','sat']);
  if v_min is null or v_hour is null or v_dom is null or v_mon is null or v_dow is null then
    return null;
  end if;

  v_start := date_trunc('minute', p_after at time zone v_tz) + interval '1 minute';
  -- Nine years: the longest wait a valid schedule can ask for is 29 February
  -- across a skipped leap year.
  for i in 0 .. 3300 loop
    v_day := v_start::date + i;
    continue when not (extract(month from v_day)::integer = any (v_mon));
    v_in_dom := extract(day from v_day)::integer = any (v_dom)
                or (v_f[3] = '$' and extract(day from v_day + 1) = 1);
    v_in_dow := extract(dow from v_day)::integer = any (v_dow)
                or (extract(dow from v_day) = 0 and 7 = any (v_dow));
    continue when not (case when left(v_f[3], 1) = '*' or left(v_f[5], 1) = '*'
                            then v_in_dom and v_in_dow else v_in_dom or v_in_dow end);
    select min(h * 60 + m) into v_at
      from unnest(v_hour) h cross join unnest(v_min) m
     where i > 0 or h * 60 + m >= extract(hour from v_start) * 60 + extract(minute from v_start);
    if v_at is not null then
      return (v_day::timestamp + make_interval(mins => v_at)) at time zone v_tz;
    end if;
  end loop;
  return null;
exception when others then
  -- One unreadable schedule must not stop the watch over every other job.
  return null;
end;
$$;

revoke all on function public.silo_cron_next_turn(text, timestamptz) from public, anon, authenticated;

-- 2. An alert that has stopped being true leaves the bell ----------------------
alter table public.silo_notifications add column if not exists resolved_at timestamptz;

comment on column public.silo_notifications.resolved_at is
  'When the condition this row reported stopped being true. A resolved row is kept but leaves silo_notifications_v, so it is neither listed nor counted. NULL for ordinary events, which never resolve.';

-- One open alert per person and stall, which the watchdog below relies on when it
-- moves one between workspaces. Until now the same stall could hold several.
update public.silo_notifications n
   set resolved_at = now(),
       event_key   = n.event_key || ':resolved:' || n.id::text
 where n.kind = 'cron_job_overdue'
   and n.resolved_at is null
   and exists (
     select 1 from public.silo_notifications o
      where o.kind = n.kind and o.target_user_id = n.target_user_id
        and o.event_key = n.event_key and o.resolved_at is null
        and (o.created_at, o.id) > (n.created_at, n.id));

-- The live definition plus one condition. The option is restated because CREATE
-- OR REPLACE VIEW drops it otherwise, and RLS with it.
create or replace view public.silo_notifications_v
with (security_invoker = true) as
  select n.id,
         n.company_entity_id,
         n.kind,
         split_part(n.kind, '.', 1) as kind_prefix,
         n.source_table,
         n.source_id,
         n.title,
         n.url,
         n.severity,
         n.target_user_id,
         n.department,
         n.created_at,
         coalesce(n.target_user_id = auth.uid(), false) as is_mine,
         (r.notification_id is not null)           as is_read,
         r.read_at
    from public.silo_notifications n
    left join public.silo_notification_reads r
           on r.notification_id = n.id
          and r.user_id = auth.uid()
   where n.created_at > now() - interval '30 days'
     and n.resolved_at is null;

revoke all on public.silo_notifications_v from anon;
grant select on public.silo_notifications_v to authenticated;

-- 3. The watchdog --------------------------------------------------------------
-- It still skips ITSELF (verify_v2_schema.sql watches it from outside) and still
-- closes its own run row at the end. Its next tick clears what is stale now.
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
  v_ref  timestamptz;
  v_due  timestamptz;
  v_key  text;
  v_keys text[] := '{}';
  v_gone integer := 0;
begin
  -- Open its own run row. It is CLOSED AT THE END, with the result, so the row
  -- says what this tick did rather than that it started.
  v_self := public.silo_cron_run_start('silo_cron_watchdog');
  for r_job in
    select j.job_key,
           j.purpose,
           j.overdue_minutes,
           j.schedule,
           j.created_at,
           j.updated_at,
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
    v_ref := coalesce(r_job.last_good, r_job.created_at);

    -- Two things must BOTH have passed: the job's own window since its last good
    -- run, and the turn it should have taken since then (plus up to two hours to
    -- take it). The second is what stops a weekly job being called stopped three
    -- hours after it was added. updated_at counts because a job whose schedule
    -- was just changed has not missed a turn of the new one. A schedule
    -- silo_cron_next_turn cannot read gives NULL, which greatest() ignores, so
    -- the job is still watched by its window.
    v_due := greatest(
      v_ref + make_interval(mins => r_job.overdue_minutes),
      public.silo_cron_next_turn(r_job.schedule, greatest(v_ref, r_job.updated_at))
        + make_interval(mins => least(r_job.overdue_minutes, 120))
    );

    if v_due < now()
    then
      v_late := v_late || jsonb_build_object(
        'job_key', r_job.job_key,
        'last_good', r_job.last_good,
        'overdue_minutes', r_job.overdue_minutes,
        'due', v_due
      );

      -- THE STALL, not the day. While the job stays broken its last good run
      -- does not move, so this key does not move either and every later tick
      -- collapses onto the first item. A job that recovers and stalls again has
      -- a new last good run, so that is a new item.
      v_key := 'cron_overdue:' || r_job.job_key || ':' ||
               coalesce(to_char(r_job.last_good at time zone 'UTC', 'YYYYMMDDHH24MISS'), 'never');
      v_keys := v_keys || v_key;

      for r_adm in
        select pa.user_id, p.active_company_id
          from public.platform_admins pa
          join public.profiles p on p.id = pa.user_id
         where p.active_company_id is not null
      loop
        -- One item per person. A platform admin who switches workspace takes the
        -- open item along, and silo_notify then finds it already there.
        update public.silo_notifications n
           set company_entity_id = r_adm.active_company_id
         where n.kind = 'cron_job_overdue'
           and n.target_user_id = r_adm.user_id
           and n.event_key = v_key
           and n.company_entity_id is distinct from r_adm.active_company_id;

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
             v_key
           ) is not null
        then
          v_sent := v_sent + 1;
        end if;
      end loop;
    end if;
  end loop;

  -- An alert stands only while it is true. Everything not raised by THIS pass is
  -- about a job that has recovered, was never late, or no longer exists, and
  -- leaves the bell. The row is kept. Its key is given up, so that a job which
  -- still has the same last good run ('never', say) can be reported later.
  update public.silo_notifications n
     set resolved_at = now(),
         event_key   = coalesce(n.event_key, '') || ':resolved:' || n.id::text
   where n.kind = 'cron_job_overdue'
     and n.resolved_at is null
     and not (coalesce(n.event_key, '') = any (v_keys));
  get diagnostics v_gone = row_count;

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

  -- The newest good run of each job is never pruned, whatever its age: a job
  -- may take turns further apart than its window, and without that row it would
  -- read as one that never ran.
  delete from public.silo_cron_runs r
   where r.started_at < now() - coalesce(v_keep, interval '30 days')
     and r.id is distinct from (
       select x.id from public.silo_cron_runs x
        where x.job_key = r.job_key and x.outcome in ('ok', 'skipped')
        order by x.finished_at desc nulls last limit 1);

  if v_self is not null then
    perform public.silo_cron_run_finish(
      v_self, 'ok', jsonb_array_length(v_late),
      jsonb_build_object('self', true, 'late', v_late, 'notified', v_sent, 'resolved', v_gone)
    );
  end if;

  return jsonb_build_object(
    'late', v_late,
    'notified', v_sent,
    'resolved', v_gone,
    -- Days, not an interval: `make_interval(mins => 46080)` prints as
    -- "768:00:00" and justify_interval would turn 30 days into "1 mon", whose
    -- length depends on the month. A number of days says the one thing worth
    -- reading without either trap.
    'kept_days', round(extract(epoch from v_keep) / 86400)
  );
end;
$$;

revoke all on function public.silo_cron_watchdog() from public, anon, authenticated;

do $$
begin
  if to_regprocedure('public.refresh_chat_schema_catalog()') is not null then
    perform public.refresh_chat_schema_catalog();
  end if;
end $$;
