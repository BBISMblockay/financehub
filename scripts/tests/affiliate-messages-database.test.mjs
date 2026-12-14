// scripts/tests/affiliate-messages-database.test.mjs
//
// affiliate_messages + send_affiliate_message (20261214230000) on real
// PostgreSQL (PGlite): a program manager emails their CURRENT affiliates from
// their own connected mailbox, one row per person, and a row is recorded sent
// only on the manager's own approved card with the mailbox's proof.
//
// The migration runs verbatim, twice (the post-merge rebuild re-runs it). The
// tables and helpers it builds on are a fixture with the live shapes.
//
//   Q  queue: only a manager, as themselves, only 'queued', only to the address
//      SILO holds (contact email, else the payout email), never to an ended
//      affiliate; no browser update; 1,500 per press
//   A  approval: a manager in their own session, a queued or failed row only
//   C  claim: the approver's running card, address re-checked, suppression
//   S  settle: sent needs proof; failed may be tried again; unknown may not
//   G  grants: anon can read and call none of it
//
// Mutations (CI runs each and requires the suite to FAIL):
//   AFFILIATE_MSG_MUTATION=anyaddress    a row may be queued to any address
//   AFFILIATE_MSG_MUTATION=nopayout      no fallback to the payout email
//   AFFILIATE_MSG_MUTATION=routinesends  a schedule (no session) may approve
//   AFFILIATE_MSG_MUTATION=nocase        the authority CASE has no line for it
//   AFFILIATE_MSG_MUTATION=unknownretry  an unknown send may be approved again
//   AFFILIATE_MSG_MUTATION=anyapprover   somebody else may run the card
//   AFFILIATE_MSG_MUTATION=notrunning    a claim runs without an acquired run
//   AFFILIATE_MSG_MUTATION=movedaddress  a claim sends to an address since changed
//   AFFILIATE_MSG_MUTATION=noevidence    a send is recorded with no proof
//   AFFILIATE_MSG_MUTATION=nocap         one press may exceed 1,500
//   AFFILIATE_MSG_MUTATION=anonclaim     anon may claim
//
// Run:  (cd scripts/tests/finance-db && npm install) && node scripts/tests/affiliate-messages-database.test.mjs
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', e?.message || e); process.exit(1); });
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.AFFILIATE_MSG_MUTATION || '';
const db = new PGlite();
let passed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (err) { console.error(`FAIL ${name}\n  ${err?.message || err}`); throw err; }
}

const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
const U = { mgr: '10000000-0000-0000-0000-000000000001', member: '10000000-0000-0000-0000-000000000002', mgr2: '10000000-0000-0000-0000-000000000003' };
const P = { live: '20000000-0000-0000-0000-000000000001', other: '20000000-0000-0000-0000-000000000003' };
const F = {
  ada: '30000000-0000-0000-0000-000000000001',   // contact email
  dm: '30000000-0000-0000-0000-000000000002',    // joined by DM: payout email only
  ended: '30000000-0000-0000-0000-000000000003', // terminated
  quiet: '30000000-0000-0000-0000-000000000004', // asked not to be contacted
  none: '30000000-0000-0000-0000-000000000005',  // no address at all
  b: '30000000-0000-0000-0000-000000000006',     // another workspace
};
const G = '50000000-0000-0000-0000-000000000001';

await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth;
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create table entities(id uuid primary key, meta jsonb);
create table profiles(id uuid primary key, active_company_id uuid);
create function active_company_id() returns uuid language sql stable security definer as
  $$ select active_company_id from public.profiles where id = auth.uid() $$;
create function silo_actions_enabled(p_company uuid default null) returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select lower(btrim(coalesce(e.meta->>'ask_silo_actions', ''))) in ('on', 'true', 'enabled')
    from public.entities e where e.id = coalesce(p_company, public.active_company_id())), false) $$;
create function attach_stamp_company_entity_id_triggers() returns void language sql as $$ select $$;

create table affiliate_programs(id uuid primary key, company_entity_id uuid, status text);
create table program_managers(user_id uuid, program_id uuid);
create function can_manage_affiliate_program(p uuid) returns boolean language sql stable security definer as $$
  select exists (select 1 from public.program_managers m join public.affiliate_programs pr on pr.id = m.program_id
    where m.user_id = auth.uid() and m.program_id = p and pr.company_entity_id = public.active_company_id()) $$;
