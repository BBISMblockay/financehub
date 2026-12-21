// 20261221230000_report_cache_tick_budget.sql on real PostgreSQL (PGlite), on
// top of the migration it replaces, both applied twice the way
// apply_all_post_merge.sql replays every file.
//
// WHY THIS FILE EXISTS. On 2026-12-21 every browser read in SILO was being
// cancelled at the 8 s cap, in every module, and no page was at fault: the
// minute-by-minute report warm loop had grown to 42 s a run, 3 TB of disk
// reads, and was holding the instance for about three quarters of every hour
// recomputing boards nobody had opened in days. 93 of 94 entries matched its
// due test at once, averaging 13.6 s each, so the queue could never go quiet.
//
// The migration bounds the loop three ways, and the point of this suite is
// that the bound is a property of the code rather than of today's row counts:
//
//   A  it applies on top of the old function, twice, and leaves ONE callable
//      signature -- pg_cron calls it with no arguments, so two all-default
//      candidates would be an ambiguous call failing every minute
//   B  only boards somebody opened in the last two days are recomputed; an
//      older entry keeps and still serves the rows it has
//   C  a report is due no sooner than 60x what it last cost, floored at ten
//      minutes, so an expensive tile cannot hold a cheap one's slot
//   D  an entry slower than the per-entry ceiling is never STARTED -- pg_cron's
//      own statement timeout would kill it -- and says why in last_error
//   F  the verify fragment this ships with says ok against the applied schema,
//      and names the fault when a bound is undone
//   E  the budget is priced against what each entry COSTS: two reports that
//      each fit the leftover alone do not both start, a cheap one still warms
//      in what is left, and only ONE entry whose cost is unknown runs per tick
//
// Run: node --test scripts/tests/report-cache-budget-database.test.mjs
//
// Mutations (each must fail at least one assertion):
//   fourteendays   keep the old 14-day want window
//   nobackoff      keep the flat 10-minute staleness, ignoring cost
//   noceiling      start an entry however slow it last was
//   nocostguard    check only that budget is left, not that this entry fits it
//   manyunmeasured let more than one unpriced entry run in a tick
//   keepsoldsig    leave the two-argument signature in place
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const BASE = new URL('../../supabase/migrations/20261214210000_silo_report_result_cache.sql', import.meta.url);
const MIGRATION = new URL('../../supabase/migrations/20261221230000_report_cache_tick_budget.sql', import.meta.url);
const RUNNER = new URL('../../supabase/migrations/20261030100000_readonly_query_refuse_identity_switch.sql', import.meta.url);
const VERIFY = new URL('../../supabase/verify_v2_schema.d/report_cache_tick_budget.sql', import.meta.url);

const MUT = process.env.SILO_REPORT_BUDGET_MUTATION || '';
const MUTS = ['fourteendays', 'nobackoff', 'noceiling', 'nocostguard', 'manyunmeasured', 'keepsoldsig'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

function mutate(sql) {
  const swap = (from, to) => {
    if (!sql.includes(from)) throw new Error(`mutation ${MUT} could not find its target`);
    sql = sql.split(from).join(to);
  };
  if (MUT === 'fourteendays') swap("where r.last_wanted_at > now() - interval '2 days'", "where r.last_wanted_at > now() - interval '14 days'");
  if (MUT === 'nobackoff') {
    swap(`         and (r.computed_at is null
              or r.computed_at < now() - greatest(
                   interval '10 minutes',
                   make_interval(secs => coalesce(r.duration_ms, 0) / 1000.0 * 60)))`,
      `         and (r.computed_at is null or r.computed_at < now() - interval '10 minutes')`);
  }
  if (MUT === 'noceiling') {
    swap("         and coalesce(r.duration_ms, 0) <= greatest(coalesce(p_max_seconds, 60), 5) * 1000\n", '');
  }
  if (MUT === 'nocostguard') {
    swap(`    continue when j.duration_ms is not null
      and clock_timestamp() + make_interval(secs => j.duration_ms / 1000.0)
          > v_started + make_interval(secs => v_budget);`, '');
  }
  if (MUT === 'manyunmeasured') swap('    exit when j.duration_ms is null;\n', '');
  if (MUT === 'keepsoldsig') swap('drop function if exists public.silo_report_cache_tick(integer, integer);', '');
  return sql;
}

const A = randomUUID();
const people = Array.from({ length: 8 }, () => randomUUID());

const db = new PGlite();
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await rows(sql, params))[0];

