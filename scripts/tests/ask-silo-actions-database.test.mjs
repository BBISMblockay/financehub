// 20261205031000_ask_silo_actions_and_mcp_connections.sql on real PostgreSQL
// (PGlite), applied TWICE the way apply_all_post_merge.sql re-runs a file.
//
// This exists because of a defect that no source-level test could have caught
// and that review found on 2026-12-05: the connections view is
// security_invoker, the table had every privilege revoked from the browser,
// and a POLICY IS NOT A PRIVILEGE -- so every signed-in read of
// silo_mcp_connections_v was permission denied while the SQL read perfectly.
// The only way to know is to be the signed-in member and run the select.
//
// What this proves:
//   A  a signed-in member of the company READS the view, and gets has_token
//   B  nobody but the service role can read the stored credential, by any
//      route: the column grant is absent and the view never mentions it
//   C  another company's member sees none of it
//   D  saving is an RPC, the token is write-only, and a save that omits the
//      token keeps the stored one
//   E  approval is the caller's own and refuses a stale or foreign request
//   F  the purchase-order twins are service_role's alone, and the claim they
//      take cannot be taken from an outside connection (or taken by one)
//   G  an email is marked sent only with evidence, and only once
//   J  two people in one workspace hold two mailboxes, and neither can read,
//      edit, re-token or remove the other's
//   K  a shared connection is an admin's deliberate act, scoped to its own
//      workspace
//   L  a workspace nobody switched on cannot connect a server, propose a
//      card or approve one, even calling the RPCs directly
//   M  (20261205060000) the address a connection sends from is readable by its
//      own person through the view, writable only through its RPC, and not by
//      somebody else, another workspace, anon, or a workspace off the pilot
//
// Mutations (CI runs each and requires the suite to FAIL):
//   ASK_SILO_ACTIONS_MUTATION=nogrant     the column grant is dropped (the real defect)
//   ASK_SILO_ACTIONS_MUTATION=tokengrant  the token column is granted too
//   ASK_SILO_ACTIONS_MUTATION=nocompany   the view stops filtering by company
//   ASK_SILO_ACTIONS_MUTATION=anyonemarks the browser may mark an email sent
//   ASK_SILO_ACTIONS_MUTATION=stealclaim  SILO takes a claim an integration holds
//   ASK_SILO_ACTIONS_MUTATION=noevidence  an email can be marked sent with nothing to show
//   ASK_SILO_ACTIONS_MUTATION=sharedrun   two callers share one attempt row and both send
//   ASK_SILO_ACTIONS_MUTATION=noexpiry    a stale offer is never closed, so the PO stays blocked
//   ASK_SILO_ACTIONS_MUTATION=everyonesmailbox  one person's connected account is visible to the whole workspace
//   ASK_SILO_ACTIONS_MUTATION=nogate      the pilot flag defaults ON, so an ordinary workspace could act
//   ASK_SILO_ACTIONS_MUTATION=nosendergrant  the sending address has no column grant, so the view is permission denied
//   ASK_SILO_ACTIONS_MUTATION=anysender      anyone may change which address somebody else's mailbox sends from
//
// Run: node --test scripts/tests/ask-silo-actions-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.ASK_SILO_ACTIONS_MUTATION || '';
const MUTS = ['nogrant', 'tokengrant', 'nocompany', 'anyonemarks', 'stealclaim', 'noevidence', 'sharedrun', 'noexpiry', 'everyonesmailbox', 'nogate', 'nosendergrant', 'anysender'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const UA = 'aaaaaaaa-0000-4000-8000-000000000001';   // member of A
const UB = 'aaaaaaaa-0000-4000-8000-000000000002';   // member of B
const UC = 'aaaaaaaa-0000-4000-8000-000000000003';   // a SECOND member of A
const C = '33333333-3333-3333-3333-333333333333';   // a workspace nobody switched on
const UD = 'aaaaaaaa-0000-4000-8000-000000000004';   // member of C
const PO = 'cccccccc-0000-4000-8000-000000000001';

const asSuper = () => db.exec('reset role;');
const as = async (uid, company) => {
  await db.exec('reset role;');
  await db.query('select set_config($1, $2, false), set_config($3, $4, false)',
    ['test.uid', uid || '', 'test.company', company || '']);
  await db.exec('set role authenticated;');
};
const asService = async () => { await db.exec('reset role;'); await db.exec('set role service_role;'); };
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await rows(sql, params))[0];
const fails = async (sql, params = []) => {
  try { await db.query(sql, params); return null; } catch (error) { return String(error.message || error); }
};

