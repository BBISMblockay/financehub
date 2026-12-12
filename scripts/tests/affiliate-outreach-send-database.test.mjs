// scripts/tests/affiliate-outreach-send-database.test.mjs
//
// send_affiliate_outreach (20261212010000) on real PostgreSQL (PGlite): SILO
// sends an outreach email through the person's own connected mailbox, on a
// card they approved, and records it only with the mailbox's proof.
//
// The migration runs verbatim, twice (the post-merge rebuild re-runs it). The
// tables and helpers it builds on are a fixture with the live shapes: the
// program authority, the link mint and the suppression check are stand-ins
// whose behaviour each test states.
//
// What this proves:
//   A  approval: only a manager of that program, in their own session, while
//      the message waits as an email with no link yet; a schedule never
//   C  claim: only the approver, only while the run is running, mints ONCE
//      (a message already carrying a link is refused), refuses a suppressed
//      person and a paused program, ledgers the write
//   R  release: hands back an unused link this card minted; never a used one
//   M  mark sent: evidence required, approval stamps filled, replay is the
//      same answer, nobody but the approver
//   G  grants: anon can call none of it; the helpers are not callable at all
//
// Mutations (CI runs each and requires the suite to FAIL):
//   AFFILIATE_SEND_MUTATION=routinesends    a schedule (no session) may approve
//   AFFILIATE_SEND_MUTATION=anymanager      a non-manager may approve
//   AFFILIATE_SEND_MUTATION=nocase          the authority CASE has no outreach line
//   AFFILIATE_SEND_MUTATION=mintstwice      a claim mints over an existing link
//   AFFILIATE_SEND_MUTATION=anyapprover     somebody else may run the card
//   AFFILIATE_SEND_MUTATION=notrunning      a claim runs without an acquired run
//   AFFILIATE_SEND_MUTATION=releaseused     a used link is revoked on release
//   AFFILIATE_SEND_MUTATION=anoncalls       anon may claim
//   AFFILIATE_SEND_MUTATION=noevidence      a send is recorded with no proof
//
// Run:  (cd scripts/tests/finance-db && npm install) && node scripts/tests/affiliate-outreach-send-database.test.mjs
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', e?.message || e); process.exit(1); });
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { refusalReason } from '../lib/apply-migrations-core.mjs';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.AFFILIATE_SEND_MUTATION || '';
const db = new PGlite();
let passed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (err) { console.error(`FAIL ${name}\n  ${err?.message || err}`); throw err; }
}

const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
const U = { mgr: '10000000-0000-0000-0000-000000000001', member: '10000000-0000-0000-0000-000000000002', mgrB: '10000000-0000-0000-0000-000000000003' };
const P = { live: '20000000-0000-0000-0000-000000000001', paused: '20000000-0000-0000-0000-000000000002', other: '20000000-0000-0000-0000-000000000003' };
const D = (n) => `30000000-0000-0000-0000-0000000000${String(n).padStart(2, '0')}`;
const R = (n) => `40000000-0000-0000-0000-0000000000${String(n).padStart(2, '0')}`;

await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth;
grant usage on schema auth to anon, authenticated, service_role;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create table entities(id uuid primary key, meta jsonb);
create table profiles(id uuid primary key, active_company_id uuid);
create function active_company_id() returns uuid language sql stable security definer as
  $$ select active_company_id from public.profiles where id = auth.uid() $$;
create function silo_actions_enabled(p_company uuid default null) returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select lower(btrim(coalesce(e.meta->>'ask_silo_actions', ''))) in ('on', 'true', 'enabled')
    from public.entities e where e.id = coalesce(p_company, public.active_company_id())), false) $$;

-- The program authority, by its live shape: a manager of that program, in
-- the active workspace, judged by auth.uid().
create table affiliate_programs(id uuid primary key, company_entity_id uuid, status text);
create table program_managers(user_id uuid, program_id uuid);
create function can_manage_affiliate_program(p uuid) returns boolean language sql stable security definer as $$
  select exists (select 1 from public.program_managers m join public.affiliate_programs pr on pr.id = m.program_id
    where m.user_id = auth.uid() and m.program_id = p and pr.company_entity_id = public.active_company_id()) $$;

