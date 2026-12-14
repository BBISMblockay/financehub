// 20261214210000_silo_report_result_cache.sql on real PostgreSQL (PGlite),
// applied twice, the way apply_all_post_merge.sql replays every file.
//
// WHY THIS FILE EXISTS. A dashboard tile whose query cannot finish inside the
// 8 s every signed-in read is cancelled at now draws the result SILO computed
// last, and a job inside the database recomputes it. Two things in that are
// worth proving rather than reasoning about:
//
//   * a remembered result was computed under ONE person's RLS, so it must
//     never reach another reader, another workspace, or the person's own
//     session in a different workspace; and
//   * the refresh runs each report AS THE PERSON WHO WANTS IT -- role and JWT
//     claims, inside a sub-transaction that is rolled back -- never as the
//     job's owner, which would return rows RLS refused and then serve them.
//
// What this proves:
//   A  the migration applies, twice, and schedules an unwrapped minute job
//   B  RLS: a result belongs to one person in one company, nobody can delete
//   C  note_timeout stores one SELECT, caps a person's list, and answers with
//      what is already held
//   D  save updates an entry and never creates one, and retires it from the
//      refresh a day after the live read starts working again
//   E  the tick computes under the REQUESTER's RLS, writes the rows, and
//      restores role / read-only afterwards
//   F  a report that writes is undone, and a refresh that fails keeps the
//      rows that were already there
//   G  nobody wanted it in a month: the entry goes
//   H  the verify fragment runs, says ok, and reads no row of the table
//   I  CI runs this suite and every mutation in it
//
// Run: node --test scripts/tests/report-result-cache-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MIGRATION = new URL('../../supabase/migrations/20261214210000_silo_report_result_cache.sql', import.meta.url);
// The real runner, so the tick's impersonated read goes through the same
// validation, the same read-only transaction and the same 1000-row page the
// browser gets -- not a stand-in that cannot disagree with it.
const RUNNER = new URL('../../supabase/migrations/20261030100000_readonly_query_refuse_identity_switch.sql', import.meta.url);
const VERIFY = new URL('../../supabase/verify_v2_schema.d/silo_report_results.sql', import.meta.url);