await db.exec(`
create role anon;
create role authenticated;
create role service_role bypassrls;
create role silo_revoked;
create role silo_integration;
alter default privileges in schema public grant execute on functions to anon, authenticated;
create schema auth;
create schema extensions;
-- pgcrypto is not available in PGlite; these stand in for the two calls the
-- migration makes, which only have to be deterministic and distinct here.
create function extensions.gen_random_bytes(n integer) returns bytea language sql as
  $$ select decode(md5(random()::text || clock_timestamp()::text), 'hex') $$;
create function extensions.digest(data text, kind text) returns bytea language sql as
  $$ select decode(md5(data), 'hex') $$;
create table auth.users (id uuid primary key);
insert into auth.users (id) values ('${UA}'), ('${UB}'), ('${UC}'), ('${UD}');
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as
  $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.is_admin_user() returns boolean language sql stable as $$ select true $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as $$ begin return; end $$;
create function public.refresh_chat_schema_catalog() returns void language plpgsql as $$ begin return; end $$;

-- The pilot flag lives in the workspace's own row (entities.meta), so a
-- workspace that nobody switched on -- C here, and every workspace in
-- production today -- is off.
create table public.entities (id uuid primary key, meta jsonb);
insert into public.entities (id, meta) values
  ('${A}', '{"ask_silo_actions":"on"}'::jsonb),
  ('${B}', '{"ask_silo_actions":"on"}'::jsonb),
  ('${C}', '{}'::jsonb);
create table public.profiles (id uuid primary key, active_company_id uuid, is_active boolean default true);
insert into public.profiles values ('${UA}', '${A}', true), ('${UB}', '${B}', true), ('${UC}', '${A}', true), ('${UD}', '${C}', true);

-- The purchasing side the twins act on, with the live columns they read.
create table public.po_headers (id uuid primary key, company_entity_id uuid not null, po_name text, status text);
insert into public.po_headers values ('${PO}', '${A}', 'Incotexco-480', 'Draft');
create table public.po_vendor_emails (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, po_header_id uuid not null,
  to_email text, cc_emails text[], subject text, body text, status text not null default 'queued',
  queued_at timestamptz default now(), claimed_at timestamptz, claimed_by_grant_id uuid, claimed_by_app text,
  idempotency_key text, doc_token_hash text, doc_token_expires_at timestamptz,
  sent_at timestamptz, sent_evidence text, sent_via text, updated_at timestamptz default now());
create table public.silo_api_writes (id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  grant_id uuid, user_id uuid, via text, kind text, target_id uuid, idempotency_key text, created_at timestamptz default now());
create function public.po_vendor_send_step(p_company uuid) returns text language sql stable as
  $$ select 'Sent to Factory'::text $$;
create function public.silo_api_may_set_po_status(p_user uuid, p_company uuid, p_po uuid)
  returns boolean language sql stable as $$ select p_user = '${UA}'::uuid and p_company = '${A}'::uuid $$;
`);