await db.exec(`
create role anon;
create role authenticated;
create role service_role;
create schema auth;
create schema supabase_migrations;
create table supabase_migrations.schema_migrations (version text primary key, name text);
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
create table public.profiles (id uuid primary key, active_company_id uuid,
  role text, department text, is_active boolean not null default true);
insert into public.profiles (id, active_company_id, role)
  select p, '${A}', 'admin' from unnest(array[${people.map((p) => `'${p}'::uuid`).join(',')}]) p;
create table public.entity_memberships (user_id uuid, entity_id uuid, role text);
create function auth.uid() returns uuid language sql stable as
  $$ select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
create function public.active_company_id() returns uuid language sql stable security definer as
  $$ select coalesce((select p.active_company_id from public.profiles p where p.id = auth.uid()),
                     nullif(current_setting('test.company', true), '')::uuid) $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as $$ begin return; end $$;

create table public.silo_cron_jobs (job_key text primary key, purpose text, schedule text,
  overdue_minutes integer, records_itself boolean not null default false,
  is_active boolean not null default true, created_at timestamptz default now(), updated_at timestamptz default now());
create table public.silo_cron_runs (id uuid primary key default gen_random_uuid(), job_key text,
  started_at timestamptz default now(), finished_at timestamptz, outcome text, steps integer, detail jsonb);
create table public.probe_cron (job_key text, schedule text, command text);
create function public.silo_cron_define(p_job_key text, p_purpose text, p_schedule text, p_command text, p_overdue integer)
returns void language plpgsql as $$
begin
  insert into public.silo_cron_jobs (job_key, purpose, schedule, overdue_minutes)
  values (p_job_key, p_purpose, p_schedule, p_overdue)
  on conflict (job_key) do update set purpose = excluded.purpose, schedule = excluded.schedule;
  delete from public.probe_cron where job_key = p_job_key;
  insert into public.probe_cron values (p_job_key, p_schedule, p_command);
end $$;
create function public.silo_cron_run_start(p_job_key text) returns uuid language plpgsql security definer as $$
declare v uuid;
begin
  if not exists (select 1 from public.silo_cron_jobs j where j.job_key = p_job_key and j.is_active) then return null; end if;
  insert into public.silo_cron_runs (job_key) values (p_job_key) returning id into v;
  return v;
end $$;
create function public.silo_cron_run_finish(p_run uuid, p_outcome text, p_steps integer default 0, p_detail jsonb default '{}'::jsonb)
returns void language sql security definer as $$
  update public.silo_cron_runs set finished_at = now(), outcome = p_outcome, steps = p_steps, detail = p_detail where id = p_run;
$$;

create table public.widget_rows (company_entity_id uuid, label text);
alter table public.widget_rows enable row level security;
create policy widget_rows_own on public.widget_rows for select to authenticated
  using (company_entity_id = (select public.active_company_id()));
grant select on public.widget_rows to authenticated;
insert into public.widget_rows values ('${A}', 'alpha');
`);

await db.exec(await readFile(RUNNER, 'utf8'));
const baseSql = await readFile(BASE, 'utf8');
const migrationSql = mutate(await readFile(MIGRATION, 'utf8'));

