// 20261208070000_ask_silo_failure_tickets.sql on real PostgreSQL (PGlite),
// applied TWICE the way the rebuild re-runs a file.
//
// The queue holds what went wrong for customers across EVERY workspace, and it
// is filed into by a definer any signed-in person can call. So the two things
// worth proving are the two ways that goes wrong: somebody who is not a
// platform admin reading it, and a caller putting something on a ticket that
// is not a fact about their own record.
//
// What this proves:
//   A  the file applies, twice, with row-level security and no way to insert
//   B  a failed card files a ticket whose tool and error come from the CARD
//      and its run, not from the caller
//   C  the same card twice is one occurrence; the same failure on another card
//      (a different id inside the error) is the same ticket, counted twice
//   D  somebody else's card, another company's card, and a card that did not
//      fail file nothing
//   E  a dead end is filed only where the chat's own log row says dead end,
//      and only by the person who asked
//   F  "This didn't help" keeps a capped note and is one ticket per answer
//   G  a member reads nothing and writes nothing; a platform admin reads all,
//      may close a ticket, and may not edit its facts
//   H  a closed ticket reopens when the failure comes back
//   I  no session, no workspace and an unknown kind file nothing; anon cannot
//      call it at all
//   J  the verify check answers ok here, and reports MISSING on a database
//      that has none of this
//
// Mutations (CI runs each and requires the suite to FAIL):
//   FAILURE_TICKETS_MUTATION=anycard       the card no longer has to be the caller's own
//   FAILURE_TICKETS_MUTATION=anystatus     a card that did not fail can be reported
//   FAILURE_TICKETS_MUTATION=anyanswer     the answer no longer has to be the caller's own
//   FAILURE_TICKETS_MUTATION=saidso        a dead end is taken on the caller's word, not the log's
//   FAILURE_TICKETS_MUTATION=doublecount   the same record reported twice counts twice
//   FAILURE_TICKETS_MUTATION=samplesdecide "already counted" is read off the ten samples on show
//   FAILURE_TICKETS_MUTATION=sourcesreadable a member can read what was counted
//   FAILURE_TICKETS_MUTATION=memberreads   the read policy stops asking for a platform admin
//   FAILURE_TICKETS_MUTATION=browserwrites authenticated is granted insert
//   FAILURE_TICKETS_MUTATION=editfacts     a platform admin may rewrite a ticket's facts
//   FAILURE_TICKETS_MUTATION=invoker       the filing function stops being a definer
//   FAILURE_TICKETS_MUTATION=anonfiles     anon keeps execute
//
// Run: node --test scripts/tests/ask-silo-failure-tickets-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { readSharedText } from '../lib/shared-file-fragments.mjs';

const MUT = process.env.FAILURE_TICKETS_MUTATION || '';
const MUTS = ['anycard', 'anystatus', 'anyanswer', 'saidso', 'doublecount', 'samplesdecide', 'sourcesreadable', 'memberreads',
  'browserwrites', 'editfacts', 'invoker', 'anonfiles'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const UA = 'aaaaaaaa-0000-4000-8000-000000000001';   // member of A
const UB = 'aaaaaaaa-0000-4000-8000-000000000002';   // member of B
const UC = 'aaaaaaaa-0000-4000-8000-000000000003';   // a second member of A
const UP = 'aaaaaaaa-0000-4000-8000-000000000009';   // platform admin
const CARD_FAILED = 'cccccccc-0000-4000-8000-000000000001';   // UA's, failed
const CARD_FAILED_2 = 'cccccccc-0000-4000-8000-000000000002'; // UA's, failed the same way
const CARD_DONE = 'cccccccc-0000-4000-8000-000000000003';     // UA's, done
const CARD_UC = 'cccccccc-0000-4000-8000-000000000004';       // UC's, failed
const CARD_B = 'cccccccc-0000-4000-8000-000000000005';        // company B's, failed
const R_DEAD = 'dddddddd-0000-4000-8000-000000000001';        // UA asked, dead end
const R_FINE = 'dddddddd-0000-4000-8000-000000000002';        // UA asked, answered
const R_UC = 'dddddddd-0000-4000-8000-000000000003';          // UC asked, dead end
const R_DEAD_2 = 'dddddddd-0000-4000-8000-000000000004';      // UA asked, same dead end again

const asSuper = () => db.exec('reset role;');
const as = async (uid, company, role = 'authenticated') => {
  await db.exec('reset role;');
  await db.query('select set_config($1, $2, false), set_config($3, $4, false)',
    ['test.uid', uid || '', 'test.company', company || '']);
  await db.exec(`set role ${role};`);
};
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await rows(sql, params))[0];
const fails = async (sql, params = []) => {
  try { await db.query(sql, params); return null; } catch (error) { return String(error.message || error); }
};
const file = async (kind, { request = null, action = null, note = null } = {}) =>
  (await one('select public.silo_chat_file_failure($1, $2, $3, $4) as filed', [kind, request, action, note])).filed;
