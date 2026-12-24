// 20261217040000_silo_today_background.sql on real PostgreSQL (PGlite).
//
// What it is for: SILO looks into a changed fact while Today is closed,
// reading ONLY as the person who turned it on, in that workspace, through
// declared tools, and stops the moment that person's access stops.
//
// Mutations (SILO_TODAY_BG_MUTATION=<name>, CI requires a FAIL each):
//   readasrunner   the read never drops to the person: it runs as the runner
//   nolivecheck    a read does not ask whether the grant is still live
//   anytool        a read runs a tool the grant does not cover
//   shownafterstop prepared work stays visible after access is stopped
//   anyaction      a move is kept whatever capability it names
//   nosupersede    a changed fact leaves the old prepared work showing
//   samefactagain  a replay of the same values makes a second event
//   historicaldigest values seen before on the record (A, B, A) count as a replay
//   stalefinish    a look that finishes after its record changed again is stored
//   capafterlimit  a capped workspace's old events fill the batch, starving the next
//   fanout         one slot left is spent on every person in the workspace
//   claimsuncounted a slot a running claim holds is counted as free
//   retrycharged   a cap-limited event spends its three tries on people it served, so a fourth never gets it
//   personshares   one person's looks come out of everyone's
//   persondropped  an event owed to someone who is done for today is closed
//   forgedclaim    a delegate claim names a workspace without checking whose grant it is
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';

const MIGRATION = new URL('../../supabase/migrations/20261217040000_silo_today_background.sql', import.meta.url);
const VERIFY = new URL('../../supabase/verify_v2_schema.d/silo_today_background.sql', import.meta.url);

const MUT = process.env.SILO_TODAY_BG_MUTATION || '';
const MUTS = ['readasrunner', 'nolivecheck', 'anytool', 'shownafterstop', 'anyaction', 'nosupersede', 'samefactagain', 'forgedclaim', 'historicaldigest', 'personshares', 'persondropped', 'stalefinish', 'capafterlimit', 'fanout', 'claimsuncounted', 'retrycharged'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);
function mutate(sql) {
  const swap = (from, to) => {
    if (!sql.includes(from)) throw new Error(`mutation ${MUT} could not find its target`);
    sql = sql.split(from).join(to);
  };
  if (MUT === 'readasrunner') swap("  perform set_config('role', 'authenticated', true);\n", '');
  if (MUT === 'nolivecheck') swap("  if not found or not public.silo_delegate_grant_live(p_grant) then\n    raise exception 'Access was stopped'", "  if not found then\n    raise exception 'Access was stopped'");
  if (MUT === 'anytool') swap("  if not (p_tool = any (v_g.tools)) then raise", "  if false then raise");
  if (MUT === 'shownafterstop') swap("         and company_entity_id = (select public.active_company_id())\n         and public.silo_delegate_grant_live(grant_id));", "         and company_entity_id = (select public.active_company_id()));");
  if (MUT === 'anyaction') swap("                  where c.capability = v_cap and c.active and c.target_table = v_table)", "                  where c.capability = v_cap or true)");
  if (MUT === 'nosupersede') swap("    update public.silo_bg_work w set status = 'superseded', superseded_at = now()", "    update public.silo_bg_work w set superseded_at = now()");
  if (MUT === 'samefactagain') swap("    if v_last is not distinct from v_digest then return null; end if;", '');
  if (MUT === 'samefactagain') swap("      if v_old = v_digest then return null; end if;", "      null;");
  if (MUT === 'historicaldigest') swap("     order by e.seq desc limit 1;\n    -- A replay", "       and e.digest = v_digest\n     order by e.seq desc limit 1;\n    -- A replay");
  if (MUT === 'stalefinish') swap("  if v_e.status = 'superseded'\n     or exists", "  if false\n     and exists");
  if (MUT === 'capafterlimit') { swap("       and public.silo_bg_budget_left(e.company_entity_id) > 0\n", ''); swap("    if v_left <= 0 then continue; end if;", "    if v_left <= 0 then v_taken := v_taken + 1; continue; end if;"); }
  if (MUT === 'retrycharged') swap("           claimed_for = '{}',\n           claims = greatest(claims - 1, 0)\n", "           claimed_for = '{}'\n");
  if (MUT === 'fanout') swap("             limit v_left) x;", ") x;");
  if (MUT === 'claimsuncounted') swap("             and e.claimed_at >= now() - interval '15 minutes'\n", "             and false\n");
  if (MUT === 'personshares') swap("               and public.silo_bg_person_left(r.company_entity_id, g.user_id) > 0\n", '');
  if (MUT === 'persondropped') swap('      if v_wait then continue; end if;\n', '');
  if (MUT === 'forgedclaim') swap("               and g.user_id = (select auth.uid())\n", '');
  return sql;
}

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const U1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const U2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const U3 = 'aaaaaaaa-0000-4000-8000-000000000003';
const F1 = 'ffffffff-0000-4000-8000-000000000001';
const PO1 = 'cccccccc-0000-4000-8000-000000000001';
const PO2 = 'cccccccc-0000-4000-8000-000000000002';
const POB = 'cccccccc-0000-4000-8000-0000000000b1';
const L1 = 'dddddddd-0000-4000-8000-000000000001';
const T1 = 'eeeeeeee-0000-4000-8000-000000000001';
const TP = 'eeeeeeee-0000-4000-8000-0000000000f1';