let sql = await readFile(new URL('../../supabase/migrations/20261205031000_ask_silo_actions_and_mcp_connections.sql', import.meta.url), 'utf8');
const mutate = (from, to) => {
  assert.ok(sql.includes(from), `mutation ${MUT}: pattern not found`);
  sql = sql.split(from).join(to);
};
switch (MUT) {
  case 'nogrant': mutate(`grant select (id, company_entity_id, label, server_url, auth_kind, has_token,
              owner_user_id, is_shared,
              tool_allowlist, write_allowlist, enabled, last_ok_at, last_error,
              last_checked_at, created_at, updated_at, created_by)
  on public.silo_mcp_connections to authenticated;`, ''); break;
  case 'tokengrant': mutate('grant select (id, company_entity_id, label, server_url, auth_kind, has_token,', 'grant select (auth_token, id, company_entity_id, label, server_url, auth_kind, has_token,'); break;
  // Tenancy here is two defences -- the policy and the view's own filter --
  // so the mutation removes BOTH; removing either alone changes nothing,
  // which is the point of having two.
  case 'nocompany':
    mutate(`  using (company_entity_id = public.active_company_id()
         and (owner_user_id is null or owner_user_id = auth.uid()));`, '  using (true);');
    mutate(` where c.company_entity_id = public.active_company_id()
   and (c.owner_user_id is null or c.owner_user_id = auth.uid());`, ';');
    break;
  case 'anyonemarks': mutate("revoke all on function public.silo_action_po_email_mark_sent(uuid, uuid, uuid, text, text)\n  from public, anon, authenticated, silo_revoked, silo_integration;", 'grant execute on function public.silo_action_po_email_mark_sent(uuid, uuid, uuid, text, text) to authenticated;'); break;
  case 'stealclaim': mutate("    if v_e.claimed_by_grant_id is not null then\n      raise exception 'claimed_elsewhere", "    if false then\n      raise exception 'claimed_elsewhere"); break;
  case 'sharedrun': mutate('  on conflict (action_request_id, idempotency_key) do nothing\n  returning id into v_id;',
    `  on conflict (action_request_id, idempotency_key) do update
    set started_at = public.silo_action_runs.started_at
  returning id into v_id;`); break;
  case 'noexpiry': mutate("     and expires_at <= now()\n", "     and expires_at <= now() - interval '100 years'\n"); break;
  // The ownership rule, removed: everyone in the workspace sees (and so can
  // act through) everyone else's connected account.
  case 'everyonesmailbox':
    mutate(`  using (company_entity_id = public.active_company_id()
         and (owner_user_id is null or owner_user_id = auth.uid()));`,
      '  using (company_entity_id = public.active_company_id());');
    mutate(`
   and (c.owner_user_id is null or c.owner_user_id = auth.uid());`, ';');
    break;
  // The pilot gate, defaulted the wrong way: an unset flag reads as ON, and
  // every workspace in production could act.
  case 'nogate': mutate("in ('on', 'true', 'enabled')", "in ('on', 'true', 'enabled', '')"); break;
  case 'noevidence': mutate("  if v_evidence = '' then\n    raise exception 'evidence_required", "  if false then\n    raise exception 'evidence_required"); break;
}

// 20261205060000 rides on the same tables: the address a connected mail
// server sends from, which is what lets a send be built with no model.
let senderSql = await readFile(new URL('../../supabase/migrations/20261205060000_silo_mcp_connection_sender_address.sql', import.meta.url), 'utf8');
const mutateSender = (from, to) => {
  assert.ok(senderSql.includes(from), `mutation ${MUT}: pattern not found in 20261205060000`);
  senderSql = senderSql.split(from).join(to);
};
switch (MUT) {
  // This migration RECREATES silo_mcp_connections_v, so a mutation that takes
  // the view's own tenancy or ownership filter out of 20261205031000 has to
  // take it out here as well. Otherwise the later file quietly puts the filter
  // back, the suite still passes, and the mutation proves nothing -- which is
  // exactly what it caught when this migration was first added.
  case 'nocompany':
    mutateSender(` where c.company_entity_id = public.active_company_id()
   and (c.owner_user_id is null or c.owner_user_id = auth.uid());`, ';');
    break;
  case 'everyonesmailbox':
    mutateSender(`
   and (c.owner_user_id is null or c.owner_user_id = auth.uid());`, ';');
    break;
  // The defect this file exists for, in its new place: a column with no grant
  // makes every read of the view permission denied.
  case 'nosendergrant': mutateSender('grant select (sender_address) on public.silo_mcp_connections to authenticated;', ''); break;
  // The ownership rule, removed: anybody could change which address a
  // colleague's mailbox sends from.
  case 'anysender': mutateSender(`  if v_owner is not null and v_owner <> auth.uid() then
    raise exception 'not_permitted: that connection belongs to somebody else'
      using errcode = 'insufficient_privilege';
  end if;`, ''); break;
}

// Applied twice, as a re-run of apply_all_post_merge.sql would.
await db.exec(sql);
await db.exec(sql);
await db.exec(senderSql);
await db.exec(senderSql);

// Supabase's service_role holds every table privilege; PGlite's does not, so
// it is given them here. The browser roles are deliberately NOT given
// anything: what authenticated may touch has to come from the migration, which
// is the whole point of the first test.
await db.exec(`grant all on all tables in schema public to service_role;
grant usage on schema public, extensions to service_role, authenticated, anon;`);

// One connection per company, saved through the RPC the page uses.
await as(UA, A);
const saved = await one(`select public.silo_mcp_connection_save(null, 'Mailbox', 'https://mcp.example.com/mail',
  array['search_threads','send_message'], array['send_message'], 'secret-token', true) as id`);
await as(UB, B);
await db.query(`select public.silo_mcp_connection_save(null, 'Theirs', 'https://mcp.example.com/other',
  array['x'], array[]::text[], 'other-token', true)`);