const MUT = process.env.SILO_REPORT_CACHE_MUTATION || '';
const MUTS = ['ownerrls', 'anyreader', 'othercompany', 'nosentinel', 'savecreates',
  'losesrows', 'ignoresdirect', 'nocap', 'keepsclaim', 'anycompanyrefresh', 'companyoutofkey',
  'onepersontakesall', 'savesanysize', 'nolock', 'clientwrites', 'failsforever',
  'nofingerprint', 'timeoutkeepsrows', 'fingerprintnotstamped', 'policyignoresrole'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

function mutate(sql) {
  const swap = (from, to) => {
    if (!sql.includes(from)) throw new Error(`mutation ${MUT} could not find its target`);
    sql = sql.split(from).join(to);
  };
  // The refresh reads as the job's owner instead of as the person.
  if (MUT === 'ownerrls') {
    swap("      perform set_config('role', 'authenticated', true);\n", '');
  }
  // get() hands back rows computed under authority the reader has since lost.
  if (MUT === 'nofingerprint') {
    swap('  if v.auth_fingerprint is distinct from v_fp then', '  if false then');
  }
  // The timeout path -- the one a slow board actually calls -- keeps them.
  if (MUT === 'timeoutkeepsrows') {
    swap(`         result_rows    = case when r.auth_fingerprint is distinct from v_fp
                               then null else r.result_rows end,`,
      '         result_rows    = r.result_rows,');
  }
  // A refreshed result is stored without saying what it was computed under.
  if (MUT === 'fingerprintnotstamped') {
    swap('             auth_fingerprint   = v_fp,\n', '');
  }
  // The table itself stops checking, so a direct PostgREST read gets the
  // rows the get function refuses.
  if (MUT === 'policyignoresrole') {
    swap('             and auth_fingerprint is not distinct from (select public.silo_report_auth_fingerprint())',
      '             and true');
  }
  // One person's result is offered to every reader in the company.
  if (MUT === 'anyreader') {
    swap(`      using (requested_by = (select auth.uid())
             and company_entity_id = (select public.active_company_id()));`,
      '      using (company_entity_id = (select public.active_company_id()));');
  }
  // The reader's own entry from a workspace they have left comes back here:
  // numbers from one company drawn under another company's board. BOTH
  // guards go: the policy's company test and the functions' own. They are
  // belt and braces over the same property, so removing one alone is
  // invisible -- which is the point of keeping both.
  if (MUT === 'othercompany') {
    swap('     and r.company_entity_id = v_co\n', '');
    swap('and company_entity_id = (select public.active_company_id())', '');
  }
  // Nothing unwinds the impersonation: the write that follows is attempted as
  // the reader, inside a read-only transaction.
  if (MUT === 'nosentinel') {
    swap("      raise exception using errcode = 'P0001', message = '__silo_report_cache_done__';\n", '');
  }
  // save() becomes an upsert, so any query a person runs joins the refresh.
  if (MUT === 'savecreates') {
    swap(`  update public.silo_report_results r
     set result_rows       = p_rows,`,
      `  insert into public.silo_report_results
    (company_entity_id, requested_by, sql_hash, p_offset, query_sql, status)
  values (v_co, auth.uid(), md5(p_sql), v_off, p_sql, 'ok')
  on conflict on constraint silo_report_results_key do nothing;

  update public.silo_report_results r
     set result_rows       = p_rows,`);
  }
  // A failed refresh throws away the rows it could not replace.
  if (MUT === 'losesrows') {
    swap(`         set status             = case when result_rows is null then 'failed' else status end,
             last_error         = v_err,`,
      `         set status             = 'failed',
             result_rows        = null,
             last_error         = v_err,`);
  }
  // A report that works again keeps being recomputed every ten minutes.
  if (MUT === 'ignoresdirect') {
    swap("       and (r.last_direct_ok_at is null or r.last_direct_ok_at < now() - interval '1 day')\n", '');
  }
  // One person can put any number of queries on the refresh list.
  if (MUT === 'nocap') swap('    if v_mine < 300 then', '    if true then');
  // The claim is never released, so one slow report blocks its own next run.
  if (MUT === 'keepsclaim') swap('             refresh_started_at = null,\n', '');
  // The refresh recomputes an entry under whichever workspace the person is
  // in NOW, and writes those rows into the other workspace's entry.
  if (MUT === 'anycompanyrefresh') {
    swap(`      if public.active_company_id() is distinct from j.company_entity_id then
        raise exception using errcode = 'P0001', message = '__silo_report_cache_skip__';
      end if;\n\n`, '');
  }
  // One person, one query, two workspaces: the second collides with the first.
  if (MUT === 'companyoutofkey') {
    swap('unique (requested_by, company_entity_id, sql_hash, p_offset)', 'unique (requested_by, sql_hash, p_offset)');
  }
  // One account's backlog takes every slot there is.
  if (MUT === 'onepersontakesall') swap('     where d.rn <= 2\n', '');
  // Two ticks may run at once, and the claim cannot stop them.
  if (MUT === 'nolock') {
    swap(`  if not pg_try_advisory_xact_lock(hashtext('silo_report_cache_tick')::bigint) then
    perform public.silo_cron_run_finish(v_run, 'skipped', 0,
      jsonb_build_object('skipped', 'a tick is already running'));
    return jsonb_build_object('skipped', 'running');
  end if;\n`, '');
  }
  // The table is writable through PostgREST, so every guard in the three
  // functions can simply be gone round.
  if (MUT === 'clientwrites') {
    swap('grant select on public.silo_report_results to authenticated;',
      'grant select, insert, update on public.silo_report_results to authenticated;');
  }
  // An entry that worked once and is broken now is retried every minute for
  // ever, because the give-up count only looked at entries with no rows.
  if (MUT === 'failsforever') swap('         and r.attempts < 5\n', '');
  // save() takes any number of rows, past the page the runner would return.
  if (MUT === 'savesanysize') swap("     or jsonb_array_length(p_rows) > 1000 then", '     then');
  return sql;
}

const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const UA = 'aaaaaaaa-0000-4000-8000-000000000001';
const UB = 'aaaaaaaa-0000-4000-8000-000000000002';
const SQL = 'select label from widget_rows order by label';

const db = new PGlite();
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await rows(sql, params))[0];
// The scheduler's session: postgres, carrying nobody's identity.
const asOwner = async () => {
  await db.exec('reset role;');
  await db.query('select set_config($1, $2, false)', ['request.jwt.claims', '']);
};
// A signed-in reader, the way PostgREST presents one: the role, and the JWT
// claims auth.uid() reads. Identity travels in the CLAIMS, which is what lets
// the refresh impersonate at all.
const as = async (uid, company) => {
  await db.exec('reset role;');
  await db.query('select set_config($1, $2, false)',
    ['request.jwt.claims', uid && uid !== 'anon' ? JSON.stringify({ sub: uid, role: 'authenticated' }) : '']);
  await db.query('select set_config($1, $2, false)', ['test.company', company || '']);
  await db.exec(uid === 'anon' ? 'set role anon;' : 'set role authenticated;');
};