// As a signed-in person (claims as PostgREST sets them), as the runner, or as the owner.
const as = async (uid) => {
  await db.exec('reset role;');
  await db.query("select set_config('request.jwt.claims', $1, false)", [uid ? JSON.stringify({ sub: uid, role: 'authenticated' }) : '']);
  await db.exec(uid ? 'set role authenticated;' : 'set role anon;');
};
const asRunner = async () => {
  await db.exec('reset role;');
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ role: 'service_role' })]);
  await db.exec('set role service_role;');
};
const asOwner = async () => { await db.exec('reset role;'); await db.query("select set_config('request.jwt.claims', '', false)"); };
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const all = async (sql, params = []) => (await db.query(sql, params)).rows;
const refused = async (sql, params = []) => { try { await db.query(sql, params); return false; } catch (e) { return e.message; } };

await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth;
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
create function public.silo_api_claims() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(public.silo_api_claims() ->> 'sub', '')::uuid $$;
create function public.silo_api_is_integration() returns boolean language sql stable as $$ select coalesce(public.silo_api_claims() ->> 'client_id', '') <> '' $$;
create function public.silo_api_grant() returns table (company_entity_id uuid) language sql stable as $$ select null::uuid where false $$;
create function public.silo_company_timezone(p uuid) returns text language sql stable as $$ select 'UTC' $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as $$ begin return; end $$;
create table public.silo_cron_defined (job_key text, cmd text);
create table public.silo_cron_jobs (job_key text, timeout_ms int, updated_at timestamptz);
create function public.silo_cron_define(k text, p text, s text, c text, m int) returns void language sql as $$ insert into public.silo_cron_defined values (k, c); insert into public.silo_cron_jobs values (k, null, now()) $$;
create table public.entities (id uuid primary key, meta jsonb not null default '{}'::jsonb);
insert into public.entities values ('${A}', '{"today_background_per_day": "3"}'), ('${B}', '{}');
create table public.profiles (id uuid primary key, active_company_id uuid, is_active boolean default true);
insert into public.profiles values ('${U1}', '${B}', true), ('${U2}', '${A}', true), ('${U3}', '${B}', true);
create function public.active_company_id() returns uuid language sql stable security definer set search_path = '' as $$ select p.active_company_id from public.profiles p where p.id = auth.uid() $$;
create table public.entity_memberships (entity_id uuid, user_id uuid, role text);
insert into public.entity_memberships values ('${A}', '${U1}', 'admin'), ('${B}', '${U1}', 'admin'), ('${A}', '${U2}', 'member'), ('${B}', '${U3}', 'admin');
create table public.factories (id uuid primary key, factory_name text, company_entity_id uuid);
create table public.po_headers (id uuid primary key, po_name text, factory_id uuid, order_date date, req_ship_date date, expected_arrival_date date, status text, notes text, company_entity_id uuid, updated_at timestamptz default now());
create table public.po_lines (id uuid primary key default gen_random_uuid(), po_header_id uuid, qty int, unit_cost numeric, company_entity_id uuid);
create table public.launch_calendar (id uuid primary key, title text, launch_date date, status text, linked_po_id uuid, po_number text, archived_at timestamptz, company_entity_id uuid);
create table public.launch_tasks (id uuid primary key, launch_id uuid, task_title text, status text, due_date date, assigned_to_user_id uuid, assigned_to_name text, completed_at timestamptz, is_private boolean default false, created_by uuid, company_entity_id uuid);
do $$ declare t text; begin
  foreach t in array array['factories','po_headers','po_lines','launch_calendar'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy co on public.%I for select to authenticated using (company_entity_id = public.active_company_id())', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end $$;
-- A private task is its writer's own: the evidence a person sees must be theirs.
alter table public.launch_tasks enable row level security;
create policy co on public.launch_tasks for select to authenticated
  using (company_entity_id = public.active_company_id() and (not is_private or created_by = auth.uid()));
grant select on public.launch_tasks to authenticated;
create table public.silo_action_capabilities (capability text primary key, target_table text, active boolean);
insert into public.silo_action_capabilities values ('set_po_status', 'po_headers', true), ('set_task_stage', 'launch_tasks', true), ('send_po_email', 'po_headers', false);
create function public.silo_actions_enabled(p uuid) returns boolean language sql stable as $$ select p = '${A}'::uuid $$;
create function public.silo_action_authority_ok(u uuid, c uuid, cap text, t uuid, conn uuid) returns boolean language sql stable as $$ select u <> '${U2}'::uuid $$;
-- The shared engine, as it behaves: invoker, select only, read only, json. EXECUTE to authenticated ONLY,
-- so a read that never became the person fails here.
create function public.chat_run_readonly_query(query text, p_offset integer default 0) returns json language plpgsql volatile set search_path to 'public' as $f$
declare result json; begin
  if query ~* 'set_config' then raise exception 'refused' using errcode = '42501'; end if;
  execute 'set transaction read only';
  execute format('select coalesce(json_agg(t), ''[]''::json) from (select * from (%s) q limit 1000 offset %s) t', query, p_offset) into result;
  return result;
end $f$;
revoke all on function public.chat_run_readonly_query(text, integer) from public;
grant execute on function public.chat_run_readonly_query(text, integer) to authenticated;
insert into public.factories values ('${F1}', 'Cincor', '${A}');
insert into public.po_headers (id, po_name, factory_id, req_ship_date, status, company_entity_id) values
  ('${PO2}', 'K-2', '${F1}', date '2026-11-01', 'Sent to Factory', '${A}'),
  ('${POB}', 'B-1', null, date '2026-11-01', 'Draft', '${B}');
insert into public.launch_calendar values ('${L1}', 'Spring drop', date '2027-01-10', 'planned', '${PO2}', null, null, '${A}');
`);

// The claim is written again by the later file, with each person's own cap.
const DESK = await readFile(new URL('../../supabase/migrations/20261224060000_silo_personal_desk.sql', import.meta.url), 'utf8');
const caps = DESK.slice(DESK.indexOf('-- ── 6. Looks'), DESK.indexOf('create or replace function public.silo_finding_claim()'));
const raw = mutate(`${await readFile(MIGRATION, 'utf8')}
create table if not exists public.silo_findings (id uuid, company_entity_id uuid, user_id uuid, looks_today int, look_at timestamptz);
${caps}`);
const apply = async () => { await asOwner(); for (const s of splitSqlStatements(raw)) if (s.text.trim()) await db.exec(s.text); };
await apply();
await apply();
await db.exec(`grant all on all tables in schema public to service_role;`);

const events = async () => { await asOwner(); return all("select source_key, record_id, digest, status from public.silo_bg_events order by created_at, id"); };
let grant1;

test('A  applies twice; RLS on; no direct writes; runner calls closed to people', async () => {
  await asOwner();
  for (const t of ['silo_delegate_grants', 'silo_delegate_tools', 'silo_bg_sources', 'silo_bg_events', 'silo_bg_work', 'silo_today_next_steps']) {
    assert.equal((await one('select relrowsecurity r from pg_class where oid = $1::regclass', ['public.' + t])).r, true, t);
    for (const p of ['insert', 'update', 'delete'])
      assert.equal((await one('select has_table_privilege($1, $2, $3) h', ['authenticated', 'public.' + t, p])).h, false, `${t} ${p}`);
  }
  for (const f of ['public.silo_bg_claim(integer)', 'public.silo_delegate_read(uuid, uuid, text)', 'public.silo_bg_prepare(uuid, uuid, text, text, jsonb, jsonb, boolean)', 'public.silo_bg_release(uuid, text)']) {
    assert.equal((await one('select has_function_privilege($1, $2, $3) h', ['authenticated', f, 'execute'])).h, false, f);
    assert.equal((await one('select has_function_privilege($1, $2, $3) h', ['anon', f, 'execute'])).h, false, f);
  }
  assert.equal((await one("select count(*)::int n from public.silo_cron_defined where job_key = 'silo_today_background'")).n, 2, 'the clock is defined (once per apply)');
  assert.equal((await one("select count(*)::int n from pg_trigger where tgname like 'silo_bg_capture_%'")).n, 4, 'capture on both declared tables');
});

test('B  nothing is captured until a person turns it on; then only their workspace', async () => {
  await asOwner();
  await db.query("insert into public.po_headers (id, po_name, factory_id, req_ship_date, status, company_entity_id) values ($1, 'K-1', $2, date '2026-12-01', 'Draft', $3)", [PO1, F1, A]);
  assert.equal((await events()).length, 0, 'no live grant: nothing captured');
  await as(U3);
  await asOwner(); await db.query("delete from public.entity_memberships where user_id = $1", [U3]);
  await as(U3);
  assert.ok(await refused('select public.silo_delegate_grant_start(14)'), 'not a member of their active workspace');
  await asOwner(); await db.query("insert into public.entity_memberships values ($1, $2, 'admin')", [B, U3]);
  await db.query("update public.profiles set active_company_id = $1 where id = $2", [A, U1]);
  await as(U1);
  const g = (await one('select public.silo_delegate_grant_start(60) r')).r;
  grant1 = g.id;
  assert.deepEqual(g.tools.sort(), ['po_detail', 'po_launches', 'po_vendor_record', 'task_detail', 'task_launch_open', 'task_launch_pos']);
  const days = (new Date(g.expires_at) - Date.now()) / 864e5;
  assert.ok(days > 29 && days <= 30.01, 'capped at 30 days: ' + days);
  assert.equal((await all('select id from public.silo_delegate_grants')).length, 1, 'the person sees their own grant');
  await as(U2);
  assert.equal((await all('select id from public.silo_delegate_grants')).length, 0, 'and nobody else does');
  await asOwner(); await db.query("update public.profiles set active_company_id = $1 where id = $2", [B, U1]);
});

test('C  a changed fact is an event; the same values again are not; an unwatched column is not', async () => {
  await asOwner();
  await db.query("update public.po_headers set status = 'Sent to Factory' where id = $1", [PO1]);
  let ev = await events();
  assert.equal(ev.length, 1);
  assert.equal(ev[0].record_id, PO1);
  await db.query("update public.po_headers set status = 'Sent to Factory' where id = $1", [PO1]);
  await db.query("update public.po_headers set notes = 'chased', updated_at = now() where id = $1", [PO1]);
  assert.equal((await events()).length, 1, 'replay and unwatched column: still one');
  await db.query("update public.po_headers set status = 'Draft' where id = $1", [POB]);
  assert.equal((await events()).length, 1, 'workspace B has no grant: nothing');
  await db.query("insert into public.launch_tasks values ($1, $2, 'Approve samples', 'open', date '2026-12-10', null, 'Jen', null, true, $3, $4)", [TP, L1, U2, A]);
  await db.query("insert into public.launch_tasks values ($1, $2, 'Book photos', 'open', date '2026-12-12', null, 'Sam', null, false, $3, $4)", [T1, L1, U1, A]);
  assert.equal((await events()).length, 3, 'both tasks are events on the same path');
});

let claimed;
test('D  the runner claims each event once, per live grant, within the day cap', async () => {
  await asRunner();
  claimed = await all('select * from public.silo_bg_claim(10)');
  assert.equal(claimed.length, 3);
  assert.ok(claimed.every((c) => c.grant_id === grant1 && c.user_id === U1));
  assert.deepEqual([...new Set(claimed.map((c) => c.source_key))].sort(), ['po', 'task']);
  assert.equal((await all('select * from public.silo_bg_claim(10)')).length, 0, 'a claimed event is not taken twice');
});

test('E  a read runs as the person, in the grant\'s workspace, under their RLS', async () => {
  const po = claimed.find((c) => c.record_id === PO1);
  const priv = claimed.find((c) => c.record_id === TP);
  await asRunner();
  const rows = (await one('select public.silo_delegate_read($1, $2, $3) r', [grant1, po.event_id, 'po_detail'])).r;
  assert.equal(rows.length, 1, 'the PO, though the person\'s own active workspace is B');
  assert.equal(rows[0].po_name, 'K-1');
  assert.equal(rows[0].vendor, 'Cincor');
  const vendor = (await one('select public.silo_delegate_read($1, $2, $3) r', [grant1, po.event_id, 'po_vendor_record'])).r;
  assert.deepEqual(vendor.map((r) => r.po_name), ['K-2']);
  const hidden = (await one('select public.silo_delegate_read($1, $2, $3) r', [grant1, priv.event_id, 'task_detail'])).r;
  assert.equal(hidden.length, 0, 'U2\'s private task is not U1\'s to read, in the background either');
  assert.ok(await refused('select public.silo_delegate_read($1, $2, $3)', [grant1, po.event_id, 'task_detail']), 'a task tool on a PO event');
  await asOwner(); await db.query("update public.silo_delegate_grants set tools = array['po_detail'] where id = $1", [grant1]);
  await asRunner();
  assert.ok(await refused('select public.silo_delegate_read($1, $2, $3)', [grant1, po.event_id, 'po_vendor_record']), 'a tool the grant does not cover');
  await asOwner(); await db.query("update public.silo_delegate_grants set tools = array['po_detail','po_launches','po_vendor_record','task_detail','task_launch_open','task_launch_pos'] where id = $1", [grant1]);
  await as(U1);
  assert.ok(await refused('select public.silo_delegate_read($1, $2, $3)', [grant1, po.event_id, 'po_detail']), 'a person cannot call it');
});

test('F  prepared work: a move only for a real capability the person holds; once per event', async () => {
  const po = claimed.find((c) => c.record_id === PO1);
  const task = claimed.find((c) => c.record_id === T1);
  await asRunner();
  const ev = [{ tool: 'po_detail', label: 'The purchase order', rows: [{ po_name: 'K-1' }] }];
  assert.equal((await one('select public.silo_bg_prepare($1, $2, $3, $4, $5::jsonb, $6::jsonb) r', [grant1, po.event_id, 'K-1 is 16 days past its ship date.', 'Cincor has 2 open POs.', JSON.stringify(ev), JSON.stringify({ capability: 'set_po_status', value: 'In Production', title: 'Mark K-1 In Production' })])).r, 'prepared');
  assert.equal((await one('select public.silo_bg_prepare($1, $2, $3, $4, $5::jsonb, $6::jsonb) r', [grant1, po.event_id, 'again', null, '[]', null])).r, 'duplicate', 'a replay of the same event');
  assert.equal((await one('select public.silo_bg_prepare($1, $2, $3, $4, $5::jsonb, $6::jsonb) r', [grant1, task.event_id, 'Book photos is due Friday.', null, '[]', JSON.stringify({ capability: 'set_po_status', value: 'Closed' })])).r, 'prepared');
  await asOwner();
  const w = await all('select record_id, action from public.silo_bg_work order by created_at');
  assert.equal(w[0].action.capability, 'set_po_status');
  assert.equal(w[0].action.target_id, PO1, 'the move is pinned to the event\'s record');
  assert.equal(w[1].action, null, 'a PO move on a task is not a move');
  assert.equal((await one('select status from public.silo_bg_events where record_id = $1', [PO1])).status, 'done');
  // A replay of the same values (a sync rewriting them) neither queues work nor touches what is prepared.
  await db.query("update public.po_headers set status = status, req_ship_date = req_ship_date where id = $1", [PO1]);
  assert.equal((await one('select count(*)::int n from public.silo_bg_events where record_id = $1', [PO1])).n, 1);
  assert.equal((await one('select status from public.silo_bg_work where record_id = $1', [PO1])).status, 'ready', 'still the current card');
});

test('G  shown only to the person, in that workspace, while access is live', async () => {
  await asOwner(); await db.query("update public.profiles set active_company_id = $1 where id = $2", [A, U1]);
  await as(U1);
  assert.equal((await all('select id from public.silo_bg_work')).length, 2);
  await as(U2);
  assert.equal((await all('select id from public.silo_bg_work')).length, 0, 'not another person');
  await as(U1);
  assert.equal((await one('select public.silo_delegate_grant_stop() n')).n, 1);
  assert.equal((await all('select id from public.silo_bg_work')).length, 0, 'stopped: gone at once');
  const po = claimed.find((c) => c.record_id === PO1);
  await asOwner(); await db.query("update public.silo_bg_events set status = 'claimed' where id = $1", [po.event_id]);
  await asRunner();
  assert.ok(await refused('select public.silo_delegate_read($1, $2, $3)', [grant1, po.event_id, 'po_detail']), 'and no read runs, even mid-run');
  await asOwner(); await db.query("update public.silo_bg_events set status = 'done' where id = $1", [po.event_id]);
  await asRunner();
  assert.equal((await one('select public.silo_bg_prepare($1, $2, $3, $4, $5::jsonb, $6::jsonb) r', [grant1, po.event_id, 'x', null, '[]', null])).r, 'stopped');
});

test('H  a changed fact supersedes what was prepared for the old one', async () => {
  await as(U1);
  const g = (await one('select public.silo_delegate_grant_start(14) r')).r;
  await asRunner();
  const c = await all('select * from public.silo_bg_claim(10)');
  const po = c.find((x) => x.record_id === PO1);
  assert.equal(po, undefined, 'the PO event is done; nothing new to claim for it');
  await asOwner();
  await db.query("update public.po_headers set req_ship_date = date '2026-12-20' where id = $1", [PO1]);
  await asRunner();
  const again = (await all('select * from public.silo_bg_claim(10)')).filter((x) => x.record_id === PO1);
  assert.equal(again.length, 1, 'the new fact is a new event');
  assert.equal((await one('select public.silo_bg_prepare($1, $2, $3, $4, $5::jsonb, $6::jsonb) r', [g.id, again[0].event_id, 'K-1 now ships Dec 20.', null, '[]', null])).r, 'prepared');
  await asOwner();
  assert.equal((await one("select count(*)::int n from public.silo_bg_work where record_id = $1 and status <> 'superseded'", [PO1])).n, 1, 'one current card for the PO');
  assert.equal((await one("select status from public.silo_bg_work where record_id = $1 and grant_id = $2", [PO1, grant1])).status, 'superseded');
});

test('I  a delegate claim names only that person\'s own live grant', async () => {
  await asOwner();
  const g = (await one("select id from public.silo_delegate_grants where revoked_at is null and user_id = $1", [U1])).id;
  await db.exec('reset role;');
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: U3, role: 'authenticated', silo_delegate: g })]);
  await db.exec('set role authenticated;');
  assert.equal((await one('select public.active_company_id() c')).c, null, 'U3 carrying U1\'s grant id gets nothing');
  await as(U3);
  assert.equal((await one('select public.active_company_id() c')).c, B, 'an ordinary session is unchanged');
});

// Two more workspaces: C (two people, a small cap) and D (one person).
const C = '33333333-3333-3333-3333-333333333333';
const D = '44444444-4444-4444-4444-444444444444';
const UC1 = 'aaaaaaaa-0000-4000-8000-0000000000c1';
const UC2 = 'aaaaaaaa-0000-4000-8000-0000000000c2';
const UD = 'aaaaaaaa-0000-4000-8000-0000000000d1';
const POC1 = 'cccccccc-0000-4000-8000-0000000000c1';
const POC2 = 'cccccccc-0000-4000-8000-0000000000c2';
const POD = 'cccccccc-0000-4000-8000-0000000000d1';
const claimAll = async (n = 10) => { await asRunner(); return all('select * from public.silo_bg_claim($1)', [n]); };
const prep = async (g, e, h) => { await asRunner(); return (await one("select public.silo_bg_prepare($1, $2, $3, null, '[]'::jsonb, null) r", [g, e, h])).r; };
const grantFor = {};

test('K  setup: two more workspaces with live grants', async () => {
  await asOwner();
  await db.query("insert into public.entities values ($1, '{\"today_background_per_day\": \"0\"}'), ($2, '{}')", [C, D]);
  await db.query('insert into public.profiles values ($1, $3, true), ($2, $3, true), ($4, $5, true)', [UC1, UC2, C, UD, D]);
  await db.query("insert into public.entity_memberships values ($1, $2, 'admin'), ($1, $3, 'member'), ($4, $5, 'admin')", [C, UC1, UC2, D, UD]);
  // Drain anything earlier tests left open, so only these workspaces queue.
  await db.exec("update public.silo_bg_events set status = 'done' where status in ('new', 'claimed')");
  for (const u of [UC1, UC2, UD]) { await as(u); grantFor[u] = (await one('select public.silo_delegate_grant_start(14) r')).r.id; }
});

test('L  a capped workspace never fills the batch; the next one is served', async () => {
  await asOwner();
  await db.query("insert into public.po_headers (id, po_name, req_ship_date, status, company_entity_id) values ($1, 'C-1', date '2026-12-01', 'Draft', $2)", [POC1, C]);
  await db.query("insert into public.po_headers (id, po_name, req_ship_date, status, company_entity_id) values ($1, 'D-1', date '2026-12-01', 'Draft', $2)", [POD, D]);
  const got = await claimAll(1);
  assert.deepEqual(got.map((r) => r.record_id), [POD], 'C has nothing left today, so D (behind it) is claimed');
  assert.equal(await prep(grantFor[UD], got[0].event_id, 'D-1 drafted'), 'prepared');
});

test('M  one slot left is one person, and a running claim holds its slot', async () => {
  await asOwner();
  await db.query("update public.entities set meta = '{\"today_background_per_day\": \"1\"}' where id = $1", [C]);
  const first = await claimAll();
  assert.equal(first.length, 1, 'two people in C, one slot: one of them');
  assert.equal(first[0].grant_id, grantFor[UC1], 'the earliest grant');
  await asOwner();
  await db.query("insert into public.po_headers (id, po_name, req_ship_date, status, company_entity_id) values ($1, 'C-2', date '2026-12-01', 'Draft', $2)", [POC2, C]);
  assert.equal((await claimAll()).length, 0, 'the slot is held while the first look runs, so the second event waits');
  assert.equal(await prep(grantFor[UC1], first[0].event_id, 'C-1 drafted'), 'prepared');
  await asOwner();
  assert.equal((await one('select status from public.silo_bg_events where id = $1', [first[0].event_id])).status, 'new', 'UC2 is still owed it: back in the queue');
  assert.equal((await claimAll()).length, 0, 'and the cap holds for the rest of the day');
});

test('N  A, then B, then A again: B is retired and A is looked at afresh; a late look cannot restore', async () => {
  const set = async (st) => { await asOwner(); await db.query('update public.po_headers set status = $1 where id = $2', [st, POD]); };
  const current = async () => { await asOwner(); return all("select headline from public.silo_bg_work where record_id = $1 and status = 'ready'", [POD]); };
  const count = async () => { await asOwner(); return (await one('select count(*)::int n from public.silo_bg_events where record_id = $1', [POD])).n; };
  // A is 'Draft' (prepared in L).
  await set('Draft');
  assert.equal(await count(), 1, 'A, A: a replay');
  await set('Sent to Factory');
  assert.equal(await count(), 2, 'A to B: a new fact');
  assert.deepEqual(await current(), [], 'the A card is retired at once');
  let c = await claimAll();
  assert.equal(await prep(grantFor[UD], c[0].event_id, 'B sent'), 'prepared');
  await set('Draft');
  assert.equal(await count(), 3, 'B back to A: a new occurrence, not a replay of the first A');
  assert.deepEqual(await current(), [], 'the B card is retired');
  c = await claimAll();
  assert.equal(c.length, 1, 'A is looked at afresh');
  const lateEvent = c[0].event_id;
  await set('Sent to Factory');
  assert.equal(await prep(grantFor[UD], lateEvent, 'A again (late)'), 'superseded', 'the look at A finished after the record moved on');
  assert.deepEqual(await current(), [], 'nothing stale came back');
  c = await claimAll();
  assert.equal(await prep(grantFor[UD], c[0].event_id, 'B again'), 'prepared');
  assert.deepEqual((await current()).map((r) => r.headline), ['B again'], 'exactly one current card');
});

test('O  quiet-day next steps are declared reads: readable, never writable, each with the company bound', async () => {
  await as(U1);
  const rows = await all('select step_key, query from public.silo_today_next_steps order by slot');
  assert.deepEqual(rows.map((r) => r.step_key), ['launch.pos_to_place', 'po.past_ship_date']);
  assert.ok(rows.every((r) => r.query.includes('{{company}}')));
  assert.ok(await refused("insert into public.silo_today_next_steps (step_key, query) values ('x.y', 'select 1 where {{company}} is null')"), 'a person cannot add one');
});

test('P  one slot a day and four people: each gets the card on their day, none is dropped', async () => {
  const E = '55555555-5555-5555-5555-555555555555';
  const PE = 'cccccccc-0000-4000-8000-0000000000e1';
  const us = [1, 2, 3, 4].map((i) => `aaaaaaaa-0000-4000-8000-0000000000e${i}`);
  await asOwner();
  await db.exec("update public.silo_bg_events set status = 'done' where status in ('new', 'claimed')");
  await db.query("insert into public.entities values ($1, '{\"today_background_per_day\": \"1\"}')", [E]);
  for (const u of us) {
    await db.query('insert into public.profiles values ($1, $2, true)', [u, E]);
    await db.query("insert into public.entity_memberships values ($1, $2, 'member')", [E, u]);
  }
  const grants = [];
  for (const u of us) { await as(u); grants.push((await one('select public.silo_delegate_grant_start(14) r')).r.id); }
  await asOwner();
  await db.query("insert into public.po_headers (id, po_name, req_ship_date, status, company_entity_id) values ($1, 'E-1', date '2026-12-01', 'Draft', $2)", [PE, E]);
  const served = [];
  for (let day = 1; day <= 4; day++) {
    const c = await claimAll();
    assert.equal(c.length, 1, `day ${day}: one slot, one person`);
    served.push(c[0].grant_id);
    assert.equal(await prep(c[0].grant_id, c[0].event_id, `E-1 for day ${day}`), 'prepared');
    assert.equal((await claimAll()).length, 0, `day ${day}: the cap holds`);
    // The next business day.
    await asOwner();
    await db.query("update public.silo_bg_work set created_at = created_at - interval '1 day' where company_entity_id = $1", [E]);
  }
  assert.deepEqual([...served].sort(), [...grants].sort(), 'all four people, each once');
  await asOwner();
  assert.equal((await one('select status from public.silo_bg_events where record_id = $1', [PE])).status, 'done');
});

test('Q  each person has their own looks: a busy one leaves the rest, and waits for tomorrow', async () => {
  const G = '66666666-6666-6666-6666-666666666666';
  const [g1, g2] = [1, 2].map((i) => `aaaaaaaa-0000-4000-8000-0000000000f${i}`);
  await asOwner();
  await db.exec("update public.silo_bg_events set status = 'done' where status in ('new', 'claimed')");
  await db.query("insert into public.entities values ($1, '{\"today_background_per_day\": \"10\", \"today_background_per_person_day\": 1}')", [G]);
  const grants = [];
  for (const u of [g1, g2]) {
    await asOwner();
    await db.query('insert into public.profiles values ($1, $2, true)', [u, G]); await db.query("insert into public.entity_memberships values ($1, $2, 'member')", [G, u]);
    await as(u); grants.push((await one('select public.silo_delegate_grant_start(14) r')).r.id);
  }
  await asOwner();
  for (const n of [1, 2]) await db.query("insert into public.po_headers (id, po_name, req_ship_date, status, company_entity_id) values ($1, 'G-' || $3, date '2026-12-01', 'Draft', $2)", [`cccccccc-0000-4000-8000-0000000000f${n}`, G, n]);
  // The first person has had theirs: a look at an item counts the same.
  await db.query('insert into public.silo_findings values (gen_random_uuid(), $1, $2, 1, now())', [G, g1]);
  const c = await claimAll();
  assert.deepEqual(c.map((x) => x.grant_id), [grants[1]], 'the other person still has theirs, once');
  assert.equal(await prep(c[0].grant_id, c[0].event_id, 'G for two'), 'prepared');
  assert.equal((await claimAll()).length, 0);
  await asOwner();
  assert.equal((await one("select count(*)::int n from public.silo_bg_events where company_entity_id = $1 and status = 'new'", [G])).n, 2, 'both wait for the people still owed them');
  await db.query("update public.silo_findings set look_at = look_at - interval '1 day'"); await db.query("update public.silo_bg_work set created_at = created_at - interval '1 day' where company_entity_id = $1", [G]);
  assert.ok((await claimAll()).some((x) => x.grant_id === grants[0]), 'and come the next day');
});

test('J  the verify fragment answers OK', async () => {
  await asOwner();
  const row = (await db.query(await readFile(VERIFY, 'utf8'))).rows[0];
  assert.equal(Object.values(row)[0], 'OK');
});
