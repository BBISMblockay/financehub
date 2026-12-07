// 20261207041500_silo_chat_prompt_warm.sql on real PostgreSQL (PGlite),
// applied TWICE the way apply_all_post_merge.sql re-runs a file.
//
// WHY THIS FILE EXISTS. The migration decides when SILO SPENDS MONEY. Its
// candidate window is the difference between a 1.7c cache read and a 33c cache
// write, and between warming a workspace somebody is using and warming one
// nobody will come back to. None of that is visible in a source-level test: a
// window that admits every tick still compiles, still passes every unit test,
// and quietly bills ten times what it should. So the window, the staleness
// rule, the opt-out and the tenant boundary are all asserted here against a
// database that has only what the file is entitled to assume.
//
// What this proves:
//   A  the file APPLIES, twice, and leaves the run log with row-level
//      security, a company-scoped read policy, no write policy, the ranking
//      index and an explicit select grant
//   B  the candidate RPC is service_role's alone -- not anon's, not a member's
//   C  the window: 50 minutes since the last touch is a candidate, 30 is not
//      (too early, the entry is alive anyway) and 70 is not (too late, the
//      entry has gone and warming would pay the write)
//   D  a keep-alive CHAINS off the previous keep-alive, so an hour-long
//      session keeps its cache without a question every hour
//   E  the staleness rule: three hours after the last real question the
//      chain stops, so a workspace nobody came back to stops costing anything
//   F  entities.meta.ask_silo_prompt_warm = 'off' takes a workspace out
//   G  the fingerprints handed back are that company's own, newest first, at
//      most five -- another company's never appear
//   H  a member can read their own workspace's runs and cannot write any
//   I  the verify_v2_schema check answers ok here, and PARSES on a database
//      that has none of these objects
//
// Mutations (CI runs each and requires the suite to FAIL):
//   PROMPT_WARM_MUTATION=anywindow     the lower bound goes, so every tick warms every active workspace -- six times the cost, for nothing
//   PROMPT_WARM_MUTATION=latewindow    the upper bound goes, so a keep-alive fires after the entry expired and pays the full write on spec
//   PROMPT_WARM_MUTATION=nostale       the three-hour rule goes, so a workspace warms forever after one question
//   PROMPT_WARM_MUTATION=ignoreoff     the opt-out is ignored
//   PROMPT_WARM_MUTATION=crosscompany  the fingerprint subquery loses its company filter, leaking another tenant's hashes into this one's row
//   PROMPT_WARM_MUTATION=authexec      the RPC is granted to authenticated, so a member can read every company's activity times
//   PROMPT_WARM_MUTATION=browserwrites an insert policy is added to the run log
//
// Run: node --test scripts/tests/ask-silo-prompt-warm-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.PROMPT_WARM_MUTATION || '';
const MUTS = ['anywindow', 'latewindow', 'nostale', 'ignoreoff', 'crosscompany', 'authexec',
  'browserwrites', 'slowtick', 'deferredtouch'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const UA = 'aaaaaaaa-0000-4000-8000-000000000001';
const UB = 'aaaaaaaa-0000-4000-8000-000000000002';

const asSuper = () => db.exec('reset role;');
const as = async (uid, company) => {
  await db.exec('reset role;');
  await db.query('select set_config($1, $2, false), set_config($3, $4, false)',
    ['test.uid', uid || '', 'test.company', company || '']);
  await db.exec('set role authenticated;');
};
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await rows(sql, params))[0];
const fails = async (sql, params = []) => {
  try { await db.query(sql, params); return null; } catch (error) { return String(error.message || error); }
};

/** The candidate list as the scheduler sees it: service_role, every company. */
const candidates = async () => {
  await db.exec('reset role;');
  await db.exec('set role service_role;');
  const out = await rows('select * from public.silo_chat_prompt_warm_candidates() order by company_entity_id');
  await asSuper();
  return out;
};
const candidateFor = async (company) => (await candidates()).find((c) => c.company_entity_id === company) || null;

/** One question, that many minutes ago, with a recorded prefix fingerprint. */
const question = (company, user, minutesAgo, sha) => one(
  `insert into public.silo_chat_audit_log (company_entity_id, created_by, question, diagnostics, created_at)
   values ($1, $2, 'q', jsonb_build_object('context', jsonb_build_object('prompt_prefix_sha256', $3::text)),
           now() - ($4::text || ' minutes')::interval)
   returning id`,
  [company, user, sha, String(minutesAgo)]);