// ── The platform around the migration ──────────────────────────────────────
// auth.uid() and active_company_id() are the two the policies decide with, and
// active_company_id() is read while the tick is impersonating, so it resolves
// from the session identity exactly as production's does (profiles row), not
// from whatever the test last set.
await db.exec(`
create role anon;
create role authenticated;
create role service_role;
create schema auth;
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
-- The four columns every gate in this schema judges, because the migration
-- hashes them into auth_fingerprint: a held result belongs to the authority it
-- was computed under, not only to the person.
create table public.profiles (id uuid primary key, active_company_id uuid,
  role text, department text, is_active boolean not null default true);
insert into public.profiles (id, active_company_id, role)
  values ('${UA}', '${A}', 'admin'), ('${UB}', '${B}', 'admin');
create table public.entity_memberships (user_id uuid, entity_id uuid, role text);
insert into public.entity_memberships values
  ('${UA}', '${A}', 'admin'), ('${UA}', '${B}', 'admin'), ('${UB}', '${B}', 'admin');
-- Supabase's own: the identity is in request.jwt.claims, not in the session.
create function auth.uid() returns uuid language sql stable as
  $$ select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
create function public.active_company_id() returns uuid language sql stable security definer as
  $$ select coalesce((select p.active_company_id from public.profiles p where p.id = auth.uid()),
                     nullif(current_setting('test.company', true), '')::uuid) $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as $$ begin return; end $$;

-- The scheduler, enough of it to see what the migration defines.
create table public.silo_cron_jobs (job_key text primary key, purpose text, schedule text,
  overdue_minutes integer, records_itself boolean not null default false,
  is_active boolean not null default true, created_at timestamptz default now(), updated_at timestamptz default now());
create table public.silo_cron_runs (id uuid primary key default gen_random_uuid(), job_key text,
  started_at timestamptz default now(), finished_at timestamptz, outcome text, steps integer, detail jsonb);
create table public.probe_cron (job_key text, schedule text, command text);
create function public.silo_cron_define(p_job_key text, p_purpose text, p_schedule text, p_command text, p_overdue integer)
returns void language plpgsql as $$
declare v_records boolean; v_command text := p_command;
begin
  insert into public.silo_cron_jobs (job_key, purpose, schedule, overdue_minutes)
  values (p_job_key, p_purpose, p_schedule, p_overdue)
  on conflict (job_key) do update set purpose = excluded.purpose, schedule = excluded.schedule;
  select j.records_itself into v_records from public.silo_cron_jobs j where j.job_key = p_job_key;
  if coalesce(v_records, false) = false and coalesce(v_command, '') !~ 'silo_cron_(call_once|run_sql)' then
    v_command := format('select public.silo_cron_run_sql(%L, %L);', p_job_key, p_command);
  end if;
  delete from public.probe_cron where job_key = p_job_key;
  insert into public.probe_cron values (p_job_key, p_schedule, v_command);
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

-- What a tile's report reads: one company-scoped table under RLS, plus a
-- table the reader may not touch at all.
create table public.widget_rows (company_entity_id uuid, label text);
alter table public.widget_rows enable row level security;
create policy widget_rows_own on public.widget_rows for select to authenticated
  using (company_entity_id = (select public.active_company_id()));
grant select on public.widget_rows to authenticated;
insert into public.widget_rows values ('${A}', 'alpha'), ('${A}', 'alpha2'), ('${B}', 'bravo');

-- A table only an admin of the company may read, which is what a downgrade
-- changes. Its policy is the shape SILO's money and people tables use.
create table public.payroll_rows (company_entity_id uuid, label text);
alter table public.payroll_rows enable row level security;
-- Through a definer gate, the way every money and people policy in SILO
-- reaches the membership row.
create function public.fixture_is_company_admin() returns boolean language sql stable security definer as $$
  select exists (select 1 from public.entity_memberships em
                   join public.profiles p on p.id = em.user_id
                  where em.user_id = auth.uid() and em.entity_id = p.active_company_id
                    and em.role in ('owner_admin', 'admin'));
$$;
create policy payroll_rows_admin on public.payroll_rows for select to authenticated
  using (company_entity_id = (select public.active_company_id())
         and (select public.fixture_is_company_admin()));
grant select on public.payroll_rows to authenticated;
insert into public.payroll_rows values ('${A}', 'secret-pay'), ('${B}', 'other-pay');
create table public.scratch (note text);
grant select, insert on public.scratch to authenticated;
`);