const tickets = async () => {
  await asSuper();
  return rows('select * from public.silo_chat_failure_tickets order by first_seen_at, fingerprint');
};

await db.exec(`
create role anon;
create role authenticated;
create role service_role bypassrls;
alter default privileges in schema public grant execute on functions to anon, authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as
  $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.is_platform_admin() returns boolean language sql stable security definer as
  $$ select auth.uid() = '${UP}'::uuid $$;
grant usage on schema auth to anon, authenticated;

create table public.silo_action_requests (
  id uuid primary key,
  company_entity_id uuid not null,
  capability text not null,
  title text not null,
  detail jsonb not null default '{}'::jsonb,
  status text not null,
  requested_by uuid,
  approved_by uuid,
  error text
);
create table public.silo_action_runs (
  id uuid primary key default gen_random_uuid(),
  action_request_id uuid not null,
  outcome text not null,
  error text,
  started_at timestamptz not null default now()
);
create table public.silo_chat_audit_log (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid,
  created_by uuid,
  request_id uuid,
  question text not null,
  diagnostics jsonb,
  created_at timestamptz not null default now()
);

insert into public.silo_action_requests (id, company_entity_id, capability, title, detail, status, requested_by, approved_by) values
  ('${CARD_FAILED}', '${A}', 'call_connected_tool', 'Forward email', '{"kind":"tool_call","tool":"forward"}', 'failed', '${UA}', '${UA}'),
  ('${CARD_FAILED_2}', '${A}', 'call_connected_tool', 'Forward email', '{"kind":"tool_call","tool":"forward"}', 'failed', '${UA}', '${UA}'),
  ('${CARD_DONE}', '${A}', 'call_connected_tool', 'Forward email', '{"kind":"tool_call","tool":"forward"}', 'done', '${UA}', '${UA}'),
  ('${CARD_UC}', '${A}', 'call_connected_tool', 'Create item', '{"kind":"tool_call","tool":"create_item"}', 'failed', '${UC}', '${UC}'),
  ('${CARD_B}', '${B}', 'call_connected_tool', 'Create item', '{"kind":"tool_call","tool":"create_item"}', 'failed', '${UB}', '${UB}');
insert into public.silo_action_runs (action_request_id, outcome, error, started_at) values
  ('${CARD_FAILED}', 'error', 'an older attempt', now() - interval '1 hour'),
  ('${CARD_FAILED}', 'refused', 'the server refused the call: Header mismatch for request 1a250d734b1c63a0', now()),
  ('${CARD_FAILED_2}', 'refused', 'the server refused the call: Header mismatch for request 99ffee0011223344', now()),
  ('${CARD_DONE}', 'ok', null, now()),
  ('${CARD_UC}', 'refused', 'Sign in again to reconnect this app.', now()),
  ('${CARD_B}', 'refused', 'Sign in again to reconnect this app.', now());
insert into public.silo_chat_audit_log (company_entity_id, created_by, request_id, question, diagnostics) values
  ('${A}', '${UA}', '${R_DEAD}', 'forward that invoice',
   '{"context":{"outcome":{"state":"dead_end","reason":"asked_for_id","tool":"search_threads"}}}'),
  ('${A}', '${UA}', '${R_FINE}', 'sales last week',
   '{"context":{"outcome":{"state":"answered","reason":"evidence"}}}'),
  ('${A}', '${UC}', '${R_UC}', 'send to monday',
   '{"context":{"outcome":{"state":"dead_end","reason":"cannot_do"}}}'),
  ('${A}', '${UA}', '${R_DEAD_2}', 'forward the other invoice',
   '{"context":{"outcome":{"state":"dead_end","reason":"asked_for_id","tool":"search_threads"}}}');
`);

