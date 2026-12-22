// scripts/tests/silo-cron-database.test.mjs
//
// 20261205020000 and 20261205021000 on real PostgreSQL (PGlite), applied
// TWICE the way apply_all_post_merge.sql re-runs them.
//
// Running the real SQL is the point. The control flow that decides whether a
// job ran, whether anybody is told, and whether a secret is missing or a
// function refused us, is all plpgsql -- and it is the part that would
// silently do nothing. The only thing stubbed is the seam that speaks HTTP
// (silo_cron_http) plus the three extensions PGlite does not carry; the
// bodies under test are the production ones, read from the migration files.
//
// What this proves:
//   A  defining a job writes BOTH the manifest row and the cron entry, and
//      re-applying the migration leaves one of each, not two
//   B  a 2xx from the function is an 'ok' run, anything else is an 'error',
//      and the status and answer are kept on the row
//   C  with a secret missing, no HTTP call is attempted at all and the run
//      says scheduler_not_configured -- so merging this before the secrets
//      exist is safe
//   D  a job switched off in the manifest writes no run and asks for nothing
//   E  the watchdog tells every platform admin, in their own workspace, once
//      per job per day, and counts a job that correctly found nothing to do
//      as alive rather than silent
//   F  a job that has never run once is caught, not only one that stopped
//   G  the run log keeps whatever the widest overdue window needs, and
//      prunes past that; a monthly job silent for 31 days is neither late nor
//      missing the run row that proves it; and with no long window active the
//      retention falls back to the 30 days it always was
//   H  every function this adds is revoked from the browser roles
//   I  a job whose work is plain SQL is wrapped so that it RECORDS its run --
//      the fault that reported two working jobs as stopped, twice a day, for
//      six days
//   J  such a job's failure is recorded with its sqlstate instead of raising
//      into a log nothing reads, and the tick still ends cleanly
//   K  a job whose body does its own bookkeeping is left alone, and stays left
//      alone when its own migration re-applies
//   L  one ongoing failure is ONE bell item, however many ticks and days it
//      lasts; a new stall after a recovery is a new item
//   M  a job that was working all along, with no run row, is given the run
//      pg_cron already recorded
//   N  a job carrying its own timeout_ms gets that many milliseconds on the
//      wire, a job carrying none gets the 25s every job always had, and a
//      stepping job that calls silo_cron_call itself gets 25s per step
//   O  whatever reaches the setting, the worker is held no longer than 120s
//      and no less than 5s
//
// Mutations (CI runs each and requires the suite to FAIL):
//   SILO_CRON_DB_MUTATION=nosecretcheck   a missing secret still calls out
//   SILO_CRON_DB_MUTATION=noinactive      a switched-off job still runs
//   SILO_CRON_DB_MUTATION=okanystatus     a refusal is recorded as success
//   SILO_CRON_DB_MUTATION=skippedisdead   'skipped' stops counting as alive
//   SILO_CRON_DB_MUTATION=nonever         a job that never ran is not caught
//   SILO_CRON_DB_MUTATION=noprune         the run log grows forever
//   SILO_CRON_DB_MUTATION=flatprune        a fixed prune deletes the row a long window needs
//   SILO_CRON_DB_MUTATION=selfblind       the watchdog stops recording its own run
//   SILO_CRON_DB_MUTATION=selfjudge       the watchdog judges its own lateness again
//   SILO_CRON_DB_MUTATION=opengate        the functions keep their default grants
//   SILO_CRON_DB_MUTATION=nowrap          a plain-SQL job is scheduled raw, recording nothing
//   SILO_CRON_DB_MUTATION=wrapselfrecorder a job that records itself is wrapped as well
//   SILO_CRON_DB_MUTATION=sqlerrorisok    a SQL job that raised is recorded as a good run
//   SILO_CRON_DB_MUTATION=datekey         the bell keys on today's date again
//   SILO_CRON_DB_MUTATION=windowonly      a job is late by its window alone, whatever its schedule
//   SILO_CRON_DB_MUTATION=oldschedule     a job is judged by turns its new schedule never had
//   SILO_CRON_DB_MUTATION=noresolve       an alert outlives the problem it reported
//   SILO_CRON_DB_MUTATION=resolveall      an alert is cleared while its job is still broken
//   SILO_CRON_DB_MUTATION=keepkey         a cleared alert silences the next one
//   SILO_CRON_DB_MUTATION=showresolved    the bell lists cleared alerts
//   SILO_CRON_DB_MUTATION=perworkspace    switching workspace repeats the alert
//   SILO_CRON_DB_MUTATION=leavedupes      old per-workspace duplicates break the watchdog
//   SILO_CRON_DB_MUTATION=prunelastgood   the log forgets a rare job's last good run
//   SILO_CRON_DB_MUTATION=anddays         both day fields are required when either is enough
//   SILO_CRON_DB_MUTATION=nobackfill      a working job with no run row stays overdue
//   SILO_CRON_DB_MUTATION=notimeout       a job's own timeout is never published
//   SILO_CRON_DB_MUTATION=ignoretimeout   the HTTP seam ignores it and caps at 25s
//   SILO_CRON_DB_MUTATION=noclamp         the seam trusts the setting unclamped
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.SILO_CRON_DB_MUTATION || '';
const MUTATIONS = {
  nosecretcheck: [
    "if coalesce(v_base, '') = '' or coalesce(v_cron, '') = '' then",
    'if false then',
  ],
  noinactive: [
    `  if not exists (
    select 1 from public.silo_cron_jobs j
     where j.job_key = p_job_key and j.is_active
  ) then`,
    '  if false then',
  ],
  okanystatus: [
    "case when v_st between 200 and 299 then 'ok' else 'error' end",
    "'ok'",
  ],
  skippedisdead: [
    "and x.outcome in ('ok', 'skipped')",
    "and x.outcome in ('ok')",
  ],
  nonever: [
    '    if v_due < now()',
    '    if v_due < now() and r_job.last_good is not null',
  ],
  noprune: [
    "   where r.started_at < now() - coalesce(v_keep, interval '30 days')",
    '   where false',
  ],
  // The prune window must be DERIVED from the widest active overdue window. A
  // flat 30 days deletes the row a 32-day window needs, and the monthly job is
  // then reported as stopped on the one day of the month it is correct.
  flatprune: [
    `  select greatest(
           interval '30 days',
           coalesce(make_interval(mins => max(j.overdue_minutes)), interval '0') + interval '7 days'
         )
    into v_keep
    from public.silo_cron_jobs j
   where j.is_active;`,
    "  v_keep := interval '30 days';",
  ],
  selfblind: [
    "  v_self := public.silo_cron_run_start('silo_cron_watchdog');",
    '  v_self := null;',
  ],
  selfjudge: [
    "       and j.job_key <> 'silo_cron_watchdog'",
    '',
  ],
  opengate: [
    'revoke all on function public.silo_cron_call(text, jsonb) from public, anon, authenticated;',
    '',
  ],
  nowrap: [
    "    v_command := format('select public.silo_cron_run_sql(%L, %L);', p_job_key, p_command);",
    '    null;',
  ],
  wrapselfrecorder: [
    '  select j.records_itself into v_records\n    from public.silo_cron_jobs j where j.job_key = p_job_key;',
    '  v_records := false;',
  ],
  sqlerrorisok: [
    `  exception when others then
    perform public.silo_cron_run_finish(
      v_run, 'error', 0,
      jsonb_build_object('sqlstate', sqlstate, 'message', left(coalesce(sqlerrm, ''), 500))
    );
    return jsonb_build_object('outcome', 'error', 'sqlstate', sqlstate);`,
    `  exception when others then
    null;`,
  ],
  datekey: [
    "               coalesce(to_char(r_job.last_good at time zone 'UTC', 'YYYYMMDDHH24MISS'), 'never');",
    "               clock_timestamp()::text;",
  ],
  windowonly: [
    '      public.silo_cron_next_turn(r_job.schedule, greatest(v_ref, r_job.updated_at))',
    '      null::timestamptz',
  ],
  oldschedule: ['greatest(v_ref, r_job.updated_at))', 'v_ref)'],
  noresolve: ["     and not (coalesce(n.event_key, '') = any (v_keys));", '     and false;'],
  resolveall: ["     and not (coalesce(n.event_key, '') = any (v_keys));", '     ;'],
  keepkey: ["event_key   = coalesce(n.event_key, '') || ':resolved:' || n.id::text", 'event_key   = n.event_key'],
  showresolved: ['     and n.resolved_at is null;\n\nrevoke', ';\n\nrevoke'],
  perworkspace: ['           and n.company_entity_id is distinct from r_adm.active_company_id;', '           and false;'],
  leavedupes: ['        and (o.created_at, o.id) > (n.created_at, n.id));', '        and false);'],
  prunelastgood: ['     and r.id is distinct from (', '     and r.id is not null and gen_random_uuid() is distinct from ('],
  anddays: ['then v_in_dom and v_in_dow else v_in_dom or v_in_dow end', 'then v_in_dom and v_in_dow else v_in_dom and v_in_dow end'],
  nobackfill: [
    "           and r.status = 'succeeded'",
    "           and r.status = 'no such status'",
  ],
  // 20261214180000. Both halves have to be there: the manifest value is
  // useless unless call_once publishes it and the seam reads it, and either
  // half going quietly restores the 25s cap and the false 'error' rows.
  notimeout: [
    "  perform set_config('silo.cron_timeout_ms', coalesce(v_timeout, 25000)::text, true);",
    '  null;',
  ],
  ignoretimeout: [
    "    v_timeout := coalesce(nullif(current_setting('silo.cron_timeout_ms', true), '')::integer, 25000);",
    '    v_timeout := 25000;',
  ],
  noclamp: [
    '  v_timeout := least(greatest(v_timeout, 5000), 120000);',
    '',
  ],
};
assert.ok(MUT === '' || MUTATIONS[MUT], `Unknown mutation ${MUT}`);

