// 20261228190000_retire_on_deck.sql, executed in PostgreSQL (PGlite) over the
// objects production held on 2026-12-28 -- the function list below is read
// from its pg_proc, not from the migration it checks.
//
// What is proven: the clock entry and its manifest row go and no other job
// does; every On Deck function goes except the one the saved drafts' policies
// call; the drafts, attempts, events and settings all stay, readable to a
// reviewer and to nobody else; launch_tasks.updated_at still moves; only On
// Deck's bells are cleared; a draft in flight is closed at its full hold, and no
// new one can be reserved; and the verify check passes after, and names each
// way of coming back.
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', e?.message || e); process.exit(1); });
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUTATIONS = {
  'clock-stays': ['perform cron.unschedule(v_job);', 'null;'],
  'manifest-stays': ["delete from public.silo_cron_jobs where job_key = 'silo_on_deck_prepare';", ''],
  'function-stays': ['drop function if exists public.on_deck_reserve(uuid, integer, uuid);', ''],
  'task-clock-lost': ['create trigger trg_launch_tasks_updated_at before update on public.launch_tasks\n      for each row execute function public.set_updated_at();', 'null;'],
  'all-bells-cleared': ["where kind like 'on\\_deck.%' and resolved_at is null", 'where resolved_at is null'],
  'open-attempt-left': ["    perform public.on_deck_finish(a.id, null, null, null, 'interrupted_outcome_unknown')\n       from public.on_deck_attempts a where a.state = 'reserved';", '    null;'],
  'late-reservation': ["alter table public.on_deck_attempts add constraint on_deck_attempts_none_open check (state <> 'reserved');", ''],
  'history-deleted': ['drop trigger if exists zz_notify_on_deck on public.on_deck_proposals;', 'drop trigger if exists zz_notify_on_deck on public.on_deck_proposals; delete from public.on_deck_attempts;'],
};
const mutation = process.env.ON_DECK_RETIRED_MUTATION || '';
assert.ok(!mutation || MUTATIONS[mutation], 'Unknown mutation');
let migration = readFileSync('supabase/migrations/20261228190000_retire_on_deck.sql', 'utf8');
if (mutation) {
  const [from, to] = MUTATIONS[mutation];
  assert.ok(migration.includes(from), `Mutation ${mutation} is stale: its target text is gone`);
  migration = migration.replace(from, to);
}
const VERIFY = readFileSync('supabase/verify_v2_schema.d/on_deck_retired.sql', 'utf8');

const db = new PGlite();
const q = async (sql) => (await db.query(sql)).rows;
let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };

const FUNCTIONS = ['ad_facts(uuid, integer)', 'coding_access()', 'coding_items()', 'configure(boolean, numeric, numeric, text[])',
  'context(uuid, integer, text, uuid, uuid, text)', 'context_evidence(uuid, text, jsonb)', 'context_findings(text, jsonb)',
  'creation_body(jsonb)', 'decide(uuid, integer, text, text, jsonb, integer)', 'draft_blockers(jsonb, text)',
  'input_plan(jsonb)', 'launch_facts(uuid, integer)',
  'preparation_state(on_deck_proposals)', 'product_facts(uuid, integer)', 'ready_count()', 'request_preparation()',
  'reserve(uuid, integer, uuid)', 'review_content(jsonb, jsonb)', 'review_state()', 'seo_facts(uuid, integer)',
  'source_version(uuid, text)', 'stage(uuid, jsonb, text)', 'stats()', 'valid_content(jsonb, text)'];
// The closing function is the real one: the migration calls it.
const reviewAction = readFileSync('supabase/migrations/20261014120000_on_deck_review_action.sql', 'utf8');
const finishAt = reviewAction.indexOf('create or replace function public.on_deck_finish(');
const FINISH = reviewAction.slice(finishAt, reviewAction.indexOf('end $$;', finishAt) + 7);
assert.ok(finishAt > 0 && /state<>'reserved'/.test(FINISH));
const TABLES = ['on_deck_settings', 'on_deck_proposals', 'on_deck_attempts', 'on_deck_events'];
const createFunctions = async () => {
  await db.exec(FINISH);
  for (const f of FUNCTIONS) await db.exec(`create or replace function public.on_deck_${f} returns integer language sql as $$ select 1 $$;`);
  await db.exec(`
    create or replace function public.on_deck_touch_launch_task() returns trigger language plpgsql as $$ begin new.updated_at := now(); return new; end $$;
    create or replace trigger on_deck_touch_launch_task before update on public.launch_tasks for each row execute function public.on_deck_touch_launch_task();
    create or replace function public.tg_notify_on_deck() returns trigger language plpgsql as $$ begin return null; end $$;
    create or replace trigger zz_notify_on_deck after update on public.on_deck_proposals for each row execute function public.tg_notify_on_deck();`);
};