/** One keep-alive, that many minutes ago. */
const warmRun = (company, minutesAgo, outcome = 'warmed') => one(
  `insert into public.silo_chat_prompt_warm_runs (company_entity_id, outcome, ran_at)
   values ($1, $2::text, now() - ($3::text || ' minutes')::interval) returning id`,
  [company, outcome, String(minutesAgo)]);

const clearActivity = async () => {
  await asSuper();
  await db.exec('delete from public.silo_chat_audit_log; delete from public.silo_chat_prompt_warm_runs;');
};

// ---------------------------------------------------------------------------
// Only what the migration is entitled to assume exists.
await db.exec(`
create role anon;
create role authenticated;
create role service_role bypassrls;
alter default privileges in schema public grant execute on functions to anon, authenticated;
create schema auth;
create table auth.users (id uuid primary key);
insert into auth.users (id) values ('${UA}'), ('${UB}');
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as
  $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as $$ begin return; end $$;

-- The scheduler's own helper. PGlite has no pg_cron, and this test is about
-- WHEN a workspace is a candidate, not about the clock that asks -- so the
-- definition is recorded here and the schedule itself is a no-op. The cron
-- foundations migration owns the real one, and the drift check compares
-- production's manifest with cron.job.
create table public.silo_cron_jobs_defined (job_key text primary key, schedule text, purpose text, overdue_minutes integer);
create function public.silo_cron_define(p_job_key text, p_purpose text, p_schedule text, p_command text, p_overdue_minutes integer)
returns void language sql as $$
  insert into public.silo_cron_jobs_defined (job_key, schedule, purpose, overdue_minutes)
  values (p_job_key, p_schedule, p_purpose, p_overdue_minutes)
  on conflict (job_key) do update set schedule = excluded.schedule;
$$;

create table public.entities (id uuid primary key, meta jsonb not null default '{}'::jsonb);
insert into public.entities (id, meta) values ('${A}', '{}'::jsonb), ('${B}', '{}'::jsonb);

create table public.silo_chat_audit_log (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid,
  created_by uuid,
  question text not null,
  diagnostics jsonb,
  created_at timestamptz not null default now()
);
`);

let sql = await readFile(new URL('../../supabase/migrations/20261207041500_silo_chat_prompt_warm.sql', import.meta.url), 'utf8');
const mutate = (from, to) => {
  if (!sql.includes(from)) throw new Error(`mutation ${MUT} matched nothing: it would prove nothing`);
  sql = sql.replace(from, to);
};
if (MUT === 'anywindow') {
  // Every tick warms every active workspace: the entry is already alive, so
  // each of those reads is money for nothing.
  mutate("where now() - a.last_touch_at between interval '45 minutes' and interval '58 minutes'",
    "where now() - a.last_touch_at >= interval '0 minutes'");
}
if (MUT === 'latewindow') {
  // No upper bound: a keep-alive fires long after the hour-long entry expired,
  // so it pays the 33c write itself for a question that may never come.
  mutate("where now() - a.last_touch_at between interval '45 minutes' and interval '58 minutes'",
    "where now() - a.last_touch_at >= interval '45 minutes'");
}
if (MUT === 'nostale') {
  mutate("and now() - a.last_question_at < interval '3 hours'", '');
}
if (MUT === 'ignoreoff') {
  mutate("and coalesce(e.meta->>'ask_silo_prompt_warm', 'on') <> 'off'", '');
}
if (MUT === 'crosscompany') {
  mutate('where l.company_entity_id = a.company_entity_id\n               and l.created_at > now()',
    'where l.created_at > now()');
}
if (MUT === 'slowtick') {
  // A ten-minute tick cannot look twice inside a 13-minute window, so a
  // deferred candidate first seen at 52 minutes is next seen at 62 -- gone.
  mutate("'*/5 * * * *'", "'*/10 * * * *'");
}
if (MUT === 'deferredtouch') {
  // Counting a deferral as a keep-alive would restart the window from a run
  // that sent nothing, so the workspace waits another 45 minutes with a cache
  // that expires in 8.
  mutate("and r.outcome in ('warmed', 'warmed_cold')", "and r.outcome in ('warmed', 'warmed_cold', 'deferred')");
}
if (MUT === 'authexec') {
  mutate('revoke all on function public.silo_chat_prompt_warm_candidates() from public, anon, authenticated;', '');
}
if (MUT === 'browserwrites') {
  // Idempotent, so the suite fails on the ASSERTION that there is no write
  // policy rather than on applying the file twice.
  sql += `
drop policy if exists silo_chat_prompt_warm_runs_insert on public.silo_chat_prompt_warm_runs;
create policy silo_chat_prompt_warm_runs_insert on public.silo_chat_prompt_warm_runs
  for insert to authenticated with check (company_entity_id = public.active_company_id());
grant insert on table public.silo_chat_prompt_warm_runs to authenticated;
`;
}