let foundations = await readFile('supabase/migrations/20261205020000_silo_cron_foundations.sql', 'utf8');
const jobsSql = await readFile('supabase/migrations/20261205021000_silo_cron_jobs.sql', 'utf8');
// Phase 2's nine nightly jobs (20261205130000). Applied here so the manifest
// this suite judges is the whole of it, and so a cadence typo in that file
// fails a test rather than production.
const tenDailySql = await readFile('supabase/migrations/20261205130000_silo_cron_ten_daily.sql', 'utf8');
const watchdogSqlFirst = await readFile('supabase/migrations/20261205030000_cron_watchdog_records_itself.sql', 'utf8');
const watchdogSqlSecond = await readFile('supabase/migrations/20261205040000_cron_watchdog_stops_judging_itself.sql', 'utf8');
// Three `create or replace`s of the same function, applied in order exactly as
// a fresh database sees them. 030000 was applied to production by hand before
// its PR merged, so the merge skipped it; 040000 is what reached production;
// 140000 is the LAST definition, so it is the one a mutation has to bite -- a
// mutation aimed at an earlier file would be silently overwritten by a later
// one, and the guard it is meant to test would go untested.
let watchdogSql = await readFile('supabase/migrations/20261205140000_silo_cron_prune_keeps_the_longest_window.sql', 'utf8');
// 20261214050000 is the FOURTH and last definition of the watchdog, and the
// one that redefines silo_cron_define. A job whose work is plain SQL recorded
// no run at all before it, which made the watchdog report two working jobs as
// stopped every day.
let recordSql = await readFile('supabase/migrations/20261214050000_cron_jobs_record_their_own_runs.sql', 'utf8');
// 20261214180000 re-creates silo_cron_http AND silo_cron_call_once, so it is
// the LAST definition of both: a mutation aimed at the copy in 20261205020000
// is silently overwritten by this file and tests nothing. okanystatus is
// applied to both for that reason.
let timeoutSql = await readFile('supabase/migrations/20261214180000_cron_timeout_per_job.sql', 'utf8');
// The LAST definition of the watchdog, so the one its mutations must bite.
let alertSql = await readFile('supabase/migrations/20261222190417_cron_alerts_follow_the_schedule.sql', 'utf8');

const WATCHDOG_MUTATIONS = new Set([
  'skippedisdead', 'nonever', 'noprune', 'selfblind', 'selfjudge', 'flatprune', 'datekey',
  'windowonly', 'oldschedule', 'noresolve', 'resolveall', 'keepkey', 'showresolved', 'perworkspace', 'leavedupes',
  'prunelastgood', 'anddays',
]);
const RECORD_MUTATIONS = new Set([
  'nowrap', 'wrapselfrecorder', 'sqlerrorisok', 'nobackfill',
]);
const TIMEOUT_MUTATIONS = new Set(['notimeout', 'ignoretimeout', 'noclamp']);
// Re-created by 20261214180000, so the mutation has to bite THAT file as well
// as the foundations, or the later definition puts the original back.
const BOTH_MUTATIONS = new Set(['okanystatus']);
for (const [name, [from]] of Object.entries(MUTATIONS)) {
  if (TIMEOUT_MUTATIONS.has(name)) {
    assert.ok(
      timeoutSql.includes(from),
      `mutation ${name} no longer matches 20261214180000: fix its pattern, or the guard it tests is untested`,
    );
    continue;
  }
  if (BOTH_MUTATIONS.has(name)) {
    assert.ok(
      foundations.includes(from) && timeoutSql.includes(from),
      `mutation ${name} must match BOTH 20261205020000 and 20261214180000, which re-creates the same function`,
    );
    continue;
  }
  if (RECORD_MUTATIONS.has(name)) {
    assert.ok(
      recordSql.includes(from),
      `mutation ${name} no longer matches 20261214050000: fix its pattern, or the guard it tests is untested`,
    );
    continue;
  }
  if (WATCHDOG_MUTATIONS.has(name)) {
    // Aimed at the LAST definition of the watchdog, which since 20261222190417
    // is that file: a mutation that bit an earlier copy would be silently
    // overwritten by the later one and the guard it tests would go untested.
    assert.ok(
      alertSql.includes(from),
      `mutation ${name} no longer matches 20261222190417, the LAST definition of the watchdog: fix its pattern, or the guard it tests is untested`,
    );
    continue;
  }
  assert.ok(
    foundations.includes(from),
    `mutation ${name} no longer matches the migration: fix its pattern, or the guard it tests is untested`,
  );
}
if (MUTATIONS[MUT]) {
  if (WATCHDOG_MUTATIONS.has(MUT)) {
    alertSql = alertSql.replace(MUTATIONS[MUT][0], () => MUTATIONS[MUT][1]);
  } else if (RECORD_MUTATIONS.has(MUT)) {
    recordSql = recordSql.replace(MUTATIONS[MUT][0], MUTATIONS[MUT][1]);
  } else if (TIMEOUT_MUTATIONS.has(MUT)) {
    timeoutSql = timeoutSql.replace(MUTATIONS[MUT][0], MUTATIONS[MUT][1]);
  } else if (BOTH_MUTATIONS.has(MUT)) {
    foundations = foundations.replace(MUTATIONS[MUT][0], MUTATIONS[MUT][1]);
    timeoutSql = timeoutSql.replace(MUTATIONS[MUT][0], MUTATIONS[MUT][1]);
  } else {
    foundations = foundations.replace(MUTATIONS[MUT][0], MUTATIONS[MUT][1]);
  }
}