// The report a tile runs. Its own SQL carries how long it should take, so a
// test can describe cost without a clock: `pg_sleep` inside a plain SELECT,
// which the runner accepts and the tick's sub-transaction rolls back like any
// other read.
const report = (ms, tag) => `select label, pg_sleep(${(ms / 1000).toFixed(3)}) from public.widget_rows where label = 'alpha' /* ${tag} */`;

// Seed one entry per person, so the two-per-person fairness step never
// confuses a budget assertion with a fairness one.
let seat = 0;
async function seed({ tag, costMs = 0, wantedMinutesAgo = 0, computedMinutesAgo = null, durationMs = null }) {
  const uid = people[seat++ % people.length];
  const sql = report(costMs, tag);
  await one(`insert into public.silo_report_results
      (company_entity_id, requested_by, sql_hash, query_sql, status, last_wanted_at, computed_at, duration_ms)
    values ($1, $2, md5($3), $3, $4, now() - make_interval(mins => $5),
            case when $6::int is null then null else now() - make_interval(mins => $6::int) end, $7)
    returning id`,
  [A, uid, sql, computedMinutesAgo === null ? 'wanted' : 'ok', wantedMinutesAgo, computedMinutesAgo, durationMs]);
  return tag;
}
const warmed = async () => (await rows(
  `select query_sql, computed_at, last_error from public.silo_report_results order by query_sql`))
  .filter((r) => r.computed_at && Date.now() - new Date(r.computed_at).getTime() < 60_000)
  .map((r) => r.query_sql.match(/\/\* (.+) \*\//)[1]);
const tick = async (limit = 10, budget = 30, maxSeconds = 60) =>
  (await one('select public.silo_report_cache_tick($1, $2, $3) as r', [limit, budget, maxSeconds])).r;
const clear = () => db.exec('delete from public.silo_report_results;');

test('A applies on top of the old function, twice, leaving one callable signature', async () => {
  await db.exec(baseSql);
  await db.exec(baseSql);
  await db.exec(migrationSql);
  await db.exec(migrationSql);
  const sigs = await rows(`select pg_get_function_identity_arguments(p.oid) as args
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'silo_report_cache_tick' order by 1`);
  assert.deepEqual(sigs.map((s) => s.args), ['p_limit integer, p_budget_seconds integer, p_max_seconds integer'],
    'pg_cron calls the tick with no arguments: a second all-default signature is an ambiguous call every minute');
  // And the scheduler still calls it that way.
  const job = await one(`select command from public.probe_cron where job_key = 'report_cache_refresh'`);
  assert.equal(job.command, 'select public.silo_report_cache_tick();');
  await one('select public.silo_report_cache_tick() as r');
});

test('B only a board opened in the last two days is recomputed', async () => {
  await clear();
  // Both already measured, so neither is the one unpriced entry a tick stops
  // after -- this test is about the want window and nothing else.
  await seed({ tag: 'opened-today', wantedMinutesAgo: 1, computedMinutesAgo: 20, durationMs: 1000 });
  await seed({ tag: 'opened-five-days-ago', wantedMinutesAgo: 5 * 24 * 60, computedMinutesAgo: 5 * 24 * 60, durationMs: 1000 });
  await tick(10, 120, 60);
  assert.deepEqual(await warmed(), ['opened-today'],
    'an entry nobody has opened in days must keep the rows it has rather than be recomputed every minute');
  // It still holds its rows: parked from the refresh is not deleted.
  const kept = await one(`select count(*)::int as n from public.silo_report_results
     where query_sql like '%opened-five-days-ago%'`);
  assert.equal(kept.n, 1);
});

test('C a report is due no sooner than 60x what it last cost', async () => {
  await clear();
  // Both computed 15 minutes ago, both past the ten-minute floor, and the
  // budget is wide enough that only the backoff can keep either out. The cheap
  // one is due; the 30-second one is not due for half an hour.
  await seed({ tag: 'cheap-five-seconds', wantedMinutesAgo: 1, computedMinutesAgo: 15, durationMs: 5_000 });
  await seed({ tag: 'dear-thirty-seconds', wantedMinutesAgo: 2, computedMinutesAgo: 15, durationMs: 30_000 });
  await tick(10, 120, 60);
  assert.deepEqual(await warmed(), ['cheap-five-seconds'],
    'a report that costs a minute must not claim a slot as often as one that costs five seconds');
});

test('D an entry slower than the ceiling is never started, and says why', async () => {
  await clear();
  // Budget wide enough to hold it, so the ceiling is the only thing refusing
  // it: otherwise the cost guard would mask this.
  await seed({ tag: 'two-minutes', computedMinutesAgo: 24 * 60, durationMs: 120_000 });
  const res = await tick(10, 300, 60);
  assert.deepEqual(await warmed(), [],
    "pg_cron's session carries the database statement timeout: starting a report slower than the ceiling only spends the instance and records a failure");
  assert.equal(res.failed, 0, 'it is parked, not failed');
  const row = await one(`select last_error, attempts from public.silo_report_results`);
  assert.match(row.last_error, /Too slow to warm in the background/);
  assert.equal(row.attempts, 0, 'parking must not burn an attempt');
  // Said once, not rewritten every minute.
  const before = await one('select updated_at from public.silo_report_results');
  await tick(10, 300, 60);
  const after = await one('select updated_at from public.silo_report_results');
  assert.equal(String(before.updated_at), String(after.updated_at));
});

test('E the budget is priced against what each entry costs', async () => {
  await clear();
  // Two measured 4-second reports and one measured 0.2-second report, against a
  // 5-second budget. Checking only "is there budget left" let both 4-second
  // reports start and the tick ran 8 seconds.
  // Wanted-at decides the order within a batch, so the test names which entry
  // the loop reaches first instead of leaving it to the row order.
  await seed({ tag: 'four-a', costMs: 4000, wantedMinutesAgo: 1, computedMinutesAgo: 60, durationMs: 4000 });
  await seed({ tag: 'four-b', costMs: 4000, wantedMinutesAgo: 2, computedMinutesAgo: 61, durationMs: 4000 });
  await seed({ tag: 'quick', costMs: 200, wantedMinutesAgo: 3, computedMinutesAgo: 62, durationMs: 200 });
  const res = await tick(10, 5, 60);
  const got = await warmed();
  assert.ok(got.includes('four-a'), 'the first entry always starts');
  assert.ok(!got.includes('four-b'), 'a second entry that cannot finish inside the budget must not start');
  assert.ok(got.includes('quick'), 'a cheap entry still warms in the leftover');
  assert.ok(res.ms < 5000 + 1500, `a tick must stay inside its budget, took ${res.ms}ms`);
});

test('E2 only one entry whose cost is unknown runs per tick', async () => {
  await clear();
  await seed({ tag: 'new-a', costMs: 2000, wantedMinutesAgo: 1 });
  await seed({ tag: 'new-b', costMs: 2000, wantedMinutesAgo: 2 });
  const res = await tick(10, 5, 60);
  assert.equal((await warmed()).length, 1,
    'an unmeasured entry cannot be priced before it runs, so a tick takes at most one of them');
  assert.ok(res.ms < 2000 + 1500, `took ${res.ms}ms`);
});

test('F the verify fragment says ok against the applied schema', async () => {
  const sql = (await readFile(VERIFY, 'utf8')).trim().replace(/;\s*$/, '');
  const row = await one(`select * from (${sql}) v`);
  const value = Object.values(row)[0];
  // A mutation that undoes a bound must make the fragment say so rather than
  // leave the drift check green: that is the whole point of shipping one.
  if (MUT === 'fourteendays' || MUT === 'nocostguard' || MUT === 'keepsoldsig') {
    assert.match(value, /^BROKEN/, `the fragment must catch ${MUT}`);
  } else {
    assert.equal(value, 'ok: report cache tick is bounded');
  }
});