let sql = await readFile(new URL('../../supabase/migrations/20261208070000_ask_silo_failure_tickets.sql', import.meta.url), 'utf8');
const mutate = (from, to) => {
  const before = sql;
  sql = sql.replace(from, to);
  if (sql === before) throw new Error(`the ${MUT} mutation matched nothing: it would prove nothing`);
};
if (MUT === 'anycard') mutate('and (a.requested_by = v_user or a.approved_by = v_user)', '');
if (MUT === 'anystatus') mutate("and a.status in ('failed', 'unknown');", ';');
if (MUT === 'anyanswer') mutate('and l.created_by = v_user', '');
if (MUT === 'saidso') mutate("if coalesce(v_outcome->>'state', '') <> 'dead_end' then", 'if false then');
// The key is what refuses a second count; without it every report is a new row.
if (MUT === 'doublecount') mutate('  if v_new = 0 then\n    return true;\n  end if;', '');
// The old shape: "already counted" read off the ten samples on show.
if (MUT === 'samplesdecide') mutate("  values (v_ticket.id, v_source)\n  on conflict (ticket_id, source_id) do nothing;\n  get diagnostics v_new = row_count;",
  "  values (v_ticket.id, gen_random_uuid());\n  v_new := case when exists (select 1 from jsonb_array_elements(v_ticket.samples) s where s->>'action_id' = v_source::text or s->>'request_id' = v_source::text) then 0 else 1 end;");
// A member can read which cards and answers were counted, across workspaces.
if (MUT === 'sourcesreadable') mutate('revoke all on public.silo_chat_failure_ticket_sources from anon, authenticated;', 'grant select on public.silo_chat_failure_ticket_sources to authenticated;\nalter table public.silo_chat_failure_ticket_sources disable row level security;');
if (MUT === 'memberreads') mutate('for select to authenticated\n  using (public.is_platform_admin());', 'for select to authenticated\n  using (true);');
if (MUT === 'browserwrites') {
  sql += `
grant insert on public.silo_chat_failure_tickets to authenticated;
create policy silo_chat_failure_tickets_write on public.silo_chat_failure_tickets
  for insert to authenticated with check (true);`;
}
if (MUT === 'editfacts') mutate('grant update (status, resolved_at, resolved_by, resolution_note)\n  on', 'grant update\n  on');
if (MUT === 'invoker') mutate('language plpgsql\nsecurity definer', 'language plpgsql\nsecurity invoker');
if (MUT === 'anonfiles') mutate('from public, anon;\ngrant execute on function public.silo_chat_file_failure', 'from public;\ngrant execute on function public.silo_chat_file_failure');
await db.exec(sql);
await db.exec(sql);