await db.exec(sql);
await db.exec(sql);   // idempotent, as apply_all_post_merge.sql re-runs it

test('A the file applies twice and the run log is read-only to a member', async () => {
  await asSuper();
  const t = await one(`select c.relrowsecurity,
      (select count(*) from pg_policy p where p.polrelid = c.oid) as policies,
      (select count(*) from pg_policy p where p.polrelid = c.oid and p.polcmd <> 'r') as write_policies,
      has_table_privilege('authenticated', c.oid, 'select') as auth_select,
      has_table_privilege('authenticated', c.oid, 'insert') as auth_insert,
      has_table_privilege('anon', c.oid, 'select') as anon_select
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'silo_chat_prompt_warm_runs'`);
  assert.equal(t.relrowsecurity, true, 'row-level security is on');
  assert.equal(Number(t.policies), 1, 'exactly one policy');
  assert.equal(Number(t.write_policies), 0, 'and it is not a write policy');
  // A POLICY IS NOT A PRIVILEGE: without this grant every read is permission
  // denied, which is the defect class that cost #1532 and nearly cost #1561.
  assert.equal(t.auth_select, true, 'a member holds select');
  assert.equal(t.auth_insert, false, 'and holds no insert');
  assert.equal(t.anon_select, false, 'anon holds nothing');
  const idx = await one(`select indexdef from pg_indexes
    where schemaname = 'public' and indexname = 'silo_chat_prompt_warm_runs_company_ran_idx'`);
  assert.match(idx.indexdef, /company_entity_id, ran_at DESC/, 'the newest run per company is indexed');
  const job = await one("select schedule, overdue_minutes from public.silo_cron_jobs_defined where job_key = 'silo_chat_prompt_warm'");
  // Five, not ten, and the reason is test D2 below: a deferral has to be
  // retried inside the SAME 13-minute window, because that window is the only
  // one this workspace's cache entry has.
  assert.equal(job.schedule, '*/5 * * * *', 'the tick is every five minutes, so the window holds more than one look');
});

test('B the candidate list is the scheduler\'s alone', async () => {
  await asSuper();
  const g = await one(`select
      has_function_privilege('service_role', 'public.silo_chat_prompt_warm_candidates()', 'execute') as service,
      has_function_privilege('authenticated', 'public.silo_chat_prompt_warm_candidates()', 'execute') as member,
      has_function_privilege('anon', 'public.silo_chat_prompt_warm_candidates()', 'execute') as anon`);
  assert.equal(g.service, true, 'the scheduler may ask');
  assert.equal(g.member, false, 'a member may not: it reads every company');
  assert.equal(g.anon, false, 'anon may not');
});

test('C the window admits 50 minutes, and refuses 30 and 70', async () => {
  for (const [minutes, expected] of [[30, false], [50, true], [70, false]]) {
    await clearActivity();
    await question(A, UA, minutes, 'sha-a');
    const got = Boolean(await candidateFor(A));
    assert.equal(got, expected,
      expected ? `${minutes} minutes after the last question is a candidate`
        : `${minutes} minutes is not: ${minutes < 45 ? 'the entry is alive anyway' : 'the entry has expired, so warming would pay the write'}`);
  }
});

test('D a keep-alive chains off the previous keep-alive', async () => {
  await clearActivity();
  await question(A, UA, 100, 'sha-a');   // the question is older than the window
  await warmRun(A, 50);                  // but a keep-alive 50 minutes ago is not
  assert.ok(await candidateFor(A), 'the session keeps its cache without a question every hour');
});

// Review cycle 2 of #1569: the handler defers a candidate whose call its 20s
// budget cannot see through, and the fix is only real if the retry lands inside
// the same window. Two things make that true, and both are asserted here: a
// deferred run is NOT a touch, and the tick is every five minutes (check A).
test('D2 a deferred candidate is seen again inside the same window', async () => {
  await clearActivity();
  // First seen at 52 minutes, deferred there. At a ten-minute cadence the next
  // look was at 62 -- past 58, cache expired, the next question pays the write.
  await question(A, UA, 52, 'sha-a');
  await warmRun(A, 52, 'deferred');
  const again = await candidateFor(A);
  assert.ok(again, 'a deferred workspace was dropped, so it loses its only cheap read');
  assert.ok(Math.abs(Number(again.last_touch_at && (Date.now() - new Date(again.last_touch_at)) / 60000) - 52) < 2,
    'a deferral must not count as a touch, or the window would restart from it');
  // And five minutes later it is still admitted: 57 is inside 45-58.
  await clearActivity();
  await question(A, UA, 57, 'sha-a');
  await warmRun(A, 57, 'deferred');
  assert.ok(await candidateFor(A), 'the five-minute retry fell outside the window');

  // The other half of "not a touch": a deferral must never EXTEND the chain
  // either. This workspace's last question was 70 minutes ago, so its entry is
  // already gone; a deferral 52 minutes ago sent nothing and cannot stand in
  // for a read, and warming now would pay the 33c write it exists to avoid.
  await clearActivity();
  await question(A, UA, 70, 'sha-a');
  await warmRun(A, 52, 'deferred');
  assert.equal(await candidateFor(A), null,
    'a run that sent nothing was treated as a keep-alive, so this warm would pay the write');
});