create table affiliate_prospects(id uuid primary key, company_entity_id uuid, program_id uuid, handle text, profile_url text, status text);
create table suppressed(company_entity_id uuid, email text);
create function affiliate_outreach_can_contact(c uuid, p uuid, e text, h text, u text) returns boolean language sql stable security definer as
  $$ select not exists (select 1 from public.suppressed s where s.company_entity_id = c and s.email = lower(e)) $$;
create table affiliate_access_tokens(id uuid primary key default gen_random_uuid(), company_entity_id uuid, prospect_id uuid,
  revoked_at timestamptz, revoked_by uuid, first_used_at timestamptz);
-- The mint's live contract: approved or invited prospects only; one live
-- sign-up link per person (a new one revokes the last); prospect -> invited.
create function affiliate_outreach_mint_signup(c uuid, p uuid, x uuid, e text, actor uuid) returns json language plpgsql security definer as $$
declare v uuid;
begin
  if not exists (select 1 from public.affiliate_prospects where id = x and status in ('approved', 'invited')) then
    raise exception 'prospect_not_approved';
  end if;
  update public.affiliate_access_tokens set revoked_at = now() where prospect_id = x and revoked_at is null and first_used_at is null;
  insert into public.affiliate_access_tokens(company_entity_id, prospect_id) values (c, x) returning id into v;
  update public.affiliate_prospects set status = 'invited' where id = x;
  return json_build_object('token_id', v, 'url', 'https://get-silo.invalid/join?t=' || v, 'expires_at', now() + interval '14 days');
end $$;

create table affiliate_outreach_drafts(
  id uuid primary key, company_entity_id uuid not null, program_id uuid not null, prospect_id uuid not null,
  channel text not null, recipient_email text, recipient_handle text, subject text, body text,
  state text not null default 'draft', approved_by uuid, approved_at timestamptz, token_id uuid,
  sent_marked_by uuid, sent_marked_at timestamptz, sent_evidence text, sent_via_app text, changed_by uuid,
  constraint affiliate_outreach_drafts_approval_complete check ((approved_at is null) = (approved_by is null)),
  constraint affiliate_outreach_drafts_sent_has_evidence check ((state <> all (array['sent','replied','declined','bounced']))
    or (sent_marked_by is not null and sent_marked_at is not null and btrim(coalesce(sent_evidence, '')) <> '')));

create table silo_action_capabilities(capability text primary key, noun text, authority text, target_table text,
  proof_kind text, needs_connection boolean, active boolean default true, created_at timestamptz default now(),
  follow_up jsonb, record_write jsonb,
  constraint silo_action_capabilities_authority_check check (authority = any (array['po_status','task_edit','local_only','payment_request_edit','connection_write','work_record_edit'])));
insert into silo_action_capabilities(capability, noun, authority, target_table, proof_kind, needs_connection)
  values ('send_po_email', 'purchase-order email', 'po_status', 'po_headers', 'send', true);
create table silo_action_requests(id uuid primary key, company_entity_id uuid, capability text references silo_action_capabilities,
  status text, approved_by uuid, target_id uuid, connection_id uuid, detail jsonb, title text);
create table silo_api_writes(id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, grant_id uuid, user_id uuid,
  via text not null check (via = any (array['app','ask_silo'])), kind text not null check (kind = any (array['task','outreach_claim','code_created','shipment_receipt','po_status','po_email_claim'])),
  target_id uuid, idempotency_key text, created_at timestamptz default now());
