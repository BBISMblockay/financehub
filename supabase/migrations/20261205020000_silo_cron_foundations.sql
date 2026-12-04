-- Supabase Cron, part 1 of 2: the machinery every scheduled job needs.
--
-- WHY THIS EXISTS
--
-- GitHub's scheduler stopped keeping SILO's clock. Measured over the seven
-- days to 2026-12-04: workflows asking for a slot every 15 minutes fired 2%
-- of the time, hourly ones 9%, and the daily ones mostly ran once a day but a
-- median EIGHT HOURS away from the hour they asked for. The nightly tie-out
-- run, whose cron says 13:17 UTC, started at 21:29, 15:53, 11:48, 03:52,
-- 21:17, 20:55 and 21:58 on successive days. GitHub documents this: a
-- scheduled workflow runs at the lowest priority and may be delayed or
-- dropped. Nothing in this repository can fix it.
--
-- So the jobs whose timing is part of the promise move onto the database's own
-- scheduler. This file is the shared part: the manifest of jobs, a record of
-- what each run did, one seam for the outbound call, and a watchdog that tells
-- somebody when a job stops running. Part 2 (20261205021000) defines the jobs
-- themselves, and each one's GitHub `schedule:` block is deleted in the same
-- commit -- no job is ever scheduled in two places.
--
-- WHY THE CALL IS SYNCHRONOUS
--
-- pg_net would queue the request and return, which reads well until you need
-- the answer: the auto-pay run is a loop whose next step depends on whether
-- the last one said `done`. With pg_net that cursor has to be reconstructed a
-- tick later from a response table that prunes itself. The `http` extension
-- (already installed) blocks until the response, so a job can step its own
-- loop exactly the way the Node driver did, and record what actually
-- happened instead of only that it asked. The cost is a worker held for the
-- length of the call, which is why silo_cron_http caps every call at 25s and
-- every stepping job caps its steps.
--
-- WHAT A JOB MAY NOT DO
--
-- A cron job runs inside the database with no caller and no RLS, so a job
-- body here does two things only: decide whether there is work, and ask an
-- edge function to do it. No heavy SQL, no money decision, no company taken
-- from anywhere but the rows themselves. The authority stays where it already
-- is -- in the functions and the gates they call.