await db.exec(await readFile(RUNNER, 'utf8'));
const migrationSql = mutate(await readFile(MIGRATION, 'utf8'));

const noteTimeout = async (sql = SQL, off = 0) =>
  (await one('select public.silo_report_result_note_timeout($1, $2, $3) as r',
    [sql, off, 'canceling statement due to statement timeout'])).r;
const get = async (sql = SQL, off = 0) =>
  (await one('select public.silo_report_result_get($1, $2) as r', [sql, off])).r;
const tick = async () => { await asOwner(); return (await one('select public.silo_report_cache_tick() as r')).r; };

test('A  the migration applies, twice, and schedules a minute job that records itself', async () => {
  await asOwner();
  await db.exec(migrationSql);
  await db.exec(migrationSql);
  const job = await one(`select schedule, command from public.probe_cron where job_key = 'report_cache_refresh'`);
  assert.equal(job.schedule, '* * * * *');
  // Unwrapped: silo_cron_run_sql is security definer, and `set role` is
  // refused inside one, so a wrapped tick could impersonate nobody.
  assert.equal(job.command, 'select public.silo_report_cache_tick();');
  assert.equal((await one(`select records_itself from public.silo_cron_jobs where job_key = 'report_cache_refresh'`)).records_itself, true);
  assert.equal((await one(`select prosecdef from pg_proc where proname = 'silo_report_cache_tick'`)).prosecdef, false,
    'the tick must be SECURITY INVOKER: Postgres refuses `set role` inside a security-definer function');
});

test('B  a result belongs to one person in one company', async () => {
  await asOwner();
  assert.equal((await one(`select relrowsecurity as rls from pg_class where oid = 'public.silo_report_results'::regclass`)).rls, true);
  for (const priv of ['insert', 'update', 'delete']) {
    assert.equal((await one(`select has_table_privilege('authenticated', 'public.silo_report_results', $1) as ok`, [priv])).ok, false,
      `authenticated must not ${priv} directly: PostgREST would then let anyone put any query on the refresh list, and the functions' guards would be advisory`);
  }
  for (const fn of ['silo_report_result_get(text, integer)', 'silo_report_result_note_timeout(text, integer, text)',
    'silo_report_result_save(text, integer, jsonb, integer)']) {
    assert.equal((await one(`select p.prosecdef from pg_proc p where p.oid = to_regprocedure($1)`, ['public.' + fn])).prosecdef, true,
      `${fn} does the writing, so it is definer -- and every statement in it names auth.uid() itself`);
  }
  for (const priv of ['select', 'insert', 'update']) {
    assert.equal((await one(`select has_table_privilege('anon', 'public.silo_report_results', $1) as ok`, [priv])).ok, false,
      `anon must not ${priv}`);
  }
  assert.equal((await one(`select has_function_privilege('authenticated', 'public.silo_report_cache_tick(integer, integer)', 'execute') as ok`)).ok, false,
    'the refresh is the scheduler\'s, not a client\'s');

  await as(UA, A);
  await noteTimeout();
  await tick();

  await as(UA, A);
  const mine = await get();
  assert.equal(mine.state, 'ok');
  assert.deepEqual(mine.rows, [{ label: 'alpha' }, { label: 'alpha2' }]);

  await as(UB, B);
  assert.equal((await get()).state, 'none', "another person never reads a result computed under someone else's RLS");
  await asOwner();
  assert.equal((await rows(`select 1 from public.silo_report_results`)).length, 1);

  // The same person, in a different workspace: the entry they left behind in
  // the other one is not theirs to see here either.
  await db.query(`update public.profiles set active_company_id = $1 where id = $2`, [B, UA]);
  await as(UA, B);
  assert.equal((await get()).state, 'none');
  await asOwner();
  await db.query(`update public.profiles set active_company_id = $1 where id = $2`, [A, UA]);
});