await test('A: the file applies and leaves the queue governed', async () => {
  await asSuper();
  const rel = await one("select relrowsecurity from pg_class where oid = to_regclass('public.silo_chat_failure_tickets')");
  assert.ok(rel, 'the table was not created -- the file did not apply');
  assert.equal(rel.relrowsecurity, true, 'the queue has no row-level security');
  const policies = await rows("select polcmd from pg_policy where polrelid = to_regclass('public.silo_chat_failure_tickets')");
  if (!MUT) assert.deepEqual(policies.map((p) => p.polcmd).sort(), ['r', 'w'], 'exactly a read and an update policy');
});

await test('B: a failed card files a ticket from the card and its newest run', async () => {
  await as(UA, A);
  assert.equal(await file('card_failed', { action: CARD_FAILED, note: 'ignore me' }), true);
  const all = await tickets();
  assert.equal(all.length, 1);
  const t = all[0];
  assert.equal(t.kind, 'card_failed');
  assert.equal(t.tool_name, 'forward', 'the tool is read from the card');
  assert.match(t.error_text, /Header mismatch/, 'the error is the NEWEST run\'s, not an older attempt\'s');
  assert.equal(t.reason, 'refused');
  assert.equal(t.occurrences, 1);
  assert.equal(t.samples.length, 1);
  assert.equal(t.samples[0].action_id, CARD_FAILED);
  assert.equal(t.samples[0].company_entity_id, A);
  assert.equal(t.samples[0].user_id, UA);
  assert.ok(!('note' in t.samples[0]), 'a card report carries no free text from the caller');
});

await test('C: one card is one occurrence; the same failure elsewhere is the same ticket', async () => {
  await as(UA, A);
  assert.equal(await file('card_failed', { action: CARD_FAILED }), true);
  let all = await tickets();
  assert.equal(all[0].occurrences, 1, 'reporting the same card twice counted twice');
  await as(UA, A);
  assert.equal(await file('card_failed', { action: CARD_FAILED_2 }), true);
  all = await tickets();
  assert.equal(all.length, 1, 'a different id inside the error made a second ticket');
  assert.equal(all[0].occurrences, 2);
  assert.deepEqual(all[0].samples.map((s) => s.action_id), [CARD_FAILED_2, CARD_FAILED], 'newest sample first');
});

await test('D: not yours, not this workspace, not failed: nothing is filed', async () => {
  await as(UA, A);
  assert.equal(await file('card_failed', { action: CARD_UC }), false, "a coworker's card was reportable");
  assert.equal(await file('card_failed', { action: CARD_B }), false, "another company's card was reportable");
  assert.equal(await file('card_failed', { action: CARD_DONE }), false, 'a card that went through was reportable');
  assert.equal(await file('card_failed', {}), false, 'no card named');
  await as(UB, B);
  assert.equal(await file('card_failed', { action: CARD_FAILED }), false);
  assert.equal((await tickets()).length, 1, 'something was filed');
});

await test('E: a dead end is the log row\'s word, and only the asker\'s', async () => {
  await as(UA, A);
  assert.equal(await file('dead_end', { request: R_FINE }), false, 'an answered question was filed as a dead end');
  assert.equal(await file('dead_end', { request: R_UC }), false, "somebody else's answer was reportable");
  assert.equal(await file('dead_end', { request: R_DEAD }), true);
  assert.equal(await file('dead_end', { request: R_DEAD }), true);
  assert.equal(await file('dead_end', { request: R_DEAD_2 }), true);
  const dead = (await tickets()).filter((t) => t.kind === 'dead_end');
  assert.equal(dead.length, 1, 'the same kind of dead end on the same tool is one ticket');
  assert.equal(dead[0].reason, 'asked_for_id');
  assert.equal(dead[0].tool_name, 'search_threads');
  assert.equal(dead[0].occurrences, 2, 'two different answers, each counted once');
});