await db.exec(`
create role reader;
create schema cron;
create table cron.job(jobid bigserial primary key, jobname text);
create function cron.unschedule(bigint) returns boolean language sql as $$ delete from cron.job where jobid = $1; select true $$;
insert into cron.job(jobname) values ('silo_on_deck_prepare'), ('silo_card_coding_prepare');
create table silo_cron_jobs(job_key text primary key);
create table silo_cron_runs(job_key text references silo_cron_jobs on delete cascade);
insert into silo_cron_jobs values ('silo_on_deck_prepare'), ('silo_card_coding_prepare');
insert into silo_cron_runs values ('silo_on_deck_prepare'), ('silo_card_coding_prepare');
create table silo_notifications(kind text, resolved_at timestamptz);
insert into silo_notifications(kind) values ('on_deck.ready'), ('on_deck.failed'), ('payment_request.new');
create table silo_notification_routes(kind_prefix text);
insert into silo_notification_routes values ('on_deck'), ('payment_request');
create table launch_tasks(id int, title text, updated_at timestamptz default '2020-01-01');
insert into launch_tasks values (1, 'Task');
create function set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
create function on_deck_can_review() returns boolean language sql stable as $$ select coalesce(current_setting('test.reviewer', true), 'true') = 'true' $$;
create table silo_chat_saved_reports(id uuid primary key, company_entity_id uuid, source text, title text, description text,
  queries_run text[], parameters jsonb default '[]', updated_at timestamptz);
create table silo_report_tieouts(report_id uuid, name text, kind text, check_sql text, tolerance numeric, note text);
insert into silo_chat_saved_reports(id, source, queries_run) values
  ('c7000000-0000-4000-a000-000000000001', 'system', array['select 1 from public.on_deck_proposals']);
insert into silo_report_tieouts(report_id, name) values
  ('c7000000-0000-4000-a000-000000000001', 'On Deck drafts tie to on_deck_proposals'),
  ('c7000000-0000-4000-a000-000000000002', 'a'), ('c7000000-0000-4000-a000-000000000002', 'b'),
  ('c7000000-0000-4000-a000-000000000003', 'c'), ('c7000000-0000-4000-a000-000000000003', 'd');`);
// Two rows each. The second attempt is a draft in flight when the migration runs.
const P1 = '00000000-0000-4000-a000-000000000001', P2 = '00000000-0000-4000-a000-000000000002';
await db.exec(`
create table on_deck_settings(id int);
insert into on_deck_settings values (1), (2);
create table on_deck_proposals(id uuid primary key, company_entity_id uuid, kind text, status text, version integer default 1,
  content jsonb, preparation_state jsonb, revision_request text, revisit_at timestamptz, valid_until timestamptz, updated_at timestamptz);
insert into on_deck_proposals(id, kind, status, content) values ('${P1}', 'seo', 'ready', '{"title":"Kept"}'), ('${P2}', 'ads', 'preparing', null);
create table on_deck_attempts(id uuid primary key, proposal_id uuid, proposal_version integer default 1, state text default 'reserved',
  reserved_usd numeric default 0.25, cost_usd numeric, input_tokens integer, output_tokens integer, error_code text, finished_at timestamptz);
insert into on_deck_attempts(id, proposal_id, state, cost_usd, finished_at) values ('${P1}', '${P1}', 'succeeded', 0.01, now()), ('${P2}', '${P2}', 'reserved', null, null);
create table on_deck_events(company_entity_id uuid, proposal_id uuid, event_type text, detail jsonb);
insert into on_deck_events(proposal_id, event_type) values ('${P1}', 'prepared');`);
for (const t of TABLES) {
  await db.exec(`alter table ${t} enable row level security; create policy on_deck_read on ${t} for select using (on_deck_can_review()); grant select on ${t} to reader;`);
}
await createFunctions();
const verdict = async () => (await q(VERIFY))[0].status;