await test('A: a signed-in member reads the connections view', async () => {
  await as(UA, A);
  const list = await rows('select label, has_token, enabled, tool_allowlist from public.silo_mcp_connections_v order by label');
  assert.equal(list.length, 1, 'the page must be able to read its own connections');
  assert.equal(list[0].label, 'Mailbox');
  assert.equal(list[0].has_token, true, 'the page needs to know a credential is stored');
});

await test('B: the stored credential is the service role’s alone', async () => {
  await as(UA, A);
  const denied = await fails('select auth_token from public.silo_mcp_connections');
  assert.ok(denied && /permission denied/i.test(denied), 'a signed-in user must not read auth_token');
  const viewDef = await one(`select pg_get_viewdef('public.silo_mcp_connections_v'::regclass) as def`);
  assert.ok(!viewDef.def.includes('auth_token'), 'the read path must not reference the credential at all');
  await asService();
  const t = await one(`select auth_token from public.silo_mcp_connections where id = $1`, [saved.id]);
  assert.equal(t.auth_token, 'secret-token');
});

await test('C: another company sees none of it', async () => {
  await as(UB, B);
  const list = await rows('select label from public.silo_mcp_connections_v');
  assert.deepEqual(list.map(r => r.label), ['Theirs']);
});

await test('D: the token is write-only, and a save without one keeps it', async () => {
  await as(UA, A);
  await db.query(`select public.silo_mcp_connection_save($1, 'Mailbox', 'https://mcp.example.com/mail',
    array['search_threads','send_message'], array['send_message'], null, true)`, [saved.id]);
  await asService();
  const t = await one('select auth_token from public.silo_mcp_connections where id = $1', [saved.id]);
  assert.equal(t.auth_token, 'secret-token', 'a save that omits the token must not wipe it');
  await as(UA, A);
  const bad = await fails(`select public.silo_mcp_connection_save(null, 'Plain', 'http://mcp.example.com',
    array[]::text[], array[]::text[], 't', true)`);
  assert.ok(bad, 'a plain-http server is refused');
  const widen = await fails(`select public.silo_mcp_connection_save(null, 'Wide', 'https://mcp.example.com/w',
    array['a'], array['b'], 't', true)`);
  assert.ok(widen, 'a write tool that is not even allowed is refused');
});

// An action, approved by its own asker.
await test('E: approval is the caller’s, and a stale request is refused', async () => {
  await as(UA, A);
  const act = await one(`insert into public.silo_action_requests
      (company_entity_id, requested_by, capability, title, detail, target_table, target_id, connection_id)
    values ($1, $2, 'send_po_email', 'Send PO', '{}'::jsonb, 'po_headers', $3, $4) returning id`,
    [A, UA, PO, saved.id]);
  const approved = await one('select public.silo_action_approve($1, null) as r', [act.id]);
  assert.equal(approved.r.status, 'approved');
  const again = await one('select public.silo_action_approve($1, null) as r', [act.id]);
  assert.equal(again.r.status, 'approved', 'a double press returns the first approval');
  await asSuper();
  await db.query(`update public.silo_action_requests set status = 'proposed', approved_by = null,
    approved_at = null, expires_at = now() - interval '1 minute' where id = $1`, [act.id]);
  await as(UA, A);
  const stale = await fails('select public.silo_action_approve($1, null)', [act.id]);
  assert.ok(stale, 'a request that has expired cannot be approved');
  await as(UB, B);
  const foreign = await fails('select public.silo_action_approve($1, null)', [act.id]);
  assert.ok(foreign, 'somebody else’s workspace cannot approve it');
});

await test('F: the purchase-order twins are the service role’s alone', async () => {
  await as(UA, A);
  for (const call of [
    `select public.silo_action_po_email_claim($1, $2, $3, 'k')`,
    `select public.silo_action_po_email_mark_sent($1, $2, $3, 'm', 'x')`,
  ]) {
    const denied = await fails(call, [UA, A, PO]);
    assert.ok(denied && /permission denied/i.test(denied), `a browser must not call: ${call}`);
  }
});