const db = new PGlite();
const CO = '11111111-1111-1111-1111-111111111111';
const CO_B = '22222222-2222-2222-2222-222222222222';
const ADMIN = '99999999-9999-4999-8999-999999999999';
const ADMIN_B = '88888888-8888-4888-8888-888888888888';

// ── the parts of production PGlite does not have ────────────────────────────
// cron, the http extension and Vault are stood up with the same shapes the
// real ones expose, so the migration's own SQL is what runs.
await db.exec(`
  create schema if not exists cron;
  create table cron.job (
    jobid bigserial primary key,
    jobname text unique,
    schedule text not null,
    command text not null,
    active boolean not null default true
  );
  create or replace function cron.schedule(p_name text, p_schedule text, p_command text)
  returns bigint language plpgsql as $$
  declare v_id bigint;
  begin
    insert into cron.job (jobname, schedule, command) values (p_name, p_schedule, p_command)
    on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command
    returning jobid into v_id;
    return v_id;
  end $$;

  -- pg_cron's own log. The backfill in 20261214050000 reads it, and it is the
  -- evidence that the two jobs reported as stopped had in fact succeeded every
  -- day: five and six consecutive 'succeeded' ticks with ZERO silo_cron_runs
  -- rows between them.
  create table cron.job_run_details (
    runid bigserial primary key,
    jobid bigint not null,
    status text not null,
    return_message text,
    start_time timestamptz,
    end_time timestamptz
  );

  create schema if not exists extensions;
  create type extensions.http_header as (field text, value text);
  create type extensions.http_request as (
    method text, uri text, headers extensions.http_header[], content_type text, content text
  );
  create type extensions.http_response as (
    status integer, content_type text, headers extensions.http_header[], content text
  );
  create or replace function extensions.http_header(p_field text, p_value text)
  returns extensions.http_header language sql immutable as $$ select (p_field, p_value)::extensions.http_header $$;
  -- Records what the seam asked for. The real one sets a curl option; what
  -- matters here is the NUMBER, which is the whole subject of test N and O.
  create table public.test_curlopts (
    id bigserial primary key, opt text not null, value text not null
  );
  create or replace function extensions.http_set_curlopt(p_opt text, p_value text)
  returns boolean language plpgsql as $$
  begin
    insert into public.test_curlopts (opt, value) values (p_opt, p_value);
    return true;
  end $$;

  -- Every call the migration makes is recorded here, and the answer is
  -- whatever a test has queued. This is the ONLY stub in the subject.
  create table public.test_http_calls (
    id bigserial primary key, uri text, headers jsonb, content text, at timestamptz default now()
  );
  create table public.test_http_next (status integer not null, content text not null);
  create or replace function extensions.http(p_req extensions.http_request)
  returns extensions.http_response language plpgsql as $$
  declare v_next record; v_hdrs jsonb := '{}'::jsonb; h extensions.http_header;
  begin
    foreach h in array coalesce(p_req.headers, '{}'::extensions.http_header[]) loop
      v_hdrs := v_hdrs || jsonb_build_object(h.field, h.value);
    end loop;
    insert into public.test_http_calls (uri, headers, content)
      values (p_req.uri, v_hdrs, p_req.content);
    select * into v_next from public.test_http_next limit 1;
    if v_next is null then return (204, 'application/json', '{}'::extensions.http_header[], '{}')::extensions.http_response; end if;
    return (v_next.status, 'application/json', '{}'::extensions.http_header[], v_next.content)::extensions.http_response;
  end $$;

  create schema if not exists vault;
  create table vault.decrypted_secrets (name text primary key, decrypted_secret text not null);

  create table public.platform_admins (user_id uuid primary key);
  create table public.profiles (id uuid primary key, active_company_id uuid);
  create or replace function public.is_platform_admin() returns boolean
    language sql stable as $$ select true $$;

  -- silo_notify's real contract: one row per (target, event_key), a repeat
  -- collapsing onto the first.
  create table public.silo_notifications (
    id uuid primary key default gen_random_uuid(),
    company_entity_id uuid not null, kind text not null, title text not null,
    url text, source_table text, source_id uuid, target_user_id uuid,
    severity text not null check (severity in ('info','warn','alert')),
    actor uuid, event_key text,
    created_at timestamptz not null default now(),
    department text
  );
  -- production's key: the workspace is part of it
  create unique index silo_notifications_event_uq on public.silo_notifications
    (company_entity_id, kind, coalesce(source_id, '00000000-0000-0000-0000-000000000000'::uuid),
     coalesce(target_user_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(event_key, ''));
  create table public.silo_notification_reads (
    notification_id uuid, user_id uuid, read_at timestamptz default now(), primary key (notification_id, user_id));
  create schema if not exists auth;
  create or replace function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create or replace function public.silo_notify(
    p_company uuid, p_kind text, p_title text, p_url text default null,
    p_source_table text default null, p_source_id uuid default null,
    p_target_user uuid default null, p_severity text default 'info',
    p_actor uuid default null, p_event_key text default null
  ) returns uuid language plpgsql as $$
  declare v_id uuid;
  begin
    if p_company is null or btrim(coalesce(p_title,'')) = '' then return null; end if;
    insert into public.silo_notifications
      (company_entity_id, kind, title, url, source_table, source_id, target_user_id, severity, actor, event_key)
    values (p_company, p_kind, p_title, p_url, p_source_table, p_source_id, p_target_user, p_severity, p_actor, p_event_key)
    on conflict do nothing
    returning id into v_id;
    return v_id;
  end $$;

  create role anon;
  create role authenticated;
`);

// Applied twice, exactly as apply_all_post_merge.sql re-runs every file.
for (let pass = 0; pass < 2; pass += 1) {
  await db.exec(foundations);
  await db.exec(jobsSql);
  await db.exec(tenDailySql);
  await db.exec(watchdogSqlFirst);
  await db.exec(watchdogSqlSecond);
  await db.exec(watchdogSql);
  await db.exec(recordSql);
  await db.exec(timeoutSql);
  await db.exec(alertSql);
}

const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const all = async (sql, params = []) => (await db.query(sql, params)).rows;
const resetHttp = async (status = 204, content = '{}') => {
  await db.exec('delete from public.test_http_calls; delete from public.test_http_next; delete from public.test_curlopts;');
  await db.query('insert into public.test_http_next (status, content) values ($1, $2)', [status, content]);
};
const secrets = async (on = true) => {
  await db.exec('delete from vault.decrypted_secrets');
  if (on) {
    await db.exec(`insert into vault.decrypted_secrets (name, decrypted_secret) values
      ('silo_functions_base_url', 'https://project.supabase.co'),
      ('silo_cron_key', 'a-long-random-scheduler-key-0000')`);
  }
};

let n = 0;
const test = async (name, fn) => { await fn(); n += 1; console.log(`ok ${n} - ${name}`); };