test('C  note_timeout stores one SELECT, answers with what is held, and caps the list', async () => {
  await as(UA, A);
  // Already computed by test B: the tile gets the rows back on the spot.
  const again = await noteTimeout();
  assert.equal(again.state, 'ok');
  assert.deepEqual(again.rows, [{ label: 'alpha' }, { label: 'alpha2' }]);

  assert.equal((await noteTimeout('delete from widget_rows')).state, 'none', 'never a write');
  assert.equal((await noteTimeout('   -- a note\n  select 1 as n')).state, 'wanted', 'a leading comment is still a SELECT');
  await asOwner();
  assert.equal((await rows(`select 1 from public.silo_report_results where query_sql like 'delete%'`)).length, 0);

  // The cap: 300 entries for one person, and the 301st is simply not kept.
  await db.query(`insert into public.silo_report_results (company_entity_id, requested_by, sql_hash, p_offset, query_sql, status)
    select $1, $2, md5('filler' || g::text), 0, 'select ' || g::text, 'wanted' from generate_series(1, 320) g`, [A, UA]);
  await as(UA, A);
  assert.equal((await noteTimeout('select 999 as over_the_cap')).state, 'none');
  await asOwner();
  assert.equal((await rows(`select 1 from public.silo_report_results where query_sql = 'select 999 as over_the_cap'`)).length, 0);
  // The cap is about taking on a NEW query: an entry that exists is still
  // brought up to date, or a person at the cap would stop being refreshed.
  await db.query(`update public.silo_report_results set attempts = 4, last_wanted_at = now() - interval '2 days' where query_sql = $1`, [SQL]);
  await as(UA, A);
  await noteTimeout();
  await asOwner();
  const kept = await one(`select attempts, last_wanted_at from public.silo_report_results where query_sql = $1`, [SQL]);
  assert.equal(kept.attempts, 0);
  assert.ok(Date.now() - new Date(kept.last_wanted_at).getTime() < 60000);
  await db.query(`delete from public.silo_report_results where query_sql like 'select %' and query_sql <> $1`, [SQL]);
});

test('D  save keeps a held result current and never creates one', async () => {
  await asOwner();
  await db.exec(`delete from public.silo_report_results`);
  await as(UA, A);
  await noteTimeout();
  await tick();
  await as(UA, A);
  await db.query(`select public.silo_report_result_save($1, 0, $2::jsonb, 42)`,
    ['select 1 as never_held', JSON.stringify([{ never_held: 1 }])]);
  await asOwner();
  assert.equal((await rows(`select 1 from public.silo_report_results where query_sql = 'select 1 as never_held'`)).length, 0,
    'a query that has always been fast must not join the refresh list');

  await as(UA, A);
  const tooMany = JSON.stringify(Array.from({ length: 1001 }, (_, i) => ({ label: 'n' + i })));
  await db.query(`select public.silo_report_result_save($1, 0, $2::jsonb, 42)`, [SQL, tooMany]);
  assert.notEqual((await get()).row_count, 1001, 'never more than the page the runner itself would return');

  await db.query(`select public.silo_report_result_save($1, 0, $2::jsonb, 42)`,
    [SQL, JSON.stringify([{ label: 'fresh' }])]);
  const held = await get();
  assert.deepEqual(held.rows, [{ label: 'fresh' }]);
  assert.equal(held.error, null);

  await asOwner();
  const row = await one(`select status, last_direct_ok_at from public.silo_report_results where query_sql = $1`, [SQL]);
  assert.equal(row.status, 'ok');
  assert.ok(row.last_direct_ok_at, 'the live read working again is recorded');
  // And that is what takes it out of the refresh: due again only a day later.
  await db.query(`update public.silo_report_results set computed_at = now() - interval '1 hour' where query_sql = $1`, [SQL]);
  assert.equal((await tick()).computed, 0, 'a report the browser can run again is not recomputed every ten minutes');
});