await test('F2: a claim an outside connection holds is never taken', async () => {
  await asSuper();
  await db.query(`insert into public.po_vendor_emails (company_entity_id, po_header_id, to_email, cc_emails, subject, body, status)
    values ($1, $2, 'orders@incotexco.example', array['brett@example.com'], 'PO', 'body', 'queued')`, [A, PO]);
  await asService();
  const claim = await one(`select public.silo_action_po_email_claim($1, $2, $3, 'action:1') as r`, [UA, A, PO]);
  assert.equal(claim.r.to, 'orders@incotexco.example');
  assert.equal(claim.r.replayed, false);
  const replay = await one(`select public.silo_action_po_email_claim($1, $2, $3, 'action:1') as r`, [UA, A, PO]);
  assert.equal(replay.r.replayed, true, 'the same key collapses onto the first claim');
  const otherKey = await fails(`select public.silo_action_po_email_claim($1, $2, $3, 'action:2')`, [UA, A, PO]);
  assert.ok(otherKey, 'a second key on a held email is refused');
  await asSuper();
  await db.query(`update public.po_vendor_emails set claimed_by_grant_id = gen_random_uuid() where company_entity_id = $1`, [A]);
  await asService();
  const held = await fails(`select public.silo_action_po_email_claim($1, $2, $3, 'action:1')`, [UA, A, PO]);
  assert.ok(held, 'an email a connected application holds stays with it');
  await asSuper();
  await db.query(`update public.po_vendor_emails set claimed_by_grant_id = null where company_entity_id = $1`, [A]);
});

await test('G: marked sent only with evidence, and only once', async () => {
  await asService();
  const draft = await one(`select id from public.po_vendor_emails where company_entity_id = $1`, [A]);
  const blank = await fails(`select public.silo_action_po_email_mark_sent($1, $2, $3, '  ', 'Mailbox')`, [UA, A, draft.id]);
  assert.ok(blank, 'nothing is recorded as sent without something to look it up by');
  const marked = await one(`select public.silo_action_po_email_mark_sent($1, $2, $3, 'msg-1', 'Mailbox') as r`, [UA, A, draft.id]);
  assert.equal(marked.r.recorded, true);
  assert.equal(marked.r.po_moved_to, 'Sent to Factory');
  const again = await one(`select public.silo_action_po_email_mark_sent($1, $2, $3, 'msg-1', 'Mailbox') as r`, [UA, A, draft.id]);
  assert.equal(again.r.replayed, true, 'recording twice is the first record, not a second send');
  await asSuper();
  const po = await one('select status from public.po_headers where id = $1', [PO]);
  assert.equal(po.status, 'Sent to Factory');
  const wrote = await rows(`select via, grant_id from public.silo_api_writes where kind = 'po_email_claim'`);
  assert.equal(wrote[0].via, 'ask_silo');
  assert.equal(wrote[0].grant_id, null, 'SILO’s own send carries no integration grant');
});

await test('H: one attempt has one winner, and the loser is told so', async () => {
  // Review, 2026-12-05: the first version handed both callers the same run id,
  // so two people pressing Send in the same second each called the mailbox.
  // A JSON-RPC request id is not a vendor idempotency key; the row is the
  // claim, and only whoever inserts it may call.
  await asSuper();
  // Earlier tests left their own card open on this PO; one open action per
  // target is the rule being relied on here, not the thing under test.
  await db.query(`update public.silo_action_requests set status = 'cancelled'
    where target_id = $1 and status in ('proposed', 'approved')`, [PO]);
  const act = await one(`insert into public.silo_action_requests
      (company_entity_id, requested_by, capability, title, detail, target_table, target_id, status, approved_by, approved_at)
    values ($1, $2, 'send_po_email', 'Send PO', '{}'::jsonb, 'po_headers', $3, 'approved', $2, now()) returning id`,
    [A, UA, PO]);
  await asService();
  const first = await one(`select public.silo_action_run_start($1, $2, null, 'send', 'action:x') as r`, [A, act.id]);
  const second = await one(`select public.silo_action_run_start($1, $2, null, 'send', 'action:x') as r`, [A, act.id]);
  assert.equal(first.r.acquired, true, 'the first caller holds the attempt');
  assert.equal(second.r.acquired, false, 'the second caller must be told it lost');
  assert.equal(second.r.run_id, first.r.run_id, 'and is pointed at the attempt that exists');
  const runs = await rows('select id from public.silo_action_runs where action_request_id = $1', [act.id]);
  assert.equal(runs.length, 1, 'one attempt, whatever the race');
  // And once it has settled, the loser is handed the outcome to report.
  await db.query(`select public.silo_action_run_settle($1, 'ok', 'msg-9', null, null, null)`, [first.r.run_id]);
  const after = await one(`select public.silo_action_run_start($1, $2, null, 'send', 'action:x') as r`, [A, act.id]);
  assert.equal(after.r.acquired, false);
  assert.equal(after.r.outcome, 'ok');
  assert.equal(after.r.evidence, 'msg-9');
});