-- ── The manifest ────────────────────────────────────────────────────────────
-- Jobs are defined in migrations and nowhere else, so this table plus
-- cron.job is checkable against the repo (verify_v2_schema.sql does exactly
-- that). A job added by hand in the dashboard, or lost in a restore, is then
-- a red row rather than silence -- which is the one way this could have been
-- worse than a red workflow in GitHub.
create table if not exists public.silo_cron_jobs (
  job_key         text primary key,
  purpose         text not null,
  schedule        text not null,
  -- How long after its last good run a job counts as overdue. Stored beside
  -- the job rather than written into its body, so a limit can be changed
  -- without a deploy.
  overdue_minutes integer not null check (overdue_minutes > 0),
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

comment on table public.silo_cron_jobs is
  'Manifest of database-scheduled jobs. Rows come from migrations only; verify_v2_schema.sql checks it against cron.job.';

-- ── What each run did ───────────────────────────────────────────────────────
-- cron.job_run_details says whether the tick happened; this says what the job
-- found and what the function answered. One row per run, written by the job
-- itself, which is what the watchdog and any future page read.
create table if not exists public.silo_cron_runs (
  id          uuid primary key default gen_random_uuid(),
  job_key     text not null references public.silo_cron_jobs(job_key) on delete cascade,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  -- 'ok' did its work, 'skipped' found nothing due (not a failure, and not a
  -- heartbeat the watchdog should ignore either), 'error' asked and was
  -- refused or could not ask.
  outcome     text check (outcome in ('ok', 'skipped', 'error')),
  steps       integer not null default 0 check (steps >= 0),
  detail      jsonb not null default '{}'::jsonb
);

create index if not exists silo_cron_runs_job_started_idx
  on public.silo_cron_runs (job_key, started_at desc);

-- Platform plumbing, not company data: there is no company_entity_id to
-- stamp, so this table takes neither the stamp triggers nor a tenant policy.
alter table public.silo_cron_jobs enable row level security;
alter table public.silo_cron_runs enable row level security;

-- Nobody in a browser reads either table by default. The service role
-- bypasses RLS, and a platform admin may look -- that is the whole of it; no
-- write policy exists for anyone, because rows come from migrations and from
-- definer functions.
drop policy if exists silo_cron_jobs_read_platform on public.silo_cron_jobs;
create policy silo_cron_jobs_read_platform on public.silo_cron_jobs
  for select to authenticated using (public.is_platform_admin());

drop policy if exists silo_cron_runs_read_platform on public.silo_cron_runs;
create policy silo_cron_runs_read_platform on public.silo_cron_runs
  for select to authenticated using (public.is_platform_admin());

revoke all on table public.silo_cron_jobs from anon;
revoke all on table public.silo_cron_runs from anon;
revoke insert, update, delete on table public.silo_cron_jobs from authenticated;
revoke insert, update, delete on table public.silo_cron_runs from authenticated;

-- ── Secrets ─────────────────────────────────────────────────────────────────
-- Two values live in Vault, never in this file: the base URL for the
-- functions, and one scheduler key that `silo-cron-dispatch` checks itself.
--
-- Deliberately NOT in the database: the service-role key and the GitHub
-- token. The database never needs either, because the only thing it is
-- allowed to ask for is "run job X", X comes from an allowlist inside the
-- function, and the token that does the work stays where it already is -- a
-- secret on the function. So the worst a leaked scheduler key can do is make
-- a job that was going to run anyway run early.
--
-- Reading these is definer and revoked from every client role.
create or replace function public.silo_cron_secret(p_name text)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select s.decrypted_secret
    from vault.decrypted_secrets s
   where s.name = p_name
   limit 1;
$$;

revoke all on function public.silo_cron_secret(text) from public, anon, authenticated;

-- ── The one seam that speaks HTTP ───────────────────────────────────────────
-- Everything above and below this function is plain SQL, which is what makes
-- the control flow testable on a database with no network: a test replaces
-- this one body with a stub and the rest of the logic is the real logic.
-- verify_v2_schema.sql asserts that production's copy still goes through the
-- http extension, so a stub can never be what ships.
create or replace function public.silo_cron_http(
  p_url     text,
  p_headers jsonb,
  p_body    jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_hdrs extensions.http_header[];
  v_res  extensions.http_response;
  v_body jsonb;
begin
  select coalesce(array_agg(extensions.http_header(h.key, h.value)), '{}'::extensions.http_header[])
    into v_hdrs
    from jsonb_each_text(coalesce(p_headers, '{}'::jsonb)) h;

  -- A hung endpoint must cost one call, not the worker. 25s is comfortably
  -- above a PayPal send and well under any job's own cap.
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '25000');

  v_res := extensions.http((
    'POST', p_url, v_hdrs, 'application/json', coalesce(p_body, '{}'::jsonb)::text
  )::extensions.http_request);

  begin
    v_body := coalesce(nullif(v_res.content, ''), '{}')::jsonb;
  exception when others then
    -- A function that answered with something other than JSON is a failure to
    -- report, not an exception to raise: the status still tells us what
    -- happened and the body is kept as text for whoever reads the row.
    v_body := jsonb_build_object('raw', left(coalesce(v_res.content, ''), 500));
  end;

  return jsonb_build_object('status', coalesce(v_res.status, 0), 'body', v_body);
exception when others then
  -- Could not ask at all (DNS, TLS, timeout). Status 0 is the job's signal to
  -- record an error and stop stepping, never to retry inside the same tick.
  return jsonb_build_object(
    'status', 0,
    'body', jsonb_build_object('error_code', 'request_failed', 'sqlstate', sqlstate)
  );
end;
$$;

revoke all on function public.silo_cron_http(text, jsonb, jsonb) from public, anon, authenticated;

-- ── Calling one of our own functions ────────────────────────────────────────
-- Adds the one header the dispatcher checks. The body never carries a
-- company, an amount or a workflow file: a job names itself and nothing else,
-- and the function decides what that means.
create or replace function public.silo_cron_call(p_function text, p_body jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_base text := public.silo_cron_secret('silo_functions_base_url');
  v_cron text := public.silo_cron_secret('silo_cron_key');
begin
  if coalesce(v_base, '') = '' or coalesce(v_cron, '') = '' then
    -- Fail soft and say which: a missing secret must look different from a
    -- function that refused us, or the watchdog sends somebody hunting the
    -- wrong thing.
    return jsonb_build_object(
      'status', 0,
      'body', jsonb_build_object('error_code', 'scheduler_not_configured')
    );
  end if;

  return public.silo_cron_http(
    rtrim(v_base, '/') || '/functions/v1/' || p_function,
    jsonb_build_object('x-silo-cron-key', v_cron),
    coalesce(p_body, '{}'::jsonb)
  );
end;
$$;

revoke all on function public.silo_cron_call(text, jsonb) from public, anon, authenticated;

-- ── Bookkeeping around a run ────────────────────────────────────────────────
create or replace function public.silo_cron_run_start(p_job_key text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  if not exists (
    select 1 from public.silo_cron_jobs j
     where j.job_key = p_job_key and j.is_active
  ) then
    -- Switched off in the manifest. The cron entry may still exist (turning a
    -- job off is one UPDATE, no migration), so this is the off switch.
    return null;
  end if;

  insert into public.silo_cron_runs (job_key) values (p_job_key) returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.silo_cron_run_start(text) from public, anon, authenticated;

create or replace function public.silo_cron_run_finish(
  p_run     uuid,
  p_outcome text,
  p_steps   integer default 0,
  p_detail  jsonb default '{}'::jsonb
)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  update public.silo_cron_runs
     set finished_at = now(),
         outcome     = p_outcome,
         steps       = greatest(coalesce(p_steps, 0), 0),
         detail      = coalesce(p_detail, '{}'::jsonb)
   where id = p_run;
$$;

revoke all on function public.silo_cron_run_finish(uuid, text, integer, jsonb) from public, anon, authenticated;

-- ── The ordinary job: ask once, record what came back ───────────────────────
-- Used by every job that is one call. A non-2xx is an error on the row; it is
-- never retried inside the tick, because the next tick is the retry and these
-- functions are idempotent by construction.
create or replace function public.silo_cron_call_once(
  p_job_key  text,
  p_function text,
  p_body     jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_run uuid := public.silo_cron_run_start(p_job_key);
  v_res jsonb;
  v_st  integer;
begin
  if v_run is null then return jsonb_build_object('skipped', 'inactive'); end if;

  v_res := public.silo_cron_call(p_function, p_body);
  v_st  := (v_res->>'status')::integer;

  perform public.silo_cron_run_finish(
    v_run,
    case when v_st between 200 and 299 then 'ok' else 'error' end,
    1,
    jsonb_build_object('status', v_st, 'answer', v_res->'body')
  );
  return v_res;
end;
$$;

revoke all on function public.silo_cron_call_once(text, text, jsonb) from public, anon, authenticated;

-- ── The watchdog ────────────────────────────────────────────────────────────
-- This is what replaces a red workflow in GitHub. A job that has not finished
-- well inside its own limit tells the people who would have been looking at
-- that tab -- every platform admin, in their own active workspace, through the
-- bell that already exists. One notification per job per day: the event key
-- carries the date, and silo_notify collapses a repeat.
--
-- 'skipped' counts as alive on purpose. A job that correctly found nothing due
-- is working; only silence and errors are worth waking somebody for.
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
begin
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

  return jsonb_build_object('late', v_late, 'notified', v_sent);
end;
$$;

revoke all on function public.silo_cron_watchdog() from public, anon, authenticated;

-- ── Scheduling helper ───────────────────────────────────────────────────────
-- Idempotent: re-running a migration must not leave two cron entries for one
-- job, and apply_all_post_merge.sql re-runs everything. cron.schedule already
-- replaces a job of the same name, but the manifest row and the schedule have
-- to agree or the verify check is meaningless, so both are written here
-- together and nowhere else.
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
begin
  insert into public.silo_cron_jobs (job_key, purpose, schedule, overdue_minutes)
  values (p_job_key, p_purpose, p_schedule, p_overdue_minutes)
  on conflict (job_key) do update
    set purpose         = excluded.purpose,
        schedule        = excluded.schedule,
        overdue_minutes = excluded.overdue_minutes,
        updated_at      = now();

  perform cron.schedule(p_job_key, p_schedule, p_command);
end;
$$;

revoke all on function public.silo_cron_define(text, text, text, text, integer) from public, anon, authenticated;

-- The watchdog is itself a job, and it is the one job that is not allowed to
-- be the only thing watching itself: cron.job_run_details still records its
-- ticks, and the drift check compares this manifest with cron.job, so a
-- watchdog that stopped shows up there.
select public.silo_cron_define(
  'silo_cron_watchdog',
  'Tells platform admins when a scheduled job stops running, and prunes the run log',
  '7 * * * *',
  'select public.silo_cron_watchdog();',
  180
);
