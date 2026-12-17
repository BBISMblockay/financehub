// 20261217010000_silo_today_reads.sql on real PostgreSQL (PGlite): SILO's
// read on a Today story is kept per person and per story value, capped per
// workspace a day, finished only from the engine's own stored answer, and
// readable only by the person it was read for.
//
// Mutations (SILO_TODAY_READS_MUTATION=<name>, CI requires a FAIL each):
//   nocap        the daily cap is never checked
//   shared       a saved read is found for anyone in the workspace
//   pagewrites   finish takes the answer the page sends, not the stored one
//   otherfinish  finish does not check whose read it is
//   failcounts   a failed read counts against the cap
//   stalecounts  a stale read of one's own counts against the cap when tried again
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';

const MIGRATION = new URL('../../supabase/migrations/20261217010000_silo_today_reads.sql', import.meta.url);
const VERIFY = new URL('../../supabase/verify_v2_schema.d/silo_today_reads.sql', import.meta.url);

const MUT = process.env.SILO_TODAY_READS_MUTATION || '';
const MUTS = ['nocap', 'shared', 'pagewrites', 'otherfinish', 'failcounts', 'stalecounts'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);
function mutate(sql) {
  const swap = (from, to) => {
    if (!sql.includes(from)) throw new Error(`mutation ${MUT} could not find its target`);
    sql = sql.split(from).join(to);
  };
  if (MUT === 'nocap') swap('  if v_used >= v_cap then', '  if false then');
  if (MUT === 'shared') swap('   where r.company_entity_id = v_co and r.user_id = v_me and r.check_key = p_check and r.watch_digest = p_digest;',
    '   where r.company_entity_id = v_co and r.check_key = p_check and r.watch_digest = p_digest limit 1;');
  if (MUT === 'pagewrites') swap("   where c.request_id = p_request and c.created_by = v_me and c.company_entity_id = v_co;",
    "   where c.request_id = p_request;");
  if (MUT === 'otherfinish') swap("     where r.id = p_id and r.user_id = v_me and r.company_entity_id = v_co and r.status = 'pending';\n  else",
    "     where r.id = p_id and r.status = 'pending';\n  else");
  if (MUT === 'failcounts') swap("r.read_on = v_day and r.status <> 'failed'\n", 'r.read_on = v_day\n');
  if (MUT === 'stalecounts') swap('     and not (r.user_id = v_me and r.check_key = p_check and r.watch_digest = p_digest);', ';');
  return sql;
}

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const U1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const U2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const D1 = '0123456789abcdef';
const D2 = 'fedcba9876543210';
const R1 = 'bbbbbbbb-0000-4000-8000-000000000001';
const R2 = 'bbbbbbbb-0000-4000-8000-000000000002';

const as = async (uid, company) => {
  await db.exec('reset role;');
  await db.query('select set_config($1,$2,false), set_config($3,$4,false)', ['test.uid', uid || '', 'test.company', company || '']);
  await db.exec('set role authenticated;');
};
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const refused = async (sql, params = []) => { try { await db.query(sql, params); return false; } catch (e) { return true; } };
const claim = async (check, digest) => (await one('select public.silo_today_read_claim($1, $2, $3) as r', [check, digest, 'A headline.'])).r;

await db.exec(`
create role anon; create role authenticated; create role service_role;
create schema auth;
grant usage on schema auth to anon, authenticated;
grant usage on schema public to anon, authenticated;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.silo_business_today() returns date language sql stable as $$ select date '2026-12-16' $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as $$ begin return; end $$;
create table public.entities (id uuid primary key, meta jsonb not null default '{}'::jsonb);
insert into public.entities (id, meta) values ('${A}', '{"today_reads_per_day": "4"}'), ('${B}', '{}');
create table public.silo_chat_responses (request_id uuid primary key, company_entity_id uuid, created_by uuid, http_status int, response jsonb, created_at timestamptz default now());
alter table public.silo_chat_responses enable row level security;
create policy s on public.silo_chat_responses for select to authenticated using (created_by = auth.uid() and company_entity_id = public.active_company_id());
grant select on public.silo_chat_responses to authenticated;
grant execute on function public.silo_business_today() to authenticated;
insert into public.silo_chat_responses values
  ('${R1}', '${A}', '${U1}', 200, '{"answer": "Four bags have no cost.", "queries_run": ["select 1"], "proposed_actions": [{"id": "x1"}]}'),
  ('${R2}', '${A}', '${U2}', 200, '{"answer": "Somebody else''s answer."}');
`);