await test('I: a card nobody answered does not block the same PO forever', async () => {
  // The partial unique index allows one OPEN action per target, and an
  // expired proposal is still 'proposed' until something marks it. The chat
  // function commits silo_action_expire_stale() before proposing; without
  // that, asking again after 30 minutes conflicts.
  await asSuper();
  await db.query(`update public.silo_action_requests set status = 'cancelled'
    where target_id = $1 and status in ('proposed', 'approved')`, [PO]);
  await as(UA, A);
  const first = await one(`insert into public.silo_action_requests
      (company_entity_id, requested_by, capability, title, detail, target_table, target_id)
    values ($1, $2, 'send_po_email', 'Send PO', '{}'::jsonb, 'po_headers', $3) returning id`, [A, UA, PO]);
  const blocked = await fails(`insert into public.silo_action_requests
      (company_entity_id, requested_by, capability, title, detail, target_table, target_id)
    values ($1, $2, 'send_po_email', 'Send PO again', '{}'::jsonb, 'po_headers', $3)`, [A, UA, PO]);
  assert.ok(blocked, 'two open offers for one purchase order would be the pile-up this index prevents');
  await asSuper();
  await db.query(`update public.silo_action_requests set expires_at = now() - interval '1 minute' where id = $1`, [first.id]);
  await as(UA, A);
  const expired = await one('select public.silo_action_expire_stale() as n');
  assert.ok(Number(expired.n) >= 1, 'the stale offer is closed');
  const second = await one(`insert into public.silo_action_requests
      (company_entity_id, requested_by, capability, title, detail, target_table, target_id)
    values ($1, $2, 'send_po_email', 'Send PO again', '{}'::jsonb, 'po_headers', $3) returning id`, [A, UA, PO]);
  assert.ok(second.id, 'and the same PO can be offered again');
});

await test('J: two people in one workspace, two mailboxes, neither reaches the other\u2019s', async () => {
  // The production model (Blake, 2026-12-05): a person connects their OWN
  // work account. A workspace admin manages connector policy; that is not the
  // same as being able to send from a colleague's mailbox.
  await as(UC, A);
  const theirs = await one(`select public.silo_mcp_connection_save(null, 'Mailbox', 'https://mcp.example.com/mail',
    array['send_message'], array['send_message'], 'other-persons-token', true) as id`);
  assert.ok(theirs.id, 'the same label is free for each person: the name is theirs, not the workspace\u2019s');

  // Each sees their own, and not the other's.
  const mineLabels = async (uid) => {
    await as(uid, A);
    return (await rows('select id, label, is_mine, is_shared from public.silo_mcp_connections_v order by label')).map(r => r.id);
  };
  const forUA = await mineLabels(UA);
  const forUC = await mineLabels(UC);
  assert.ok(forUA.includes(saved.id) && !forUA.includes(theirs.id), 'UA sees only their own');
  assert.ok(forUC.includes(theirs.id) && !forUC.includes(saved.id), 'UC sees only their own');

  // And cannot edit, re-token or remove the other's, admin flag or not.
  await as(UC, A);
  const edit = await fails(`select public.silo_mcp_connection_save($1, 'Taken over', 'https://mcp.example.com/mail',
    array['send_message'], array[]::text[], 'my-token', true)`, [saved.id]);
  assert.ok(edit, 'somebody else\u2019s connection cannot be edited or re-tokened');
  const removed = await one('select public.silo_mcp_connection_remove($1) as gone', [saved.id]);
  assert.equal(removed.gone, false, 'and cannot be removed');
  await asService();
  const still = await one('select auth_token from public.silo_mcp_connections where id = $1', [saved.id]);
  assert.equal(still.auth_token, 'secret-token', 'the first person\u2019s credential is untouched');
});

await test('K: a shared connection is an admin\u2019s deliberate act, and everyone may use it', async () => {
  await as(UA, A);
  const shared = await one(`select public.silo_mcp_connection_save(null, 'Orders inbox', 'https://mcp.example.com/orders',
    array['send_message'], array['send_message'], 'shared-token', true, true) as id`);
  for (const uid of [UA, UC]) {
    await as(uid, A);
    const seen = await rows('select id, is_shared, is_mine from public.silo_mcp_connections_v where id = $1', [shared.id]);
    assert.equal(seen.length, 1, 'a shared connection is the workspace\u2019s');
    assert.equal(seen[0].is_shared, true);
    assert.equal(seen[0].is_mine, false);
  }
  await as(UB, B);
  const otherCompany = await rows('select id from public.silo_mcp_connections_v where id = $1', [shared.id]);
  assert.equal(otherCompany.length, 0, 'shared means this workspace, not every workspace');
});