// ── A ───────────────────────────────────────────────────────────────────────
await test('a job is defined once in both places, however often the migration re-runs', async () => {
  const jobs = await all('select job_key, schedule, overdue_minutes from public.silo_cron_jobs order by job_key');
  const cron = await all('select jobname, schedule from cron.job order by jobname');
  // Nine jobs from phase 1, nine from phase 2, the watchdog itself, and the two
  // plain-SQL refresh jobs 20261214050000 redefines so that they record a run.
  // deployment-drift-check deliberately stayed on GitHub's clock: it is the one
  // production run of verify_v2_schema.sql, which is what witnesses the
  // watchdog's silence from outside pg_cron.
  assert.equal(jobs.length, 21);
  assert.equal(cron.length, 21);
  assert.ok(!jobs.some((j) => j.job_key === 'silo_deployment_drift'),
    'the witness must not be scheduled by the thing it witnesses');

  const byName = Object.fromEntries(cron.map((r) => [r.jobname, r.schedule]));
  for (const j of jobs) {
    assert.equal(byName[j.job_key], j.schedule, `${j.job_key}: the manifest and cron must agree`);
    assert.ok(j.overdue_minutes > 0);
  }
  // The one that pays money is there, on the cadence the function's own
  // Friday logic expects.
  assert.equal(byName.silo_affiliate_autopay, '35 1,7,13,19 * * *');
  // Phase 2 kept every cadence it found. These are the ones where getting it
  // wrong is invisible until a number is late or a job runs twice: two slots a
  // day stay two slots, and the monthly forecast run stays monthly with an
  // overdue window wide enough that 29 days of correct silence bells nobody.
  assert.equal(byName.silo_klaviyo_sync, '0 11,17 * * *');
  assert.equal(byName.silo_redo_marketing_sync, '45 10,16 * * *');
  assert.equal(byName.silo_forecast_candidate_run, '0 13 3 * *');
  assert.equal(byName.silo_report_tieouts, '17 13 * * *');
  const monthly = jobs.find((j) => j.job_key === 'silo_forecast_candidate_run');
  assert.ok(monthly.overdue_minutes > 31 * 24 * 60,
    'a monthly job needs more than a month of patience, or it cries wolf every month');
  // A two-slot job's window must clear its WIDEST gap. 11:00 and 17:00 are six
  // hours apart one way and eighteen the other, so anything under 18h bells
  // every platform admin each morning about a job that ran correctly the
  // evening before.
  for (const key of ['silo_klaviyo_sync', 'silo_redo_marketing_sync']) {
    const j = jobs.find((x) => x.job_key === key);
    assert.ok(j.overdue_minutes > 18 * 60,
      `${key} has an 18-hour overnight gap; its window must clear it`);
  }
});

// ── B ───────────────────────────────────────────────────────────────────────
await test('a 2xx is an ok run; anything else is an error, with the status kept', async () => {
  await secrets();
  await resetHttp(202, '{"dispatched":true,"job":"affiliate_autopay"}');
  await db.query("select public.silo_cron_call_once('silo_affiliate_autopay', 'silo-cron-dispatch', '{\"job\":\"affiliate_autopay\"}'::jsonb)");

  const run = await one("select outcome, steps, detail from public.silo_cron_runs where job_key = 'silo_affiliate_autopay' order by started_at desc limit 1");
  assert.equal(run.outcome, 'ok');
  assert.equal(run.steps, 1);
  assert.equal(run.detail.status, 202);
  assert.equal(run.detail.answer.dispatched, true);

  const call = await one('select uri, headers, content from public.test_http_calls order by id desc limit 1');
  assert.equal(call.uri, 'https://project.supabase.co/functions/v1/silo-cron-dispatch');
  // The key goes in a header, and the body names the job and nothing else.
  assert.equal(call.headers['x-silo-cron-key'], 'a-long-random-scheduler-key-0000');
  assert.deepEqual(JSON.parse(call.content), { job: 'affiliate_autopay' });

  await resetHttp(503, '{"error_code":"github_token_rejected"}');
  await db.query("select public.silo_cron_call_once('silo_report_email_sync', 'silo-cron-dispatch', '{\"job\":\"report_email_sync\"}'::jsonb)");
  const bad = await one("select outcome, detail from public.silo_cron_runs where job_key = 'silo_report_email_sync' order by started_at desc limit 1");
  assert.equal(bad.outcome, 'error');
  assert.equal(bad.detail.status, 503);
  assert.equal(bad.detail.answer.error_code, 'github_token_rejected');
});

// ── C ───────────────────────────────────────────────────────────────────────
await test('with a secret missing nothing is called at all, and the row says why', async () => {
  await secrets(false);
  await resetHttp(204);
  await db.query("select public.silo_cron_call_once('silo_on_deck_prepare', 'silo-cron-dispatch', '{\"job\":\"on_deck_prepare\"}'::jsonb)");

  const calls = await one('select count(*)::int as n from public.test_http_calls');
  assert.equal(calls.n, 0, 'an unconfigured scheduler must not reach the network');
  const run = await one("select outcome, detail from public.silo_cron_runs where job_key = 'silo_on_deck_prepare' order by started_at desc limit 1");
  assert.equal(run.outcome, 'error');
  assert.equal(run.detail.answer.error_code, 'scheduler_not_configured');
});

// ── D ───────────────────────────────────────────────────────────────────────
await test('a job switched off in the manifest writes no run and asks for nothing', async () => {
  await secrets();
  await resetHttp(204);
  await db.exec("update public.silo_cron_jobs set is_active = false where job_key = 'silo_billing_usage_post'");
  await db.query("select public.silo_cron_call_once('silo_billing_usage_post', 'silo-cron-dispatch', '{\"job\":\"billing_usage_post\"}'::jsonb)");

  assert.equal((await one('select count(*)::int as n from public.test_http_calls')).n, 0);
  assert.equal((await one("select count(*)::int as n from public.silo_cron_runs where job_key = 'silo_billing_usage_post'")).n, 0);
  await db.exec("update public.silo_cron_jobs set is_active = true where job_key = 'silo_billing_usage_post'");
});

// ── E, F ────────────────────────────────────────────────────────────────────
await test('the watchdog tells every platform admin, once a day, and only about real silence', async () => {
  await db.exec(`
    delete from public.silo_notifications;
    delete from public.silo_cron_runs;
    insert into public.platform_admins (user_id) values ('${ADMIN}'), ('${ADMIN_B}') on conflict do nothing;
    insert into public.profiles (id, active_company_id) values ('${ADMIN}', '${CO}'), ('${ADMIN_B}', '${CO_B}')
      on conflict (id) do update set active_company_id = excluded.active_company_id;
    -- Every job looks alive except the one we are asking about.
    update public.silo_cron_jobs set created_at = now(), updated_at = now() - interval '30 days';
  `);

  // A job that has not finished well inside its own limit.
  await db.exec(`
    insert into public.silo_cron_runs (job_key, started_at, finished_at, outcome)
    values ('silo_affiliate_autopay', now() - interval '20 hours', now() - interval '20 hours', 'ok');
  `);
  // ...and one that found nothing to do five minutes ago, which is alive.
  // Its own row is old on purpose: the only thing that can keep this job off
  // the late list is that 'skipped' counts as alive.
  await db.exec(`
    update public.silo_cron_jobs set created_at = now() - interval '2 days', updated_at = now() - interval '30 days' where job_key = 'silo_integration_bootstrap';
    insert into public.silo_cron_runs (job_key, started_at, finished_at, outcome)
    values ('silo_integration_bootstrap', now() - interval '5 minutes', now() - interval '5 minutes', 'skipped');
  `);
  // ...and one whose only run failed, which is not alive.
  await db.exec(`
    update public.silo_cron_jobs set created_at = now() - interval '10 days', updated_at = now() - interval '30 days' where job_key = 'silo_on_deck_prepare';
    insert into public.silo_cron_runs (job_key, started_at, finished_at, outcome)
    values ('silo_on_deck_prepare', now() - interval '9 days', now() - interval '9 days', 'error');
  `);

  const res = (await one('select public.silo_cron_watchdog() as r')).r;
  const late = res.late.map((x) => x.job_key).sort();
  assert.ok(late.includes('silo_affiliate_autopay'), 'eight hours of silence on the money job is late');
  assert.ok(late.includes('silo_on_deck_prepare'), 'a job whose only run failed is late');
  assert.ok(!late.includes('silo_integration_bootstrap'), 'a job that correctly found nothing to do is alive');

  const notes = await all('select target_user_id, company_entity_id, kind, severity, event_key, title from public.silo_notifications order by event_key, target_user_id');
  // Both admins, each in their own workspace.
  assert.deepEqual([...new Set(notes.map((x) => x.target_user_id))].sort(), [ADMIN_B, ADMIN].sort());
  assert.deepEqual([...new Set(notes.map((x) => x.company_entity_id))].sort(), [CO, CO_B].sort());
  assert.ok(notes.every((x) => x.kind === 'cron_job_overdue' && x.severity === 'warn'));
  assert.ok(notes.every((x) => x.event_key.startsWith('cron_overdue:')));
  assert.ok(notes.some((x) => x.title.includes('silo_affiliate_autopay')));

  // Run it again: the same day's event key collapses, so nobody is told twice.
  const before = (await one('select count(*)::int as n from public.silo_notifications')).n;
  await db.query('select public.silo_cron_watchdog()');
  assert.equal((await one('select count(*)::int as n from public.silo_notifications')).n, before);
});