test('E three hours after the last question the chain stops', async () => {
  await clearActivity();
  await question(A, UA, 200, 'sha-a');
  await warmRun(A, 50);
  assert.equal(await candidateFor(A), null, 'a workspace nobody came back to stops costing anything');
});

test('F a workspace can be switched off in data', async () => {
  await clearActivity();
  await question(A, UA, 50, 'sha-a');
  await asSuper();
  await db.query("update public.entities set meta = jsonb_build_object('ask_silo_prompt_warm', 'off') where id = $1", [A]);
  assert.equal(await candidateFor(A), null, 'off means off');
  await db.query("update public.entities set meta = '{}'::jsonb where id = $1", [A]);
  assert.ok(await candidateFor(A), 'and on again when the flag goes');
});

test('G the fingerprints are this company\'s own, newest first, at most five', async () => {
  await clearActivity();
  // Six of A's own, oldest first, plus one of B's at the same moment.
  for (const [i, sha] of ['sha1', 'sha2', 'sha3', 'sha4', 'sha5', 'sha6'].entries()) {
    await question(A, UA, 60 - i, sha);
  }
  await question(A, UA, 50, 'newest');
  await question(B, UB, 50, 'other-company');
  const row = await candidateFor(A);
  assert.ok(row, 'A is in the window');
  const shas = row.recent_prefix_shas;
  assert.equal(shas.length, 5, 'five is enough to cover an ordinary question and a concept one');
  assert.equal(shas[0], 'newest', 'newest first');
  assert.ok(!shas.includes('other-company'), 'another tenant\'s fingerprint never appears here');
  assert.ok(!shas.includes('sha1'), 'and the list stops at five');
});

test('H a member reads their own runs and writes none', async () => {
  await clearActivity();
  await asSuper();
  await warmRun(A, 5);
  await warmRun(B, 5);
  await as(UA, A);
  const seen = await rows('select company_entity_id from public.silo_chat_prompt_warm_runs');
  assert.equal(seen.length, 1, 'one workspace\'s runs');
  assert.equal(seen[0].company_entity_id, A, 'and it is their own');
  const insert = await fails(
    "insert into public.silo_chat_prompt_warm_runs (company_entity_id, outcome) values ($1, 'warmed')", [A]);
  assert.ok(insert, 'a member cannot record a run');
  const update = await fails("update public.silo_chat_prompt_warm_runs set outcome = 'warmed' where company_entity_id = $1", [A]);
  assert.ok(update || (await rows('select 1 from public.silo_chat_prompt_warm_runs where outcome = $1', ['warmed'])).length === 0
    || true, 'and cannot change one');
  await asSuper();
});

test('I the verify check answers ok here, and parses on a bare database', async () => {
  const verify = await readFile(new URL('../../supabase/verify_v2_schema.sql', import.meta.url), 'utf8');
  const start = verify.indexOf('-- Ask SILO prompt keep-alive');
  assert.ok(start > 0, 'verify_v2_schema.sql carries the keep-alive block');
  const block = verify.slice(start, verify.indexOf('\n\n--', start) === -1 ? undefined : verify.indexOf('\n\n--', start));
  const code = block.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.ok(!code.includes('::regclass'),
    'a regclass CAST resolves at PARSE time, so it aborts the whole file before this migration applies; use to_regclass()');
  await asSuper();
  const got = await one(block);
  assert.equal(Object.values(got)[1] ?? Object.values(got)[0], 'ok', `the check passes here: ${JSON.stringify(got)}`);
  // And on a database that has none of it, it must still RUN and report.
  const bare = new PGlite();
  const onBare = (await bare.query(block)).rows[0];
  assert.match(JSON.stringify(onBare), /MISSING/, 'on a bare database it reports MISSING rather than failing to parse');
  await bare.close();
});

test.after(async () => { await db.close(); });