await test('L: a workspace nobody switched on cannot act, however it asks', async () => {
  // C is an ordinary workspace: no flag, so the gate says no. This is the
  // pilot boundary, and it is the database that holds it -- not the page.
  await as(UD, C);
  const gate = await one('select public.silo_actions_enabled() as on');
  assert.equal(gate.on, false, 'an unset flag is off');

  const save = await fails(`select public.silo_mcp_connection_save(null, 'Mine', 'https://mcp.example.com/mail',
    array['send_message'], array[]::text[], 'tok', true)`);
  assert.ok(save && /actions_disabled/.test(save), 'setup is refused in a workspace that is off');

  const propose = await fails(`insert into public.silo_action_requests
    (company_entity_id, capability, title, detail, target_id, requested_by, status, expires_at)
    values ($1, 'send_po_email', 'Send PO', '{}'::jsonb, $2, $3, 'proposed', now() + interval '1 hour')`,
  [C, PO, UD]);
  assert.ok(propose && /row-level security|violates/i.test(propose),
    'a card cannot even be proposed in a workspace that is off');

  // An already-open card in a workspace that is then switched off cannot be
  // approved: approval is the moment something would leave SILO.
  await asService();
  const open = await one(`insert into public.silo_action_requests
    (company_entity_id, capability, title, detail, target_id, requested_by, status, expires_at)
    values ($1, 'send_po_email', 'Send PO', '{}'::jsonb, $2, $3, 'proposed', now() + interval '1 hour')
    returning id`, [C, PO, UD]);
  await as(UD, C);
  const approve = await fails('select public.silo_action_approve($1)', [open.id]);
  assert.ok(approve && /actions_disabled/.test(approve), 'approval is refused too');

  // And the service-role execution path refuses it at the last door.
  await asService();
  const claim = await fails(`select public.silo_action_po_email_claim($1, $2, $3, 'key-c')`, [UD, C, PO]);
  assert.ok(claim && /actions_disabled/.test(claim), 'the claim the runner takes is refused as well');

  // Switching the workspace on is a one-line update of its own row -- data,
  // not code, and no company named anywhere.
  await asSuper();
  await db.query(`update public.entities set meta = coalesce(meta, '{}'::jsonb)
    || jsonb_build_object('ask_silo_actions', 'on') where id = $1`, [C]);
  await as(UD, C);
  const now = await one('select public.silo_actions_enabled() as on');
  assert.equal(now.on, true, 'and then the same workspace is in the pilot');
  await asSuper();
  await db.query(`update public.entities set meta = meta - 'ask_silo_actions' where id = $1`, [C]);
});

await test('M: the address a connection sends from is asked once and kept, by its own person', async () => {
  // Nothing in SILO's data says which address a provider has verified, so it
  // is an input of the capability: asked in the chat, then kept here. After
  // this the send is built from the server's published schema, with no model.
  await as(UA, A);
  const before = await one('select sender_address from public.silo_mcp_connection_senders_v where id = $1', [saved.id]);
  assert.equal(before.sender_address, null, 'nothing is assumed');

  const set = await one('select public.silo_mcp_connection_set_sender($1, $2) as changed', [saved.id, 'Orders@Sender.Example']);
  assert.equal(set.changed, true);
  const after = await one('select sender_address from public.silo_mcp_connection_senders_v where id = $1', [saved.id]);
  assert.equal(after.sender_address, 'orders@sender.example', 'stored as one address, lower case');
  const again = await one('select public.silo_mcp_connection_set_sender($1, $2) as changed', [saved.id, 'orders@sender.example']);
  assert.equal(again.changed, false, 'setting the same address changes nothing');

  // Not an address at all, and nothing at all, are both refused.
  for (const bad of ['not an address', '', '   ']) {
    const refused = await fails('select public.silo_mcp_connection_set_sender($1, $2)', [saved.id, bad]);
    assert.ok(refused, `${JSON.stringify(bad)} must be refused`);
  }

  // The table itself stays unwritable from the browser: the RPC is the only
  // way in, which is why it is a definer function at all.
  const direct = await fails('update public.silo_mcp_connections set sender_address = $1 where id = $2',
    ['mine@sender.example', saved.id]);
  assert.ok(direct, 'the browser cannot write the connections table');
});