// ── F again: never run at all ───────────────────────────────────────────────
await test('a job that has never run once is caught, not only one that stopped', async () => {
  await db.exec(`
    delete from public.silo_notifications;
    delete from public.silo_cron_runs;
    update public.silo_cron_jobs set created_at = now(), updated_at = now() - interval '30 days';
    update public.silo_cron_jobs set created_at = now() - interval '3 days', updated_at = now() - interval '30 days' where job_key = 'silo_quickbooks_ledger_mirror';
  `);
  const res = (await one('select public.silo_cron_watchdog() as r')).r;
  assert.deepEqual(res.late.map((x) => x.job_key), ['silo_quickbooks_ledger_mirror']);
  assert.equal(res.late[0].last_good, null);
});

// ── G ───────────────────────────────────────────────────────────────────────
await test('the run log keeps whatever the widest window needs, and prunes past that', async () => {
  await db.exec(`
    delete from public.silo_cron_runs;
    update public.silo_cron_jobs set created_at = now(), updated_at = now() - interval '30 days';
    insert into public.silo_cron_runs (job_key, started_at, finished_at, outcome)
    values ('silo_affiliate_autopay', now() - interval '50 days', now() - interval '50 days', 'ok'),
           ('silo_affiliate_autopay', now() - interval '31 days', now() - interval '31 days', 'ok'),
           ('silo_affiliate_autopay', now() - interval '2 days', now() - interval '2 days', 'ok');
  `);
  const res = (await one('select public.silo_cron_watchdog() as r')).r;
  const left = await all("select job_key, round(extract(epoch from age(now(), started_at)) / 86400) as days from public.silo_cron_runs order by started_at");

  // The widest ACTIVE window is the monthly forecast run's 32 days, so the log
  // keeps 39. The 31-day row therefore SURVIVES -- it is the row a 32-day
  // window has to be able to read, and a flat 30-day prune deleted it, which
  // made the monthly job look stopped on the one day of the month it was right.
  assert.deepEqual(left.map((r) => Number(r.days)), [31, 2, 0]);
  assert.deepEqual(left.map((r) => r.job_key),
    ['silo_affiliate_autopay', 'silo_affiliate_autopay', 'silo_cron_watchdog']);
  // 50 days is past even that, and goes.
  assert.ok(!left.some((r) => Number(r.days) > 40));
  assert.equal(Number(res.kept_days), 39);
});

// ── G1: and the monthly job is not reported after a correct 31-day silence ──
await test('a monthly job silent for 31 days is not late, and its run row is still there to prove it', async () => {
  await db.exec(`
    delete from public.silo_notifications;
    delete from public.silo_cron_runs;
    update public.silo_cron_jobs set created_at = now(), updated_at = now() - interval '30 days';
    insert into public.silo_cron_runs (job_key, started_at, finished_at, outcome)
    values ('silo_forecast_candidate_run', now() - interval '31 days', now() - interval '31 days', 'ok');
  `);
  const res = (await one('select public.silo_cron_watchdog() as r')).r;
  assert.deepEqual(res.late.map((x) => x.job_key), [],
    '3 January to 3 February is a monthly job doing exactly as asked');
  assert.equal(res.notified, 0);
  const kept = await one("select count(*)::int as c from public.silo_cron_runs where job_key = 'silo_forecast_candidate_run'");
  assert.equal(kept.c, 1, 'the row the window needs must survive its own prune');
});

// ── G1b: retention falls back to 30 days when nothing needs more ────────────
await test('with no long window active, the log keeps the 30 days it always did', async () => {
  await db.exec(`
    delete from public.silo_cron_runs;
    update public.silo_cron_jobs set is_active = false where overdue_minutes > 24 * 60;
    insert into public.silo_cron_runs (job_key, started_at, finished_at, outcome)
    values ('silo_affiliate_autopay', now() - interval '31 days', now() - interval '31 days', 'ok'),
           ('silo_affiliate_autopay', now() - interval '2 days', now() - interval '2 days', 'ok');
  `);
  const res = (await one('select public.silo_cron_watchdog() as r')).r;
  assert.equal(Number(res.kept_days), 30, 'never shorter than it was before');
  const left = await all('select job_key from public.silo_cron_runs order by started_at');
  assert.deepEqual(left.map((r) => r.job_key), ['silo_affiliate_autopay', 'silo_cron_watchdog']);
  await db.exec('update public.silo_cron_jobs set is_active = true;');
});

// ── G2: the monitor that cried wolf about itself ────────────────────────────
await test('the watchdog never reports itself as the silent job', async () => {
  await db.exec(`
    delete from public.silo_notifications;
    delete from public.silo_cron_runs;
    -- Every job defined three hours ago and none has ever run: exactly the
    -- state production was in at 02:07 UTC on 2026-12-05, when the watchdog's
    -- own overdue window (180 minutes) had just passed.
    update public.silo_cron_jobs set created_at = now() - interval '181 minutes', updated_at = now() - interval '30 days';
  `);
  const res = (await one('select public.silo_cron_watchdog() as r')).r;
  assert.equal(res.late.some((x) => x.job_key === 'silo_cron_watchdog'), false,
    'a monitor that cries wolf about itself teaches people to ignore it');
  assert.equal(
    (await one("select count(*)::int as n from public.silo_notifications where title like '%silo_cron_watchdog%'")).n,
    0,
  );
  // And it did record the run, so the NEXT hour judges it on a real row.
  const own = await one("select outcome, finished_at is not null as closed, detail->>'self' as self from public.silo_cron_runs where job_key = 'silo_cron_watchdog'");
  assert.equal(own.outcome, 'ok');
  assert.equal(own.closed, true);
  assert.equal(own.self, 'true');
});