test('A  applies twice; RLS on; no direct writes', async () => {
  const sql = mutate(await readFile(MIGRATION, 'utf8'));
  for (let i = 0; i < 2; i++) for (const s of splitSqlStatements(sql)) if (s.text.trim()) await db.exec(s.text);
  await as(U1, A);
  assert.ok(await refused(`insert into public.silo_today_reads (company_entity_id, check_key, watch_digest, read_on) values ('${A}', 'k', '${D1}', current_date)`));
  await db.exec('reset role;');
  const v = await one((await readFile(VERIFY, 'utf8')).replace(/;\s*$/, ''));
  assert.equal(v.silo_today_reads, 'OK');
});

let id1;
test('B  a claim, then the engine\'s answer, then the same value is saved and free', async () => {
  await as(U1, A);
  const c = await claim('cost.costed_share', D1);
  assert.equal(c.state, 'go');
  id1 = c.id;
  assert.equal((await claim('cost.costed_share', D1)).state, 'reading', 'a second tab waits for the first');
  assert.equal((await one('select public.silo_today_read_finish($1, $2) as s', [id1, R1])).s, 'done');
  const row = await one('select answer, actions, queries from public.silo_today_reads where id = $1', [id1]);
  assert.equal(row.answer, 'Four bags have no cost.');
  assert.deepEqual(row.actions, [{ id: 'x1' }]);
  assert.equal((await claim('cost.costed_share', D1)).state, 'saved', 'opening it again costs nothing');
});

test('C  only the reader\'s own stored answer finishes a read', async () => {
  await as(U1, A);
  const c = await claim('team.tasks', D1);
  assert.equal((await one('select public.silo_today_read_finish($1, $2) as s', [c.id, R2])).s, 'failed', 'another person\'s answer is never copied');
  const row = await one('select answer, error from public.silo_today_reads where id = $1', [c.id]);
  assert.equal(row.answer, null);
  await as(U2, A);
  const c2 = await claim('seo.clicks', D1);
  await as(U1, A);
  assert.ok(await refused('select public.silo_today_read_finish($1, $2)', [c2.id, R1]), 'nobody finishes another person\'s read');
});

test('D  a read is the reader\'s own: another person reads it again, and cannot see it', async () => {
  await as(U2, A);
  assert.equal((await one('select count(*)::int as n from public.silo_today_reads where id = $1', [id1])).n, 0);
  assert.equal((await claim('cost.costed_share', D1)).state, 'go', 'read under this person\'s own access, never another\'s answer');
  await as(U1, B);
  assert.equal((await one('select count(*)::int as n from public.silo_today_reads')).n, 0, 'nor from another workspace');
});

test('E  the cap: N reads a workspace a day; a failed one does not count', async () => {
  await as(U1, A);
  // Used so far on 12-16: cost (U1), seo (U2), cost (U2); team failed and does not count.
  const r = await claim('purchasing.late', D2);
  assert.equal(r.state, 'go');
  const capped = await claim('close.month', D2);
  assert.equal(capped.state, 'capped');
  assert.equal(capped.cap, 4);
  assert.equal((await claim('cost.costed_share', D1)).state, 'saved', 'a saved read is still shown past the cap');
});

test('E2 at the cap, a read of one\'s own that never finished can be tried again, in its own slot', async () => {
  await db.exec('reset role;');
  await db.query("update public.silo_today_reads set created_at = now() - interval '11 minutes' where check_key = 'purchasing.late'");
  await as(U1, A);
  const again = await claim('purchasing.late', D2);
  assert.equal(again.state, 'go', 'the stale read is claimed again, not capped');
  assert.equal(again.left, 0);
  assert.equal((await claim('close.month', D2)).state, 'capped', 'and it took no second slot');
});

test('F  acted once, remembered for the next day', async () => {
  await as(U1, A);
  await db.query('select public.silo_today_read_acted($1, $2)', [id1, 'Fill 4 costs']);
  await db.query('select public.silo_today_read_acted($1, $2)', [id1, 'Something later']);
  const row = await one('select acted_label, acted_at from public.silo_today_reads where id = $1', [id1]);
  assert.equal(row.acted_label, 'Fill 4 costs');
  assert.ok(row.acted_at);
});