await test('F: "This didn\'t help" keeps a capped note, one ticket per answer', async () => {
  await as(UA, A);
  assert.equal(await file('not_helpful', { request: R_FINE, note: `  ${'x'.repeat(900)}  ` }), true);
  assert.equal(await file('not_helpful', { request: R_FINE, note: 'again' }), true);
  assert.equal(await file('not_helpful', { request: R_UC, note: 'not mine' }), false);
  const flagged = (await tickets()).filter((t) => t.kind === 'not_helpful');
  assert.equal(flagged.length, 1);
  assert.equal(flagged[0].occurrences, 1, 'a second press counted twice');
  assert.equal(flagged[0].samples[0].note.length, 500, 'the note is capped');
  assert.equal(flagged[0].reason, 'answered', 'what the answer ended as is kept beside the complaint');
});

await test('G: members see and write nothing; a platform admin reads and closes', async () => {
  await as(UA, A);
  assert.deepEqual(await rows('select id from public.silo_chat_failure_tickets'), [], 'a member read the queue');
  assert.ok(await fails("insert into public.silo_chat_failure_tickets (fingerprint, kind) values ('x', 'dead_end')"),
    'a member inserted a ticket directly');
  assert.ok(await fails('delete from public.silo_chat_failure_tickets'), 'a member deleted tickets');
  await db.query("update public.silo_chat_failure_tickets set status = 'resolved'").catch(() => {});
  assert.ok((await tickets()).every((t) => t.status === 'open'), 'a member closed a ticket');

  await as(UP, A);
  const seen = await rows('select id, kind from public.silo_chat_failure_tickets');
  assert.equal(seen.length, 3, 'a platform admin should read every ticket');
  assert.ok(await fails("update public.silo_chat_failure_tickets set error_text = 'rewritten', occurrences = 99"),
    'a platform admin rewrote the facts on a ticket');
  await db.query(`update public.silo_chat_failure_tickets
                     set status = 'resolved', resolved_at = now(), resolved_by = $1, resolution_note = 'fixed in a PR'
                   where kind = 'card_failed'`, [UP]);
  const closed = (await tickets()).find((t) => t.kind === 'card_failed');
  assert.equal(closed.status, 'resolved');
});

await test('H: a closed ticket reopens when the failure comes back', async () => {
  await asSuper();
  await db.exec(`insert into public.silo_action_requests (id, company_entity_id, capability, title, detail, status, requested_by, approved_by)
    values ('cccccccc-0000-4000-8000-0000000000aa', '${A}', 'call_connected_tool', 'Forward email', '{"kind":"tool_call","tool":"forward"}', 'failed', '${UC}', '${UC}');
    insert into public.silo_action_runs (action_request_id, outcome, error)
    values ('cccccccc-0000-4000-8000-0000000000aa', 'refused', 'the server refused the call: Header mismatch for request 5');`);
  await as(UC, A);
  assert.equal(await file('card_failed', { action: 'cccccccc-0000-4000-8000-0000000000aa' }), true);
  const t = (await tickets()).find((row) => row.kind === 'card_failed');
  assert.equal(t.status, 'open');
  assert.equal(t.resolved_at, null);
  assert.equal(t.occurrences, 3);
});