// ── I ───────────────────────────────────────────────────────────────────────
await test('a job whose work is plain SQL is wrapped so that it records its run', async () => {
  await db.exec(`
    create table if not exists public.test_touched (at timestamptz default now());
    create or replace function public.test_touch() returns void
      language sql as $fn$ insert into public.test_touched default values $fn$;
    delete from public.test_touched;
  `);
  await db.query(
    "select public.silo_cron_define('test_sql_job', 'A job whose work is SQL', '0 3 * * *', 'select public.test_touch();', 1560)",
  );

  // THE FIX. Before this, the cron entry held the raw SQL, nothing wrote a
  // silo_cron_runs row, and silo_cron_watchdog -- which judges a job by that
  // row and nothing else -- reported the job as stopped every single day while
  // it succeeded every single day.
  const entry = await one("select command from cron.job where jobname = 'test_sql_job'");
  assert.match(entry.command, /silo_cron_run_sql/,
    'a plain-SQL command must be wrapped, or the job can never say it ran');
  assert.match(entry.command, /test_touch/, 'and the work itself must survive the wrapping');

  await db.exec(entry.command);
  assert.equal((await one('select count(*)::int as n from public.test_touched')).n, 1,
    'the wrapping must still do the work');
  const run = await one("select outcome, steps, detail from public.silo_cron_runs where job_key = 'test_sql_job' order by started_at desc limit 1");
  assert.equal(run.outcome, 'ok');
  assert.equal(run.steps, 1);
  assert.match(run.detail.sql, /test_touch/);

  // And the two real jobs this was found through.
  for (const key of ['product_price_ref_refresh', 'product_cost_cache_refresh']) {
    const c = await one('select command from cron.job where jobname = $1', [key]);
    assert.match(c.command, /silo_cron_run_sql/, `${key} must record its runs`);
  }
});

// ── J ───────────────────────────────────────────────────────────────────────
await test("a SQL job that fails is recorded with its sqlstate, and the tick still ends", async () => {
  await db.exec(`
    create or replace function public.test_explode() returns void
      language plpgsql as $fn$ begin raise exception 'no' using errcode = '22012'; end $fn$;
  `);
  await db.query(
    "select public.silo_cron_define('test_bad_job', 'A job whose SQL raises', '*/5 * * * *', 'select public.test_explode();', 60)",
  );
  const entry = await one("select command from cron.job where jobname = 'test_bad_job'");

  // Must not raise out of the tick: the run row is the report, and pg_cron's
  // own log and this one then agree.
  await db.exec(entry.command);

  const run = await one("select outcome, steps, detail from public.silo_cron_runs where job_key = 'test_bad_job' order by started_at desc limit 1");
  assert.equal(run.outcome, 'error', 'a job that raised is not a good run');
  assert.equal(run.steps, 0);
  assert.equal(run.detail.sqlstate, '22012',
    "the sqlstate is the whole point: before this a SQL job's failure raised into cron.job_run_details, which nothing reads and no bell watches");

  // An error is not a good run, so the job is late once its window passes --
  // which is the behaviour a false alarm had been drowning.
  await db.exec("update public.silo_cron_runs set started_at = now() - interval '3 hours', finished_at = now() - interval '3 hours' where job_key = 'test_bad_job'");
  await db.exec("update public.silo_cron_jobs set created_at = now(), updated_at = now() - interval '30 days' where job_key <> 'test_bad_job'");
  await db.exec("update public.silo_cron_jobs set created_at = now() - interval '3 hours', updated_at = now() - interval '30 days' where job_key = 'test_bad_job'");
  const res = (await one('select public.silo_cron_watchdog() as r')).r;
  assert.ok(res.late.some((x) => x.job_key === 'test_bad_job'));
  await db.exec("delete from public.silo_cron_jobs where job_key in ('test_bad_job', 'test_sql_job')");
});

// ── K ───────────────────────────────────────────────────────────────────────
await test('a job that does its own bookkeeping is left alone, and stays left alone', async () => {
  const own = await one("select command from cron.job where jobname = 'silo_cron_watchdog'");
  assert.equal(own.command, 'select public.silo_cron_watchdog();',
    'wrapping a job that records itself puts an always-ok row around the one it writes, and the watchdog reads the wrong one');
  assert.equal(
    (await one("select records_itself from public.silo_cron_jobs where job_key = 'silo_cron_watchdog'")).records_itself,
    true,
  );

  // Its own migration calls the FIVE-argument define, which knows nothing about
  // the flag. Re-applying that file must not clear it.
  await db.query(
    "select public.silo_cron_define('silo_cron_watchdog', 'Reports a scheduled job that stopped running', '7 * * * *', 'select public.silo_cron_watchdog();', 180)",
  );
  assert.equal(
    (await one("select records_itself from public.silo_cron_jobs where job_key = 'silo_cron_watchdog'")).records_itself,
    true,
    'the flag is sticky, or a re-apply wraps the watchdog and it starts reading its own wrapper',
  );
  assert.equal(
    (await one("select command from cron.job where jobname = 'silo_cron_watchdog'")).command,
    'select public.silo_cron_watchdog();',
  );
});

// ── L ───────────────────────────────────────────────────────────────────────
await test('one ongoing failure is one bell item, however long it lasts', async () => {
  await db.exec(`
    delete from public.silo_notifications;
    delete from public.silo_cron_runs;
    update public.silo_cron_jobs set created_at = now(), updated_at = now() - interval '30 days';
    update public.silo_cron_jobs set created_at = now() - interval '10 days', updated_at = now() - interval '30 days' where job_key = 'silo_klaviyo_sync';
    insert into public.silo_cron_runs (job_key, started_at, finished_at, outcome)
    values ('silo_klaviyo_sync', now() - interval '6 days', now() - interval '6 days', 'ok');
  `);

  const count = async () => (await one("select count(*)::int as n from public.silo_notifications where title like '%silo_klaviyo_sync%'")).n;

  // Six ticks, standing in for six days of an outage: the stall has not moved,
  // so neither has the event key, and every later tick collapses onto the first
  // item. This is what Blake was seeing -- two jobs x two admins x every day.
  for (let i = 0; i < 6; i += 1) {
    await db.query('select public.silo_cron_watchdog()');
    await db.exec("delete from public.silo_cron_runs where job_key = 'silo_cron_watchdog'");
  }
  assert.equal(await count(), 2, 'one item per platform admin, not one per tick');

  // A good run moves the stall, so a LATER outage is a new item -- the one
  // repeat worth making.
  await db.exec(`
    insert into public.silo_cron_runs (job_key, started_at, finished_at, outcome)
    values ('silo_klaviyo_sync', now() - interval '2 days', now() - interval '2 days', 'ok');
  `);
  await db.query('select public.silo_cron_watchdog()');
  assert.equal(await count(), 4, 'a fresh stall after a recovery is news again');
  assert.equal(
    (await one("select count(*)::int as n from public.silo_notifications_v where title like '%silo_klaviyo_sync%'")).n, 2,
    'and the alert about the first stall has left the bell');
});

// ── M ───────────────────────────────────────────────────────────────────────
await test('a job that was working all along is given the run pg_cron recorded', async () => {
  await db.exec(`
    delete from public.silo_notifications;
    delete from public.silo_cron_runs;
    delete from cron.job_run_details;
    update public.silo_cron_jobs set created_at = now() - interval '10 days', updated_at = now() - interval '30 days';
    insert into cron.job_run_details (jobid, status, start_time, end_time)
    select c.jobid, 'succeeded', now() - interval '19 hours', now() - interval '19 hours'
      from cron.job c where c.jobname = 'product_cost_cache_refresh';
  `);

  // Re-applying the migration is what apply_all_post_merge does anyway.
  await db.exec(recordSql);
  await db.exec(alertSql); // still the last definition

  const run = await one("select outcome, detail, finished_at from public.silo_cron_runs where job_key = 'product_cost_cache_refresh'");
  assert.ok(run, "pg_cron's record of a successful tick must become the run row that was never written");
  assert.equal(run.outcome, 'ok');
  assert.equal(run.detail.backfilled, true);

  // Defining a job restarts its clock, so put both back to ten days old.
  await db.exec("update public.silo_cron_jobs set updated_at = now() - interval '10 days'");

  // ...so the job is not reported one last time for six days of work it did.
  const res = (await one('select public.silo_cron_watchdog() as r')).r;
  assert.ok(!res.late.some((x) => x.job_key === 'product_cost_cache_refresh'),
    'a job whose last success pg_cron recorded 19 hours ago is inside its 26-hour window');
  assert.ok(res.late.some((x) => x.job_key === 'product_price_ref_refresh'),
    'and a job with no evidence at all is still reported');

  // Idempotent: a second apply adds nothing.
  await db.exec(recordSql);
  await db.exec(alertSql);
  assert.equal(
    (await one("select count(*)::int as n from public.silo_cron_runs where job_key = 'product_cost_cache_refresh' and (detail->>'backfilled')::boolean")).n,
    1,
  );
});