await test('M: nobody else can change which address a mailbox sends from', async () => {
  // A colleague in the same workspace -- including an admin, which
  // is_admin_user() returns true for here.
  await as(UC, A);
  const colleague = await fails('select public.silo_mcp_connection_set_sender($1, $2)', [saved.id, 'theirs@sender.example']);
  assert.ok(colleague && /belongs to somebody else/.test(colleague), 'a colleague cannot');

  // Another workspace's member cannot even find it.
  await as(UB, B);
  const other = await fails('select public.silo_mcp_connection_set_sender($1, $2)', [saved.id, 'other@sender.example']);
  assert.ok(other && /unknown_connection/.test(other), 'another workspace cannot');

  // And the signed-out caller has no grant at all.
  await db.exec('reset role;');
  await db.exec('set role anon;');
  const anon = await fails('select public.silo_mcp_connection_set_sender($1, $2)', [saved.id, 'anon@sender.example']);
  assert.ok(anon, 'anon cannot call it');
  await asService();
  const untouched = await one('select sender_address from public.silo_mcp_connections where id = $1', [saved.id]);
  assert.equal(untouched.sender_address, 'orders@sender.example', 'and the stored address is as its owner left it');
});

await test('M: a workspace off the pilot cannot set a sending address', async () => {
  await asService();
  const theirs = await one(`insert into public.silo_mcp_connections
    (company_entity_id, label, server_url, tool_allowlist, write_allowlist, auth_token, enabled, owner_user_id)
    values ($1, 'Mailbox', 'https://mcp.example.com/mail', array['send_message'], array['send_message'], 'tok', true, $2)
    returning id`, [C, UD]);
  await as(UD, C);
  const refused = await fails('select public.silo_mcp_connection_set_sender($1, $2)', [theirs.id, 'c@sender.example']);
  assert.ok(refused && /actions_disabled/.test(refused), 'the pilot gate is asked here too');
});

// Another open change (#1540) rebuilds silo_mcp_connections_v with columns of
// its own. `create or replace view` may only APPEND, so two migrations both
// appending to that one view collide on whichever merges second. This file
// therefore does not touch it at all: the sending address has a view of its
// own. That is what this proves -- a view somebody else has widened survives
// this file re-running, in either order.
await test('M: this file does not touch the shared connections view', async () => {
  assert.ok(!senderSql.includes('view public.silo_mcp_connections_v'),
    'the sending address must not be appended to a view another migration rebuilds');

  await asSuper();
  await db.exec(`drop view public.silo_mcp_connections_v;
create view public.silo_mcp_connections_v with (security_invoker = true) as
select c.id, c.company_entity_id, c.label, c.enabled,
       'directory'::text as catalog_slug
  from public.silo_mcp_connections c
 where c.company_entity_id = public.active_company_id()
   and (c.owner_user_id is null or c.owner_user_id = auth.uid());
grant select on public.silo_mcp_connections_v to authenticated;`);

  await db.exec(senderSql);

  const def = await one(`select pg_get_viewdef('public.silo_mcp_connections_v'::regclass) as def`);
  assert.ok(def.def.includes('catalog_slug'), "another migration's column must survive this file");
  await as(UA, A);
  const mine = await one('select sender_address from public.silo_mcp_connection_senders_v where id = $1', [saved.id]);
  assert.equal(mine.sender_address, 'orders@sender.example', 'and the address is still readable from its own view');
});

// The sending address is readable only where the big view is: this workspace,
// and this person's own connections.
await test('M: the sender view is bounded like the connections view', async () => {
  await asSuper();
  const invoker = await one(`select 'security_invoker=true' = any(reloptions) as on
    from pg_class where oid = 'public.silo_mcp_connection_senders_v'::regclass`);
  assert.equal(invoker.on, true, 'security_invoker, or one workspace reads another');
  const def = await one(`select pg_get_viewdef('public.silo_mcp_connection_senders_v'::regclass) as def`);
  assert.ok(!def.def.includes('auth_token'), 'the credential is not in it');

  await as(UB, B);
  const theirs = await rows('select id from public.silo_mcp_connection_senders_v where id = $1', [saved.id]);
  assert.equal(theirs.length, 0, 'another workspace sees nothing of it');

  await as(UC, A);
  const colleague = await rows('select id from public.silo_mcp_connection_senders_v where id = $1', [saved.id]);
  assert.equal(colleague.length, 0, "and a colleague's own mailbox is not theirs to read");
});

await db.close();