create table affiliates(id uuid primary key, company_entity_id uuid, program_id uuid, contact_email text, handle text, profile_url text, status text);
create table affiliate_payout_accounts(id uuid primary key default gen_random_uuid(), company_entity_id uuid, affiliate_id uuid,
  provider text, payout_email text, created_at timestamptz default now());
create table suppressed(company_entity_id uuid, email text);
create function affiliate_outreach_can_contact(c uuid, p uuid, e text, h text, u text) returns boolean language sql stable security definer as
  $$ select not exists (select 1 from public.suppressed s where s.company_entity_id = c and s.email = lower(e)) $$;

create table silo_action_capabilities(capability text primary key, noun text, authority text, target_table text,
  proof_kind text, needs_connection boolean, active boolean default true, created_at timestamptz default now(),
  follow_up jsonb, record_write jsonb,
  constraint silo_action_capabilities_authority_check check (authority = any (array['po_status','task_edit','local_only','payment_request_edit','connection_write','work_record_edit','affiliate_outreach'])));
insert into silo_action_capabilities(capability, noun, authority, target_table, proof_kind, needs_connection)
  values ('send_po_email', 'purchase-order email', 'po_status', 'po_headers', 'send', true);
create table silo_action_requests(id uuid primary key, company_entity_id uuid, capability text references silo_action_capabilities,
  status text, approved_by uuid, target_id uuid, connection_id uuid, detail jsonb, title text);
create function silo_api_may_set_po_status(a uuid, b uuid, c uuid) returns boolean language sql as $$ select false $$;
create function silo_action_may_create_tracker_issue(a uuid, b uuid, c uuid) returns boolean language sql as $$ select false $$;
create function silo_action_may_edit_payment_request(a uuid, b uuid, c uuid) returns boolean language sql as $$ select false $$;
create function silo_action_may_call_connection_tool(a uuid, b uuid, c uuid) returns boolean language sql as $$ select false $$;
create function silo_action_may_edit_work_record(a uuid, b uuid, c uuid, d text) returns boolean language sql as $$ select false $$;
create function silo_action_may_send_affiliate_outreach(a uuid, b uuid, c uuid) returns boolean language sql as $$ select false $$;
-- The browser reads these tables in production; a policy that looks into one
-- needs the same grant here.
grant select on affiliates, affiliate_programs, profiles to authenticated;
`);

let sql = await readFile(new URL('../../supabase/migrations/20261214230000_affiliate_messages.sql', import.meta.url), 'utf8');
const MUTS = {
  anyaddress: ["              and recipient_email = public.affiliate_message_address(affiliate_id));", "              );"],
  nopayout: ["           nullif(lower(btrim(coalesce(a.contact_email, ''))), ''),\n           (select", "           nullif(lower(btrim(coalesce(a.contact_email, ''))), ''),\n           (select null::text where false and exists (select"],
  routinesends: ["     and p_user = auth.uid()\n", ''],
  nocase: ["           when 'affiliate_message'    then public.silo_action_may_send_affiliate_message(p_user, p_company, p_target)\n", ''],
  unknownretry: ["          and m.state in ('queued', 'failed')\n", "          and m.state in ('queued', 'failed', 'unknown')\n"],
  anyapprover: ["  if v_row.approved_by is distinct from auth.uid() then", "  if false then"],
  notrunning: ["  if v_card.status <> 'running' then\n    raise exception 'not_running: that card is %, so nothing is claimed'", "  if false then\n    raise exception 'not_running: that card is %, so nothing is claimed'"],
  movedaddress: ["  if v_now is distinct from v_m.recipient_email then", "  if false then"],
  noevidence: ["  if p_outcome = 'sent' and v_evidence = '' then", "  if false then"],
  nocap: ["m.send_group = new.send_group) >= 1500 then", "m.send_group = new.send_group) >= 100000 then"],
  anonclaim: ["revoke all on function public.silo_action_affiliate_message_claim(uuid) from public, anon;\n", ''],
};
if (MUT) {
  const m = MUTS[MUT];
  if (!m) { console.error(`unknown mutation ${MUT}`); process.exit(2); }
  if (!sql.includes(m[0])) { console.error(`mutation ${MUT}: pattern missing -- stale, not caught`); process.exit(2); }
  sql = sql.replace(m[0], m[1]);
}
// The nopayout mutation leaves an unclosed paren by design of its pattern; close it.
if (MUT === 'nopayout') sql = sql.replace("             limit 1))\n    from public.affiliates a", "             limit 1)))\n    from public.affiliates a");
await db.exec(sql);
await db.exec(sql);

await db.exec(`
insert into entities values ('${A}', '{"ask_silo_actions":"on"}'), ('${B}', '{"ask_silo_actions":"on"}');
insert into profiles values ('${U.mgr}', '${A}'), ('${U.member}', '${A}'), ('${U.mgr2}', '${A}');
insert into affiliate_programs values ('${P.live}', '${A}', 'active'), ('${P.other}', '${B}', 'active');
insert into program_managers values ('${U.mgr}', '${P.live}'), ('${U.mgr2}', '${P.live}');
insert into affiliates values
  ('${F.ada}', '${A}', '${P.live}', ' Ada@Creator.invalid ', '@ada', null, 'active'),
  ('${F.dm}', '${A}', '${P.live}', null, '@dmjoin', null, 'active'),
  ('${F.ended}', '${A}', '${P.live}', 'gone@creator.invalid', '@gone', null, 'terminated'),
  ('${F.quiet}', '${A}', '${P.live}', 'quiet@creator.invalid', '@quiet', null, 'active'),
  ('${F.none}', '${A}', '${P.live}', null, '@none', null, 'active'),
  ('${F.b}', '${B}', '${P.other}', 'b@creator.invalid', '@b', null, 'active');