// ── N: the schedule itself ───────────────────────────────────────────────────
await test('the next turn is read from the schedule the way pg_cron reads it', async () => {
  // 2026-12-22 is a Tuesday.
  const cases = [
    ['0 10 * * 0', '2026-12-22T01:10:02Z', '2026-12-27T10:00:00Z'],
    ['0 10 * * 7', '2026-12-22T01:10:02Z', '2026-12-27T10:00:00Z'],
    ['0 10 * * sun', '2026-12-27T10:00:00Z', '2027-01-03T10:00:00Z'],
    ['0 13 3 * *', '2026-12-05T19:00:00Z', '2027-01-03T13:00:00Z'],
    ['35 1,7,13,19 * * *', '2026-12-22T13:35:00Z', '2026-12-22T19:35:00Z'],
    ['25 */2 * * *', '2026-12-22T23:00:00Z', '2026-12-23T00:25:00Z'],
    ['3-59/15 * * * *', '2026-12-22T18:49:00Z', '2026-12-22T19:03:00Z'],
    ['*/5 * * * *', '2026-12-22T18:35:00.045Z', '2026-12-22T18:40:00Z'],
    ['0 0 13 * 5', '2026-12-22T00:00:00Z', '2026-12-25T00:00:00Z'],
    ['0 0 $ * *', '2027-02-01T00:00:00Z', '2027-02-28T00:00:00Z'],
    ['0 0 29 feb *', '2026-12-22T00:00:00Z', '2028-02-29T00:00:00Z'],
    ['30 seconds', '2026-12-22T00:00:00Z', '2026-12-22T00:00:30Z'],
    ['@weekly', '2026-12-22T00:00:00Z', '2026-12-27T00:00:00Z'],
    ['not a schedule', '2026-12-22T00:00:00Z', null],
    ['61 * * * *', '2026-12-22T00:00:00Z', null],
    ['0 0 31 2 *', '2026-12-22T00:00:00Z', null],
  ];
  for (const [schedule, after, want] of cases) {
    const { t } = await one('select public.silo_cron_next_turn($1, $2::timestamptz) as t', [schedule, after]);
    assert.equal(t ? new Date(t).toISOString() : null, want ? new Date(want).toISOString() : null, `${schedule} after ${after}`);
  }
  for (const j of await all('select job_key, schedule from public.silo_cron_jobs')) {
    const { t } = await one('select public.silo_cron_next_turn($1, now()) as t', [j.schedule]);
    assert.ok(t, `${j.job_key}: ${j.schedule} must be readable`);
  }
});

// A weekly schedule whose last turn was `hours` ago, on whatever day this runs.
const weeklyTurn = async (hours) => (await one(
  `select extract(minute from t)::int || ' ' || extract(hour from t)::int || ' * * ' || extract(dow from t)::int as s
     from (select (now() - make_interval(hours => $1)) at time zone 'GMT' as t) x`, [hours])).s;
const onlyJob = async (hours) => {
  await db.exec(`
    delete from public.silo_notifications;
    delete from public.silo_cron_runs;
    update public.silo_cron_jobs set created_at = now(), updated_at = now();
  `);
  await db.query("select public.silo_cron_define('test_weekly', 'Weekly', $1, 'select 1;', 180)", [await weeklyTurn(hours)]);
};
const isLate = async () => (await one('select public.silo_cron_watchdog() as r')).r.late.some((x) => x.job_key === 'test_weekly');
const age = (what) => db.exec(`update public.silo_cron_jobs set ${what} where job_key = 'test_weekly'`);
const ran = (ago) => db.query(
  "insert into public.silo_cron_runs (job_key, started_at, finished_at, outcome) values ('test_weekly', now() - $1::interval, now() - $1::interval, 'ok')", [ago]);

// ── O ───────────────────────────────────────────────────────────────────────
await test('a job is late only once it has missed a turn of its own schedule', async () => {
  // Last turn five days ago, added yesterday: nothing has been missed.
  await onlyJob(120);
  await age("created_at = now() - interval '1 day', updated_at = now() - interval '1 day'");
  assert.equal(await isLate(), false, 'a weekly job is not stopped before its first turn');

  // It ran on that turn. The 180 minute window passed days ago.
  await ran('119 hours 55 minutes');
  await age("created_at = now() - interval '20 days', updated_at = now() - interval '20 days'");
  assert.equal(await isLate(), false, 'nor after every good run');

  // A turn five hours ago that it did not take.
  await onlyJob(5);
  await ran('7 days');
  await age("created_at = now() - interval '20 days', updated_at = now() - interval '20 days'");
  assert.equal(await isLate(), true, 'a missed weekly turn is late the same day');

  // Same facts, but that schedule was only set an hour ago.
  await age("updated_at = now() - interval '1 hour'");
  assert.equal(await isLate(), false, 'a new schedule is not judged by turns it never had');

  // A schedule nobody can read still has its window.
  await age("schedule = 'nonsense'");
  assert.equal(await isLate(), true, 'an unreadable schedule must not go unwatched');
});

// ── P ───────────────────────────────────────────────────────────────────────
await test('an alert leaves the bell when it stops being true, and can come back', async () => {
  await onlyJob(5);
  await age("created_at = now() - interval '20 days', updated_at = now() - interval '20 days'");
  const shown = async () => (await one("select count(*)::int as n from public.silo_notifications_v where title like '%test_weekly%'")).n;

  assert.equal(await isLate(), true);
  assert.equal(await shown(), 2);
  assert.equal(await isLate(), true);
  assert.equal(await shown(), 2, 'it stays while the job is still broken');

  // The false alarm: the job never ran, so its key is still "never".
  await age('updated_at = now()');
  assert.equal(await isLate(), false);
  assert.equal(await shown(), 0, 'gone from the bell');
  assert.equal((await one("select count(*)::int as n from public.silo_notifications where resolved_at is not null")).n, 2, 'and kept as a record');

  await age("updated_at = now() - interval '20 days'");
  assert.equal(await isLate(), true);
  assert.equal(await shown(), 2, 'the cleared alert must not silence a real one with the same key');

  // Other kinds are never touched, and an alert for a deleted job goes.
  await db.exec(`insert into public.silo_notifications (company_entity_id, kind, title, severity, target_user_id, event_key)
    values ('${CO}', 'task.assigned', 'A task', 'info', '${ADMIN}', '1')`);
  await db.exec("delete from public.silo_cron_jobs where job_key = 'test_weekly'");
  await db.query('select public.silo_cron_watchdog()');
  assert.equal(await shown(), 0);
  assert.equal((await one("select count(*)::int as n from public.silo_notifications_v where kind = 'task.assigned'")).n, 1);
});