await test('the check is red before the migration runs', async () => assert.match(await verdict(), /^BROKEN/));
await db.exec(migration);

await test('only On Deck leaves the clock', async () => {
  for (const [sql, what] of [['select jobname j from cron.job', 'cron'], ['select job_key j from silo_cron_jobs', 'manifest'], ['select job_key j from silo_cron_runs', 'run log']]) {
    assert.deepEqual((await q(sql)).map((r) => r.j), ['silo_card_coding_prepare'], what);
  }
});
await test('every On Deck function is gone but the one the read policies call', async () => {
  const left = await q("select proname from pg_proc where pronamespace = 'public'::regnamespace and (proname like 'on\\_deck\\_%' or proname = 'tg_notify_on_deck')");
  assert.deepEqual(left.map((r) => r.proname), ['on_deck_can_review']);
});
await test('every saved row stays, readable to a reviewer and to nobody else', async () => {
  await db.exec('set role reader');
  try {
    for (const t of TABLES) assert.equal((await q(`select * from ${t}`)).length, 2, t);
    await db.exec("set test.reviewer = 'false'");
    for (const t of TABLES) assert.equal((await q(`select * from ${t}`)).length, 0, t);
  } finally { await db.exec("reset role; reset test.reviewer"); }
});
await test('a draft in flight is closed at its full hold, and the finished one is untouched', async () => {
  const rows = await q('select state, cost_usd::float as cost, error_code, finished_at is not null as closed from on_deck_attempts order by id');
  assert.deepEqual(rows, [{ state: 'succeeded', cost: 0.01, error_code: null, closed: true },
    { state: 'unknown', cost: 0.25, error_code: 'interrupted_outcome_unknown', closed: true }]);
  assert.deepEqual((await q('select status from on_deck_proposals order by id')).map((r) => r.status), ['ready', 'failed']);
});
await test('nothing can be reserved afterwards, so no call is paid for that nobody can close', async () => {
  await assert.rejects(q(`insert into on_deck_attempts(id, proposal_id) values (gen_random_uuid(), '${P1}')`), /on_deck_attempts_none_open/);
});
await test('editing a task still moves updated_at on a database that only had On Deck\'s trigger', async () => {
  const [r] = await q("update launch_tasks set title = 'Renamed' returning updated_at > '2021-01-01' as moved");
  assert.equal(r.moved, true);
});
await test('only On Deck bells are cleared, and none is deleted', async () => {
  assert.deepEqual(await q('select kind, resolved_at is not null as cleared from silo_notifications order by kind'),
    [{ kind: 'on_deck.failed', cleared: true }, { kind: 'on_deck.ready', cleared: true }, { kind: 'payment_request.new', cleared: false }]);
  assert.deepEqual(await q('select kind_prefix k from silo_notification_routes'), [{ k: 'payment_request' }]);
});
await test('the verify check passes', async () => assert.equal(await verdict(), 'ok'));
await test('a rebuild that re-creates the originals ends in the same place', async () => {
  await createFunctions();
  await db.exec("insert into cron.job(jobname) values ('silo_on_deck_prepare'); insert into silo_cron_jobs values ('silo_on_deck_prepare');");
  assert.match(await verdict(), /clock still starts/);
  await db.exec(migration);
  assert.equal(await verdict(), 'ok');
  assert.equal((await q("select 1 from pg_trigger where tgrelid = 'launch_tasks'::regclass and not tgisinternal")).length, 1);
});
await test('the verify check names a returned function, a lost policy helper and a report that lists drafts', async () => {
  const during = async (sql) => { await db.exec('begin'); try { await db.exec(sql); return await verdict(); } finally { await db.exec('rollback'); } };
  assert.match(await during('create function on_deck_stage() returns int language sql as $$ select 1 $$'), /function is back/);
  assert.match(await during('drop function on_deck_can_review() cascade'), /read policies/);
  assert.match(await during("update silo_chat_saved_reports set queries_run = array['select * from on_deck_proposals']"), /Open work/);
});
console.log(`\n${passed} passed`);