create function silo_api_may_set_po_status(a uuid, b uuid, c uuid) returns boolean language sql as $$ select false $$;
create function silo_action_may_create_tracker_issue(a uuid, b uuid, c uuid) returns boolean language sql as $$ select false $$;
create function silo_action_may_edit_payment_request(a uuid, b uuid, c uuid) returns boolean language sql as $$ select false $$;
create function silo_action_may_call_connection_tool(a uuid, b uuid, c uuid) returns boolean language sql as $$ select false $$;
create function silo_action_may_edit_work_record(a uuid, b uuid, c uuid, d text) returns boolean language sql as $$ select false $$;
`);

let sql = await readFile(new URL('../../supabase/migrations/20261212010000_affiliate_outreach_send_action.sql', import.meta.url), 'utf8');
const MUTS = {
  routinesends: ["     and p_user = auth.uid()\n", ''],
  anymanager: ["          and d.token_id is null\n          and public.can_manage_affiliate_program(d.program_id));", "          and d.token_id is null);"],
  nocase: ["           when 'affiliate_outreach'   then public.silo_action_may_send_affiliate_outreach(p_user, p_company, p_target)\n", ''],
  mintstwice: ["  if v_d.token_id is not null then\n    raise exception 'already_has_link", "  if false then\n    raise exception 'already_has_link"],
  anyapprover: ["  if v_row.approved_by is distinct from auth.uid() then", "  if false then"],
  notrunning: ["  if v_card.status <> 'running' then\n    raise exception 'not_running: that card is %, so nothing is claimed'", "  if false then\n    raise exception 'not_running: that card is %, so nothing is claimed'"],
  releaseused: ["     and revoked_at is null\n     and first_used_at is null;", "     and revoked_at is null;"],
  anoncalls: ["revoke all on function public.silo_action_outreach_claim(uuid) from public, anon;\n", ''],
  noevidence: ["  if v_evidence = '' then\n    raise exception 'evidence_required", "  if false then\n    raise exception 'evidence_required"],
};
if (MUT) {
  const m = MUTS[MUT];
  if (!m) { console.error(`unknown mutation ${MUT}`); process.exit(2); }
  if (!sql.includes(m[0])) { console.error(`mutation ${MUT}: pattern missing -- stale, not caught`); process.exit(2); }
  sql = sql.replace(m[0], m[1]);
}
await db.exec(sql);
await db.exec(sql);

await db.exec(`
insert into entities values ('${A}', '{"ask_silo_actions":"on"}'), ('${B}', '{"ask_silo_actions":"on"}');
insert into profiles values ('${U.mgr}', '${A}'), ('${U.member}', '${A}'), ('${U.mgrB}', '${B}');
insert into affiliate_programs values ('${P.live}', '${A}', 'active'), ('${P.paused}', '${A}', 'paused'), ('${P.other}', '${B}', 'active');
insert into program_managers values ('${U.mgr}', '${P.live}'), ('${U.mgr}', '${P.paused}'), ('${U.mgrB}', '${P.other}');
`);
let n = 0;
async function draft({ program = P.live, company = A, channel = 'email', email = 'ada@creator.invalid', state = 'approved', token = null, prospectStatus = 'approved' } = {}) {
  n += 1;
  const id = D(n);
  const pr = `50000000-0000-0000-0000-0000000000${String(n).padStart(2, '0')}`;
  await db.query('insert into affiliate_prospects values ($1,$2,$3,$4,null,$5)', [pr, company, program, '@ada', prospectStatus]);
  await db.query(`insert into affiliate_outreach_drafts(id, company_entity_id, program_id, prospect_id, channel, recipient_email, recipient_handle, subject, body, state, token_id)
    values ($1,$2,$3,$4,$5,$6,'@ada','Partner with us?','Hi, join here: {signup_link}',case when $7 = 'sent' then 'approved' else $7 end,$8)`, [id, company, program, pr, channel, email, state, token]);
  if (state === 'sent') await db.query(`update affiliate_outreach_drafts set state = 'sent', sent_marked_by = $2, sent_marked_at = now(), sent_evidence = 'by hand' where id = $1`, [id, U.mgr]);
  return id;
}
async function card(target, { by = U.mgr, status = 'running', company = A } = {}) {
  n += 1;
  const id = R(n);
  await db.query(`insert into silo_action_requests(id, company_entity_id, capability, status, approved_by, target_id, title)
    values ($1,$2,'send_affiliate_outreach',$3,$4,$5,'Send')`, [id, company, status, by, target]);
  return id;
}
async function as(uid, fn) {
  await db.exec(`set test.uid = '${uid || ''}'`);
  try { return await fn(); } finally { await db.exec(`set test.uid = ''`); await db.exec('reset role'); }
}
async function fails(promise, re) {
  let err = null;
  try { await promise; } catch (e) { err = e; }
  assert.ok(err, `expected a refusal matching ${re}`);
  if (re) assert.match(String(err.message), re);
}
const ok = async (uid, cap, target) => (await as(uid, () => db.query(
  'select public.silo_action_authority_ok($1,$2,$3,$4,null) as v', [uid, A, cap, target]))).rows[0].v;

// ── A: approval ───────────────────────────────────────────────────────────
await check('A1 the capability is a row, with its own authority', async () => {
  const r = (await db.query(`select authority, target_table, proof_kind, needs_connection, active from silo_action_capabilities where capability = 'send_affiliate_outreach'`)).rows[0];
  assert.deepEqual(r, { authority: 'affiliate_outreach', target_table: 'affiliate_outreach_drafts', proof_kind: 'send', needs_connection: true, active: true });
});
await check('A2 a manager of the program may approve, in their own session', async () => {
  assert.equal(await ok(U.mgr, 'send_affiliate_outreach', await draft()), true);
});
await check('A3 a member who does not manage the program may not', async () => {
  assert.equal(await ok(U.member, 'send_affiliate_outreach', await draft()), false);
});
await check('A4 a schedule (no session) may not, even for a manager', async () => {
  const d = await draft();
  const v = (await db.query('select public.silo_action_authority_ok($1,$2,$3,$4,null) as v', [U.mgr, A, 'send_affiliate_outreach', d])).rows[0].v;
  assert.equal(v, false);
});
await check('A4b one person\'s session cannot answer for another', async () => {
  const d = await draft();
  const v = (await as(U.mgr, () => db.query('select public.silo_action_authority_ok($1,$2,$3,$4,null) as v', [U.member, A, 'send_affiliate_outreach', d]))).rows[0].v;
  assert.equal(v, false);
});
await check('A5 nor for a message already carrying a link, a DM, or one already sent', async () => {
  assert.equal(await ok(U.mgr, 'send_affiliate_outreach', await draft({ token: '60000000-0000-0000-0000-000000000001' })), false);
  assert.equal(await ok(U.mgr, 'send_affiliate_outreach', await draft({ channel: 'dm', email: null })), false);
  assert.equal(await ok(U.mgr, 'send_affiliate_outreach', await draft({ state: 'sent' })), false);
});
await check('A6 nor another workspace\'s message', async () => {
  const d = await draft({ program: P.other, company: B });
  assert.equal(await ok(U.mgr, 'send_affiliate_outreach', d), false);
});

// ── C: claim ──────────────────────────────────────────────────────────────
const claim = (uid, id) => as(uid, async () => { await db.exec('set role authenticated'); return (await db.query('select public.silo_action_outreach_claim($1) as j', [id])).rows[0].j; });
await check('C1 the approver\'s running card mints their link once and ledgers it', async () => {
  const d = await draft();
  const c = await card(d);
  const j = await claim(U.mgr, c);
  assert.equal(j.to, 'ada@creator.invalid');
  assert.match(j.signup_url, /^https:\/\/get-silo\.invalid\/join\?t=/);
  assert.match(j.body, /\{signup_link\}/, 'the body comes back as written; the runner fills the link');
  const row = (await db.query('select token_id, state from affiliate_outreach_drafts where id = $1', [d])).rows[0];
  assert.equal(row.token_id, j.token_id);
  assert.equal(row.state, 'approved', 'a claim records nothing as sent');
  const w = (await db.query(`select via, kind, idempotency_key from silo_api_writes where target_id = $1`, [d])).rows;
  assert.deepEqual(w, [{ via: 'ask_silo', kind: 'outreach_claim', idempotency_key: `action:${c}` }]);
  await fails(claim(U.mgr, c), /already_has_link/);
  assert.equal((await db.query('select count(*)::int as n from affiliate_access_tokens where prospect_id = (select prospect_id from affiliate_outreach_drafts where id = $1)', [d])).rows[0].n, 1, 'one link, never a second');
});
await check('C2 nobody but the approver may claim', async () => {
  const c = await card(await draft());
  await fails(claim(U.member, c), /not_permitted/);
});
await check('C3 a card that is approved but not running claims nothing', async () => {
  const c = await card(await draft(), { status: 'approved' });
  await fails(claim(U.mgr, c), /not_running/);
});
await check('C4 a suppressed person and a paused program are refused', async () => {
  const d = await draft({ email: 'stop@creator.invalid' });
  await db.query(`insert into suppressed values ($1, 'stop@creator.invalid')`, [A]);
  await fails(claim(U.mgr, await card(d)), /suppressed/);
  await fails(claim(U.mgr, await card(await draft({ program: P.paused }))), /program_not_active/);
});
await check('C5 another workspace\'s card is not there', async () => {
  const c = await card(await draft({ program: P.other, company: B }), { company: B, by: U.mgr });
  await fails(claim(U.mgr, c), /unknown_action/);
});

// ── R: release ────────────────────────────────────────────────────────────
const release = (uid, id, tok) => as(uid, async () => { await db.exec('set role authenticated'); return (await db.query('select public.silo_action_outreach_release($1,$2) as n', [id, tok])).rows[0].n; });
await check('R1 an unsent link goes back: the message is free again and the link is dead', async () => {
  const d = await draft();
  const c = await card(d);
  const j = await claim(U.mgr, c);
  assert.equal(await release(U.mgr, c, j.token_id), 1);
  assert.equal((await db.query('select token_id from affiliate_outreach_drafts where id = $1', [d])).rows[0].token_id, null);
  assert.ok((await db.query('select revoked_at from affiliate_access_tokens where id = $1', [j.token_id])).rows[0].revoked_at);
});
await check('R2 a link somebody already opened is never revoked', async () => {
  const d = await draft();
  const c = await card(d);
  const j = await claim(U.mgr, c);
  await db.query('update affiliate_access_tokens set first_used_at = now() where id = $1', [j.token_id]);
  await release(U.mgr, c, j.token_id);
  assert.equal((await db.query('select revoked_at from affiliate_access_tokens where id = $1', [j.token_id])).rows[0].revoked_at, null);
});
await check('R3 an unknown outcome is not released', async () => {
  const d = await draft();
  const c = await card(d);
  const j = await claim(U.mgr, c);
  await db.query(`update silo_action_requests set status = 'unknown' where id = $1`, [c]);
  await fails(release(U.mgr, c, j.token_id), /not_releasable/);
});

// ── M: mark sent ──────────────────────────────────────────────────────────
const mark = (uid, id, ev) => as(uid, async () => { await db.exec('set role authenticated'); return (await db.query('select public.silo_action_outreach_mark_sent($1,$2,$3) as j', [id, ev, 'Gmail'])).rows[0].j; });
await check('M1 a send is recorded only with proof, and stamps the approval it implies', async () => {
  const d = await draft({ state: 'draft' });
  const c = await card(d);
  await claim(U.mgr, c);
  await fails(mark(U.mgr, c, '  '), /evidence_required/);
  const j = await mark(U.mgr, c, '1a25457049462862');
  assert.equal(j.state, 'sent');
  const row = (await db.query('select state, approved_by, sent_marked_by, sent_evidence, sent_via_app from affiliate_outreach_drafts where id = $1', [d])).rows[0];
  assert.deepEqual(row, { state: 'sent', approved_by: U.mgr, sent_marked_by: U.mgr, sent_evidence: 'Sent from Gmail · 1a25457049462862', sent_via_app: 'Gmail' });
  assert.equal((await mark(U.mgr, c, '1a25457049462862')).replayed, true, 'recording it again is the same answer');
});
await check('M2 nobody but the approver records it, and never without SILO\'s claim', async () => {
  const d = await draft();
  const c = await card(d);
  await claim(U.mgr, c);
  await fails(mark(U.member, c, 'x1'), /not_permitted/);
  const bare = await card(await draft());
  await fails(mark(U.mgr, bare, 'x2'), /not_claimed/);
});

// ── G: grants ─────────────────────────────────────────────────────────────
await check('G1 anon can call none of it; the helpers are not callable from a browser', async () => {
  const priv = async (role, sig) => (await db.query(`select has_function_privilege($1, $2, 'execute') as v`, [role, sig])).rows[0].v;
  for (const sig of ['public.silo_action_outreach_claim(uuid)', 'public.silo_action_outreach_release(uuid,uuid)', 'public.silo_action_outreach_mark_sent(uuid,text,text)']) {
    assert.equal(await priv('anon', sig), false, `anon may call ${sig}`);
    assert.equal(await priv('authenticated', sig), true, `a signed-in person may not call ${sig}`);
  }
  for (const sig of ['public.silo_action_outreach_card(uuid)', 'public.silo_action_may_send_affiliate_outreach(uuid,uuid,uuid)']) {
    assert.equal(await priv('authenticated', sig), false, `a browser may call ${sig}`);
    assert.equal(await priv('anon', sig), false, `anon may call ${sig}`);
  }
});

await check('G2 the merge-time applier accepts the file (no transaction control of its own)', async () => {
  assert.equal(refusalReason(sql), null);
});

console.log(`\naffiliate-outreach-send-database: ${passed} passed`);