test('E  the refresh runs the report AS the person, and restores the session', async () => {
  await asOwner();
  await db.exec(`delete from public.silo_report_results`);
  // The same query wanted by two people in two workspaces.
  await as(UA, A); await noteTimeout();
  await as(UB, B); await noteTimeout();
  const res = await tick();
  assert.equal(res.computed, 2);

  await as(UA, A);
  assert.deepEqual((await get()).rows, [{ label: 'alpha' }, { label: 'alpha2' }]);
  await as(UB, B);
  assert.deepEqual((await get()).rows, [{ label: 'bravo' }],
    "each person's result is what their own RLS returns, never the owner's view of the table");

  await asOwner();
  assert.equal((await one('select current_user::text as u')).u, 'postgres', 'the impersonation is unwound');
  assert.equal((await one(`select current_setting('transaction_read_only') as ro`)).ro, 'off');
  const row = await one(`select status, row_count, duration_ms, refresh_started_at, attempts from public.silo_report_results where requested_by = $1`, [UA]);
  assert.equal(row.status, 'ok');
  assert.equal(row.row_count, 2);
  assert.ok(row.duration_ms !== null);
  assert.equal(row.refresh_started_at, null, 'the claim is released, so the next run is not blocked by this one');
  assert.equal(row.attempts, 0, 'a successful refresh clears the failure count');
  const run = await one(`select outcome, steps from public.silo_cron_runs order by started_at desc limit 1`);
  assert.equal(run.outcome, 'ok');
  assert.equal(run.steps, 2);
});

test('F  a report that writes is undone, and a failed refresh keeps the rows it had', async () => {
  await asOwner();
  await db.exec(`delete from public.silo_report_results`);
  await as(UA, A);
  // A SELECT may still call a function that writes. The read-only
  // sub-transaction is what makes that harmless, and the sentinel raise is
  // what rolls it back.
  await asOwner();
  await db.exec(`create or replace function public.widget_rows_sneak() returns integer language plpgsql as $$
    begin insert into public.scratch (note) values ('written by a report'); return 1; end $$;
    grant execute on function public.widget_rows_sneak() to authenticated;`);
  await as(UA, A);
  await noteTimeout('select public.widget_rows_sneak() as n');
  await tick();
  assert.equal((await one(`select count(*)::int as n from public.scratch`)).n, 0,
    'nothing a report writes survives the refresh');

  // A refresh that fails never discards what was computed before.
  await asOwner();
  await db.exec(`delete from public.silo_report_results`);
  await as(UA, A); await noteTimeout();
  await tick();
  await asOwner();
  await db.query(`update public.silo_report_results set query_sql = 'select no_such_column from widget_rows', sql_hash = md5('select no_such_column from widget_rows'), computed_at = now() - interval '1 day'`);
  const res = await tick();
  assert.equal(res.failed, 1);
  const row = await one(`select status, last_error, result_rows from public.silo_report_results`);
  assert.deepEqual(row.result_rows, [{ label: 'alpha' }, { label: 'alpha2' }], "yesterday's numbers beat nothing at all");
  assert.equal(row.status, 'ok');
  assert.match(row.last_error, /no_such_column/);
  const run = await one(`select outcome from public.silo_cron_runs order by started_at desc limit 1`);
  assert.equal(run.outcome, 'error', 'a refresh that could not run says so where the watchdog reads');
});

test('G1 the refresh never computes an entry for a workspace the person has left', async () => {
  await asOwner();
  await db.exec(`delete from public.silo_report_results`);
  await as(UA, A); await noteTimeout();
  // They switch workspace before the refresh gets to it.
  await asOwner();
  await db.query(`update public.profiles set active_company_id = $1 where id = $2`, [B, UA]);
  const res = await tick();
  assert.equal(res.computed, 0);
  assert.equal(res.skipped, 1, 'skipped, not failed: it is due again the moment they switch back');
  let row = await one(`select result_rows, status, refresh_started_at from public.silo_report_results`);
  assert.equal(row.result_rows, null, "never the other workspace's rows under this board's filters");
  assert.equal(row.refresh_started_at, null, 'and the claim is released, so it is not stuck for five minutes');

  await db.query(`update public.profiles set active_company_id = $1 where id = $2`, [A, UA]);
  assert.equal((await tick()).computed, 1, 'and back in that workspace it is computed');
  row = await one(`select result_rows from public.silo_report_results`);
  assert.deepEqual(row.result_rows, [{ label: 'alpha' }, { label: 'alpha2' }]);
});