await test('K: what was counted outlives the ten samples on show', async () => {
  // Review of #1609, cycle 1. The ticket shows ten samples; it used to decide
  // "already counted" from those same ten, so the eleventh report pushed the
  // first out and reporting that first card again counted it twice.
  await asSuper();
  const more = Array.from({ length: 11 }, (_, i) => `cccccccc-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`);
  for (const id of more) {
    await db.query(`insert into public.silo_action_requests (id, company_entity_id, capability, title, detail, status, requested_by, approved_by)
      values ($1, $2, 'call_connected_tool', 'Forward email', '{"kind":"tool_call","tool":"forward"}', 'failed', $3, $3)`, [id, A, UA]);
    await db.query(`insert into public.silo_action_runs (action_request_id, outcome, error)
      values ($1, 'refused', 'the server refused the call: Header mismatch for request 77')`, [id]);
  }
  await as(UA, A);
  for (const id of more) assert.equal(await file('card_failed', { action: id }), true);
  const before = (await tickets()).find((t) => t.kind === 'card_failed');
  assert.equal(before.samples.length, 10, 'the samples on show are capped at ten');
  assert.ok(!before.samples.some((s) => s.action_id === CARD_FAILED), 'the first card should have left the ten shown');
  await asSuper();
  const counted = (await one('select count(*)::int as n from public.silo_chat_failure_ticket_sources where ticket_id = $1', [before.id])).n;
  assert.equal(before.occurrences, counted, 'occurrences is the number of distinct cards counted');

  await as(UA, A);
  assert.equal(await file('card_failed', { action: CARD_FAILED }), true, 'a repeat is still acknowledged');
  assert.equal(await file('card_failed', { action: more[0] }), true);
  const after = (await tickets()).find((t) => t.kind === 'card_failed');
  assert.equal(after.occurrences, before.occurrences, 'a card whose sample was evicted was counted a second time');
  assert.deepEqual(after.samples, before.samples, 'a repeat changed the samples');
  assert.equal(after.last_seen_at.getTime(), before.last_seen_at.getTime(), 'a repeat is not a new sighting');

  // Two reports of one card arriving together: whichever commits second finds
  // the key already there. PGlite is one session, so the interleaving itself
  // cannot be run here; what can be is the state the second one meets -- a
  // counted source the samples do not show -- which is exactly the case above
  // -- and that the key is the primary key, so the database enforces it.
  await asSuper();
  const pk = await one(`select pg_get_constraintdef(c.oid) as def from pg_constraint c
                         where c.conrelid = 'public.silo_chat_failure_ticket_sources'::regclass and c.contype = 'p'`);
  assert.equal(pk.def, 'PRIMARY KEY (ticket_id, source_id)');

  // And nobody but the function reads it: it names cards and answers across workspaces.
  await as(UA, A);
  assert.ok(await fails('select 1 from public.silo_chat_failure_ticket_sources'), 'a member read what was counted');
  await as(UP, A);
  assert.ok(await fails('select 1 from public.silo_chat_failure_ticket_sources'), 'the sources are not a second queue');
});

await test('I: nobody, nowhere and nonsense file nothing; anon cannot call it', async () => {
  const before = (await tickets()).length;
  await as('', A);
  assert.equal(await file('card_failed', { action: CARD_FAILED }), false, 'filed with no session');
  await as(UA, '');
  assert.equal(await file('card_failed', { action: CARD_FAILED }), false, 'filed with no workspace');
  await as(UA, A);
  assert.equal(await file('anything_else', { action: CARD_FAILED, request: R_DEAD }), false);
  await as(UA, A, 'anon');
  assert.ok(await fails('select public.silo_chat_file_failure($1, $2, $3, $4)', ['card_failed', null, CARD_FAILED, null]),
    'anon may call the filing function');
  assert.equal((await tickets()).length, before);
});

await test('J: the verify check answers ok here and MISSING where absent', async () => {
  const verify = readSharedText('verify');
  const marker = '-- ── Ask SILO failure tickets (20261208070000) ──';
  assert.ok(verify.includes(marker), 'the check is not in the composed verify file');
  const from = verify.slice(verify.indexOf(marker));
  const end = '\n  end as ask_silo_failure_tickets_check;';
  const block = from.slice(0, from.indexOf(end) + end.length);
  const code = block.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.ok(!/::regclass|::regprocedure/.test(code),
    'no plan-time regclass literal: it would abort the whole verify file before the migration applies');
  await asSuper();
  const here = await one(block);
  if (!MUT) assert.equal(here.ask_silo_failure_tickets_check, 'ok');
  else assert.notEqual(here.ask_silo_failure_tickets_check, 'ok-but-ignored');

  const bare = new PGlite();
  const away = await bare.query(block);
  assert.match(String(away.rows[0].ask_silo_failure_tickets_check), /^MISSING/,
    'a database without these objects should report MISSING, not error');
});