insert into affiliate_payout_accounts(company_entity_id, affiliate_id, provider, payout_email) values ('${A}', '${F.dm}', 'paypal', 'DM.Pay@paypal.invalid');
insert into suppressed values ('${A}', 'quiet@creator.invalid');
`);

async function as(uid, fn, role = 'authenticated') {
  await db.exec(`set test.uid = '${uid || ''}'`);
  await db.exec(`set role ${role}`);
  try { return await fn(); } finally { await db.exec('reset role'); await db.exec(`set test.uid = ''`); }
}
async function fails(promise, re) {
  let err = null;
  try { await promise; } catch (e) { err = e; }
  assert.ok(err, `expected a refusal matching ${re}`);
  if (re) assert.match(String(err.message), re);
}
let n = 0;
const M = () => `60000000-0000-0000-0000-${String(++n).padStart(12, '0')}`;
// Queue one row as a person (through RLS).
const queue = (uid, { affiliate = F.ada, to = 'ada@creator.invalid', state = 'queued', group = G, id = M() } = {}) => as(uid, async () => {
  await db.query(`insert into affiliate_messages(id, company_entity_id, program_id, affiliate_id, send_group, recipient_email, subject, body, state, created_by)
    values ($1, '${A}', '${P.live}', $2, $3, $4, 'Drop Friday', 'Hi there', $5, $6)`, [id, affiliate, group, to, state, uid]);
  return id;
});
// A row put in a given state directly (setup, as the owner).
async function row(state = 'queued', { affiliate = F.ada, to = 'ada@creator.invalid' } = {}) {
  const id = M();
  await db.query(`insert into affiliate_messages(id, company_entity_id, program_id, affiliate_id, send_group, recipient_email, subject, body, state, sent_evidence, sent_at, created_by)
    values ($1, '${A}', '${P.live}', $2, '${G}', $3, 'Drop Friday', 'Hi there', $4, case when $4 = 'sent' then 'm1' end, case when $4 = 'sent' then now() end, '${U.mgr}')`, [id, affiliate, to, state]);
  return id;
}
async function card(target, { by = U.mgr, status = 'running' } = {}) {
  const id = M();
  await db.query(`insert into silo_action_requests(id, company_entity_id, capability, status, approved_by, target_id, title)
    values ($1, '${A}', 'send_affiliate_message', $2, $3, $4, 'Send')`, [id, status, by, target]);
  return id;
}
const ok = async (uid, target) => (await as(uid, () => db.query(
  'select public.silo_action_authority_ok($1,$2,$3,$4,null) as v', [uid, A, 'send_affiliate_message', target]), 'postgres')).rows[0].v;
const claim = (uid, id) => as(uid, async () => (await db.query('select public.silo_action_affiliate_message_claim($1) as j', [id])).rows[0].j);
const settle = (uid, id, outcome, evidence = null) => as(uid, async () => (await db.query(
  'select public.silo_action_affiliate_message_settle($1,$2,$3,$4,$5) as j', [id, outcome, evidence, 'Gmail', outcome === 'sent' ? null : 'boom'])).rows[0].j);
const stateOf = async (id) => (await db.query('select state from affiliate_messages where id = $1', [id])).rows[0]?.state;

// ── Q: queue ──────────────────────────────────────────────────────────────
await check('Q1 a manager queues to the affiliate\'s own contact email', async () => {
  const id = await queue(U.mgr);
  assert.equal(await stateOf(id), 'queued');
});
await check('Q2 not to any other address', async () => {
  await fails(queue(U.mgr, { to: 'someone@else.invalid' }), /row-level security/);
});
await check('Q3 an affiliate who joined by DM is written to at their payout email, never without an address', async () => {
  const id = await queue(U.mgr, { affiliate: F.dm, to: 'dm.pay@paypal.invalid' });
  assert.equal(await stateOf(id), 'queued');
  await fails(queue(U.mgr, { affiliate: F.none, to: 'none@x.invalid' }), /row-level security/);
});
await check('Q4 not to an ended affiliate, not by a non-manager, not pre-marked sent', async () => {
  await fails(queue(U.mgr, { affiliate: F.ended, to: 'gone@creator.invalid' }), /row-level security/);
  await fails(queue(U.member), /row-level security/);
  await fails(queue(U.mgr, { state: 'sent' }), /row-level security|sent_has_proof/);
});
await check('Q5 a browser cannot change a row\'s state (no update policy)', async () => {
  const id = await row('queued');
  await as(U.mgr, () => db.query(`update affiliate_messages set state = 'sent', sent_evidence = 'x', sent_at = now() where id = $1`, [id])).catch(() => null);
  assert.equal(await stateOf(id), 'queued');
});
await check('Q6 one press reaches at most 1,500 people', async () => {
  const g = '50000000-0000-0000-0000-000000000009';
  await db.query(`insert into affiliate_messages(company_entity_id, program_id, affiliate_id, send_group, recipient_email, subject, body, created_by)
    select '${A}', '${P.live}', '${F.ada}', '${g}', 'ada@creator.invalid', 's', 'b', '${U.mgr}' from generate_series(1, 1500)`);
  await fails(queue(U.mgr, { group: g }), /too_many/);
  await db.query(`delete from affiliate_messages where send_group = '${g}'`);
});

// ── A: approval ───────────────────────────────────────────────────────────
await check('A1 the capability is a row with its own authority', async () => {
  const r = (await db.query(`select authority, target_table, proof_kind, needs_connection, active from silo_action_capabilities where capability = 'send_affiliate_message'`)).rows[0];
  assert.deepEqual(r, { authority: 'affiliate_message', target_table: 'affiliate_messages', proof_kind: 'send', needs_connection: true, active: true });
});
await check('A2 a manager may approve a queued or a failed row, in their own session', async () => {
  assert.equal(await ok(U.mgr, await row('queued')), true);
  assert.equal(await ok(U.mgr, await row('failed')), true);
});
await check('A3 not a non-manager, not a schedule', async () => {
  const id = await row('queued');
  assert.equal(await ok(U.member, id), false);
  const v = (await db.query('select public.silo_action_authority_ok($1,$2,$3,$4,null) as v', [U.mgr, A, 'send_affiliate_message', id])).rows[0].v;
  assert.equal(v, false);
});
await check('A3b one person\'s session cannot answer for another', async () => {
  const id = await row('queued');
  const v = (await as(U.mgr2, () => db.query('select public.silo_action_authority_ok($1,$2,$3,$4,null) as v', [U.member, A, 'send_affiliate_message', id]), 'postgres')).rows[0].v;
  assert.equal(v, false);
});
await check('A4 never a row sending, sent, or unknown (it may be in their inbox)', async () => {
  assert.equal(await ok(U.mgr, await row('sending')), false);
  assert.equal(await ok(U.mgr, await row('sent')), false);
  assert.equal(await ok(U.mgr, await row('unknown')), false);
});

// ── C: claim ──────────────────────────────────────────────────────────────
await check('C1 the approver\'s running card claims it and holds it as sending', async () => {
  const id = await row('queued');
  const c = await card(id);
  const j = await claim(U.mgr, c);
  assert.equal(j.to, 'ada@creator.invalid');
  assert.equal(j.subject, 'Drop Friday');
  assert.equal(await stateOf(id), 'sending');
  await fails(claim(U.mgr, c), /not_waiting/);
});
await check('C2 not by someone else, not before the run is acquired', async () => {
  const id = await row('queued');
  await fails(claim(U.mgr2, await card(id)), /not_permitted/);
  await fails(claim(U.mgr, await card(id, { status: 'approved' })), /not_running/);
  assert.equal(await stateOf(id), 'queued');
});
await check('C3 not to an address that changed since it was written, nor to someone who opted out', async () => {
  const id = await row('queued');
  await db.query(`update affiliates set contact_email = 'ada.new@creator.invalid' where id = '${F.ada}'`);
  try { await fails(claim(U.mgr, await card(id)), /address_changed/); }
  finally { await db.query(`update affiliates set contact_email = ' Ada@Creator.invalid ' where id = '${F.ada}'`); }
  const q = await row('queued', { affiliate: F.quiet, to: 'quiet@creator.invalid' });
  await fails(claim(U.mgr, await card(q)), /suppressed/);
});

// ── S: settle ─────────────────────────────────────────────────────────────
await check('S1 sent needs the mailbox\'s proof; a replay is the same answer', async () => {
  const id = await row('queued');
  const c = await card(id);
  await claim(U.mgr, c);
  await fails(settle(U.mgr, c, 'sent', ''), /evidence_required/);
  const j = await settle(U.mgr, c, 'sent', 'gmail-123');
  assert.equal(j.state, 'sent');
  const r = (await db.query('select state, sent_evidence, sent_via from affiliate_messages where id = $1', [id])).rows[0];
  assert.deepEqual(r, { state: 'sent', sent_evidence: 'gmail-123', sent_via: 'Gmail' });
  assert.equal((await settle(U.mgr, c, 'sent', 'gmail-123')).replayed, true);
});
await check('S2 a certain failure may be tried again; an unknown one may not', async () => {
  const f = await row('queued');
  const c1 = await card(f);
  await claim(U.mgr, c1);
  await settle(U.mgr, c1, 'failed');
  assert.equal(await stateOf(f), 'failed');
  assert.equal(await ok(U.mgr, f), true);
  const u = await row('queued');
  const c2 = await card(u);
  await claim(U.mgr, c2);
  await settle(U.mgr, c2, 'unknown');
  assert.equal(await stateOf(u), 'unknown');
  assert.equal(await ok(U.mgr, u), false);
});
await check('S3 nothing is settled on a row this card did not claim', async () => {
  const id = await row('queued');
  await fails(settle(U.mgr, await card(id), 'sent', 'x'), /not_claimed/);
});

// ── T: templates ──────────────────────────────────────────────────────────
await check('T1 a manager saves a template for their program; nobody else reads or writes it', async () => {
  await as(U.mgr, () => db.query(`insert into affiliate_message_templates(company_entity_id, program_id, subject, body, created_by)
    values ('${A}', '${P.live}', 'New drop', 'Hi {first_name}', '${U.mgr}')`));
  assert.equal((await as(U.mgr, () => db.query('select * from affiliate_message_templates'))).rows.length, 1);
  assert.equal((await as(U.member, () => db.query('select * from affiliate_message_templates'))).rows.length, 0);
  await fails(as(U.member, () => db.query(`insert into affiliate_message_templates(company_entity_id, program_id, subject, body)
    values ('${A}', '${P.live}', 'x', 'y')`)), /row-level security/);
  await fails(as(null, () => db.query('select * from affiliate_message_templates'), 'anon'), /permission denied/);
});

// ── G: grants ─────────────────────────────────────────────────────────────
await check('G1 anon reads nothing and calls nothing', async () => {
  await fails(as(null, () => db.query('select * from affiliate_messages'), 'anon'), /permission denied/);
  await fails(as(null, () => db.query(`select public.silo_action_affiliate_message_claim('${M()}')`), 'anon'), /permission denied/);
  await fails(as(null, () => db.query(`select public.affiliate_message_address('${F.ada}')`), 'anon'), /permission denied/);
});
await check('G2 another workspace\'s rows are not read', async () => {
  await db.query(`insert into affiliate_messages(company_entity_id, program_id, affiliate_id, send_group, recipient_email, subject, body)
    values ('${B}', '${P.other}', '${F.b}', '${G}', 'b@creator.invalid', 's', 'b')`);
  const rows = (await as(U.mgr, () => db.query(`select company_entity_id from affiliate_messages`))).rows;
  assert.ok(rows.length > 0 && rows.every((r) => r.company_entity_id === A));
});

console.log(`\n${passed} passed${MUT ? ` (mutation ${MUT} NOT caught)` : ''}`);