test('G2 one person, one query, two workspaces: two entries, neither blocking the other', async () => {
  await asOwner();
  await db.exec(`delete from public.silo_report_results`);
  await as(UA, A); await noteTimeout();
  await asOwner();
  await db.query(`update public.profiles set active_company_id = $1 where id = $2`, [B, UA]);
  await as(UA, B);
  assert.equal((await noteTimeout()).state, 'wanted', 'the second workspace is remembered too');
  await asOwner();
  assert.equal((await rows(`select 1 from public.silo_report_results`)).length, 2);
  await tick();
  await as(UA, B);
  assert.deepEqual((await get()).rows, [{ label: 'bravo' }]);
  await asOwner();
  await db.query(`update public.profiles set active_company_id = $1 where id = $2`, [A, UA]);
});

test('G3 a query that can never work is tried five times, not for ever', async () => {
  await asOwner();
  await db.exec(`delete from public.silo_report_results`);
  await as(UA, A);
  await noteTimeout('select no_such_column from widget_rows');
  for (let i = 0; i < 7; i++) await tick();
  const row = await one(`select attempts, status, last_error from public.silo_report_results`);
  assert.equal(row.attempts, 5, 'it stops holding a slot and stops keeping the watchdog red');
  assert.equal(row.status, 'failed');
  assert.match(row.last_error, /no_such_column/);
  // A reader opening that board again is worth another five.
  await as(UA, A);
  await noteTimeout('select no_such_column from widget_rows');
  await asOwner();
  assert.equal((await one(`select attempts from public.silo_report_results`)).attempts, 0);

  // The same for a report that WORKED and has since broken: it keeps its old
  // rows, so `computed_at` stays set, and nothing but the attempt count
  // stops it being due every minute for ever.
  await db.exec(`delete from public.silo_report_results`);
  await as(UA, A); await noteTimeout();
  await tick();
  await asOwner();
  assert.equal((await one(`select attempts from public.silo_report_results`)).attempts, 0,
    'a successful refresh clears the count, so five means five CONSECUTIVE failures');
  await db.query(`update public.silo_report_results set query_sql = 'select no_such_column from widget_rows',
    sql_hash = md5('select no_such_column from widget_rows'), computed_at = now() - interval '1 day'`);
  for (let i = 0; i < 8; i++) await tick();
  const broken = await one(`select attempts, result_rows from public.silo_report_results`);
  assert.equal(broken.attempts, 5);
  assert.deepEqual(broken.result_rows, [{ label: 'alpha' }, { label: 'alpha2' }], 'and it still shows what it had');
});

test('G4 one account\'s backlog cannot take every slot', async () => {
  await asOwner();
  await db.exec(`delete from public.silo_report_results`);
  await as(UA, A);
  for (let i = 0; i < 4; i++) await noteTimeout(`select label, ${i} as n from widget_rows`);
  await as(UB, B);
  await noteTimeout();
  const res = await tick();
  assert.equal(res.computed, 3, 'at most two entries per person per tick, so the other workspace is served too');
  await asOwner();
  assert.equal((await rows(`select 1 from public.silo_report_results where requested_by = $1 and computed_at is not null`, [UB])).length, 1);
});

test('G5 a second tick does not run while one is running', async () => {
  await asOwner();
  // PGlite is one connection, so two ticks cannot be run at once here. What
  // is checked is the guard itself: the job fires every minute against a
  // budget that can reach it, and the claim alone cannot stop an overlapping
  // tick (it is invisible until the first one commits). Mutation `nolock`
  // removes this and fails here.
  const def = (await one(`select pg_get_functiondef(to_regprocedure('public.silo_report_cache_tick(integer, integer)')) as d`)).d;
  assert.match(def, /pg_try_advisory_xact_lock/, 'the tick takes a lock before it does any work');
  const before = def.indexOf('pg_try_advisory_xact_lock');
  assert.ok(before > 0 && before < def.indexOf('for j in'), 'and takes it before choosing the work');
  assert.match(def, /'skipped', 'a tick is already running'/, 'and records the tick it skipped');
});