// ── Q ───────────────────────────────────────────────────────────────────────
await test('switching workspace moves the alert instead of repeating it', async () => {
  await onlyJob(5);
  await age("created_at = now() - interval '20 days', updated_at = now() - interval '20 days'");
  await isLate();
  await db.exec(`update public.profiles set active_company_id = '${CO_B}' where id = '${ADMIN}'`);
  await isLate();
  const rows = await all(`select company_entity_id from public.silo_notifications where target_user_id = '${ADMIN}'`);
  assert.deepEqual(rows.map((r) => r.company_entity_id), [CO_B]);

  // Production already holds the same stall in two workspaces for one person.
  // Moving both into one would break the unique key and stop the watchdog.
  await db.exec(`insert into public.silo_notifications (company_entity_id, kind, title, severity, target_user_id, event_key, created_at)
    select '${CO}', kind, title, severity, target_user_id, event_key, created_at - interval '1 hour'
      from public.silo_notifications where target_user_id = '${ADMIN}'`);
  await db.exec(alertSql);
  assert.equal(await isLate(), true);
  assert.equal((await one(`select count(*)::int as n from public.silo_notifications_v where target_user_id = '${ADMIN}'`)).n, 1);
  await db.exec(`update public.profiles set active_company_id = '${CO}' where id = '${ADMIN}'`);
});

// ── R ───────────────────────────────────────────────────────────────────────
await test('the last good run of a rare job outlives the prune', async () => {
  await onlyJob(5);
  await ran('60 days');
  await ran('90 days');
  await isLate();
  const kept = await all("select round(extract(epoch from now() - started_at) / 86400)::int as d from public.silo_cron_runs where job_key = 'test_weekly'");
  assert.deepEqual(kept.map((r) => r.d), [60]);
  await db.exec("delete from public.silo_cron_jobs where job_key = 'test_weekly'");
});

// ── H ───────────────────────────────────────────────────────────────────────
await test('nothing this adds is callable from a browser role', async () => {
  const fns = [
    'silo_cron_secret(text)',
    'silo_cron_http(text, jsonb, jsonb)',
    'silo_cron_call(text, jsonb)',
    'silo_cron_call_once(text, text, jsonb)',
    'silo_cron_run_start(text)',
    'silo_cron_run_finish(uuid, text, integer, jsonb)',
    'silo_cron_watchdog()',
    'silo_cron_define(text, text, text, text, integer)',
    // Executes its argument as the definer. Only pg_cron, which already ran
    // that same SQL as the same role, may reach it.
    'silo_cron_run_sql(text, text)',
    'silo_cron_field(text, integer, integer, text[])',
    'silo_cron_next_turn(text, timestamptz)',
  ];
  for (const sig of fns) {
    for (const role of ['anon', 'authenticated']) {
      const r = await one(
        `select has_function_privilege($1, 'public.${sig}', 'execute') as can`, [role],
      );
      assert.equal(r.can, false, `${role} must not execute ${sig}`);
    }
  }
  // And the tables are read-only even for the admins who may look.
  for (const t of ['silo_cron_jobs', 'silo_cron_runs']) {
    const r = await one(
      `select has_table_privilege('authenticated', 'public.${t}', 'insert') as can`,
    );
    assert.equal(r.can, false, `authenticated must not insert into ${t}`);
    assert.equal((await one(`select relrowsecurity from pg_class where oid = 'public.${t}'::regclass`)).relrowsecurity, true);
  }
});

// ── N ───────────────────────────────────────────────────────────────────────
await test("a job's own timeout reaches the wire; every other job keeps 25s", async () => {
  await secrets();

  // A job carrying nothing gets the cap every job always had.
  await resetHttp(200, '{"ok":true}');
  await db.query("select public.silo_cron_call_once('silo_klaviyo_sync', 'silo-cron-dispatch', '{\"job\":\"klaviyo_sync\"}'::jsonb)");
  assert.equal(
    (await one("select value from public.test_curlopts where opt = 'CURLOPT_TIMEOUT_MS' order by id desc limit 1")).value,
    '25000',
  );

  // The same job, given its own limit in the manifest -- an UPDATE, no deploy.
  await db.exec("update public.silo_cron_jobs set timeout_ms = 60000 where job_key = 'silo_klaviyo_sync'");
  await resetHttp(200, '{"ok":true}');
  await db.query("select public.silo_cron_call_once('silo_klaviyo_sync', 'silo-cron-dispatch', '{\"job\":\"klaviyo_sync\"}'::jsonb)");
  assert.equal(
    (await one("select value from public.test_curlopts where opt = 'CURLOPT_TIMEOUT_MS' order by id desc limit 1")).value,
    '60000',
    "the job's own limit must be what the seam sets",
  );
  // ...and the run is still recorded the ordinary way.
  assert.equal(
    (await one("select outcome from public.silo_cron_runs where job_key = 'silo_klaviyo_sync' order by started_at desc limit 1")).outcome,
    'ok',
  );

  // A different job in the same database is unaffected: the value is published
  // per call, not stored on the session.
  await resetHttp(200, '{"ok":true}');
  await db.query("select public.silo_cron_call_once('silo_report_email_sync', 'silo-cron-dispatch', '{\"job\":\"report_email_sync\"}'::jsonb)");
  assert.equal(
    (await one("select value from public.test_curlopts where opt = 'CURLOPT_TIMEOUT_MS' order by id desc limit 1")).value,
    '25000',
    'one job must not inherit another job\'s limit',
  );

  // A stepping job calls silo_cron_call itself, publishing nothing, and keeps
  // 25s per step -- which is the point: that cap is what stops a hung endpoint
  // holding the worker through a loop.
  await resetHttp(200, '{"ok":true}');
  await db.query("select public.silo_cron_call('silo-cron-dispatch', '{}'::jsonb)");
  assert.equal(
    (await one("select value from public.test_curlopts where opt = 'CURLOPT_TIMEOUT_MS' order by id desc limit 1")).value,
    '25000',
  );

  await db.exec("update public.silo_cron_jobs set timeout_ms = null where job_key = 'silo_klaviyo_sync'");
});

// ── O ───────────────────────────────────────────────────────────────────────
await test('the seam clamps whatever it is handed, and the manifest refuses the rest', async () => {
  await secrets();

  // The column is the first guard: a typo'd hour is rejected outright.
  await assert.rejects(
    db.exec("update public.silo_cron_jobs set timeout_ms = 3600000 where job_key = 'silo_klaviyo_sync'"),
    /timeout_ms/,
  );
  await assert.rejects(
    db.exec("update public.silo_cron_jobs set timeout_ms = 10 where job_key = 'silo_klaviyo_sync'"),
    /timeout_ms/,
  );

  // ...and the seam clamps anyway, because it must be safe whatever reaches
  // the setting -- a definer function cannot trust its own session.
  for (const [set, expected] of [['999999999', '120000'], ['1', '5000'], ['not-a-number', '25000'], ['', '25000']]) {
    await resetHttp(200, '{"ok":true}');
    await db.exec('begin');
    await db.query('select set_config($1, $2, true)', ['silo.cron_timeout_ms', set]);
    await db.query("select public.silo_cron_http('https://project.supabase.co/functions/v1/x', '{}'::jsonb, '{}'::jsonb)");
    await db.exec('commit');
    assert.equal(
      (await one("select value from public.test_curlopts where opt = 'CURLOPT_TIMEOUT_MS' order by id desc limit 1")).value,
      expected,
      `setting ${JSON.stringify(set)} must reach the wire as ${expected}`,
    );
  }
});

console.log(`1..${n}`);
