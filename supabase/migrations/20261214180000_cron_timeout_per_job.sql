-- One scheduled job may wait longer than the rest.
--
-- WHY
--
-- silo_cron_http caps every outbound call at 25s, which is right for the
-- jobs it was written for: a hung endpoint must cost one call, not the
-- worker. shopify_live_refresh is the first job whose honest work can take
-- longer. It rebuilds ONE day of sales per run; a busy store's today, with
-- its catalogue cached, lands between 20 and 40 seconds. The rebuild
-- finishes on the worker either way -- curl hanging up changes nothing about
-- the numbers -- but the caller records status 0, so silo_cron_call_once
-- writes `outcome = 'error'` on a run that worked. Measured on production
-- 2026-12-14: roughly two runs in ten. A run log that cries wolf is the
-- thing the watchdog reads, and the only defence against it is that the
-- numbers happen to be fine.
--
-- HOW
--
-- The limit goes in the manifest beside `overdue_minutes`, for the same
-- reason: it is a property of one job, it is data, and changing it must not
-- take a deploy. silo_cron_call_once reads the row and publishes the value on
-- a transaction-local setting; silo_cron_http, which knows nothing about jobs
-- and must stay that way, reads that setting and falls back to the 25s it
-- always used. A stepping job that calls silo_cron_call directly in a loop
-- publishes nothing and keeps 25s per step.
--
-- The signatures are untouched on purpose: verify_v2_schema.sql's frozen base
-- asserts silo_cron_http(text, jsonb, jsonb) and silo_cron_call(text, jsonb)
-- by name, and an added defaulted argument would make every existing call
-- ambiguous rather than replacing anything.

-- ── The limit, beside the job it belongs to ─────────────────────────────────
alter table public.silo_cron_jobs
  add column if not exists timeout_ms integer;

do $$
begin
  alter table public.silo_cron_jobs
    add constraint silo_cron_jobs_timeout_ms_range
    check (timeout_ms is null or (timeout_ms between 5000 and 120000));
exception when duplicate_object then null;
end $$;

comment on column public.silo_cron_jobs.timeout_ms is
  'How long silo_cron_call_once may wait for this job''s function, in ms (5000-120000). NULL means the 25s default. Data, not code: an UPDATE changes it without a deploy.';

-- ── The seam, now reading that limit ────────────────────────────────────────
-- Unchanged but for the timeout: still the one place that speaks HTTP, still
-- returning status 0 rather than raising when it could not ask at all.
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
  v_hdrs    extensions.http_header[];
  v_res     extensions.http_response;
  v_body    jsonb;
  v_timeout integer := 25000;
begin
  select coalesce(array_agg(extensions.http_header(h.key, h.value)), '{}'::extensions.http_header[])
    into v_hdrs
    from jsonb_each_text(coalesce(p_headers, '{}'::jsonb)) h;

  -- A hung endpoint must cost one call, not the worker. 25s unless the job
  -- asked for longer (silo_cron_jobs.timeout_ms, published by
  -- silo_cron_call_once); clamped here as well, because this function must be
  -- safe whatever reaches the setting.
  begin
    v_timeout := coalesce(nullif(current_setting('silo.cron_timeout_ms', true), '')::integer, 25000);
  exception when others then
    v_timeout := 25000;
  end;
  v_timeout := least(greatest(v_timeout, 5000), 120000);

  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', v_timeout::text);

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

-- ── The ordinary job: ask once, record what came back ───────────────────────
-- Now publishes the job's own limit first. `set_config(..., true)` is
-- transaction-local and pg_cron gives each command its own transaction, so one
-- job's tick cannot read another's limit. Every job that calls this function
-- publishes a value, the default included, so nothing inherits a leftover even
-- when two calls share a transaction.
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
  v_run     uuid := public.silo_cron_run_start(p_job_key);
  v_res     jsonb;
  v_st      integer;
  v_timeout integer;
begin
  if v_run is null then return jsonb_build_object('skipped', 'inactive'); end if;

  select j.timeout_ms into v_timeout
    from public.silo_cron_jobs j
   where j.job_key = p_job_key;

  perform set_config('silo.cron_timeout_ms', coalesce(v_timeout, 25000)::text, true);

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

-- ── The one job that needs it ───────────────────────────────────────────────
-- Data, so this is an UPDATE and not a branch anywhere. 60s: above the 20-40s
-- a busy store's today measures, and still half of what a worker is given.
update public.silo_cron_jobs
   set timeout_ms = 60000,
       updated_at = now()
 where job_key = 'shopify_live_refresh';