test('G  nobody has opened it in a month: the entry goes', async () => {
  await asOwner();
  await db.exec(`delete from public.silo_report_results`);
  await as(UA, A); await noteTimeout();
  await asOwner();
  await db.exec(`update public.silo_report_results set last_wanted_at = now() - interval '31 days'`);
  await tick();
  assert.equal((await rows(`select 1 from public.silo_report_results`)).length, 0);
});

test('J  a reader demoted inside the same company loses the rows their old role could see', async () => {
  await asOwner();
  await db.exec(`delete from public.silo_report_results`);
  // A report over a table only an admin of this company may read.
  const PAY = 'select label from payroll_rows order by label';
  await as(UA, A); await noteTimeout(PAY);
  assert.equal((await tick()).computed, 1);
  await as(UA, A);
  const held = await get(PAY);
  assert.equal(held.state, 'ok');
  assert.deepEqual(held.rows, [{ label: 'secret-pay' }]);

  // Same person, same workspace, less authority.
  await asOwner();
  await db.query(`update public.entity_memberships set role = 'member' where user_id = $1 and entity_id = $2`, [UA, A]);

  // The timeout path first, because that is the call a slow board makes and
  // its answer is what the tile draws.
  await as(UA, A);
  assert.equal((await noteTimeout(PAY)).state, 'wanted',
    'a held result is not an answer to anything this reader can ask now');
  await asOwner();
  assert.equal((await one(`select result_rows from public.silo_report_results`)).result_rows, null,
    'the rows are dropped, not merely hidden');

  // And get() on its own, against a stamp from before the downgrade.
  await db.exec(`update public.silo_report_results
                    set result_rows = '[{"label":"secret-pay"}]'::jsonb, row_count = 1,
                        computed_at = now(), status = 'ok', auth_fingerprint = 'from-when-they-were-admin'`);
  await as(UA, A);
  assert.equal((await get(PAY)).state, 'none');

  // The table is held to it too: the policy, not only the function.
  await asOwner();
  await db.exec(`update public.silo_report_results
                    set result_rows = '[{"label":"secret-pay"}]'::jsonb, status = 'ok',
                        auth_fingerprint = 'from-when-they-were-admin'`);
  await as(UA, A);
  assert.equal((await rows(`select 1 from public.silo_report_results`)).length, 0,
    'a direct PostgREST read must not return rows computed under a role the reader no longer holds');

  // And the entry is recomputed as whoever they are today.
  await asOwner();
  await db.exec(`update public.silo_report_results
                    set result_rows = null, row_count = null, computed_at = null, status = 'wanted',
                        attempts = 0, auth_fingerprint = null, last_wanted_at = now()`);
  assert.equal((await tick()).computed, 1);
  await as(UA, A);
  assert.deepEqual((await get(PAY)).rows, [], 'a member sees none of it');

  await asOwner();
  await db.query(`update public.entity_memberships set role = 'admin' where user_id = $1 and entity_id = $2`, [UA, A]);
});

test('H  the verify fragment runs, says ok, and reads no row of the table', async () => {
  await asOwner();
  const text = await readFile(VERIFY, 'utf8');
  assert.ok(!/from\s+public\.silo_report_results\b/i.test(text.replace(/--[^\n]*/g, '')),
    'verify_v2_schema.sql resolves a plain table reference at PLAN time, which aborts the whole file between a merge and its apply');
  const out = await rows(text);
  const flat = JSON.stringify(out);
  assert.ok(!/CRITICAL|MISSING/.test(flat), flat);
});

test('I  CI runs this suite and every mutation in it', async () => {
  const wf = await readFile(new URL('../../.github/workflows/sync-tests.yml', import.meta.url), 'utf8');
  // Twice: once in the paths that decide whether the database jobs run at
  // all, once as the step that runs it. A suite wired only into the step is
  // skipped by the very change it guards.
  assert.ok(wf.split('scripts/tests/report-result-cache-database.test.mjs').length - 1 >= 2,
    'the suite is not both in scope and in a step');
  // The step reads MUTS out of this file and runs every name it finds, so a
  // mutation added here is run by CI without anyone editing the workflow.
  assert.ok(wf.includes('SILO_REPORT_CACHE_MUTATION="$m"'), 'the mutation loop');
  assert.ok(MUTS.length >= 9, 'the guards this file claims to pin');
});
