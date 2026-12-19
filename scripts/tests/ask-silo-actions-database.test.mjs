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
//   N  (20261205150000) capabilities are rows with a declared authority, an
//      action whose outcome nobody knows cannot be approved again, only a
//      genuine unknown can be recovered, and a tool default is not a place to
//      keep a credential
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
//   ASK_SILO_ACTIONS_MUTATION=anyauthority      a capability whose authority nobody checks is waved through
//   ASK_SILO_ACTIONS_MUTATION=unknownretry      an action whose outcome nobody knows can be approved again
//   ASK_SILO_ACTIONS_MUTATION=recoveranything   a failed action can be "recovered" into a success
//   ASK_SILO_ACTIONS_MUTATION=defaultcredential a token can be kept as a tool default, where the person can read it
//   ASK_SILO_ACTIONS_MUTATION=anydefault        a default can be stored for a tool the workspace never allowed
//   ASK_SILO_ACTIONS_MUTATION=releasestarted    a card whose run started can be released (20261217013000)
//   ASK_SILO_ACTIONS_MUTATION=startreleased     a released card can still start a run
//   ASK_SILO_ACTIONS_MUTATION=sweepanykind      the sweep releases a PO email card that claims before its run
//   ASK_SILO_ACTIONS_MUTATION=typedanydate      a typed row accepts a date that is not a real calendar date (20261219040000)
//   ASK_SILO_ACTIONS_MUTATION=typedtextlong     a typed text row accepts any length
//
// Run: node --test scripts/tests/ask-silo-actions-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.ASK_SILO_ACTIONS_MUTATION || '';
const MUTS = ['typedanydate', 'typedtextlong', 'nogrant', 'tokengrant', 'nocompany', 'anyonemarks', 'stealclaim', 'noevidence', 'sharedrun', 'noexpiry', 'everyonesmailbox', 'nogate', 'nosendergrant', 'anysender',
  'anyauthority', 'unknownretry', 'recoveranything', 'defaultcredential', 'anydefault',
  'secondopenwhileunknown', 'keepbrowserwrites', 'anycolumn', 'followupnotdone', 'anyvalue', 'forgednote',
  'anystep', 'recordnotapproved', 'recordanyvalue', 'recordanycompany', 'recordclaimsdone',
  'toolcardanyone', 'toolcardtwice', 'recordotherstep', 'oldsettleback', 'oldsettletwoarg',
  'batchhalfapproved', 'batchclaimsall', 'openonbatch', 'undoanyvalue', 'undoovershoot',
  'targetsstuck', 'undorace', 'legacyundo', 'legacypropose', 'undoclaimsput',
  'keeptargetgrants',
  'expireanycompany', 'expirelive', 'expireinflight', 'expireanon',
  'releasestarted', 'startreleased', 'sweepanykind',
  'routineclientwrites', 'routinecadencesql',
  'rulelockedtoitem', 'rulenodedupe', 'rulenolease', 'rulenocap', 'ruleauthorityperrecord',
  'rulevaluenotoffered', 'ruleceiling', 'ruleownergone', 'ruleraisegrant', 'ruleauthoritygrant',
  'rulefindergrant', 'rulefinderwrites', 'rulefinderunscoped', 'rulepinclock', 'ruledeclaration',
  'ruleapprovecase', 'rulededupeafterlimit', 'rulependingafterlimit', 'ruledbday',
  // 20261210030000: two more capabilities and three more rules.
  'adidealive', 'launchfinderday', 'bookingfinderstatus', 'bookingfuture'];
// RETIRED by 20261209190000, which rewrote what they mutated: `routineanycompany`,
// `routineunsettled` (silo_routine_save_from_action), `routinenolease`,
// `routineopenignored`, `routinealreadyset`, `routineauthority`, `routineceiling`,
// `routineraisegrant` and `routineauthoritygrant` all changed text in
// 20261208230000 that the newer migration replaces -- so the mutated text was
// applied and then overwritten, and every one of them silently stopped proving
// anything (all nine passed the suite). Their properties are now defended by
// the `rule*` mutations below, against the file that actually defines the
// behaviour. THE LESSON: a mutation names a line, so superseding that line
// retires the mutation whether or not anybody notices -- which is why this run
// checked all eleven rather than assuming.
// RETIRED: `settlecallervalue` (review cycle 2 on #1570) mutated the line that
// compared the record with the value its CALLER passed. 20261207180000 settles
// per record from the card's own rows and the settle function takes no value at
// all, so that line no longer exists and the mutation had stopped proving
// anything. The property it defended is covered by `oldsettletwoarg` (an older
// signature that takes a value cannot come back) and `recordclaimsdone`
// (settling by anything other than what the record holds).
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
-- Per RECORD, as production's is: one purchase order (PO_LOCKED below) is one
-- this person may not move, which is what a card holding several records has
-- to be judged against.
create function public.silo_api_may_set_po_status(p_user uuid, p_company uuid, p_po uuid)
  returns boolean language sql stable as $$
    select p_user = '${UA}'::uuid and p_company = '${A}'::uuid
       and (p_po is null or p_po <> 'cccccccc-0000-4000-8000-0000000000ff'::uuid) $$;
-- The SILO task the second capability acts on (20261205150000). Only the
-- columns its gate reads.
create table public.launch_tasks (id uuid primary key, company_entity_id uuid not null,
  task_title text, notes text, is_private boolean default false,
  created_by uuid, assigned_to uuid, assigned_to_user_id uuid,
  -- The columns the follow-up change touches, as production has them: the one
  -- it is declared to set, the completion stamp it only sets for the declared
  -- finished value, and the timestamp every task surface sorts by.
  status text not null default 'open', completed_at timestamptz, completed_by uuid,
  updated_at timestamptz not null default now());
insert into public.launch_tasks (id, company_entity_id, task_title, notes, created_by)
  values ('dddddddd-0000-4000-8000-000000000001', '${A}', 'Pack samples', 'Pack them', '${UA}');
insert into public.launch_tasks (id, company_entity_id, task_title, is_private, created_by)
  values ('dddddddd-0000-4000-8000-000000000002', '${A}', 'Private one', true, '${UC}');
insert into public.launch_tasks (id, company_entity_id, task_title, created_by)
  select ('dddddddd-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid, '${A}', 'Spare ' || n, '${UA}'
    from generate_series(3, 32) n;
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

// 20261205150000: the capability contract, the stored 'unknown', the marker
// record and the one route out of an unknown.
let contractSql = await readFile(new URL('../../supabase/migrations/20261205150000_silo_action_capability_contract.sql', import.meta.url), 'utf8');
const mutateContract = (from, to) => {
  assert.ok(contractSql.includes(from), `mutation ${MUT}: pattern not found in 20261205150000`);
  contractSql = contractSql.split(from).join(to);
};
switch (MUT) {
  // The fail-closed rule in the shared approval path, removed: a capability
  // whose authority this function does not know would be approved by anybody.
  case 'anyauthority': mutateContract(`            when 'local_only' then true
            else null
          end;`, `            when 'local_only' then true
            else true
          end;`); break;
  // The state that stops a lost reply becoming a duplicate, removed.
  case 'unknownretry': mutateContract("  if v_row.status = 'unknown' then", '  if false then'); break;
  // Recovery, unbounded: any action in any state could be turned into a done
  // one with an id somebody supplied.
  case 'recoveranything': mutateContract("  if v_action.status <> 'unknown' then", '  if false then'); break;
  // A credential kept where the person can read it back.
  case 'defaultcredential': mutateContract("  if lower(v_property) ~ '(token|secret|password|passwd|credential|apikey|api_key|private_key|authorization)' then", '  if false then'); break;
  // A default stored under any name, for a tool nobody allowed.
  case 'anydefault': mutateContract(`  if not (v_tool = any (coalesce(v_conn.tool_allowlist, array[]::text[]))
          or v_tool = any (coalesce(v_conn.write_allowlist, array[]::text[]))) then`, '  if false then'); break;
  // The backstop under "ask again": an unknown attempt stops counting as an
  // open one, so a second proposal for the same thing becomes possible.
  case 'secondopenwhileunknown':
    mutateContract("  where status in ('proposed', 'approved', 'running', 'unknown') and target_id is not null;",
      "  where status in ('proposed', 'approved', 'running') and target_id is not null;");
    break;
}

// Applied twice, as a re-run of apply_all_post_merge.sql would.
await db.exec(sql);
await db.exec(sql);
await db.exec(senderSql);
await db.exec(senderSql);
await db.exec(contractSql);
await db.exec(contractSql);

// SUPABASE'S DEFAULT PRIVILEGES, emulated. On the real database every new
// public table is granted to `authenticated` and `anon` by a default-privileges
// rule PGlite has no equivalent of -- which is why the suite's "a browser may
// not claim SILO created something" assertion passed for the wrong reason
// until 20261205160000 was read off production. The tables the contract added
// get those grants here, so the revoke below has something to take away and
// the assertion is about the migration rather than about PGlite.
await db.exec(`grant all on public.silo_action_external_records to authenticated, anon;
grant all on public.silo_action_capabilities to authenticated, anon;`);

let revokeSql = await readFile(new URL('../../supabase/migrations/20261205160000_silo_action_records_revoke_browser_writes.sql', import.meta.url), 'utf8');
if (MUT === 'keepbrowserwrites') {
  // The revoke itself, removed: the browser keeps the default grants and only
  // RLS stands between it and a row claiming SILO created something.
  revokeSql = revokeSql.split('revoke insert, update, delete, truncate on public.silo_action_external_records from authenticated;').join('');
}
await db.exec(revokeSql);
await db.exec(revokeSql);

// Supabase's service_role holds every table privilege; PGlite's does not, so
// it is given them here. The browser roles are deliberately NOT given
// anything: what authenticated may touch has to come from the migration, which
// is the whole point of the first test.
await db.exec(`grant all on all tables in schema public to service_role;
grant usage on schema public, extensions, auth to service_role, authenticated, anon;`);

// The task table as a TENANT table, which is what makes the follow-up change
// judged rather than waved through: the function runs as the caller, so RLS is
// the only thing standing between somebody and another workspace's record.
await db.exec(`alter table public.launch_tasks enable row level security;
grant select, update on public.launch_tasks to authenticated;
drop policy if exists launch_tasks_rw on public.launch_tasks;
create policy launch_tasks_rw on public.launch_tasks for all to authenticated
  using (company_entity_id = public.active_company_id())
  with check (company_entity_id = public.active_company_id());`);

let followUpSql = await readFile(new URL('../../supabase/migrations/20261206004500_silo_action_follow_up_in_silo.sql', import.meta.url), 'utf8');
if (MUT === 'anycolumn') {
  // The protected-column refusal removed: a declaration could then point at
  // the tenant column itself.
  followUpSql = followUpSql.replace(/  if v_column in \('id', 'company_entity_id'[\s\S]*?end if;\n/, '');
}
if (MUT === 'followupnotdone') {
  // The change offered whatever the outcome, so an unknown could be recorded
  // in SILO as if it had happened.
  followUpSql = followUpSql.replace("if v_action.status <> 'done' then", "if false then");
}
if (MUT === 'forgednote') {
  // The note taken on trust: the proof that the target row actually carries
  // the value is removed, which is the forgeable-record defect review found.
  followUpSql = followUpSql.replace('if v_current is distinct from p_value then', 'if false then');
}
if (MUT === 'anyvalue') {
  // Any value accepted, not only the ones the capability row offers.
  followUpSql = followUpSql.replace(/  if not exists \(\n    select 1 from jsonb_array_elements\(v_cap.follow_up->'options'\) o\n     where o->>'value' = p_value\n  \) then/, '  if false then');
}
await db.exec(followUpSql);
await db.exec(followUpSql);

// The record a chat card changes inside SILO, with no outside write in front
// of it (20261207060000). The fixture needs the two things production has and
// this world did not: a company's own purchase-order steps, and a payment
// request to move.
await db.exec(`
create table public.po_status_options (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  name text not null, sort_order integer, is_open boolean default true,
  ai_settable boolean default false, needs_receipt boolean default false,
  is_final boolean default false, is_active boolean default true);
insert into public.po_status_options (company_entity_id, name, sort_order, ai_settable, needs_receipt, is_active) values
  ('${A}', 'Draft', 1, true, false, true),
  ('${A}', 'Sent to Factory', 2, true, false, true),
  ('${A}', 'Received', 3, true, true, true),
  ('${A}', 'Approved', 4, false, false, true),
  ('${A}', 'Retired step', 5, true, false, false),
  ('${B}', 'Another company step', 1, true, false, true);
alter table public.po_status_options enable row level security;
grant select on public.po_status_options to authenticated;
drop policy if exists po_status_options_read on public.po_status_options;
create policy po_status_options_read on public.po_status_options for select to authenticated
  using (company_entity_id = active_company_id());

-- A purchase order of this section's own: the one at the top of the file has
-- already been moved by the PO-email tests, and a test that assumes a starting
-- value another test wrote is a test that breaks when that one changes.
insert into public.po_headers (id, company_entity_id, po_name, status)
  values ('cccccccc-0000-4000-8000-000000000009', '${A}', 'Record-Write-1', 'Draft'),
         -- One open card per target is a unique index, and a card the write
         -- REFUSED is still open, so each test that leaves one needs its own.
         ('cccccccc-0000-4000-8000-00000000000a', '${A}', 'Record-Write-2', 'Draft'),
         ('cccccccc-0000-4000-8000-00000000000b', '${A}', 'Record-Write-3', 'Draft'),
         ('cccccccc-0000-4000-8000-00000000000c', '${A}', 'Record-Write-4', 'Draft'),
         -- A batch's records, plus two shapes a batch has to be honest about:
         -- one this person may not move (the authority stub denies it) and one
         -- in ANOTHER workspace, which RLS refuses by changing zero rows.
         ('cccccccc-0000-4000-8000-00000000000d', '${A}', 'Batch-1', 'Draft'),
         ('cccccccc-0000-4000-8000-00000000000e', '${A}', 'Batch-2', 'Draft'),
         ('cccccccc-0000-4000-8000-00000000000f', '${A}', 'Batch-3', 'Draft'),
         ('cccccccc-0000-4000-8000-000000000010', '${A}', 'Batch-4', 'Draft'),
         ('cccccccc-0000-4000-8000-000000000011', '${A}', 'Batch-5', 'Draft'),
         ('cccccccc-0000-4000-8000-000000000012', '${A}', 'Batch-6', 'Draft'),
         ('cccccccc-0000-4000-8000-000000000013', '${A}', 'Batch-7', 'Draft'),
         ('cccccccc-0000-4000-8000-0000000000ff', '${A}', 'Not-Yours', 'Draft'),
         ('cccccccc-0000-4000-8000-0000000000fe', '${B}', 'Theirs', 'Draft');
insert into public.launch_tasks (id, company_entity_id, task_title, created_by)
  values ('eeeeeeee-0000-4000-8000-000000000001', '${A}', 'A task to move', '${UA}');

-- As PRODUCTION has it: the workflow lives in workflow_status, and there is no
-- column called status at all. This fixture used to have status, mirroring the
-- capability declaration rather than the database -- which is exactly why
-- nothing caught set_payment_request_state writing a column that does not
-- exist (20261209190000 corrects the declaration; test AO keeps every
-- declaration honest from now on).
create table public.payment_requests (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  workflow_status text, invoice_number text, vendor_name text,
  created_by uuid, created_at timestamptz default now(), updated_at timestamptz default now());
insert into public.payment_requests (id, company_entity_id, workflow_status, invoice_number, created_by)
  values ('dddddddd-0000-4000-8000-000000000001', '${A}', 'new', 'INV-1', '${UA}');
alter table public.payment_requests enable row level security;
grant select, update on public.payment_requests to authenticated;
drop policy if exists payment_requests_rw on public.payment_requests;
create policy payment_requests_rw on public.payment_requests for all to authenticated
  using (company_entity_id = active_company_id()) with check (company_entity_id = active_company_id());

-- A date-keyed table, so the shipped rule "every marketing test still running
-- N days after the date it was due to end" can be RUN here: a date rule is the
-- one kind whose answer depends on which day the reader thinks it is.
create table public.marketing_tests (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  title text, status text, ends_on date,
  created_at timestamptz default now(), updated_at timestamptz default now());
alter table public.marketing_tests enable row level security;
grant select, update on public.marketing_tests to authenticated;
drop policy if exists marketing_tests_rw on public.marketing_tests;
create policy marketing_tests_rw on public.marketing_tests for all to authenticated
  using (company_entity_id = active_company_id()) with check (company_entity_id = active_company_id());

-- shipment_bookings, which 20261209190000 already declares a card and a rule
-- for. The fixture never had it, which is why the declarations check is
-- skipped below -- and why its shipped rule had never been RUN here.
create table public.shipment_bookings (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  booking_ref text, container_ref text, status text, eta date,
  updated_at timestamptz default now(), updated_by uuid);
alter table public.shipment_bookings enable row level security;
grant select, update on public.shipment_bookings to authenticated;
drop policy if exists shipment_bookings_rw on public.shipment_bookings;
create policy shipment_bookings_rw on public.shipment_bookings for all to authenticated
  using (company_entity_id = active_company_id()) with check (company_entity_id = active_company_id());

-- The two tables 20261210030000 declares. ad_ideas carries the CHECK that is
-- the reason its card must never offer 'live': production has
-- ad_ideas_live_names_ads, so a card offering it could only ever fail.
create table public.ad_ideas (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  title text, status text, live_ad_ids text[] default '{}',
  created_at timestamptz default now(), updated_at timestamptz default now(),
  constraint ad_ideas_live_names_ads check (status <> 'live' or cardinality(live_ad_ids) > 0));
alter table public.ad_ideas enable row level security;
grant select, update on public.ad_ideas to authenticated;
drop policy if exists ad_ideas_rw on public.ad_ideas;
create policy ad_ideas_rw on public.ad_ideas for all to authenticated
  using (company_entity_id = active_company_id()) with check (company_entity_id = active_company_id());

create table public.launch_calendar (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  title text, product_title text, status text, launch_date date,
  created_at timestamptz default now(), updated_at timestamptz default now());
alter table public.launch_calendar enable row level security;
grant select, update on public.launch_calendar to authenticated;
drop policy if exists launch_calendar_rw on public.launch_calendar;
create policy launch_calendar_rw on public.launch_calendar for all to authenticated
  using (company_entity_id = active_company_id()) with check (company_entity_id = active_company_id());

create table public.entity_memberships (user_id uuid, entity_id uuid, role text);
insert into public.entity_memberships values ('${UA}', '${A}', 'admin'), ('${UC}', '${A}', 'member');
alter table public.profiles add column if not exists role text default 'member';
alter table public.profiles add column if not exists department text;

-- po_headers needs the columns a step write touches, and the privilege AND
-- policy production gives it: a policy is not a privilege, and a fixture with
-- only one of them proves the wrong thing.
alter table public.po_headers add column if not exists updated_at timestamptz default now();
alter table public.po_headers enable row level security;
grant select, update on public.po_headers to authenticated;
drop policy if exists po_headers_rw on public.po_headers;
create policy po_headers_rw on public.po_headers for all to authenticated
  using (company_entity_id = active_company_id()) with check (company_entity_id = active_company_id());
`);

let recordSql = await readFile(new URL('../../supabase/migrations/20261207060000_silo_action_record_writes.sql', import.meta.url), 'utf8');

// 20261207060000 REPLACES silo_action_approve in full, to add two authorities
// to it. So a mutation that removed one of that function's guards from
// 20261205150000 would be SILENTLY RESTORED here, and the mutation would pass
// -- the trap /mutation-harness-later-migration-restores.md records, and the
// one that turned this check red on 2026-12-07 (`anyauthority did not fail the
// suite`). Every contract guard this file carries a second copy of is listed
// here, and the list is ASSERTED below rather than remembered: a new copy of
// an old guard fails the suite until it is handled.
const CONTRACT_GUARDS_RECOPIED = {
  anyauthority: [`            when 'local_only' then true
            else null
          end;`, `            when 'local_only' then true
            else true
          end;`],
  unknownretry: ["  if v_row.status = 'unknown' then", '  if false then'],
};
for (const [name, [from, to]] of Object.entries(CONTRACT_GUARDS_RECOPIED)) {
  assert.ok(recordSql.includes(from),
    `${name}: 20261207060000 no longer carries this guard -- take it out of CONTRACT_GUARDS_RECOPIED`);
  if (MUT === name) recordSql = recordSql.split(from).join(to);
}
if (MUT === 'anystep') {
  // The ai_settable filter dropped, so a step a person reserves for themselves
  // -- approve, close, cancel -- becomes one a card may set.
  recordSql = recordSql.replace("'where_true', jsonb_build_array('ai_settable', 'is_active'),", "'where_true', jsonb_build_array('is_active'),");
}
if (MUT === 'recordnotapproved') {
  // The write runs before anybody pressed the card, so the approval -- which
  // is where the authority is checked -- is skipped entirely.
  recordSql = recordSql.replace("if v_action.status <> 'approved' then", 'if false then');
}
if (MUT === 'recordanyvalue') {
  // Any value accepted, not only the ones this workspace is offered.
  recordSql = recordSql.replace(/  if not exists \(\n    select 1 from public\.silo_action_record_write_options\(v_action\.capability\) o\n     where o\.value = p_value\n  \) then/, '  if false then');
}
if (MUT === 'recordanycompany') {
  // The options stop being this workspace's own, so one company is offered
  // another's steps.
  recordSql = recordSql.replace('where company_entity_id = active_company_id()%s', 'where ($$x$$ = $$x$$)%s');
}
if (MUT === 'toolcardanyone') {
  // The connection stops being judged, so anyone in the workspace could
  // approve a card acting through somebody else's connected account.
  recordSql = recordSql.replace('and (c.owner_user_id = p_user or c.owner_user_id is null)', '');
}
if (MUT === 'toolcardtwice') {
  // The one-open rule for tool cards removed, so one ask can be approved
  // twice and create two records at the far side.
  recordSql = recordSql.replace('create unique index if not exists silo_action_requests_one_open_per_tool',
    'create index if not exists silo_action_requests_one_open_per_tool');
}
if (MUT === 'recordclaimsdone') {
  // A refused write reported as done: what the record HOLDS stops deciding.
  recordSql = recordSql.replace('    v_done := v_now is not null and v_now = v_value;',
    '    v_done := true;');
}
if (MUT === 'recordotherstep') {
  // Review cycle 1, P1: the write stops being bound to the value the person
  // approved, so an approval for one change can be spent on another.
  recordSql = recordSql.replace(`  if p_value is distinct from v_action.detail->>'becomes' then`, '  if false then');
}
if (MUT === 'settlecallervalue') {
  // Review cycle 2, P1: settlement stops being bound to the value on the CARD
  // and judges the record against whatever it currently holds -- which is how
  // a direct call used to settle a card done with the approved change unmade.
  recordSql = recordSql.replace("  v_value := v_action.detail->>'becomes';",
    "  execute format('select %I::text from public.%I where id = $1', v_cap.record_write->>'column', v_cap.target_table) into v_value using v_action.target_id;");
}
if (MUT === 'oldsettleback') {
  // Review cycle 1, P1: the version that took the outcome from its caller is
  // put back alongside the one that reads the record, which is exactly how a
  // client regains the ability to mark a card done with nothing changed.
  recordSql += `
create or replace function public.silo_action_settle_record_write(
  p_action_id uuid, p_value text, p_changed boolean
) returns void language plpgsql security definer set search_path = public as $old$
begin
  update public.silo_action_requests
     set status = case when p_changed then 'done' else 'failed' end, settled_at = now()
   where id = p_action_id and status = 'approved';
end;
$old$;
grant execute on function public.silo_action_settle_record_write(uuid, text, boolean) to authenticated;`;
}
// Any OTHER guard string the contract migration is mutated on must not appear
// in this one unhandled, or its mutation would pass while the guard is gone.
for (const [from] of [
  ["  if v_action.status <> 'unknown' then"],
  ["  if lower(v_property) ~ '(token|secret|password|passwd|credential|apikey|api_key|private_key|authorization)' then"],
  ["  where status in ('proposed', 'approved', 'running', 'unknown') and target_id is not null;"],
]) {
  assert.ok(!recordSql.includes(from),
    `20261207060000 recopies a guard the contract migration is mutated on (${from.trim().slice(0, 40)}...) -- add it to CONTRACT_GUARDS_RECOPIED`);
}

await db.exec(recordSql);
await db.exec(recordSql);

// 20261207180000 widens a card to several records, and REPLACES
// silo_action_approve, silo_action_apply_record_write and
// silo_action_settle_record_write in full to do it. So every guard those three
// carry is now in TWO files, and a mutation applied to one alone would be
// silently restored by the other -- the trap
// /mutation-harness-later-migration-restores.md has now caught four times.
// Same treatment as CONTRACT_GUARDS_RECOPIED above: listed, applied to both,
// and ASSERTED, so a guard that moves or is reworded fails the suite here
// rather than quietly stopping being tested.
let batchSql = await readFile(new URL('../../supabase/migrations/20261207180000_silo_action_history_and_batches.sql', import.meta.url), 'utf8');
// 20261207193000 REPLACES three of that file's functions (apply_record_write,
// history and undo), which is exactly the trap
// /mutation-harness-later-migration-restores.md has caught five times now: a
// mutation applied to the older file alone is silently put back by the newer
// one. So every mutation below goes through `mutateLate`, which applies it to
// BOTH, and the assertion at the end of them fails the suite if a mutation
// moved nothing in either.
let raceSql = await readFile(new URL('../../supabase/migrations/20261207193000_silo_action_undo_race.sql', import.meta.url), 'utf8');
// 20261219040000 replaces apply_record_write AGAIN (free values, written as
// the column's own type), so it joins the same rule: every mutation reaches it.
let freeSql = await readFile(new URL('../../supabase/migrations/20261219040000_beacon_free_value_writes.sql', import.meta.url), 'utf8');
const batchSqlUntouched = batchSql;
const raceSqlUntouched = raceSql;
const mutateLate = (from, to) => {
  batchSql = batchSql.split(from).join(to);
  raceSql = raceSql.split(from).join(to);
  freeSql = freeSql.split(from).join(to);
};
// Every mutation that works on THIS file, so one whose pattern has gone stale
// fails the suite here instead of passing it (see the assertion below).
const BATCH_MUTATIONS = ['anyauthority', 'unknownretry', 'recordnotapproved', 'recordanyvalue',
  'recordotherstep', 'recordclaimsdone', 'anystep', 'batchhalfapproved', 'batchclaimsall',
  'openonbatch', 'undoanyvalue', 'undoovershoot', 'targetsstuck', 'undorace', 'legacyundo',
  'legacypropose'];

const RECORD_GUARDS_RECOPIED = {
  // TWO copies of the fail-closed authority default now: one for a card with
  // several records and one for a card that carries its own target. A mutation
  // that opened only one of them would leave the other path untested, which is
  // the same trap one file further along.
  anyauthority: [`when 'local_only' then true
`, `when 'local_only' then xxx_open
`],
  unknownretry: ["  if v_row.status = 'unknown' then", '  if false then'],
  recordnotapproved: ["if v_action.status <> 'approved' then", 'if false then'],
  recordanyvalue: [`      if not exists (
        select 1 from public.silo_action_record_write_options(v_action.capability) o
         where o.value = v_value
      ) then`, '      if false then'],
  recordotherstep: ['    if p_value is distinct from v_approved then', '    if false then'],
  recordclaimsdone: ['    v_row_done := v_now is not null and v_now = v_value;', '    v_row_done := true;'],
  anystep: ["'where_true', jsonb_build_array('ai_settable', 'is_active'),", "'where_true', jsonb_build_array('is_active'),"],
};
for (const [name, [from, to]] of Object.entries(RECORD_GUARDS_RECOPIED)) {
  if (name !== 'anystep') {
    assert.ok(batchSql.includes(from),
      `${name}: 20261207180000 no longer carries this guard -- take it out of RECORD_GUARDS_RECOPIED`);
  }
  if (MUT === name) mutateLate(from, to);
}
if (MUT === 'anyauthority') {
  // Both `case` blocks must end up open, or the half that is still fail-closed
  // hides the mutation.
  assert.equal(batchSql.split('xxx_open').length - 1, 2,
    'the authority default is in two places in 20261207180000 -- both must be mutated');
  batchSql = batchSql.split('xxx_open').join('true')
    .split(`              else null
            end;`).join(`              else true
            end;`)
    .split(`                else null
              end;`).join(`                else true
              end;`);
}
if (MUT === 'oldsettletwoarg') {
  // The shape review cycle 2 removed -- settling against a value the CALLER
  // chooses -- put back alongside the one that reads the card.
  batchSql += `
create or replace function public.silo_action_settle_record_write(
  p_action_id uuid, p_value text
) returns boolean language plpgsql security definer set search_path = public as $old$
declare v_now text; v_cap public.silo_action_capabilities; v_action public.silo_action_requests;
begin
  select * into v_action from public.silo_action_requests where id = p_action_id;
  select * into v_cap from public.silo_action_capabilities c3 where c3.capability = v_action.capability;
  execute format('select %I::text from public.%I where id = $1',
                 v_cap.record_write->>'column', v_cap.target_table)
    into v_now using v_action.target_id;
  update public.silo_action_requests
     set status = case when v_now = p_value then 'done' else 'failed' end, settled_at = now()
   where id = p_action_id and status = 'approved';
  return v_now = p_value;
end;
$old$;
grant execute on function public.silo_action_settle_record_write(uuid, text) to authenticated;`;
}

if (MUT === 'batchhalfapproved') {
  // The per-record authority loop stops refusing, so a card holding one record
  // this person may not move is approved whole -- half an approval nobody gave.
  // Applied to the rules migration TOO, which recreates silo_action_approve
  // whole: mutating the older files alone is silently put back, which CI is
  // what catches.
  // (The same patch is applied to the rules migration in its own switch
  // below; rulesMutate does not exist yet at this point in the file.)
  mutateLate(`      if v_ok is not true then
        raise exception 'not_permitted: you may not act on % in SILO, so this card cannot be approved. Take it off the card and press again.',`,
    `      if false then
        raise exception 'not_permitted: you may not act on % in SILO, so this card cannot be approved. Take it off the card and press again.',`);
}
if (MUT === 'batchclaimsall') {
  // One record written is reported as the whole card done, so five of six
  // reads as six.
  mutateLate(`  v_status := case when v_total = 0 then 'failed'
                   when v_done = v_total then 'done'
                   when v_done = 0 then 'failed'
                   else 'partial' end;`,
    `  v_status := case when v_done > 0 then 'done' else 'failed' end;`);
}
if (MUT === 'openonbatch') {
  // One open card per RECORD stops being enforced, so the same purchase order
  // can sit on a batch and on a single card at once.
  mutateLate('create unique index if not exists silo_action_request_targets_one_open',
    'create index if not exists silo_action_request_targets_one_open');
}
if (MUT === 'undoanyvalue') {
  // An "undo" stops having to restore what SILO RECORDED, so a card carrying
  // undoes: <a real action> could write any value at all.
  // The row SILO recorded is still found, but WITHOUT having to hold the
  // value this card wants to write -- so `undoes` of a real action plus a
  // value of the caller's choosing would be written.
  mutateLate('         and o.was is not distinct from v_value\n',
    '         and true\n');
}
if (MUT === 'undoovershoot') {
  // Undo stops checking that the record still holds what SILO wrote, so it
  // overwrites somebody else's newer decision.
  mutateLate('    if v_now is null or v_now is distinct from v_target.value then',
    '    if false then');
}
if (MUT === 'undorace') {
  // The undo's write stops being conditional on the record still holding what
  // SILO wrote, so a record somebody moved between the proposal and the
  // approval is overwritten (review cycle 1 on #1574).
  mutateLate(
    `'update public.%I set %I = $1%s where id = $2 and %I::text = $3',`,
    `'update public.%I set %I = $1%s where id = $2 and ($3 is null or true)',`);
  // 20261219040000 writes the value as the column's own type ($1::%s), so its
  // copy of the same guard needs its own pattern or the mutation misses it.
  mutateLate(
    `'update public.%I set %I = $1::%s%s where id = $2 and %I::text = $3',`,
    `'update public.%I set %I = $1::%s%s where id = $2 and ($3 is null or true)',`);
}
if (MUT === 'legacyundo') {
  // A card from before this migration starts reporting an undo it cannot run:
  // SILO never recorded what that record held, so the write path would refuse
  // it with value_not_restorable (review cycle 1 on #1574).
  mutateLate(
    '        if v_target.recorded and v_target.status = \'done\' and v_target.was is not null then',
    '        if v_target.status = \'done\' and v_target.was is not null then');
}
if (MUT === 'legacypropose') {
  // The undo proposal starts falling back to a pre-migration card's `detail`,
  // which is the other half of the same fault: the card would be raised and
  // then refused at the write, because SILO holds no target row to restore
  // from (review cycle 1 on #1574).
  mutateLate(
    `  for v_target in
    select t.target_id, t.label, t.was, coalesce(t.becomes, v_action.detail->>'becomes') as value
      from public.silo_action_request_targets t
     where t.action_id = p_action_id and t.status = 'done'
     order by t.created_at, t.id
  loop`,
    `  for v_target in
    (select t.target_id, t.label, t.was, coalesce(t.becomes, v_action.detail->>'becomes') as value
       from public.silo_action_request_targets t
      where t.action_id = p_action_id and t.status = 'done'
      order by t.created_at, t.id)
    union all
    (select v_action.target_id, v_action.detail->>'record', v_action.detail->>'now',
            v_action.detail->>'becomes'
      where v_action.target_id is not null
        and v_action.status = 'done'
        and not exists (select 1 from public.silo_action_request_targets t2
                         where t2.action_id = p_action_id))
  loop`);
}
if (MUT === 'undoclaimsput') {
  // Settlement goes back to deciding an undo row from the record's CURRENT
  // value alone, so a record somebody moved back by hand is recorded as this
  // undo's own work (review cycle 2 on #1577).
  mutateLate(`      v_row_done := v_row_done and v_expected is not null
        and v_target.was is not distinct from v_expected;`,
    '      v_row_done := v_row_done;');
}
if (MUT === 'targetsstuck') {
  // A card that is cancelled leaves its records 'pending', which blocks every
  // later card for them.
  mutateLate("  if new.status in ('proposed', 'approved', 'running', 'unknown') then",
    '  if true then');
}

// A MUTATION THAT CHANGES NOTHING IS NOT A PASSING SUITE. `undoanyvalue`
// stopped failing the moment review cycle 1 reworked the guard it named: its
// `replace` matched nothing, the suite went green under mutation, and only CI
// would have said so. Every mutation of this file must move the text.
if (MUT && BATCH_MUTATIONS.includes(MUT)) {
  assert.ok(batchSql !== batchSqlUntouched || raceSql !== raceSqlUntouched,
    `mutation ${MUT} changed nothing in 20261207180000 or 20261207193000 -- its pattern is stale, so it is testing nothing`);
}

await db.exec(batchSql);
await db.exec(batchSql);
await db.exec(raceSql);
await db.exec(raceSql);
// The free-value guard replaced the listed-value one in 20261219040000, so
// `recordanyvalue` must open THAT check too, or the newer function puts back
// what the mutation took out of the older one.
if (MUT === 'recordanyvalue') {
  const guard = '      if not public.silo_action_record_write_value_ok(v_action.capability, v_value) then';
  assert.ok(freeSql.includes(guard), 'recordanyvalue: 20261219040000 no longer carries the value check');
  freeSql = freeSql.split(guard).join('      if false then');
}
if (MUT === 'typedanydate') {
  const from = "    return to_char(v_d, 'YYYY-MM-DD') = p_value and v_d between date '2000-01-01' and date '2100-12-31';";
  assert.ok(freeSql.includes(from), 'typedanydate is stale');
  freeSql = freeSql.split(from).join('    return true;');
}
if (MUT === 'typedtextlong') {
  const from = "    return length(p_value) <= coalesce((v_rw->>'max_length')::int, 1000)";
  assert.ok(freeSql.includes(from), 'typedtextlong is stale');
  freeSql = freeSql.split(from).join('    return true');
}
await db.exec(freeSql);
await db.exec(freeSql);

// SUPABASE'S DEFAULT PRIVILEGES AGAIN, for the target rows. 20261207180000
// granted the browser the six columns it fills in and left the schema default
// standing, so on production `anon` and `authenticated` held table-wide INSERT
// and UPDATE -- `was` and `becomes` with them -- until 20261207203000. PGlite
// has no such default, so the wide grants are made here and the assertion is
// about the migration taking them away rather than about PGlite never having
// given them.
await db.exec(`grant all on public.silo_action_request_targets to authenticated, anon;
grant all on public.silo_action_requests to authenticated, anon;`);

let grantSql = await readFile(new URL('../../supabase/migrations/20261207203000_silo_action_targets_grants.sql', import.meta.url), 'utf8');
if (MUT === 'keeptargetgrants') {
  // The revoke of the target rows, removed: the browser keeps the schema
  // default on `was` and `becomes`, so only the absence of an UPDATE policy
  // stands between somebody and a forged undo.
  grantSql = grantSql.split('revoke all on public.silo_action_request_targets from authenticated;').join('');
}
if (MUT === 'keeptargetgrants') {
  assert.ok(!grantSql.includes('revoke all on public.silo_action_request_targets from authenticated;'),
    'mutation keeptargetgrants changed nothing -- its pattern is stale, so it is testing nothing');
}
await db.exec(grantSql);
await db.exec(grantSql);

// 20261208020000: expiry gets a writer. Before it, nothing ever moved a card
// off `proposed`, and both one-open-card indexes count a card as open by
// STATUS alone -- so a card that died hours ago held the slot forever and the
// same ask could never be raised again by ANYONE in that workspace. Measured
// on production 2026-12-08: every open card in the system (2 of 2) was already
// past its deadline.
let expireSql = await readFile(new URL('../../supabase/migrations/20261208020000_silo_action_expire_overdue.sql', import.meta.url), 'utf8');
const expireMutate = (from, to) => {
  assert.ok(expireSql.includes(from), `mutation ${MUT}: pattern not found in 20261208020000`);
  expireSql = expireSql.split(from).join(to);
};
switch (MUT) {
  // The sweep is SECURITY DEFINER, so its WHERE clause is the whole boundary.
  // Each of these removes one line of it.
  case 'expireanycompany': expireMutate('     where company_entity_id = public.active_company_id()', '     where true'); break;
  case 'expirelive': expireMutate('       and expires_at < now()', '       and true'); break;
  case 'expireinflight': expireMutate("       and status = 'proposed'", "       and status <> 'expired'"); break;
  case 'expireanon': expireMutate('revoke all on function public.silo_action_expire_overdue() from anon;',
    'grant execute on function public.silo_action_expire_overdue() to anon;'); break;
}
await db.exec(expireSql);
await db.exec(expireSql);

// One connection per company, saved through the RPC the page uses.
await as(UA, A);
const saved = await one(`select public.silo_mcp_connection_save(null, 'Mailbox', 'https://mcp.example.com/mail',
  array['search_threads','send_message'], array['send_message'], 'secret-token', true) as id`);
await as(UB, B);
const theirs = await one(`select public.silo_mcp_connection_save(null, 'Theirs', 'https://mcp.example.com/other',
  array['x'], array[]::text[], 'other-token', true) as id`);

// Stubs for what the routines migration leans on and this fixture does not
// have: the workspace-admin test, the company's zone, and the cron manifest.
await asSuper();
await db.exec(`
create or replace function public.is_entity_admin(p_entity_id uuid) returns boolean
  language sql stable as $$ select auth.uid() = '${UC}'::uuid and p_entity_id = '${A}'::uuid $$;
create or replace function public.silo_company_timezone(p_company_entity_id uuid) returns text
  language sql stable as $$ select 'America/Los_Angeles'::text $$;
create table if not exists public.test_cron_calls (
  id serial primary key, job_key text, outcome text, steps integer, detail jsonb);
create or replace function public.silo_cron_define(p_job_key text, p_purpose text, p_schedule text,
    p_command text, p_overdue_minutes integer) returns void language plpgsql as $$
  begin insert into public.test_cron_calls (job_key, outcome, detail)
    values (p_job_key, 'defined', jsonb_build_object('schedule', p_schedule, 'command', p_command)); end $$;
create or replace function public.silo_cron_run_start(p_job_key text) returns uuid
  language sql as $$ select '99999999-0000-4000-8000-000000000001'::uuid $$;
create or replace function public.silo_cron_run_finish(p_run uuid, p_outcome text,
    p_steps integer default 0, p_detail jsonb default '{}'::jsonb) returns void language plpgsql as $$
  begin insert into public.test_cron_calls (job_key, outcome, steps, detail)
    values ('silo_routines_due', p_outcome, p_steps, p_detail); end $$;
`);

let routineSql = await readFile(new URL('../../supabase/migrations/20261208230000_silo_routines.sql', import.meta.url), 'utf8');
const routineMutate = (from, to) => {
  assert.ok(routineSql.includes(from), `mutation ${MUT}: pattern not found in 20261208230000`);
  routineSql = routineSql.split(from).join(to);
};
switch (MUT) {
  // ALSO the four `expire*` mutations, whose patterns are in the switch over
  // 20261208020000 above. THE SWEEP'S BODY MOVED into
  // silo_action_expire_overdue_for here (20261208230000), and this suite now
  // loads this migration before the first test rather than halfway down, so
  // mutating the older file alone is overwritten and proves nothing -- exactly
  // what CI caught. This is also what production runs, so this is the copy
  // that has to be defended.
  case 'expireanycompany': routineMutate('     where company_entity_id = p_company', '     where true'); break;
  case 'expirelive': routineMutate('       and expires_at < now()', '       and true'); break;
  case 'expireinflight': routineMutate("       and status = 'proposed'", "       and status <> 'expired'"); break;
  case 'expireanon': routineMutate('revoke all on function public.silo_action_expire_overdue() from anon;',
    'grant execute on function public.silo_action_expire_overdue() to anon;'); break;
  // The save path stops caring whose card it is.
  case 'routineanycompany': routineMutate(`  if v_card.company_entity_id is distinct from public.active_company_id()
     or v_card.requested_by is distinct from v_user then`, '  if false then'); break;
  // The lease: the claim stops being a compare-and-swap, so two passes in one
  // minute both raise.
  case 'routinenolease': routineMutate(`       set next_run_at = public.silo_routine_next_run_at(s.cadence_preset, s.timezone, v_now),
           last_run_at = case when due.was_due is null then s.last_run_at else v_now end,`,
    `       set next_run_at = s.next_run_at,
           last_run_at = case when due.was_due is null then s.last_run_at else v_now end,`); break;
  // A card already waiting no longer stops a firing.
  case 'routineopenignored': routineMutate("        if v_open then v_reason := 'card_waiting'; end if;", '        if false then null; end if;'); break;
  // A record already holding the value gets a card anyway.
  case 'routinealreadyset': routineMutate("        elsif v_holds is not distinct from (r.detail->>'becomes') then\n          v_reason := 'already_set';", '        elsif false then\n          null;'); break;
  // The owner's authority stops being re-asked at firing time.
  case 'routineauthority': routineMutate(`      if v_reason is null and public.silo_action_authority_ok(
           r.created_by, r.company_entity_id, r.capability, r.target_id, r.connection_id) is not true then`,
    '      if false then'); break;
  // The browser may write the tables after all -- which means the slot.
  case 'routineclientwrites': routineMutate('revoke insert, update, delete on table public.silo_routines from authenticated;',
    'grant insert, update, delete on table public.silo_routines to authenticated;'); break;
  // The ceiling stops counting.
  case 'routineceiling': routineMutate('        if v_today >= r.max_firings_per_day then', '        if false then'); break;
  // A card nobody ever pressed may be kept as a routine.
  case 'routineunsettled': routineMutate("  if v_card.status not in ('done', 'partial') then", '  if false then'); break;
  // The cadence math loses its day offset: every answer is today, not the
  // next slot. Only the parity test sees this.
  case 'routinecadencesql': routineMutate('      v_cand := ((v_day + n) + make_interval(hours => v_hour, mins => v_minute)) at time zone v_tz;',
    '      v_cand := ((v_day + 0) + make_interval(hours => v_hour, mins => v_minute)) at time zone v_tz;'); break;
  // The firing is callable by anybody signed in.
  case 'routineraisegrant': routineMutate('revoke all on function public.silo_routines_raise_due(integer) from public, anon, authenticated;',
    'grant execute on function public.silo_routines_raise_due(integer) to authenticated;'); break;
  // The authority probe is handed to every signed-in person, which is a
  // cross-workspace oracle (review cycle 1 of PR #1625).
  case 'routineauthoritygrant': routineMutate(`revoke all on function public.silo_action_authority_ok(uuid, uuid, text, uuid, uuid)
  from public, anon, authenticated;`,
    'grant execute on function public.silo_action_authority_ok(uuid, uuid, text, uuid, uuid) to authenticated;'); break;
}
await db.exec(routineSql);
await db.exec(routineSql);

// ROUTINES BECOME RULES (20261209190000). A clock routine now carries a
// FINDER and no record, which a CHECK enforces; keeping one card is a pin.
let rulesSql = await readFile(new URL('../../supabase/migrations/20261209190000_silo_routine_rules.sql', import.meta.url), 'utf8');
const rulesMutate = (from, to) => {
  assert.ok(rulesSql.includes(from), `mutation ${MUT}: pattern not found in 20261209190000`);
  rulesSql = rulesSql.split(from).join(to);
};
switch (MUT) {
  // ALSO `anyauthority`, whose pattern is in the contract switch above. THE
  // ONE AUTHORITY CASE now lives in silo_action_authority_ok, which this
  // migration recreates, so mutating the contract copy alone is silently put
  // back -- the trap /mutation-harness-later-migration-restores.md records,
  // and the reason CI caught this one rather than a person. An authority
  // nobody has written a gate for must answer null (refuse), never true.
  case 'anyauthority': rulesMutate(`           when 'local_only'           then true
           else null`, `           when 'local_only'           then true
           else true`); break;
  // ALSO `unknownretry`: this migration recreates silo_action_approve whole,
  // so the lost-reply state it leans on is in TWO files now and mutating the
  // older one alone is put back. (Both of these were found by CI, which is the
  // harness doing its job -- it is the only thing that checks every mutation
  // still fails.)
  case 'unknownretry': rulesMutate("  if v_row.status = 'unknown' then", '  if false then'); break;
  // ALSO `batchhalfapproved`: the per-record refusal is inside the
  // silo_action_approve this migration recreates.
  case 'batchhalfapproved': rulesMutate(`      if v_ok is not true then
        raise exception 'not_permitted: you may not act on % in SILO, so this card cannot be approved. Take it off the card and press again.',`,
    `      if false then
        raise exception 'not_permitted: you may not act on % in SILO, so this card cannot be approved. Take it off the card and press again.',`); break;
  // A clock routine may be locked to one record again.
  case 'rulelockedtoitem': rulesMutate(`  add constraint silo_routines_clock_is_a_rule check (
    (firing = 'clock' and finder_key is not null and target_id is null and target_table is null)
    or (firing = 'manual' and finder_key is null and finder_param is null)
  );`, '  add constraint silo_routines_clock_is_a_rule check (true);'); break;
  // The dedupe goes: a rule asks about the same records every morning.
  case 'rulenodedupe': rulesMutate('  if p_exclude_routine is not null then', '  if false then'); break;
  // THE ORDER of the dedupe (review cycle 1 of this PR): the records already
  // asked about come off AFTER the bounded read instead of inside it, so once
  // the oldest 500 matches have been dealt with the 501st is outside every
  // scan and the rule says `already_raised` for ever while looking healthy.
  case 'rulededupeafterlimit':
    rulesMutate(`                  from public.silo_routine_find(
                         r.finder_key, r.company_entity_id, r.finder_param, 500, r.id) x) f;`,
      `                  from public.silo_routine_find(
                         r.finder_key, r.company_entity_id, r.finder_param, 500) x
                 where not exists (select 1 from public.silo_routine_record_runs rr
                                    where rr.routine_id = r.id and rr.target_id = x.id)
                   and not exists (select 1 from public.silo_action_request_targets t
                                    where t.company_entity_id = r.company_entity_id
                                      and t.capability = r.capability
                                      and t.target_table = v_cap.target_table
                                      and t.target_id = x.id and t.status = 'pending')) f;`); break;
  // THE SAME ORDER, one layer along (review cycle 2): the pending-card rule
  // comes off after the bound, so 500 records on cards somebody else raised
  // hide the record behind them.
  case 'rulependingafterlimit':
    rulesMutate(`                  from public.silo_routine_find(
                         r.finder_key, r.company_entity_id, r.finder_param, 500, r.id) x) f;`,
      `                  from public.silo_routine_find(
                         r.finder_key, r.company_entity_id, r.finder_param, 500, r.id, false) x
                 where not exists (select 1 from public.silo_action_request_targets t
                                    where t.company_entity_id = r.company_entity_id
                                      and t.capability = r.capability
                                      and t.target_table = v_cap.target_table
                                      and t.target_id = x.id and t.status = 'pending')) f;`); break;
  // A date rule reads the DATABASE day again (review cycle 1 of this PR): the
  // clock session is UTC, so a workspace behind UTC gets its card a local day
  // early.
  case 'ruledbday':
    rulesMutate(`       and t.ends_on < ((now() at time zone public.silo_company_timezone($1))::date - make_interval(days => $2))`,
      '       and t.ends_on < (current_date - make_interval(days => $2))');
    rulesMutate(`       and b.eta < ((now() at time zone public.silo_company_timezone($1))::date - make_interval(days => $2))`,
      '       and b.eta < (current_date - make_interval(days => $2))'); break;
  // The lease: the claim stops advancing the slot, so two passes both raise.
  case 'rulenolease': rulesMutate(`       set next_run_at = public.silo_routine_next_run_at(s.cadence_preset, s.timezone, v_now),
           last_run_at = case when due.was_due is null then s.last_run_at else v_now end,`,
    `       set next_run_at = s.next_run_at,
           last_run_at = case when due.was_due is null then s.last_run_at else v_now end,`); break;
  // The cap stops applying to the card, so one press could carry any number.
  case 'rulenocap': rulesMutate(`         order by t.ord
         limit v_cap_rows`, '         order by t.ord'); break;
  // The owner's authority stops being asked per record, so a card can hold a
  // record they may not move -- which refuses the whole card at the press.
  case 'ruleauthorityperrecord': rulesMutate(`         where public.silo_action_authority_ok(
                 r.created_by, r.company_entity_id, r.capability,
                 (e->>'id')::uuid, null) is true;`, '         where true;'); break;
  // A step the workspace has withdrawn is raised anyway.
  case 'rulevaluenotoffered': rulesMutate(`      if v_reason is null and not public.silo_routine_value_offered(
           r.company_entity_id, r.capability, r.detail->>'becomes') then`, '      if false then'); break;
  // The ceiling stops counting.
  case 'ruleceiling': rulesMutate('        if v_today >= r.max_firings_per_day then', '        if false then'); break;
  // An owner who can no longer act here keeps the routine running.
  case 'ruleownergone': rulesMutate(`      if v_reason is null and not public.silo_routine_owner_active(r.created_by, r.company_entity_id) then`,
    '      if false then'); break;
  // The firing is callable by anybody signed in.
  case 'ruleraisegrant': rulesMutate('revoke all on function public.silo_routines_raise_due(integer) from public, anon, authenticated;',
    'grant execute on function public.silo_routines_raise_due(integer) to authenticated;'); break;
  // The authority probe is handed to every signed-in person: a cross-workspace
  // oracle (review cycle 1 of PR #1625, and the reason it is server-only).
  case 'ruleauthoritygrant': rulesMutate(`revoke all on function public.silo_action_authority_ok(uuid, uuid, text, uuid, uuid)
  from public, anon, authenticated;`,
    'grant execute on function public.silo_action_authority_ok(uuid, uuid, text, uuid, uuid) to authenticated;'); break;
  // The finder runner is handed to clients: a person could run any stored
  // rule's SQL against any company id they can name.
  case 'rulefindergrant': rulesMutate('revoke all on function public.silo_routine_find(text, uuid, integer, integer, uuid, boolean) from public, anon, authenticated;',
    'grant execute on function public.silo_routine_find(text, uuid, integer, integer, uuid, boolean) to authenticated;'); break;
  // A person may write a finder -- which is writing SQL that runs inside a
  // definer function with the clock's privileges.
  case 'rulefinderwrites': rulesMutate('revoke insert, update, delete on table public.silo_routine_finders from authenticated;',
    'grant insert, update, delete on table public.silo_routine_finders to authenticated;'); break;
  // A finder no longer has to scope itself by company, which in a definer
  // function is the tenant boundary itself.
  case 'rulefinderunscoped': rulesMutate("    and position('company_entity_id = $1' in query) > 0\n", ''); break;
  // Keeping one card on a clock is allowed again, so a routine replays one
  // record for ever -- the thing Blake said must not be possible.
  case 'rulepinclock': rulesMutate(`  if v_firing = 'clock' or coalesce(btrim(coalesce(p_cadence, '')), '') <> '' then`,
    '  if false then'); break;
  // The payment-request declaration goes back to the column that does not
  // exist, which is the fault this migration corrects.
  case 'ruledeclaration': rulesMutate(`         'column', 'workflow_status',
         'find_by', 'invoice_number',`, `         'column', 'status',
         'find_by', 'invoice_number',`); break;
  // Approve goes back to holding its own authority CASE -- the duplication
  // that made adding an authority a three-place edit. The copy it gets back is
  // the OLD one, which does not know work_record_edit, so a card declared with
  // it could be raised by the clock and never approved.
  case 'ruleapprovecase': rulesMutate(`    v_ok := public.silo_action_authority_ok(
              v_user, v_company, v_row.capability, v_row.target_id, v_row.connection_id);`,
    `    v_ok := case v_cap.authority
              when 'po_status'  then public.silo_api_may_set_po_status(v_user, v_company, v_row.target_id)
              when 'task_edit'  then public.silo_action_may_create_tracker_issue(v_user, v_company, v_row.target_id)
              when 'payment_request_edit' then public.silo_action_may_edit_payment_request(v_user, v_company, v_row.target_id)
              when 'connection_write' then public.silo_action_may_call_connection_tool(v_user, v_company, v_row.connection_id)
              when 'local_only' then true
              else null
            end;`); break;
  default: break;
}
await db.exec(rulesSql);
await db.exec(rulesSql);

// MORE RULES, AND ONLY THE HONEST ONES (20261210030000). Two capabilities and
// three finders, all data. Run twice, because every one of these files has to
// be idempotent: the applier sends a file once, but a rebuild through
// post_merge.d sends it again.
let widerSql = await readFile(new URL('../../supabase/migrations/20261210030000_silo_routine_rules_wider.sql', import.meta.url), 'utf8');
const widerMutate = (from, to) => {
  assert.ok(widerSql.includes(from), `mutation ${MUT}: pattern not found in 20261210030000`);
  widerSql = widerSql.split(from).join(to);
};
switch (MUT) {
  // A card offers a value the table's own CHECK refuses, so pressing it could
  // only ever fail.
  case 'adidealive': widerMutate(`       jsonb_build_object('value', 'retired',       'label', 'Retired')))),`,
    `       jsonb_build_object('value', 'retired',       'label', 'Retired'),
       jsonb_build_object('value', 'live',          'label', 'Live')))),`); break;
  // A date rule reads the DATABASE's day, so it fires a local day early for
  // every workspace behind UTC.
  case 'launchfinderday': widerMutate(
    `       and l.launch_date <= ((now() at time zone public.silo_company_timezone($1))::date + make_interval(days => $2))`,
    `       and l.launch_date <= (current_date + make_interval(days => $2))`); break;
  // The booking rule picks up containers that are already moving, so it would
  // mark an in-transit container delayed.
  case 'bookingfinderstatus': widerMutate(`       and b.status = ''Booked''
       and b.eta is not null
       and b.eta <`, `       and b.status is not null
       and b.eta is not null
       and b.eta <`); break;
  // REVIEW CYCLE 1 OF THIS PR: the rule read "with N days to go", so a
  // container whose arrival is a week away -- and which may be sailing
  // tomorrow -- would have been offered as Delayed. Nothing about a future ETA
  // says anything is late.
  case 'bookingfuture': widerMutate(
    `       and b.eta < ((now() at time zone public.silo_company_timezone($1))::date - make_interval(days => $2))`,
    `       and b.eta <= ((now() at time zone public.silo_company_timezone($1))::date + make_interval(days => $2))`); break;
  default: break;
}
await db.exec(widerSql);
await db.exec(widerSql);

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

// ---- N: the capability contract (20261205150000) -------------------------

// Every capability an action can carry is a ROW, so a second kind of write is
// data plus a registry entry rather than a branch in the shared path.
await test('N: a capability is a row, and an action cannot name one that is not there', async () => {
  await asSuper();
  const caps = await rows('select capability, authority, proof_kind from public.silo_action_capabilities order by capability');
  assert.deepEqual(caps.map(r => r.capability).sort(),
    ['create_tracker_issue', 'file_invoice_as_payment_request', 'send_po_email',
      // 20261207060000: a card for any switched-on tool, and the three SILO
      // records a chat card may move.
      'call_connected_tool', 'set_payment_request_state', 'set_po_status', 'set_task_stage',
      // 20261209190000: four more pages people work in, each one a row on the
      // same machinery and nothing else.
      'set_request_status', 'set_concept_status', 'set_marketing_test_status',
      'set_booking_status',
      // 20261210030000: two more, and the list is deliberately shorter than
      // the candidates -- a queue whose next step is an RPC, or whose rows a
      // vendor sync overwrites, is not a capability yet.
      'set_ad_idea_status', 'set_launch_status'].sort());
  assert.equal(caps.find(r => r.capability === 'send_po_email').authority, 'po_status',
    'the capability that shipped keeps the authority it shipped with');

  await asService();
  const refused = await fails(`insert into public.silo_action_requests
    (company_entity_id, capability, title, requested_by) values ($1, 'do_anything', 'x', $2)`, [A, UA]);
  assert.ok(refused && /foreign key|violates/i.test(refused),
    'an action may only name a capability SILO declared');
});

// The authority is looked up, not branched on -- and a capability whose
// authority the function does not recognise is REFUSED. Fail closed, because
// the alternative is a new row quietly granting itself to everybody.
await test('N: the approval checks the authority the capability declares', async () => {
  await as(UA, A);
  const mine = await one(`insert into public.silo_action_requests
    (company_entity_id, capability, title, target_table, target_id, requested_by)
    values ($1, 'create_tracker_issue', 'Create a task', 'launch_tasks', $2, $3) returning id`,
  [A, 'dddddddd-0000-4000-8000-000000000001', UA]);
  const ok = await one('select public.silo_action_approve($1) as out', [mine.id]);
  assert.equal(ok.out.status, 'approved', 'the person who owns the task may approve it');

  // A private task somebody else owns is not theirs to push out of SILO.
  const priv = await one(`insert into public.silo_action_requests
    (company_entity_id, capability, title, target_table, target_id, requested_by)
    values ($1, 'create_tracker_issue', 'Create the private one', 'launch_tasks', $2, $3) returning id`,
  [A, 'dddddddd-0000-4000-8000-000000000002', UA]);
  const denied = await fails('select public.silo_action_approve($1)', [priv.id]);
  assert.ok(denied && /not_permitted/.test(denied), "a colleague's private task is not approvable");
});

await test('N: a capability whose authority nobody checks is refused, not waved through', async () => {
  await asSuper();
  // The CHECK keeps an unknown authority out of the table; this takes the
  // CHECK off, because the point is that the FUNCTION fails closed on its own.
  await db.exec(`alter table public.silo_action_capabilities drop constraint silo_action_capabilities_authority_check;
    insert into public.silo_action_capabilities (capability, noun, authority, target_table, proof_kind)
    values ('mystery_write', 'mystery', 'nobody_knows', 'launch_tasks', 'record')`);
  await as(UA, A);
  const row = await one(`insert into public.silo_action_requests
    (company_entity_id, capability, title, target_table, target_id, requested_by)
    values ($1, 'mystery_write', 'Do the mystery', 'launch_tasks', $2, $3) returning id`,
  [A, 'dddddddd-0000-4000-8000-000000000003', UA]);
  const denied = await fails('select public.silo_action_approve($1)', [row.id]);
  assert.ok(denied && /authority_unknown/.test(denied),
    'an authority the approval path does not know must refuse, never default to yes');
  await asSuper();
  await db.exec(`delete from public.silo_action_requests where capability = 'mystery_write';
    delete from public.silo_action_capabilities where capability = 'mystery_write';
    alter table public.silo_action_capabilities add constraint silo_action_capabilities_authority_check
      check (authority in ('po_status', 'task_edit', 'local_only', 'payment_request_edit', 'connection_write', 'work_record_edit'))`);
});

// The state the whole PR exists for: an attempt whose outcome nobody knows is
// recorded as unknown, and approving it again is refused BY NAME.
await test('N: an unknown outcome is a state, and it cannot be approved again', async () => {
  await as(UA, A);
  const action = await one(`insert into public.silo_action_requests
    (company_entity_id, capability, title, target_table, target_id, requested_by)
    values ($1, 'create_tracker_issue', 'Create another task', 'launch_tasks', $2, $3) returning id`,
  [A, 'dddddddd-0000-4000-8000-000000000004', UA]);
  await db.query('select public.silo_action_approve($1)', [action.id]);

  await asService();
  const started = await one(`select public.silo_action_run_start($1, $2, null, 'create_issue', $3) as out`,
    [A, action.id, `action:${action.id}`]);
  const settled = await one(`select public.silo_action_run_settle($1, 'unknown', null, 'not confirmed either way') as out`,
    [started.out.run_id]);
  assert.equal(settled.out.action_status, 'unknown');

  const row = await one('select status, settled_at, error from public.silo_action_requests where id = $1', [action.id]);
  assert.equal(row.status, 'unknown', 'not failed: SILO does not know that nothing happened');
  assert.ok(row.settled_at, 'an unknown has STOPPED, so it is settled');

  await as(UA, A);
  const denied = await fails('select public.silo_action_approve($1)', [action.id]);
  assert.ok(denied && /outcome_unknown/.test(denied),
    'the one thing that must not happen is a second attempt');
  // And the state is still unknown afterwards -- a refused approval changes
  // nothing.
  await asSuper();
  const after = await one('select status from public.silo_action_requests where id = $1', [action.id]);
  assert.equal(after.status, 'unknown');

  // Recovery: a read found the record, so the action is done and the link is
  // on it, marked as recovered.
  await asService();
  const recovered = await one(`select public.silo_action_recover_unknown($1, 'SILO-ABCDEF123456',
    'https://tracker.example/ISSUE-7', 'ISSUE-7', 'https://tracker.example/ISSUE-7') as out`, [action.id]);
  assert.equal(recovered.out.status, 'done');
  const ext = await one('select external_id, external_url, recovered, marker from public.silo_action_external_records where action_request_id = $1', [action.id]);
  assert.equal(ext.external_url, 'https://tracker.example/ISSUE-7');
  assert.equal(ext.recovered, true);
  const run = await one('select outcome, evidence from public.silo_action_runs where action_request_id = $1', [action.id]);
  assert.equal(run.outcome, 'ok');
  assert.equal(run.evidence, 'https://tracker.example/ISSUE-7');

  // Twice is not twice: the action is no longer unknown, so there is nothing
  // to recover.
  const again = await fails(`select public.silo_action_recover_unknown($1, 'SILO-ABCDEF123456', 'x', 'y', null)`, [action.id]);
  assert.ok(again && /not_unknown/.test(again));
});

await test('N: recovery cannot turn a refusal or a failure into a success', async () => {
  await as(UA, A);
  const action = await one(`insert into public.silo_action_requests
    (company_entity_id, capability, title, target_table, target_id, requested_by)
    values ($1, 'create_tracker_issue', 'One that fails', 'launch_tasks', $2, $3) returning id`,
  [A, 'dddddddd-0000-4000-8000-000000000005', UA]);
  await db.query('select public.silo_action_approve($1)', [action.id]);
  await asService();
  const started = await one(`select public.silo_action_run_start($1, $2, null, 'create_issue', $3) as out`,
    [A, action.id, `action:${action.id}`]);
  await db.query(`select public.silo_action_run_settle($1, 'refused', null, 'the server said no')`, [started.out.run_id]);

  const denied = await fails(`select public.silo_action_recover_unknown($1, 'SILO-ABCDEF123456', 'e', 'id', null)`, [action.id]);
  assert.ok(denied && /not_unknown/.test(denied), 'a refusal is a fact, and recovery may not rewrite it');
  const row = await one('select status from public.silo_action_requests where id = $1', [action.id]);
  assert.equal(row.status, 'failed');
});

await test('N: a recovery with nothing to point at is refused', async () => {
  await as(UA, A);
  const action = await one(`insert into public.silo_action_requests
    (company_entity_id, capability, title, target_table, target_id, requested_by)
    values ($1, 'create_tracker_issue', 'Nothing to point at', 'launch_tasks', $2, $3) returning id`,
  [A, 'dddddddd-0000-4000-8000-000000000006', UA]);
  await db.query('select public.silo_action_approve($1)', [action.id]);
  await asService();
  const started = await one(`select public.silo_action_run_start($1, $2, null, 'create_issue', $3) as out`,
    [A, action.id, `action:${action.id}`]);
  await db.query(`select public.silo_action_run_settle($1, 'unknown', null, 'lost')`, [started.out.run_id]);
  const denied = await fails(`select public.silo_action_recover_unknown($1, 'SILO-ABCDEF123456', 'e', null, null)`, [action.id]);
  assert.ok(denied && /nothing_to_record/.test(denied));
});

// Resolving an unknown is the runner's alone. A browser that could call it
// could mark anything done.
await test('N: only the runner can record or recover a record', async () => {
  await asSuper();
  for (const fn of ['public.silo_action_recover_unknown(uuid, text, text, text, text)',
    'public.silo_action_record_external(uuid, text, text, text, boolean)']) {
    for (const role of ['authenticated', 'anon']) {
      const priv = await one('select has_function_privilege($1, $2, $3) as yes', [role, fn, 'execute']);
      assert.equal(priv.yes, false, `${role} must not call ${fn}`);
    }
    const svc = await one('select has_function_privilege($1, $2, $3) as yes', ['service_role', fn, 'execute']);
    assert.equal(svc.yes, true, `the runner must be able to call ${fn}`);
  }
  // And the record itself is readable by the workspace, not writable by it.
  await as(UA, A);
  const denied = await fails(`insert into public.silo_action_external_records
    (company_entity_id, action_request_id, marker, external_id)
    select $1, id, 'SILO-DEADBEEF1234', 'made-up' from public.silo_action_requests limit 1`, [A]);
  assert.ok(denied && /permission denied/i.test(denied), 'a browser may not claim SILO created something');
});

// The generic home for a required argument SILO must not invent.
await test('N: a tool default is kept per tool, and is not a credential store', async () => {
  await as(UA, A);
  const changed = await one(`select public.silo_mcp_connection_set_tool_default($1, 'send_message', 'teamId', 'TEAM-1') as yes`, [saved.id]);
  assert.equal(changed.yes, true);
  const mine = await one('select tool_defaults from public.silo_mcp_connection_defaults_v where id = $1', [saved.id]);
  assert.deepEqual(mine.tool_defaults, { send_message: { teamId: 'TEAM-1' } });
  // Setting the same value again changes nothing, and says so.
  const twice = await one(`select public.silo_mcp_connection_set_tool_default($1, 'send_message', 'teamId', 'TEAM-1') as yes`, [saved.id]);
  assert.equal(twice.yes, false);

  // A credential does not live in a column the person can read back.
  for (const property of ['api_key', 'authToken', 'client_secret', 'Authorization']) {
    const denied = await fails(`select public.silo_mcp_connection_set_tool_default($1, 'send_message', $2, 'x')`, [saved.id, property]);
    assert.ok(denied && /not_a_credential_store/.test(denied), `${property} must be refused`);
  }
  // A tool nobody allowed has no defaults to keep.
  const unknownTool = await fails(`select public.silo_mcp_connection_set_tool_default($1, 'drop_everything', 'teamId', 'x')`, [saved.id]);
  assert.ok(unknownTool && /tool_not_allowed/.test(unknownTool));
  // Nor is it a place to put arbitrary text under an arbitrary name.
  const badName = await fails(`select public.silo_mcp_connection_set_tool_default($1, 'send_message', 'team id; drop', 'x')`, [saved.id]);
  assert.ok(badName && /property_invalid/.test(badName));

  // Somebody else's connection, and another workspace, see and change nothing.
  await as(UC, A);
  const colleague = await fails(`select public.silo_mcp_connection_set_tool_default($1, 'send_message', 'teamId', 'THEIRS')`, [saved.id]);
  assert.ok(colleague && /not_permitted/.test(colleague));
  await as(UB, B);
  const theirs = await rows('select id from public.silo_mcp_connection_defaults_v where id = $1', [saved.id]);
  assert.equal(theirs.length, 0);
  await asSuper();
  const def = await one(`select pg_get_viewdef('public.silo_mcp_connection_defaults_v'::regclass) as def`);
  assert.ok(!def.def.includes('auth_token'), 'the credential is not in it');
});

// A workspace nobody switched on cannot keep defaults either, even calling the
// RPC directly -- the same rule as every other door in this feature.
await test('N: the pilot gate guards the tool-default RPC too', async () => {
  await as(UD, C);
  const denied = await fails(`select public.silo_mcp_connection_set_tool_default($1, 'send_message', 'teamId', 'x')`, [saved.id]);
  assert.ok(denied && /actions_disabled/.test(denied));
});

// The schema check itself, run rather than eyeballed. Two things are being
// proved: that it answers ok once the migrations are applied, and that it
// PARSES on a database without these objects -- a `'public.x'::regclass`
// literal resolves at plan time, so a branch that never runs still aborts the
// whole query (which is how three earlier checks turned a clean database red).
await test('N: the verify_v2_schema check for the contract answers ok, and skips where absent', async () => {
  const verify = await readFile(new URL('../../supabase/verify_v2_schema.sql', import.meta.url), 'utf8');
  const marker = '-- The capability contract (20261205150000)';
  assert.ok(verify.includes(marker), 'the check is in verify_v2_schema.sql');
  // Not split on ';' -- a message in the CASE contains one.
  const from = verify.slice(verify.indexOf(marker));
  const sqlBlock = from.slice(0, from.indexOf('\n  end as status;') + '\n  end as status;'.length);
  assert.ok(!/::regclass|::regprocedure/.test(sqlBlock),
    'no plan-time regclass literal: it would abort the whole file on a database without these objects');

  await asSuper();
  const here = await one(sqlBlock);
  assert.equal(here.status, 'ok', `the applied schema should pass its own check, got: ${here.status}`);

  // The same statement on a database that has none of it: skip, not an error.
  const bare = new PGlite();
  await bare.exec(`create schema if not exists public;
    create or replace function public.active_company_id() returns uuid language sql stable as $$ select null::uuid $$;`);
  const away = await bare.query(sqlBlock);
  assert.equal(away.rows[0].status, 'skip — Ask SILO actions not present');

  // And the state production is really in between the merge and the apply:
  // the feature is there, this migration is not. That must read MISSING, not
  // abort -- an abort takes every other check in the file with it.
  await bare.exec('create table public.silo_action_requests (id uuid primary key, capability text)');
  const owed = await bare.query(sqlBlock);
  assert.match(owed.rows[0].status, /^MISSING — run 20261205150000/);
  await bare.close();
});

// Asking AGAIN is the other door into a duplicate. Replaying the approval is
// refused by name; a person simply asking for the same thing while the first
// attempt sits unknown would be handed a fresh proposal, and its Create button
// would point at a record that may already exist. The runner answers such an
// ask with the original attempt; this index is the backstop under that.
await test('N: an unknown attempt blocks a second proposal for the same thing', async () => {
  const TARGET = 'dddddddd-0000-4000-8000-000000000007';
  await as(UA, A);
  const first = await one(`insert into public.silo_action_requests
    (company_entity_id, capability, title, target_table, target_id, requested_by)
    values ($1, 'create_tracker_issue', 'Create the one that goes quiet', 'launch_tasks', $2, $3) returning id`,
  [A, TARGET, UA]);
  await db.query('select public.silo_action_approve($1)', [first.id]);
  await asService();
  const started = await one(`select public.silo_action_run_start($1, $2, null, 'create_issue', $3) as out`,
    [A, first.id, `action:${first.id}`]);
  await db.query(`select public.silo_action_run_settle($1, 'unknown', null, 'lost')`, [started.out.run_id]);

  await as(UA, A);
  const refused = await fails(`insert into public.silo_action_requests
    (company_entity_id, capability, title, target_table, target_id, requested_by)
    values ($1, 'create_tracker_issue', 'Create it again', 'launch_tasks', $2, $3)`,
  [A, TARGET, UA]);
  assert.ok(refused && /one_open_per_target|duplicate key/i.test(refused),
    'a second open proposal for a target whose outcome is unknown must not exist');

  // A RESOLVED one does not block the next ask: once the record is recovered,
  // asking again is a legitimate new action.
  await asService();
  await db.query(`select public.silo_action_recover_unknown($1, 'SILO-ABCDEF123456',
    'https://tracker.example/ISSUE-9', 'ISSUE-9', 'https://tracker.example/ISSUE-9')`, [first.id]);
  await as(UA, A);
  const allowed = await one(`insert into public.silo_action_requests
    (company_entity_id, capability, title, target_table, target_id, requested_by)
    values ($1, 'create_tracker_issue', 'A genuinely new ask', 'launch_tasks', $2, $3) returning id`,
  [A, TARGET, UA]);
  assert.ok(allowed.id, 'a resolved attempt does not block the next one');
});

// The default grant Supabase puts on every new table, taken back off the two
// that assert something about the world outside SILO. RLS already refused the
// write -- neither table has a write policy -- but a default grant is one
// policy away from being the only thing in the way, and the money tables in
// this database (affiliate_autopay_runs, billing_usage_settings) do not keep
// theirs either. 20261205160000, written after reading production.
await test('N: the browser keeps SELECT on the new tables and nothing else', async () => {
  await asSuper();
  for (const table of ['public.silo_action_external_records', 'public.silo_action_capabilities']) {
    for (const privilege of ['insert', 'update', 'delete']) {
      const held = await one('select has_table_privilege($1, $2, $3) as yes', ['authenticated', table, privilege]);
      assert.equal(held.yes, false, `authenticated must not hold ${privilege} on ${table}`);
    }
    const read = await one('select has_table_privilege($1, $2, $3) as yes', ['authenticated', table, 'select']);
    assert.equal(read.yes, true, `the page reads ${table}`);
    for (const privilege of ['select', 'insert']) {
      const anon = await one('select has_table_privilege($1, $2, $3) as yes', ['anon', table, privilege]);
      assert.equal(anon.yes, false, `anon must not hold ${privilege} on ${table}`);
    }
  }

  // And the write a browser would actually attempt.
  await as(UA, A);
  const denied = await fails(`insert into public.silo_action_external_records
    (company_entity_id, action_request_id, marker, external_id)
    select $1, id, 'SILO-DEADBEEF1234', 'made-up' from public.silo_action_requests limit 1`, [A]);
  assert.ok(denied && /permission denied/i.test(denied),
    'refused by the GRANT now, not only by the absence of a policy');
  const capability = await fails(`insert into public.silo_action_capabilities
    (capability, noun, authority, proof_kind) values ('mine', 'mine', 'local_only', 'none')`);
  assert.ok(capability && /permission denied/i.test(capability),
    'nor may a browser declare a capability of its own');
});

// THE FOLLOW-UP CHANGE IN SILO (20261206004500). Blake, on the first live
// tracker issue: "Ask silo should have asked if something to change on task in
// silo. Then if user said yes make the change." Generalised at his direction --
// the record is whatever the action already acts on, not tasks and POs.
await test('N: the capability declares what may change, and only that changes', async () => {
  await asSuper();
  const declared = await one(`select follow_up from public.silo_action_capabilities where capability = 'create_tracker_issue'`);
  assert.equal(declared.follow_up.column, 'status');
  assert.ok(declared.follow_up.ask.length > 0, 'there is a question to put to the person');
  // in-progress with a HYPHEN, which is what v2/tasks.html writes. The
  // declaration said in_progress until 20261209190000 -- a value launch_tasks
  // has never held, so the follow-up could only ever have failed.
  assert.deepEqual(declared.follow_up.options.map(o => o.value), ['in-progress', 'done']);
  // The email already moves the purchase order as part of the send.
  const po = await one(`select follow_up from public.silo_action_capabilities where capability = 'send_po_email'`);
  assert.equal(po.follow_up, null);
});

await test('N: a yes makes the change, and SILO records it against the write', async () => {
  const target = 'dddddddd-0000-4000-8000-000000000015';
  await asSuper();
  const action = await one(`insert into public.silo_action_requests
      (company_entity_id, capability, title, target_table, target_id, status, requested_by, approved_by, approved_at, settled_at)
    values ($1, 'create_tracker_issue', 'Create the fifth', 'launch_tasks', $2, 'done', $3, $3, now(), now()) returning id`,
    [A, target, UA]);

  await as(UA, A);
  const out = await one('select public.silo_action_apply_follow_up($1, $2) as r', [action.id, 'done']);
  assert.equal(out.r.changed, true);
  assert.equal(out.r.table, 'launch_tasks');
  assert.equal(out.r.column, 'status');

  await asSuper();
  const task = await one('select status, completed_at, updated_at from public.launch_tasks where id = $1', [target]);
  assert.equal(task.status, 'done');
  assert.ok(task.completed_at, 'the declared finished value stamps the completion');
  // And the change sits with the write that prompted it, so the card survives
  // a reload and the record of it is not only in the task.
  const recorded = await one(`select detail->'follow_up_applied' as applied from public.silo_action_requests where id = $1`, [action.id]);
  assert.equal(recorded.applied.value, 'done');
  assert.equal(recorded.applied.column, 'status');
});

await test('N: a value nobody offered, an action that is not done, and a capability that offers nothing', async () => {
  const target = 'dddddddd-0000-4000-8000-000000000016';
  await asSuper();
  const done = await one(`insert into public.silo_action_requests
      (company_entity_id, capability, title, target_table, target_id, status, requested_by, approved_by, approved_at, settled_at)
    values ($1, 'create_tracker_issue', 'Create the sixth', 'launch_tasks', $2, 'done', $3, $3, now(), now()) returning id`,
    [A, target, UA]);
  const unknown = await one(`insert into public.silo_action_requests
      (company_entity_id, capability, title, target_table, target_id, status, requested_by, approved_by, approved_at, settled_at)
    values ($1, 'create_tracker_issue', 'Create the seventh', 'launch_tasks', 'dddddddd-0000-4000-8000-000000000017', 'unknown', $2, $2, now(), now()) returning id`,
    [A, UA]);

  await as(UA, A);
  // A value that is not on the card is not a change SILO makes, however it is
  // asked for.
  const madeUp = await fails('select public.silo_action_apply_follow_up($1, $2)', [done.id, 'archived']);
  assert.ok(madeUp && /value_not_offered/.test(madeUp), madeUp || 'a value nobody offered was accepted');

  // AND NOT AFTER AN UNKNOWN. Recording a change in SILO would assert the
  // outside write happened, which is the one thing nobody knows.
  const notDone = await fails('select public.silo_action_apply_follow_up($1, $2)', [unknown.id, 'done']);
  assert.ok(notDone && /action_not_done/.test(notDone), notDone || 'an unknown outcome was allowed to change SILO');

  await asSuper();
  const untouched = await one('select status from public.launch_tasks where id = $1', [target]);
  assert.equal(untouched.status, 'open', 'nothing changed on either refusal');
});

await test('N: another workspace cannot change this one\'s record', async () => {
  const target = 'dddddddd-0000-4000-8000-000000000018';
  await asSuper();
  const action = await one(`insert into public.silo_action_requests
      (company_entity_id, capability, title, target_table, target_id, status, requested_by, approved_by, approved_at, settled_at)
    values ($1, 'create_tracker_issue', 'Create the eighth', 'launch_tasks', $2, 'done', $3, $3, now(), now()) returning id`,
    [A, target, UA]);

  // B's member cannot even see the action, so there is nothing to change.
  await as(UB, B);
  const unseen = await fails('select public.silo_action_apply_follow_up($1, $2)', [action.id, 'done']);
  assert.ok(unseen && /action_not_found/.test(unseen), unseen || 'another workspace reached this action');

  // And where the action IS visible but the ROW is not, the update is refused
  // by RLS, which does not error -- it changes nothing. That has to be
  // reported as not changed, never as success.
  await asSuper();
  await db.query('update public.launch_tasks set company_entity_id = $1 where id = $2', [B, target]);
  await as(UA, A);
  const refused = await one('select public.silo_action_apply_follow_up($1, $2) as r', [action.id, 'done']);
  assert.equal(refused.r.changed, false, 'zero rows is not a success');
  await asSuper();
  const still = await one('select status, completed_at from public.launch_tasks where id = $1', [target]);
  assert.equal(still.status, 'open');
  assert.equal(still.completed_at, null, 'and no completion stamp either');
  await db.query('update public.launch_tasks set company_entity_id = $1 where id = $2', [A, target]);
});

await test('N: the note cannot be written without the change it describes (review, #1554)', async () => {
  // silo_action_note_follow_up is SECURITY DEFINER and granted to every
  // member, so a member who can SEE a done action but cannot change its target
  // row used to be able to call it directly and stamp "the task was marked
  // done" onto the action -- after which the card suppressed the question and
  // reported a change that never happened.
  const target = 'dddddddd-0000-4000-8000-000000000031';
  await asSuper();
  const action = await one(`insert into public.silo_action_requests
      (company_entity_id, capability, title, target_table, target_id, status, requested_by, approved_by, approved_at, settled_at)
    values ($1, 'create_tracker_issue', 'Create the thirty-first', 'launch_tasks', $2, 'done', $3, $3, now(), now()) returning id`,
    [A, target, UA]);
  // The task itself belongs to the OTHER workspace, so A's member can see the
  // action and cannot touch the row -- exactly the reviewer's scenario.
  await db.query('update public.launch_tasks set company_entity_id = $1, status = $2 where id = $3', [B, 'open', target]);

  await as(UA, A);
  const noted = await one('select public.silo_action_note_follow_up($1, $2) as ok', [action.id, 'done']);
  assert.equal(noted.ok, false, 'the note was written for a change that did not happen');

  await asSuper();
  const after = await one(`select detail ? 'follow_up_applied' as has_note from public.silo_action_requests where id = $1`, [action.id]);
  assert.equal(after.has_note, false, 'a forged note reached the action record');
  const task = await one('select status from public.launch_tasks where id = $1', [target]);
  assert.equal(task.status, 'open', 'and the task is untouched, as it must be');
  await db.query('update public.launch_tasks set company_entity_id = $1 where id = $2', [A, target]);
});

await test('N: a value nobody offered cannot be noted, and a note is never overwritten', async () => {
  const target = 'dddddddd-0000-4000-8000-000000000032';
  await asSuper();
  const action = await one(`insert into public.silo_action_requests
      (company_entity_id, capability, title, target_table, target_id, status, requested_by, approved_by, approved_at, settled_at)
    values ($1, 'create_tracker_issue', 'Create the thirty-second', 'launch_tasks', $2, 'done', $3, $3, now(), now()) returning id`,
    [A, target, UA]);

  await as(UA, A);
  // Undeclared value: refused even though this caller CAN change the row.
  const madeUp = await one('select public.silo_action_note_follow_up($1, $2) as ok', [action.id, 'archived']);
  assert.equal(madeUp.ok, false, 'a value the capability never offered was noted');

  // The real path, then a second attempt at a different story about it.
  const applied = await one('select public.silo_action_apply_follow_up($1, $2) as r', [action.id, 'in-progress']);
  assert.equal(applied.r.changed, true);
  const second = await one('select public.silo_action_note_follow_up($1, $2) as ok', [action.id, 'done']);
  assert.equal(second.ok, false, 'an existing note was overwritten');

  await asSuper();
  const recorded = await one(`select detail->'follow_up_applied' as applied from public.silo_action_requests where id = $1`, [action.id]);
  assert.equal(recorded.applied.value, 'in-progress', 'the note still says what actually happened');
});

await test('N: a declaration cannot point at the tenant, the identity or the audit trail', async () => {
  const target = 'dddddddd-0000-4000-8000-000000000019';
  await asSuper();
  const action = await one(`insert into public.silo_action_requests
      (company_entity_id, capability, title, target_table, target_id, status, requested_by, approved_by, approved_at, settled_at)
    values ($1, 'create_tracker_issue', 'Create the ninth', 'launch_tasks', $2, 'done', $3, $3, now(), now()) returning id`,
    [A, target, UA]);

  for (const column of ['company_entity_id', 'id', 'created_by']) {
    await asSuper();
    await db.query(`update public.silo_action_capabilities
         set follow_up = jsonb_build_object('ask', 'Change it?', 'column', $1::text,
               'options', jsonb_build_array(jsonb_build_object('value', $2::text, 'label', 'Do it')))
       where capability = 'create_tracker_issue'`, [column, B]);
    await as(UA, A);
    const refused = await fails('select public.silo_action_apply_follow_up($1, $2)', [action.id, B]);
    assert.ok(refused && /column_protected/.test(refused), `${column}: ${refused || 'was allowed'}`);
  }

  // A column that does not exist at all refuses rather than running.
  await asSuper();
  await db.query(`update public.silo_action_capabilities
       set follow_up = jsonb_build_object('ask', 'Change it?', 'column', 'not_a_column',
             'options', jsonb_build_array(jsonb_build_object('value', 'x', 'label', 'Do it')))
     where capability = 'create_tracker_issue'`);
  await as(UA, A);
  const missing = await fails('select public.silo_action_apply_follow_up($1, $2)', [action.id, 'x']);
  assert.ok(missing && /follow_up_unknown/.test(missing), missing || 'a column that does not exist was written');

  // Put the real declaration back for anything that follows.
  await asSuper();
  await db.query(`update public.silo_action_capabilities
       set follow_up = jsonb_build_object('ask', 'Anything to change on the task in SILO?',
             'column', 'status', 'done_value', 'done',
             'options', jsonb_build_array(
               jsonb_build_object('value', 'in-progress', 'label', 'Mark it in progress'),
               jsonb_build_object('value', 'done', 'label', 'Mark it done')))
     where capability = 'create_tracker_issue'`);
});

await test('N: the browser may not declare a follow-up of its own', async () => {
  await as(UA, A);
  const denied = await fails(`update public.silo_action_capabilities
      set follow_up = jsonb_build_object('ask', 'Mine?', 'column', 'status',
            'options', jsonb_build_array(jsonb_build_object('value', 'done', 'label', 'Mine')))
    where capability = 'create_tracker_issue'`);
  assert.ok(denied && /permission denied/i.test(denied),
    'what may change is written by migration only');
});

// ---------------------------------------------------------------------------
// O  (20261207060000) A card that changes one of SILO's OWN records
// ---------------------------------------------------------------------------
// Blake, 2026-12-07: "And for actions chat wants to take for silo actions like
// mark a po status or task or purchase request etc". The write is the one
// 20261206004500 already makes; what is new is that it stands on its own, and
// that the values a workspace may set can be ITS OWN data rather than a list
// copied into a migration.

const PR = 'dddddddd-0000-4000-8000-000000000001';
const PO2 = 'cccccccc-0000-4000-8000-000000000009';
const PO3 = 'cccccccc-0000-4000-8000-00000000000a';
const PO4 = 'cccccccc-0000-4000-8000-00000000000b';
const PO5 = 'cccccccc-0000-4000-8000-00000000000c';
const TASK_FOR_STAGE = 'eeeeeeee-0000-4000-8000-000000000001';

// A card as the runner writes one: `detail.becomes` is the value the person
// sees and approves, and since review cycle 1 it is also the only value the
// write will accept -- so a fixture without it is not a card.
const proposeRecord = async (capability, targetTable, targetId, becomes) => {
  const row = await one(`insert into public.silo_action_requests
    (company_entity_id, capability, title, target_table, target_id, detail, requested_by)
    values ($1, $2, 'Move it', $3, $4, jsonb_build_object('kind', 'record_write', 'becomes', $5::text), $6)
    returning id`,
  [A, capability, targetTable, targetId, becomes ?? null, UA]);
  return row.id;
};

await test('O: a workspace is offered its OWN purchase-order steps, and only the ones it lets SILO set', async () => {
  await as(UA, A);
  const offered = (await rows('select value, label from public.silo_action_record_write_options($1)', ['set_po_status']))
    .map(r => r.value);
  assert.deepEqual(offered, ['Draft', 'Sent to Factory'],
    'ai_settable false (Approved), needs_receipt (Received) and inactive (Retired step) are all out');
  assert.ok(!offered.includes('Another company step'), 'and another company\'s steps are not offered at all');

  // The same call in the other workspace answers with that workspace's steps.
  await as(UB, B);
  const theirs = (await rows('select value from public.silo_action_record_write_options($1)', ['set_po_status']))
    .map(r => r.value);
  assert.deepEqual(theirs, ['Another company step']);
});

await test('O: a static list is the declaration itself', async () => {
  await as(UA, A);
  const stages = (await rows('select value, label from public.silo_action_record_write_options($1)', ['set_task_stage']));
  // The three the Tasks page writes, and nothing else. This asserted
  // not_started / in_progress / blocked / complete until 20261209190000, which
  // is four words the table has never held.
  assert.deepEqual(stages.map(r => r.value), ['open', 'in-progress', 'done']);
  assert.equal(stages.find(r => r.value === 'in-progress').label, 'In progress');
});

await test('O: approving the card is what moves the purchase order, and nothing earlier', async () => {
  await as(UA, A);
  const id = await proposeRecord('set_po_status', 'po_headers', PO2, 'Sent to Factory');

  // Before the press: the write refuses by name, because approval is where
  // the capability's authority is checked against the approver.
  const early = await fails('select public.silo_action_apply_record_write($1, $2)', [id, 'Sent to Factory']);
  assert.ok(early && /action_not_approved/.test(early), early);
  assert.equal((await one('select status from public.po_headers where id = $1', [PO2])).status, 'Draft');

  await db.query('select public.silo_action_approve($1)', [id]);
  const out = await one('select public.silo_action_apply_record_write($1, $2) as r', [id, 'Sent to Factory']);
  assert.equal(out.r.changed, true);
  assert.equal(out.r.table, 'po_headers');
  assert.equal((await one('select status from public.po_headers where id = $1', [PO2])).status, 'Sent to Factory');

  const settled = await one('select status, settled_at, attempts from public.silo_action_requests where id = $1', [id]);
  assert.equal(settled.status, 'done');
  assert.ok(settled.settled_at, 'a settled action carries when it settled');
  assert.equal(settled.attempts, 1);
});

await test('O (20261219040000): a typed row writes the person\'s own date as a date, and only a real one', async () => {
  await asSuper();
  await db.exec(`alter table public.po_headers add column if not exists expected_arrival_date date;
    insert into public.silo_action_capabilities (capability, noun, authority, proof_kind, target_table, needs_connection, active, record_write)
    select 'set_po_arrival_typed', 'purchase order', authority, proof_kind, 'po_headers', false, true,
           '{"ask":"Expected arrival","column":"expected_arrival_date","find_by":"po_name","value_type":"date"}'::jsonb
      from public.silo_action_capabilities where capability = 'set_po_status'
    on conflict (capability) do nothing;
    insert into public.silo_action_capabilities (capability, noun, authority, proof_kind, target_table, needs_connection, active, record_write)
    select 'set_po_name_typed', 'purchase order', authority, proof_kind, 'po_headers', false, true,
           '{"ask":"Name","column":"po_name","find_by":"po_name","value_type":"text","max_length":12}'::jsonb
      from public.silo_action_capabilities where capability = 'set_po_status'
    on conflict (capability) do nothing;`);
  // The shape check refuses a row that names a list AND a type.
  const both = await fails(`update public.silo_action_capabilities
     set record_write = record_write || '{"options":[{"value":"x"}]}'::jsonb where capability = 'set_po_arrival_typed'`);
  assert.ok(both && /record_write_shape/.test(both), both);

  await as(UA, A);
  assert.equal((await one('select public.silo_action_record_write_value_ok($1, $2) as ok', ['set_po_arrival_typed', '2026-12-25'])).ok, true);
  for (const bad of ['2026-02-30', 'next friday', '12/25/2026', '1899-01-01', ' 2026-12-25']) {
    assert.equal((await one('select public.silo_action_record_write_value_ok($1, $2) as ok', ['set_po_arrival_typed', bad])).ok, false, bad);
  }
  assert.equal((await one('select public.silo_action_record_write_value_ok($1, $2) as ok', ['set_po_name_typed', 'PO-NEW'])).ok, true);
  assert.equal((await one('select public.silo_action_record_write_value_ok($1, $2) as ok', ['set_po_name_typed', 'PO-MUCH-TOO-LONG'])).ok, false);

  const id = await proposeRecord('set_po_arrival_typed', 'po_headers', PO3, '2026-12-25');
  await db.query('select public.silo_action_approve($1)', [id]);
  const out = await one('select public.silo_action_apply_record_write($1, $2) as r', [id, '2026-12-25']);
  assert.equal(out.r.changed, true);
  const po = await one('select expected_arrival_date::text as d, pg_typeof(expected_arrival_date)::text as t from public.po_headers where id = $1', [PO3]);
  assert.deepEqual(po, { d: '2026-12-25', t: 'date' });
  assert.equal((await one('select status from public.silo_action_requests where id = $1', [id])).status, 'done');

  // A card carrying something that is not a date never writes, approved or not.
  const badId = await proposeRecord('set_po_arrival_typed', 'po_headers', PO3, 'next friday');
  await db.query('select public.silo_action_approve($1)', [badId]);
  const refused = await fails('select public.silo_action_apply_record_write($1, $2)', [badId, 'next friday']);
  assert.ok(refused && /value_not_offered/.test(refused), refused);
  assert.equal((await one('select expected_arrival_date::text as d from public.po_headers where id = $1', [PO3])).d, '2026-12-25');
  await asSuper();
  await db.exec(`delete from public.silo_action_request_targets where capability in ('set_po_arrival_typed','set_po_name_typed');
    delete from public.silo_action_requests where capability in ('set_po_arrival_typed','set_po_name_typed');
    delete from public.silo_action_capabilities where capability in ('set_po_arrival_typed','set_po_name_typed');`);
});

await test('O: a step this workspace does not offer is refused, whoever asks for it', async () => {
  await as(UA, A);
  // A card whose own value is a step this workspace does not offer: the card
  // decides WHICH value is written, so this is the shape that reaches the
  // offered-options check at all.
  const id = await proposeRecord('set_po_status', 'po_headers', PO2, 'Approved');
  await db.query('select public.silo_action_approve($1)', [id]);
  // Approved is a real step in this company and is deliberately NOT settable
  // by SILO (ai_settable false), which is how approve, close and cancel stay
  // a person's own.
  const denied = await fails('select public.silo_action_apply_record_write($1, $2)', [id, 'Approved']);
  assert.ok(denied && /value_not_offered/.test(denied), denied);
  assert.equal((await one('select status from public.po_headers where id = $1', [PO2])).status, 'Sent to Factory',
    'and the record did not move');
});

await test('O: a write RLS refuses settles as failed, never as done', async () => {
  // UC is a member of A, so the action is visible, but the payment-request
  // gate is an admin/finance one and UC is a plain member: the approval is
  // refused before any write happens.
  await as(UA, A);
  const id = await proposeRecord('set_payment_request_state', 'payment_requests', PR, 'in_review');
  await as(UC, A);
  const denied = await fails('select public.silo_action_approve($1)', [id]);
  assert.ok(denied && /not_permitted/.test(denied), denied);
  assert.equal((await one('select workflow_status from public.payment_requests where id = $1', [PR])).workflow_status, 'new');

  // The admin may, and the row moves.
  await as(UA, A);
  await db.query('select public.silo_action_approve($1)', [id]);
  const out = await one('select public.silo_action_apply_record_write($1, $2) as r', [id, 'in_review']);
  assert.equal(out.r.changed, true);
  assert.equal((await one('select workflow_status from public.payment_requests where id = $1', [PR])).workflow_status, 'in_review');
});

await test('O: a write that changes no row settles as FAILED, never as done', async () => {
  // An RLS-refused UPDATE succeeds with zero rows rather than erroring, so the
  // ROW COUNT has to be what decides. The same is true of a record that went
  // away between the card being approved and it being pressed, which is the
  // case staged here because it needs no second identity.
  await as(UA, A);
  const id = await proposeRecord('set_task_stage', 'launch_tasks', TASK_FOR_STAGE, 'done');
  await db.query('select public.silo_action_approve($1)', [id]);
  await asSuper();
  await db.exec(`delete from public.launch_tasks where id = '${TASK_FOR_STAGE}'`);

  await as(UA, A);
  const out = await one('select public.silo_action_apply_record_write($1, $2) as r', [id, 'done']);
  assert.equal(out.r.changed, false, 'nothing was changed, and the answer says so');

  const settled = await one('select status, error, result from public.silo_action_requests where id = $1', [id]);
  assert.equal(settled.status, 'failed', 'a write that moved nothing is not a success');
  assert.ok(settled.error && /not .*chang|may not/i.test(settled.error), settled.error);
  assert.equal(settled.result, null, 'and nothing is recorded as having been done');
});

// REVIEW CYCLE 1, P1. Both of these are about the same thing: the write
// function is callable by `authenticated`, so an argument is an assertion and
// never an instruction.
await test('O: an approval for one change cannot be spent on another', async () => {
  await as(UA, A);
  const id = await proposeRecord('set_po_status', 'po_headers', PO3, 'Draft');
  await db.query('select public.silo_action_approve($1)', [id]);
  const before = (await one('select status from public.po_headers where id = $1', [PO3])).status;

  // "Sent to Factory" is a step this workspace DOES offer -- and it is not the
  // one on the card. Approving one change must not authorise the other.
  const denied = await fails('select public.silo_action_apply_record_write($1, $2)', [id, 'Sent to Factory']);
  assert.ok(denied && /value_not_approved/.test(denied), denied);
  assert.equal((await one('select status from public.po_headers where id = $1', [PO3])).status, before,
    'and the record did not move');
  assert.equal((await one('select status from public.silo_action_requests where id = $1', [id])).status, 'approved',
    'the card is still waiting, not settled');
});

await test('O: a client cannot settle a card done without the record moving', async () => {
  await as(UA, A);
  // The exact case review cycle 2 named. The card is approved to set "Sent to
  // Factory" and the record is UNTOUCHED at Draft. A settle function that let
  // its CALLER choose the value would be handed 'Draft', would find Draft on
  // the record, would match, and would mark the card done with the approved
  // change never made. It takes nothing but the card's id, so there is no
  // value to hand it: the value comes from the card and the record disagrees.
  const id = await proposeRecord('set_po_status', 'po_headers', PO4, 'Sent to Factory');
  await db.query('select public.silo_action_approve($1)', [id]);
  assert.equal((await one('select status from public.po_headers where id = $1', [PO4])).status, 'Draft',
    'the record is still where it started');

  const claimed = await one('select public.silo_action_settle_record_write($1) as r', [id]);
  assert.equal(claimed.r, false, 'a card whose record does not hold the APPROVED value is not done');
  const settled = await one('select status, result from public.silo_action_requests where id = $1', [id]);
  assert.equal(settled.status, 'failed');
  assert.equal(settled.result, null, 'and nothing is recorded as having been done');

  // The same call on a record that really was moved is not a claim at all, it
  // is the truth, so it settles done.
  await asSuper();
  await db.exec(`update public.po_headers set status = 'Sent to Factory' where id = '${PO4}'`);
  await as(UA, A);
  const real = await proposeRecord('set_po_status', 'po_headers', PO4, 'Sent to Factory');
  await db.query('select public.silo_action_approve($1)', [real]);
  const honest = await one('select public.silo_action_settle_record_write($1) as r', [real]);
  assert.equal(honest.r, true);
});

await test('O: a card carrying no approved value cannot be settled at all', async () => {
  await as(UA, A);
  const id = await proposeRecord('set_po_status', 'po_headers', PO5, 'Draft');
  await db.query('select public.silo_action_approve($1)', [id]);
  await asSuper();
  await db.exec(`update public.silo_action_requests set detail = detail - 'becomes' where id = '${id}'`);
  await as(UA, A);
  const denied = await fails('select public.silo_action_settle_record_write($1)', [id]);
  assert.ok(denied && /no_approved_value/.test(denied), denied);
  assert.equal((await one('select status from public.silo_action_requests where id = $1', [id])).status, 'approved');
});

await test('O: approving money is not one of the values a card may set', async () => {
  await as(UA, A);
  const offered = (await rows('select value from public.silo_action_record_write_options($1)', ['set_payment_request_state']))
    .map(r => r.value);
  // Blake, 2026-12-07: approving money stays on the page that owns it.
  assert.deepEqual(offered, ['in_review', 'needs_info']);
  // Which is also the line the corrected declaration draws: workflow_status
  // holds approved, processing, paid, rejected and cancelled too, and every
  // one of those is a decision about money that stays a person's.
  assert.ok(!offered.some(v => /approv|paid|reject|cancel|process/i.test(v)));
});

await test('O: a tool card is judged on its CONNECTION, not on a SILO record', async () => {
  // Blake, 2026-12-07: "Yeah cards for all tools and connectors." A card with
  // nothing in SILO behind it is the whole point, so the approve path must not
  // demand a target -- and must still judge something.
  await as(UA, A);
  const row = await one(`insert into public.silo_action_requests
    (company_entity_id, capability, title, connection_id, detail, requested_by)
    values ($1, 'call_connected_tool', 'Create an item', $2,
            jsonb_build_object('tool', 'create_item', 'arguments', '{"item_name":"x"}'), $3)
    returning id`, [A, saved.id, UA]);
  const ok = await one('select public.silo_action_approve($1) as r', [row.id]);
  assert.equal(ok.r.status, 'approved', 'the owner of the connection may approve it');

  // Somebody else in the same workspace may not approve a card that would act
  // through a mailbox or tracker that is not theirs.
  const second = await one(`insert into public.silo_action_requests
    (company_entity_id, capability, title, connection_id, detail, requested_by)
    values ($1, 'call_connected_tool', 'Create another', $2,
            jsonb_build_object('tool', 'create_item', 'arguments', '{"item_name":"y"}'), $3)
    returning id`, [A, saved.id, UA]);
  await as(UC, A);
  const denied = await fails('select public.silo_action_approve($1)', [second.id]);
  assert.ok(denied && /not_permitted/.test(denied),
    'a connection belongs to a person, and approving through it is theirs');
});

await test('O: the same tool with the same arguments cannot be proposed twice', async () => {
  await as(UA, A);
  const insert = `insert into public.silo_action_requests
    (company_entity_id, capability, title, connection_id, detail, requested_by)
    values ($1, 'call_connected_tool', 'Same again', $2,
            jsonb_build_object('tool', 'create_item', 'arguments', '{"item_name":"same"}'), $3)`;
  await db.query(insert, [A, saved.id, UA]);
  const again = await fails(insert, [A, saved.id, UA]);
  assert.ok(again && /one_open_per_tool|duplicate key/i.test(again),
    'two open cards for one ask is two records at the far side');

  // A different argument is a different ask, and is allowed.
  await db.query(`insert into public.silo_action_requests
    (company_entity_id, capability, title, connection_id, detail, requested_by)
    values ($1, 'call_connected_tool', 'Different', $2,
            jsonb_build_object('tool', 'create_item', 'arguments', '{"item_name":"other"}'), $3)`,
  [A, saved.id, UA]);
});

await test('O: the browser may not declare what a card can change', async () => {
  await as(UA, A);
  const denied = await fails(
    `update public.silo_action_capabilities set record_write = '{"ask":"x","column":"status","options":[{"value":"anything"}]}'::jsonb
      where capability = 'set_po_status'`);
  assert.ok(denied && /permission denied/i.test(denied),
    'what may change is written by migration only');
});

// The same two things the contract's check proves, for the NEW block: that it
// answers ok on the applied schema, and that it SKIPS rather than aborts on a
// database where this migration has merged but not yet applied.
await test('O: the verify_v2_schema check for the new cards answers ok, and skips where absent', async () => {
  const verify = await readFile(new URL('../../supabase/verify_v2_schema.sql', import.meta.url), 'utf8');
  const marker = "'ask silo actions: cards for records and tools' as check_name,";
  assert.ok(verify.includes(marker), 'the check is in verify_v2_schema.sql');
  const from = verify.slice(verify.lastIndexOf('select\n  ' + marker));
  const end = '\n  end as silo_action_record_writes;';
  const sqlBlock = from.slice(0, from.indexOf(end) + end.length);
  assert.ok(!/::regclass|::regprocedure/.test(sqlBlock),
    'no plan-time regclass literal: it would abort the whole file on a database without these objects');

  await asSuper();
  const here = await one(sqlBlock);
  assert.equal(here.silo_action_record_writes, 'ok',
    `the applied schema should pass its own check, got: ${here.silo_action_record_writes}`);

  const bare = new PGlite();
  await bare.exec(`create schema if not exists public;
    create or replace function public.active_company_id() returns uuid language sql stable as $$ select null::uuid $$;`);
  const away = await bare.query(sqlBlock);
  assert.equal(away.rows[0].silo_action_record_writes, 'skip — Ask SILO actions not present');
  // Merged, not applied: the capability table exists without the column.
  await bare.exec('create table public.silo_action_capabilities (capability text primary key)');
  const owed = await bare.query(sqlBlock);
  assert.match(owed.rows[0].silo_action_record_writes, /^MISSING — run 20261207060000/);
  await bare.close();
});

// Blake's decision, 2026-12-07: approving money stays on the page that owns
// it. verify_v2_schema.sql cannot check this -- reading a row would abort the
// whole file on a database between a merge and its apply -- so it is checked
// here, where the rows really exist.
await test('O: no card can approve money', async () => {
  await asSuper();
  const { rows } = await db.query(
    `select capability, record_write::text as declared
       from public.silo_action_capabilities
      where record_write is not null`);
  for (const row of rows) {
    assert.ok(!/approve/i.test(row.declared),
      `${row.capability} offers an approval as a card: ${row.declared}`);
  }
});

await test('O: the word a person uses reaches exactly one capability', async () => {
  await as(UA, A);
  // What chat does: the noun a person typed, matched against what the rows
  // declare. One row or nothing -- two would make "mark PO 341 as sent"
  // ambiguous and the route would silently fall through to the model.
  for (const noun of ['po', 'purchase order', 'task', 'payment request', 'invoice']) {
    const { rows } = await db.query(
      `select capability from public.silo_action_capabilities
        where active and record_write @> jsonb_build_object('names', jsonb_build_array($1::text))`,
      [noun]);
    assert.equal(rows.length, 1, `"${noun}" names exactly one capability, not ${rows.length}`);
  }
  // And a word nobody declared reaches nothing, rather than the first row.
  const { rows: none } = await db.query(
    `select capability from public.silo_action_capabilities
      where active and record_write @> jsonb_build_object('names', jsonb_build_array('widget'::text))`);
  assert.equal(none.length, 0, 'an undeclared word names nothing');
});

await test('O: no two capabilities claim the same word', async () => {
  await as(UA, A);
  const { rows } = await db.query(
    `select n #>> '{}' as word, count(*) as rows
       from public.silo_action_capabilities c,
            lateral jsonb_array_elements(coalesce(c.record_write->'names', '[]'::jsonb)) n
      where c.active
      group by 1 having count(*) > 1`);
  assert.equal(rows.length, 0,
    `two capabilities claim the same word: ${rows.map(row => row.word).join(', ')}`);
});



// ---------------------------------------------------------------------------
// P  20261207180000: one card for several records, and the list of what ran
// ---------------------------------------------------------------------------
// A card's records are rows now, so the things worth proving are per ROW: the
// approval covers all of them, each one settles on its own, one open card per
// record still holds, and undo puts back only what SILO itself recorded.

const PO_BATCH = [
  'cccccccc-0000-4000-8000-00000000000d',
  'cccccccc-0000-4000-8000-00000000000e',
  'cccccccc-0000-4000-8000-00000000000f',
];
const PO_SPARE = 'cccccccc-0000-4000-8000-000000000010';
const PO_RACE = 'cccccccc-0000-4000-8000-000000000011';   // the undo-window test's own
const PO_OLD = 'cccccccc-0000-4000-8000-000000000012';    // the pre-migration card's own
const PO_BACK = 'cccccccc-0000-4000-8000-000000000013';   // moved back by hand before the undo ran
const PO_LOCKED = 'cccccccc-0000-4000-8000-0000000000ff';
const PO_THEIRS = 'cccccccc-0000-4000-8000-0000000000fe';

/** A card as the runner writes a batch: the parent with no target of its own,
 *  and one target row per record. `was` and `becomes` are left to the server,
 *  which is the point -- the insert policy refuses them. */
const proposeBatch = async (capability, targetTable, targets, becomes) => {
  const row = await one(`insert into public.silo_action_requests
    (company_entity_id, capability, title, detail, requested_by)
    values ($1, $2, 'Move them', jsonb_build_object('kind', 'record_write', 'becomes', $3::text), $4)
    returning id`, [A, capability, becomes, UA]);
  for (const target of targets) {
    await db.query(`insert into public.silo_action_request_targets
      (company_entity_id, action_id, capability, target_table, target_id, label)
      values ($1, $2, $3, $4, $5, $6)`,
    [A, row.id, capability, targetTable, target, `PO ${target.slice(-2)}`]);
  }
  return row.id;
};

const statusOf = async (po) => (await one('select status from public.po_headers where id = $1', [po]))?.status;

await test('P: one card moves several records, and each one settles on its own', async () => {
  await as(UA, A);
  // Three of this workspace's own, and one that belongs to ANOTHER workspace:
  // RLS refuses that update by changing zero rows without raising, which is
  // exactly the shape "5 of 6" comes from in production.
  const id = await proposeBatch('set_po_status', 'po_headers', [...PO_BATCH, PO_THEIRS], 'Sent to Factory');
  await db.query('select public.silo_action_approve($1)', [id]);
  const out = await one('select public.silo_action_apply_record_write($1, $2) as r', [id, 'Sent to Factory']);

  assert.equal(out.r.records, 4);
  assert.equal(out.r.written, 3, 'the record in another workspace is not written');
  assert.equal(out.r.changed, false, 'and the card did not wholly happen');
  for (const po of PO_BATCH) assert.equal(await statusOf(po), 'Sent to Factory');
  await asSuper();
  assert.equal(await statusOf(PO_THEIRS), 'Draft', 'another workspace is untouched');
  await as(UA, A);

  const card = await one('select status, result, error from public.silo_action_requests where id = $1', [id]);
  assert.equal(card.status, 'partial', 'some is its own outcome, not done and not failed');
  assert.deepEqual(card.result, { changed: 3, of: 4 });
  assert.match(card.error, /3 of 4/);

  const perRow = await rows(`select label, status, was, error from public.silo_action_request_targets
    where action_id = $1 order by created_at`, [id]);
  assert.equal(perRow.filter(r => r.status === 'done').length, 3);
  assert.equal(perRow.filter(r => r.status === 'failed').length, 1);
  assert.ok(perRow.every(r => r.was === 'Draft'), 'every row records what it held before');
});

await test('P: a card is approvable only where every record on it is yours to move', async () => {
  await as(UA, A);
  const id = await proposeBatch('set_po_status', 'po_headers', [PO_SPARE, PO_LOCKED], 'Sent to Factory');
  const denied = await fails('select public.silo_action_approve($1)', [id]);
  assert.ok(denied && /not_permitted/.test(denied), denied);
  assert.match(denied, /PO ff|one of those records/, 'and it names the record that is not theirs');
  assert.equal((await one('select status from public.silo_action_requests where id = $1', [id])).status,
    'proposed', 'nothing is approved');
  assert.equal(await statusOf(PO_SPARE), 'Draft', 'and nothing is written');
  // The card is withdrawn rather than left blocking those records.
  await db.query(`update public.silo_action_requests set status = 'cancelled' where id = $1`, [id]);
});

await test('P: a record on an open batch cannot also be on a single card', async () => {
  await as(UA, A);
  const batch = await proposeBatch('set_po_status', 'po_headers', [PO_SPARE], 'Sent to Factory');
  // Two steps, because that is what a caller really does: the card, then
  // the record on it.
  const second = await one(`insert into public.silo_action_requests
    (company_entity_id, capability, title, detail, requested_by)
    values ($1, 'set_po_status', 'Move it', jsonb_build_object('kind','record_write','becomes','Sent to Factory'), $2)
    returning id`, [A, UA]);
  const refused = await fails(`insert into public.silo_action_request_targets
    (company_entity_id, action_id, capability, target_table, target_id, label)
    values ($1, $2, 'set_po_status', 'po_headers', $3, 'again')`, [A, second.id, PO_SPARE]);
  assert.ok(refused && /one_open|duplicate key/i.test(refused),
    `a record already on an open card must be refused: ${refused}`);
  // A card that STOPS releases its records, or that purchase order could
  // never be put on a card again.
  await db.query(`update public.silo_action_requests set status = 'cancelled' where id = $1`, [batch]);
  await db.query(`update public.silo_action_requests set status = 'cancelled' where id = $1`, [second.id]);
  assert.equal((await one(`select status from public.silo_action_request_targets where action_id = $1`, [batch])).status,
    'skipped', 'the record is let go when the card is cancelled');
  const third = await proposeBatch('set_po_status', 'po_headers', [PO_SPARE], 'Sent to Factory');
  assert.ok(third, 'and it can go on a new card');
  await db.query(`update public.silo_action_requests set status = 'cancelled' where id = $1`, [third]);
});

await test('P: a browser cannot write what a record held, or a value of its own', async () => {
  await as(UA, A);
  const id = await proposeBatch('set_po_status', 'po_headers', [], 'Sent to Factory');
  const forgedWas = await fails(`insert into public.silo_action_request_targets
    (company_entity_id, action_id, capability, target_table, target_id, label, was)
    values ($1, $2, 'set_po_status', 'po_headers', $3, 'x', 'Shipped')`, [A, id, PO_SPARE]);
  assert.ok(forgedWas && /policy|permission denied/i.test(forgedWas), forgedWas);
  const forgedValue = await fails(`insert into public.silo_action_request_targets
    (company_entity_id, action_id, capability, target_table, target_id, label, becomes)
    values ($1, $2, 'set_po_status', 'po_headers', $3, 'x', 'Shipped')`, [A, id, PO_SPARE]);
  assert.ok(forgedValue && /policy|permission denied/i.test(forgedValue), forgedValue);
  // And a row may not name a table the capability does not act on.
  const wrongTable = await fails(`insert into public.silo_action_request_targets
    (company_entity_id, action_id, capability, target_table, target_id, label)
    values ($1, $2, 'set_po_status', 'launch_tasks', $3, 'x')`, [A, id, TASK_FOR_STAGE]);
  assert.ok(wrongTable && /wrong_table/.test(wrongTable), wrongTable);
  await db.query(`update public.silo_action_requests set status = 'cancelled' where id = $1`, [id]);
});

await test('P: a card carries at most 25 records', async () => {
  await asSuper();
  const many = [];
  for (let i = 0; i < 26; i += 1) {
    const id = `dddddddd-0000-4000-8000-0000000002${String(i).padStart(2, '0')}`;
    await db.query(`insert into public.po_headers (id, company_entity_id, po_name, status)
      values ($1, $2, $3, 'Draft')`, [id, A, `Cap-${i}`]);
    many.push(id);
  }
  await as(UA, A);
  const parent = await one(`insert into public.silo_action_requests
    (company_entity_id, capability, title, detail, requested_by)
    values ($1, 'set_po_status', 'Move them', jsonb_build_object('kind','record_write','becomes','Sent to Factory'), $2)
    returning id`, [A, UA]);
  let stopped = null;
  for (const [index, target] of many.entries()) {
    const error = await fails(`insert into public.silo_action_request_targets
      (company_entity_id, action_id, capability, target_table, target_id, label)
      values ($1, $2, 'set_po_status', 'po_headers', $3, $4)`, [A, parent.id, target, `Cap-${index}`]);
    if (error) { stopped = { index, error }; break; }
  }
  assert.ok(stopped, 'a card must not take an unbounded number of records');
  assert.equal(stopped.index, 25, 'the 26th is the one refused');
  assert.match(stopped.error, /too_many_records/);
  await db.query(`update public.silo_action_requests set status = 'cancelled' where id = $1`, [parent.id]);
});

await test('P: the history says what each record was, what it became, and whether it can go back', async () => {
  await as(UA, A);
  const list = await rows('select * from public.silo_action_history($1, $2)', [null, 50]);
  assert.ok(list.length >= 1, 'every settled card is in the list');
  const batch = list.find(row => row.records === 4 && row.status === 'partial');
  assert.ok(batch, 'the batch above is there, as one row');
  assert.equal(batch.records_changed, 3);
  assert.equal(batch.via, 'SILO');
  assert.equal(batch.field, 'status');
  assert.equal(batch.approved_by, UA, 'who approved it');
  assert.equal(batch.rows.length, 4, 'one line per record');
  const moved = batch.rows.filter(r => r.status === 'done');
  assert.ok(moved.every(r => r.was === 'Draft' && r.becomes === 'Sent to Factory' && r.now === 'Sent to Factory'),
    JSON.stringify(batch.rows));
  assert.equal(batch.undo_state, 'reversible', 'SILO wrote it and the records still hold it');
  assert.equal(batch.undo_records, 3, 'and only the ones that really moved');

  // A card nothing changed on offers no undo, and says so rather than
  // offering a button that would do nothing.
  const nothing = list.find(row => row.status === 'failed');
  if (nothing) assert.equal(nothing.undo_state, 'nothing');
});

await test('P: a card that left SILO is never offered an undo', async () => {
  // Written as the service role, because a browser cannot insert a settled
  // card at all -- which is itself the reason the history can be trusted.
  await asSuper();
  const tool = await one(`insert into public.silo_action_requests
    (company_entity_id, capability, title, connection_id, detail, status, requested_by, approved_by, approved_at, settled_at)
    values ($1, 'call_connected_tool', 'Create an item', $2,
            jsonb_build_object('tool', 'create_item', 'arguments', '{}'::jsonb),
            'done', $3, $3, now(), now())
    returning id`, [A, saved.id, UA]);
  await as(UA, A);
  const list = await rows('select * from public.silo_action_history($1, $2)', [null, 50]);
  const row = list.find(r => r.id === tool.id);
  assert.ok(row, 'it is in the list');
  assert.equal(row.undo_state, 'outside');
  assert.equal(row.records, 0);
  const denied = await fails('select public.silo_action_undo($1)', [tool.id]);
  assert.ok(denied && /cannot_undo/.test(denied), denied);
});

await test('P: undo proposes a card that puts back exactly what SILO recorded', async () => {
  await as(UA, A);
  const done = await rows('select * from public.silo_action_history($1, $2)', [null, 50]);
  const batch = done.find(row => row.records === 4 && row.status === 'partial');
  const out = await one('select public.silo_action_undo($1) as r', [batch.id]);
  assert.equal(out.r.records, 3, 'the three that moved');
  // The fourth was never written, so it is not a candidate at all rather than
  // one that was skipped: `skipped` counts records SILO moved and cannot put
  // back (no recorded earlier value, or moved since).
  assert.equal(out.r.skipped, 0);

  const card = await one(`select id, status, capability, title, detail, target_id
    from public.silo_action_requests where id = $1`, [out.r.action_id]);
  assert.equal(card.status, 'proposed', 'an undo is a card, not a write');
  assert.equal(card.detail.undoes, batch.id);
  assert.match(card.title, /Undo/);
  const undoRows = await rows(`select label, becomes from public.silo_action_request_targets
    where action_id = $1 order by created_at`, [out.r.action_id]);
  assert.equal(undoRows.length, 3);
  assert.ok(undoRows.every(r => r.becomes === 'Draft'), 'back to what SILO found');

  // A second undo of the same card is refused while that one is open.
  const again = await fails('select public.silo_action_undo($1)', [batch.id]);
  assert.ok(again && /already_undoing/.test(again), again);

  // Approving it runs the ordinary path, and the records go back.
  await db.query('select public.silo_action_approve($1)', [card.id]);
  // A card with its own per-row values takes no value from the caller.
  const refused = await fails('select public.silo_action_apply_record_write($1, $2)', [card.id, 'Draft']);
  assert.ok(refused && /value_not_approved/.test(refused), refused);
  const ran = await one('select public.silo_action_apply_record_write($1, null) as r', [card.id]);
  assert.equal(ran.r.changed, true);
  assert.equal(ran.r.written, 3);
  for (const po of PO_BATCH) assert.equal(await statusOf(po), 'Draft', 'put back');
  assert.equal((await one('select status from public.silo_action_requests where id = $1', [card.id])).status, 'done');
});

await test('P: an undo card cannot write a value SILO never recorded', async () => {
  await as(UA, A);
  // The forgery: a card carrying `undoes` of a real action, and a value of the
  // caller's choosing. `undoes` is in `detail`, which the asker CAN write
  // while the card is proposed -- so what stops this is that the value must be
  // the `was` SILO itself recorded for that record, and nothing else.
  const original = await proposeBatch('set_po_status', 'po_headers', [PO_SPARE], 'Sent to Factory');
  await db.query('select public.silo_action_approve($1)', [original]);
  await db.query('select public.silo_action_apply_record_write($1, $2)', [original, 'Sent to Factory']);
  assert.equal(await statusOf(PO_SPARE), 'Sent to Factory');

  const forged = await one(`insert into public.silo_action_requests
    (company_entity_id, capability, title, detail, target_table, target_id, requested_by)
    values ($1, 'set_po_status', 'Undo: put it back', jsonb_build_object(
      'kind', 'record_write', 'undoes', $2::text, 'becomes', 'Approved'), 'po_headers', $3, $4)
    returning id`, [A, original, PO_SPARE, UA]);
  await db.query('select public.silo_action_approve($1)', [forged.id]);
  const denied = await fails('select public.silo_action_apply_record_write($1, $2)', [forged.id, 'Approved']);
  assert.ok(denied && /value_not_restorable/.test(denied), denied);
  assert.equal(await statusOf(PO_SPARE), 'Sent to Factory', 'and nothing was written');
  await db.query(`update public.silo_action_requests set status = 'failed', settled_at = now() where id = $1`, [forged.id]);
});

await test('P: undo leaves a record somebody else has moved since', async () => {
  await as(UA, A);
  await db.query(`update public.po_headers set status = 'Draft' where id = $1`, [PO_SPARE]);
  const moved = await proposeBatch('set_po_status', 'po_headers', [PO_SPARE], 'Sent to Factory');
  await db.query('select public.silo_action_approve($1)', [moved]);
  await db.query('select public.silo_action_apply_record_write($1, $2)', [moved, 'Sent to Factory']);
  assert.equal(await statusOf(PO_SPARE), 'Sent to Factory');

  // Somebody moves it by hand afterwards. Theirs is the newer decision.
  await db.query(`update public.po_headers set status = 'Received' where id = $1`, [PO_SPARE]);

  const list = await rows('select * from public.silo_action_history($1, $2)', [null, 50]);
  const row = list.find(r => r.id === moved);
  assert.equal(row.undo_state, 'changed_since', 'the list says so before anybody presses');
  assert.equal(row.undo_records, 0);
  const denied = await fails('select public.silo_action_undo($1)', [moved]);
  assert.ok(denied && /changed_since/.test(denied), denied);
  assert.equal(await statusOf(PO_SPARE), 'Received', 'and the newer value stands');
  // The withdrawn undo card must not leave that record blocked.
  assert.equal((await one(`select count(*)::int as n from public.silo_action_request_targets t
    join public.silo_action_requests r on r.id = t.action_id
    where t.target_id = $1 and t.status = 'pending'`, [PO_SPARE])).n, 0);
});

await test('P: a record moved AFTER the undo was proposed is not overwritten', async () => {
  await as(UA, A);
  // The window review cycle 1 named: proposal reads the record, approval
  // happens later, and anybody may move it in between. So the check has to be
  // in the WRITE, as a condition, not in a read that can go stale.
  await db.query(`update public.po_headers set status = 'Draft' where id = $1`, [PO_RACE]);
  const original = await proposeBatch('set_po_status', 'po_headers', [PO_RACE], 'Sent to Factory');
  await db.query('select public.silo_action_approve($1)', [original]);
  await db.query('select public.silo_action_apply_record_write($1, $2)', [original, 'Sent to Factory']);
  assert.equal(await statusOf(PO_RACE), 'Sent to Factory');

  // Proposed while it still held what SILO wrote, so the card exists.
  const undo = await one('select public.silo_action_undo($1) as r', [original]);
  assert.equal(undo.r.records, 1);
  // ...and only THEN does somebody else move it.
  await db.query(`update public.po_headers set status = 'Received' where id = $1`, [PO_RACE]);

  await db.query('select public.silo_action_approve($1)', [undo.r.action_id]);
  const ran = await one('select public.silo_action_apply_record_write($1, null) as r', [undo.r.action_id]);
  assert.equal(ran.r.written, 0, 'the undo wrote nothing');
  assert.equal(await statusOf(PO_RACE), 'Received', 'the newer decision stands');
  const card = await one('select status from public.silo_action_requests where id = $1', [undo.r.action_id]);
  assert.equal(card.status, 'failed', 'and the card says so rather than reading done');
  await db.query(`update public.po_headers set status = 'Draft' where id = $1`, [PO_RACE]);
});

await test('P: an undo whose record was put back by hand is not recorded as done', async () => {
  await as(UA, A);
  // The case review cycle 2 named: the newer value happens to EQUAL what the
  // undo wanted. The guarded write matches nothing, so SILO did nothing -- and
  // reading the record cannot tell that apart from SILO having done it, since
  // both end in the same value. What can is `was`, which the server wrote as
  // the write was about to happen.
  await db.query(`update public.po_headers set status = 'Draft' where id = $1`, [PO_BACK]);
  const original = await proposeBatch('set_po_status', 'po_headers', [PO_BACK], 'Sent to Factory');
  await db.query('select public.silo_action_approve($1)', [original]);
  await db.query('select public.silo_action_apply_record_write($1, $2)', [original, 'Sent to Factory']);
  assert.equal(await statusOf(PO_BACK), 'Sent to Factory');

  const undo = await one('select public.silo_action_undo($1) as r', [original]);
  // Somebody moves it back by hand -- to exactly where the undo was going.
  await db.query(`update public.po_headers set status = 'Draft' where id = $1`, [PO_BACK]);

  await db.query('select public.silo_action_approve($1)', [undo.r.action_id]);
  const ran = await one('select public.silo_action_apply_record_write($1, null) as r', [undo.r.action_id]);
  assert.equal(ran.r.written, 0, 'the undo wrote nothing');
  assert.equal(await statusOf(PO_BACK), 'Draft', 'the value is right, but somebody else put it there');
  const card = await one('select status, result, error from public.silo_action_requests where id = $1',
    [undo.r.action_id]);
  assert.equal(card.status, 'failed', 'and SILO does not take the credit');
  assert.equal(card.result, null, 'nothing is recorded as having been put back');
  assert.match(card.error, /moved since/);
  const line = await one(`select status from public.silo_action_request_targets
    where action_id = $1`, [undo.r.action_id]);
  assert.equal(line.status, 'failed', 'and nor does the record line');
  // And the history agrees with the card rather than with the record.
  const list = await rows('select * from public.silo_action_history($1, $2)', [null, 50]);
  const row = list.find(r => r.id === undo.r.action_id);
  assert.equal(row.status, 'failed');
  assert.equal(row.records_changed, 0);
  await db.query(`update public.po_headers set status = 'Draft' where id = $1`, [PO_BACK]);
});

await test('P: a card from before this migration is listed and offers no undo', async () => {
  await as(UA, A);
  // A settled card with its own target_id and NO target rows is what every
  // card that ran before 20261207180000 looks like. SILO never recorded what
  // those records held, so an undo could only come back value_not_restorable:
  // the list says `nothing` and the proposal refuses, rather than offering a
  // button that cannot work.
  await db.query(`update public.po_headers set status = 'Sent to Factory' where id = $1`, [PO_OLD]);
  await asSuper();
  const legacy = await one(`insert into public.silo_action_requests
    (company_entity_id, capability, title, detail, target_table, target_id, requested_by,
     status, approved_by, approved_at, settled_at)
    values ($1, 'set_po_status', 'Move it to Sent to Factory: PO-OLD', jsonb_build_object(
      'kind', 'record_write', 'record', 'PO-OLD', 'field', 'status',
      'now', 'Draft', 'becomes', 'Sent to Factory'), 'po_headers', $2, $3,
      'done', $3, now(), now())
    returning id`, [A, PO_OLD, UA]);
  await as(UA, A);
  const list = await rows('select * from public.silo_action_history($1, $2)', [null, 50]);
  const row = list.find(r => r.id === legacy.id);
  assert.ok(row, 'it is still listed -- the history is the whole truth');
  assert.equal(row.records, 1, 'with its one record');
  assert.equal(row.rows[0].was, 'Draft', 'and what its detail said it held');
  assert.equal(row.undo_state, 'nothing', 'but nothing SILO can put back');
  assert.equal(row.undo_records, 0);
  const denied = await fails('select public.silo_action_undo($1)', [legacy.id]);
  assert.ok(denied && /changed_since/.test(denied), denied);
  assert.equal(await statusOf(PO_OLD), 'Sent to Factory', 'and nothing was written');
  await asSuper();
  await db.query('delete from public.silo_action_requests where id = $1', [legacy.id]);
  await as(UA, A);
  await db.query(`update public.po_headers set status = 'Draft' where id = $1`, [PO_OLD]);
});

await test('P: a card nobody may act on in another workspace settles failed, not partial', async () => {
  await as(UA, A);
  const id = await proposeBatch('set_po_status', 'po_headers', [PO_THEIRS], 'Sent to Factory');
  await db.query('select public.silo_action_approve($1)', [id]);
  const out = await one('select public.silo_action_apply_record_write($1, $2) as r', [id, 'Sent to Factory']);
  assert.equal(out.r.written, 0);
  const card = await one('select status, result, error from public.silo_action_requests where id = $1', [id]);
  assert.equal(card.status, 'failed', 'none changed is failed, not partly done');
  assert.equal(card.result, null, 'and nothing is recorded as having been done');
  assert.match(card.error, /you may not change/);
});

await test('P: the history is this workspace\'s own', async () => {
  await as(UB, B);
  const theirs = await rows('select * from public.silo_action_history($1, $2)', [null, 50]);
  assert.equal(theirs.length, 0, 'another workspace sees none of it');
  const denied = await fails('select public.silo_action_undo($1)', [PO_THEIRS]);
  assert.ok(denied && /unknown_action|actions_disabled/.test(denied), denied);
});

await test('P: anon reaches none of it', async () => {
  await db.exec('reset role;');
  await db.exec('set role anon;');
  for (const sql of [
    'select * from public.silo_action_history(null, 10)',
    `select public.silo_action_undo('00000000-0000-4000-8000-000000000000')`,
    `select public.silo_action_record_write_begin('00000000-0000-4000-8000-000000000000')`,
    'select * from public.silo_action_request_targets',
  ]) {
    const denied = await fails(sql);
    assert.ok(denied && /permission denied/i.test(denied), `${sql}: ${denied}`);
  }
  await asSuper();
});

await test('P: a batch whose authority nobody checks is refused, not waved through', async () => {
  await asSuper();
  // Same point as the single-card case in section N, asked of the per-record
  // loop: an authority the approval path does not recognise must fail closed
  // on BOTH paths, or a batch is the way round it.
  await db.exec(`alter table public.silo_action_capabilities drop constraint silo_action_capabilities_authority_check;
    insert into public.silo_action_capabilities (capability, noun, authority, target_table, proof_kind, record_write)
    values ('mystery_batch', 'mystery', 'nobody_knows', 'po_headers', 'record',
            jsonb_build_object('ask', 'Move it to', 'column', 'status',
                               'options', jsonb_build_array(jsonb_build_object('value', 'Draft'))))`);
  await as(UA, A);
  const id = await proposeBatch('mystery_batch', 'po_headers', [PO_SPARE], 'Draft');
  const denied = await fails('select public.silo_action_approve($1)', [id]);
  assert.ok(denied && /authority_unknown/.test(denied),
    `an unrecognised authority must refuse a batch too: ${denied}`);
  await asSuper();
  await db.exec(`delete from public.silo_action_request_targets where capability = 'mystery_batch';
    delete from public.silo_action_requests where capability = 'mystery_batch';
    delete from public.silo_action_capabilities where capability = 'mystery_batch';
    alter table public.silo_action_capabilities add constraint silo_action_capabilities_authority_check
      check (authority in ('po_status', 'task_edit', 'local_only', 'payment_request_edit', 'connection_write', 'work_record_edit'))`);
});

await test('P: the verify_v2_schema check for the history and batches answers ok, and skips where absent', async () => {
  const verify = await readFile(new URL('../../supabase/verify_v2_schema.sql', import.meta.url), 'utf8');
  const marker = "'ask silo actions: history and batch cards' as check_name,";
  assert.ok(verify.includes(marker), 'the check is in verify_v2_schema.sql');
  const from = verify.slice(verify.lastIndexOf('select\n  ' + marker));
  const end = '\n  end as silo_action_history_and_batches;';
  const sqlBlock = from.slice(0, from.indexOf(end) + end.length);
  assert.ok(!/::regclass|::regprocedure/.test(sqlBlock),
    'no plan-time regclass literal: it would abort the whole file on a database without these objects');

  await asSuper();
  const here = await one(sqlBlock);
  assert.equal(here.silo_action_history_and_batches, 'ok',
    `the applied schema should pass its own check, got: ${here.silo_action_history_and_batches}`);

  const bare = new PGlite();
  await bare.exec(`create schema if not exists public;
    create or replace function public.active_company_id() returns uuid language sql stable as $$ select null::uuid $$;`);
  const away = await bare.query(sqlBlock);
  assert.equal(away.rows[0].silo_action_history_and_batches, 'skip — Ask SILO actions not present');
  // Merged, not applied: the cards are there and this migration is not. That
  // must read MISSING rather than abort, or it takes every other check in the
  // file down with it between a merge and its apply.
  await bare.exec('create table public.silo_action_requests (id uuid primary key, capability text)');
  const owed = await bare.query(sqlBlock);
  assert.match(owed.rows[0].silo_action_history_and_batches, /^MISSING — run 20261207180000/);
  await bare.close();
});

await test('Q: the browser may not write SILO\u2019s own record of what a card did', async () => {
  await asSuper();
  // `was` and `becomes` are what an undo is built from. A browser that could
  // write either could forge an undo into any value at all, so the write
  // belongs to the three definer functions alone.
  const forgeable = await rows(`select column_name, grantee, privilege_type
      from information_schema.column_privileges
     where table_schema = 'public' and table_name = 'silo_action_request_targets'
       and column_name in ('was', 'becomes')
       and grantee in ('authenticated', 'anon')
       and privilege_type in ('INSERT', 'UPDATE')`);
  assert.deepEqual(forgeable, [],
    `the browser must not be able to write was/becomes: ${JSON.stringify(forgeable)}`);

  // Nor rewrite or delete the record of what the card did afterwards.
  const rewritable = await rows(`select grantee, privilege_type
      from information_schema.role_table_grants
     where table_schema = 'public' and table_name = 'silo_action_request_targets'
       and grantee in ('authenticated', 'anon')
       and privilege_type in ('UPDATE', 'DELETE', 'TRUNCATE')`);
  assert.deepEqual(rewritable, [],
    `the record of what a card did must not be rewritable from a browser: ${JSON.stringify(rewritable)}`);

  // And `anon` holds nothing at all on either table.
  const anonHas = await rows(`select table_name, privilege_type
      from information_schema.role_table_grants
     where table_schema = 'public' and grantee = 'anon'
       and table_name in ('silo_action_requests', 'silo_action_request_targets')`);
  assert.deepEqual(anonHas, [], `anon must hold nothing on the cards: ${JSON.stringify(anonHas)}`);

  // What the revoke must NOT take away: the page still reads the records, and
  // still writes the six columns a proposal fills in.
  const kept = await rows(`select column_name from information_schema.column_privileges
     where table_schema = 'public' and table_name = 'silo_action_request_targets'
       and grantee = 'authenticated' and privilege_type = 'INSERT'
     order by column_name`);
  assert.deepEqual(kept.map(r => r.column_name),
    ['action_id', 'capability', 'company_entity_id', 'label', 'target_id', 'target_table'],
    'the proposal path must keep exactly the six columns it fills in');
  assert.ok(await one(`select has_table_privilege('authenticated',
    'public.silo_action_request_targets', 'select') as ok`).then(r => r.ok),
    'the page must still be able to read its own cards');
  // The parent keeps select, insert and update: a requester may cancel their
  // own proposed card (20261205031000).
  const parent = await rows(`select privilege_type from information_schema.role_table_grants
     where table_schema = 'public' and table_name = 'silo_action_requests'
       and grantee = 'authenticated' order by privilege_type`);
  assert.deepEqual(parent.map(r => r.privilege_type), ['INSERT', 'SELECT', 'UPDATE'],
    'the parent card table keeps exactly select, insert and update');
});

await test('R: the two batch triggers are on the anon-reachable allowlist, and are trigger functions', async () => {
  // They are SECURITY DEFINER and anon-callable because of Supabase's schema
  // default. That is safe only because they are TRIGGER functions: called
  // directly they raise "can only be called as a trigger" before touching a
  // row, and neither reads an argument. If either ever stops being one, this
  // fails and the allowlist entry has to be reconsidered.
  await asSuper();
  const fns = await rows(`select p.proname, pg_get_function_result(p.oid) as returns, p.pronargs
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('silo_action_request_targets_guard', 'silo_action_request_targets_release')
     order by p.proname`);
  assert.equal(fns.length, 2, 'both triggers exist');
  for (const fn of fns) {
    assert.equal(fn.returns, 'trigger', `${fn.proname} must be a trigger function`);
    assert.equal(Number(fn.pronargs), 0, `${fn.proname} must read no argument`);
  }
  const verify = await readFile(new URL('../../supabase/verify_v2_schema.sql', import.meta.url), 'utf8');
  const allowlist = verify.slice(verify.indexOf("select 'Definer functions reachable by anon' as check_name,"));
  const block = allowlist.slice(0, allowlist.indexOf('else') + 4);
  for (const name of ['silo_action_request_targets_guard', 'silo_action_request_targets_release']) {
    assert.ok(block.includes(`'${name}'`),
      `${name} must be on the reviewed allowlist, or the drift check goes red every night`);
  }
});

await test('S: the CI loop runs exactly the mutations this suite knows', async () => {
  // Adding a mutation means editing two files, and the drift between them has
  // bitten this suite three times. Worse than a missing name is a STALE one:
  // the suite throws `unknown mutation`, the loop sees a non-zero exit and
  // reports "failed the suite, as it must", and a mutation that tests nothing
  // reads as a mutation that works. `forgednote` sat in the loop that way
  // since #1554: it was implemented in this file and never added to MUTS.
  const wf = await readFile(new URL('../../.github/workflows/silo-chat-tests.yml', import.meta.url), 'utf8');
  const line = wf.split('\n').find(l => l.includes('ASK_SILO_ACTIONS_MUTATION') ? false : l.includes('for m in') && l.includes('nogrant'));
  assert.ok(line, 'the mutation loop is in .github/workflows/silo-chat-tests.yml');
  const named = line.slice(line.indexOf('for m in') + 8, line.lastIndexOf(';')).trim().split(/\s+/);
  const missing = MUTS.filter(m => !named.includes(m));
  const stale = named.filter(m => !MUTS.includes(m));
  assert.deepEqual(missing, [], `these mutations run in no workflow: ${missing.join(', ')}`);
  assert.deepEqual(stale, [],
    `the loop names mutations this suite does not know, so each one only ever throws: ${stale.join(', ')}`);
});


await test('T: a past-deadline card stops occupying the one-open-card slot', async () => {
  // Three cards in A and one in B, inserted as the service role so the test is
  // about the sweep and not about who may propose.
  await asService();
  await db.query(`insert into public.silo_action_requests
      (id, company_entity_id, capability, title, detail, connection_id, status,
       requested_by, expires_at, approved_by, approved_at)
    values
      ('eeeeeeee-0000-4000-8000-00000000d001', $1, 'call_connected_tool', 'Dead one',
       '{"tool":"dead_tool"}'::jsonb, $3, 'proposed', $5, now() - interval '2 hours', null, null),
      ('eeeeeeee-0000-4000-8000-00000000d002', $1, 'call_connected_tool', 'Live one',
       '{"tool":"live_tool"}'::jsonb, $3, 'proposed', $5, now() + interval '20 minutes', null, null),
      ('eeeeeeee-0000-4000-8000-00000000d003', $1, 'call_connected_tool', 'In flight',
       '{"tool":"flight_tool"}'::jsonb, $3, 'running', $5, now() - interval '2 hours', $5, now()),
      ('eeeeeeee-0000-4000-8000-00000000d004', $2, 'call_connected_tool', 'Theirs, dead',
       '{"tool":"dead_tool"}'::jsonb, $4, 'proposed', $6, now() - interval '2 hours', null, null)`,
    [A, B, saved.id, theirs.id, UA, UB]);

  await as(UA, A);
  const closed = await one('select public.silo_action_expire_overdue() as n');
  assert.equal(Number(closed.n), 1, 'exactly the one past-deadline proposed card in this workspace closes');

  await asService();
  const after = await rows(`select id, status from public.silo_action_requests
     where id::text like 'eeeeeeee-0000-4000-8000-00000000d00%' order by id`);
  assert.deepEqual(after.map(r => r.status), ['expired', 'proposed', 'running', 'proposed'],
    'the dead card expires; the live one, the in-flight one and the other workspace’s are untouched');

  // The point of all this: the slot is free, so the same ask can be raised again.
  await as(UA, A);
  const again = await fails(`insert into public.silo_action_requests
      (company_entity_id, capability, title, detail, connection_id, requested_by)
    values ($1, 'call_connected_tool', 'Dead one, again', '{"tool":"dead_tool"}'::jsonb, $2, $3)`,
    [A, saved.id, UA]);
  assert.equal(again, null, 'with the dead card closed, the identical ask is proposable again');
});

await test('U: the sweep is callable by a signed-in person and by nobody else', async () => {
  await asSuper();
  const who = await rows(`select r.rolname from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      cross join (values ('anon'), ('authenticated'), ('silo_revoked'), ('silo_integration')) v(rolname)
      join pg_roles r on r.rolname = v.rolname
     where n.nspname = 'public' and p.proname = 'silo_action_expire_overdue'
       and has_function_privilege(r.rolname, p.oid, 'execute')
     order by r.rolname`);
  assert.deepEqual(who.map(r => r.rolname), ['authenticated'],
    'only a signed-in person may run the sweep');
  const def = await one(`select p.prosecdef, p.proconfig from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'silo_action_expire_overdue'`);
  assert.equal(def.prosecdef, true, 'definer: the blocking card may be a coworker’s');
  assert.ok((def.proconfig || []).some(c => /^search_path=/.test(c)),
    'a definer function pins its search_path');
});

await test('V: a workspace with no active company sweeps nothing', async () => {
  // active_company_id() is null in a tab that never switched; a definer
  // function whose filter went null-blind would walk the whole table.
  await asService();
  await db.query(`insert into public.silo_action_requests
      (id, company_entity_id, capability, title, detail, connection_id, status, requested_by, expires_at)
    values ('eeeeeeee-0000-4000-8000-00000000d005', $1, 'call_connected_tool', 'Dead, no tab',
            '{"tool":"notab_tool"}'::jsonb, $2, 'proposed', $3, now() - interval '2 hours')`,
    [A, saved.id, UA]);
  await as(UA, '');
  const closed = await one('select public.silo_action_expire_overdue() as n');
  assert.equal(Number(closed.n), 0, 'no active company means no rows to close');
  await asService();
  const still = await one(`select status from public.silo_action_requests
     where id = 'eeeeeeee-0000-4000-8000-00000000d005'`);
  assert.equal(still.status, 'proposed', 'nothing was touched');
});

// ──────────────────────────────────────────────────────────────────────────
// ROUTINES (20261208230000). A card a person already approved, raised again
// by the clock. The whole firing path is SQL -- raising a card reaches nothing
// outside the database -- so this is where it is proved.
//
// What the routine tests prove:
//   W  the SQL cadence agrees with the JavaScript one, including across both
//      DST changes, in five zones
//   X  a routine is saved from the caller's OWN card, one that actually ran,
//      and never from a batch, a stranger's, or a capability they may not act on
//   Y  nobody but the clock writes either table -- in particular the slot
//   Z  a routine is its owner's and the workspace admin's, and nobody else's
//  AA  a firing raises the same card, attributed to the owner, with its record
//      row, and records one `raised` run
//  AB  the first tick ARMS the routine and fires nothing
//  AC  every skip is a reason: a card already waiting, a record already in
//      that state, the ceiling, lost authority (which pauses it), a workspace
//      switched off, a tool no longer allowed, a record that is gone
//  AD  the slot is a lease: a second pass in the same minute raises nothing
//  AE  the firing and the tick are the clock's alone
//  AF  the authority CASE here lists exactly what silo_action_approve's does
//
// And since 20261209190000, a routine is a RULE:
//  AI  a clock routine cannot name a record AT ALL -- the constraint refuses
//      it, and keeping a card is a pin with no cadence
//  AJ  a firing asks the rule, raises ONE card of every new match, and records
//      what it matched
//  AK  once per record, for good: a second firing raises nothing about a
//      record it already asked about, even after the person refused it
//  AL  the cap is 25 on the CARD and not on the read, and what is left over is
//      said rather than dropped
//  AM  a rule's two silences are different reasons: nothing matched, and
//      everything had been asked already
//  AN  the finders are ours: no client may write one, and every row is one
//      self-scoping SELECT
//  AO  every record_write declaration names a column that EXISTS -- the test
//      that would have caught set_payment_request_state writing `status` to a
//      table whose column is `workflow_status`
// ──────────────────────────────────────────────────────────────────────────


const CARD_DONE = 'eeeeeeee-0000-4000-8000-00000000f001';   // UA's own, carried out
const CARD_OPEN = 'eeeeeeee-0000-4000-8000-00000000f002';   // never answered
const CARD_BATCH = 'eeeeeeee-0000-4000-8000-00000000f003';  // several records
const CARD_THEIRS = 'eeeeeeee-0000-4000-8000-00000000f004'; // UC's, in A
const RPO2 = 'cccccccc-0000-4000-8000-000000000002';
const RPO3 = 'cccccccc-0000-4000-8000-000000000003';

// As the owner, not service_role: this fixture never granted service_role the
// table privileges the real project has, and the point here is routines.
await asSuper();
await db.query(`insert into public.po_headers (id, company_entity_id, po_name, status)
  values ($1, $2, 'Incotexco-481', 'Draft'), ($3, $2, 'Incotexco-482', 'Draft')`, [RPO2, A, RPO3]);
// Earlier sections moved the fixture's first purchase order about. A routine
// whose record already holds the value it would set is a SKIP (which is its own
// test below), so this section starts it where the card's `now` says it is.
await db.query(`update public.po_headers set status = 'Draft' where id = $1`, [PO]);
// Four cards to save routines from, inserted as the service role because this
// section is about routines, not about who may propose.
await db.query(`insert into public.silo_action_requests
    (id, company_entity_id, capability, title, detail, target_table, target_id, status,
     requested_by, approved_by, approved_at, settled_at, expires_at)
  values
    ($1, $5, 'set_po_status', 'Move Incotexco-480 to Sent to Factory',
     '{"kind":"record_write","record":"Incotexco-480","field":"status","now":"Draft","becomes":"Sent to Factory","becomes_label":"Sent to Factory"}'::jsonb,
     'po_headers', $6, 'done', $9, $9, now(), now(), now() + interval '30 minutes'),
    ($2, $5, 'set_po_status', 'Move Incotexco-481 to Sent to Factory',
     '{"kind":"record_write","record":"Incotexco-481","field":"status","now":"Draft","becomes":"Sent to Factory"}'::jsonb,
     'po_headers', $7, 'proposed', $9, null, null, null, now() + interval '30 minutes'),
    ($3, $5, 'set_po_status', 'Move two POs to Sent to Factory',
     '{"kind":"record_write","record":"2 purchase-order steps","field":"status","becomes":"Sent to Factory"}'::jsonb,
     null, null, 'done', $9, $9, now(), now(), now() + interval '30 minutes'),
    ($4, $5, 'set_po_status', 'Move Incotexco-482 to Sent to Factory',
     '{"kind":"record_write","record":"Incotexco-482","field":"status","now":"Draft","becomes":"Sent to Factory"}'::jsonb,
     'po_headers', $8, 'done', $10, $10, now(), now(), now() + interval '30 minutes')`,
  [CARD_DONE, CARD_OPEN, CARD_BATCH, CARD_THEIRS, A, PO, RPO2, RPO3, UA, UC]);
await db.query(`insert into public.silo_action_request_targets
    (company_entity_id, action_id, capability, target_table, target_id, label, status, settled_at)
  values ($1, $2, 'set_po_status', 'po_headers', $3, 'Incotexco-480', 'done', now()),
         ($1, $4, 'set_po_status', 'po_headers', $5, 'Incotexco-481', 'pending', null),
         ($1, $6, 'set_po_status', 'po_headers', $5, 'A', 'done', now()),
         ($1, $6, 'set_po_status', 'po_headers', $3, 'B', 'done', now()),
         ($1, $7, 'set_po_status', 'po_headers', $8, 'Incotexco-482', 'done', now())`,
  [A, CARD_DONE, PO, CARD_OPEN, RPO2, CARD_BATCH, CARD_THEIRS, RPO3]);
// The open card has to go, or the routine's own first firing skips on it.
await db.query(`update public.silo_action_requests set status = 'cancelled' where id = $1`, [CARD_OPEN]);

await test('W: the SQL cadence agrees with the JavaScript one, zone for zone', async () => {
  const { computeNextRunAt } = await import('../lib/report-email-deliver-core.mjs');
  const cadences = ['daily_0600', 'weekdays_0700', 'monday_0700', 'month_first_0700',
    'daily_0030', 'weekdays_2359', 'daily_9999', 'nonsense_0700', 'weekdays_1200'];
  const zones = ['America/Los_Angeles', 'America/New_York', 'UTC', 'Asia/Tokyo', 'Pacific/Auckland'];
  const froms = [
    '2026-03-07T12:00:00Z', '2026-03-08T09:00:00Z',   // spring forward (US)
    '2026-11-01T05:30:00Z', '2026-10-31T20:00:00Z',   // fall back (US)
    '2026-04-04T12:00:00Z', '2026-09-26T12:00:00Z',   // both NZ changes
    '2026-12-12T18:00:00Z', '2026-12-13T18:00:00Z',   // Sat and Sun
    '2026-12-31T23:30:00Z', '2026-02-27T12:00:00Z', '2028-02-28T12:00:00Z',
  ];
  let checked = 0;
  for (const cadence of cadences) {
    for (const tz of zones) {
      for (const from of froms) {
        const sqlAnswer = await one(
          'select public.silo_routine_next_run_at($1, $2, $3::timestamptz) as at',
          [cadence, tz, from]);
        const jsAnswer = computeNextRunAt(cadence, tz, new Date(from));
        assert.equal(new Date(sqlAnswer.at).toISOString(), new Date(jsAnswer).toISOString(),
          `${cadence} in ${tz} from ${from}: the clock and the browser must agree`);
        checked += 1;
      }
    }
  }
  assert.ok(checked >= 400, `the parity fixtures must be worth running (${checked})`);
  // And a cadence of nothing is no schedule at all, rather than tomorrow.
  const none = await one('select public.silo_routine_next_run_at(null, $1, now()) as at', ['UTC']);
  assert.equal(none.at, null, 'no cadence means no slot');
});

// A finder for THIS fixture. The five SILO ships read tables this fixture does
// not have (requests, concepts, tests, bookings, payment requests with dates),
// so the rules exercised here are COMPANY rows over po_headers -- which also
// proves the other half of the design: a company's own sentence, with no
// company name anywhere in shared code.
await asSuper();
await db.query(`insert into public.silo_routine_finders
    (finder_key, company_entity_id, capability, sentence, becomes, query)
  values ('test_drafts', $1, 'set_po_status',
    'every purchase order still a draft', 'Sent to Factory',
    $q$select h.id, h.po_name as label from public.po_headers h
        where h.company_entity_id = $1 and h.status = 'Draft' order by h.po_name$q$)`, [A]);
await db.query(`insert into public.silo_routine_finders
    (finder_key, company_entity_id, capability, sentence, becomes,
     param_label, param_default, param_min, param_max, query)
  values ('test_drafts_named', $1, 'set_po_status',
    'every purchase order still a draft whose name is longer than N characters', 'Sent to Factory',
    'characters in the name', 4, 0, 50,
    $q$select h.id, h.po_name as label from public.po_headers h
        where h.company_entity_id = $1 and h.status = 'Draft'
          and length(coalesce(h.po_name, '')) > $2 order by h.po_name$q$)`, [A]);
// A rule whose value this workspace does not offer: 'Approved' is in
// po_status_options with ai_settable false.
await db.query(`insert into public.silo_routine_finders
    (finder_key, company_entity_id, capability, sentence, becomes, query)
  values ('test_approve_everything', $1, 'set_po_status',
    'every purchase order still a draft, approved', 'Approved',
    $q$select h.id, h.po_name as label from public.po_headers h
        where h.company_entity_id = $1 and h.status = 'Draft'$q$)`, [A]);

const saveRule = async (key, param, cadence) => (await one(
  `select public.silo_routine_save_rule($1, $2, $3, null, null) as id`,
  [key, param ?? null, cadence || 'weekdays_0700'])).id;

await test('X: keeping a card is a PIN, and a clock over one record is refused', async () => {
  await as(UA, A);
  // THE THING BLAKE ASKED FOR, 2026-12-09: "definitely don't want to lock to
  // single items." A cadence over one card's own record is refused by name.
  const clocked = await fails(
    `select public.silo_routine_save_from_action($1, 'Move 480 every weekday', 'weekdays_0700', null, 'clock')`,
    [CARD_DONE]);
  assert.ok(clocked && /pin_only/.test(clocked),
    'a clock routine is one of SILO’s rules, never a replay of one record');
  const alsoClocked = await fails(
    `select public.silo_routine_save_from_action($1, 'Clock, no cadence', null, null, 'clock')`, [CARD_DONE]);
  assert.ok(alsoClocked && /pin_only/.test(alsoClocked), 'and asking for the clock by name is the same refusal');

  // Kept as a pin: something you press.
  const made = await one(
    `select public.silo_routine_save_from_action($1, 'Move 480', null, null, 'manual') as id`, [CARD_DONE]);
  const row = await one('select * from public.silo_routines where id = $1', [made.id]);
  assert.equal(row.firing, 'manual', 'a kept card is a pin');
  assert.equal(row.cadence_preset, null, 'with no cadence');
  assert.equal(row.finder_key, null, 'and no rule behind it');
  assert.equal(row.target_id, PO, 'the record is copied from the card');
  assert.equal(row.card_title, 'Move Incotexco-480 to Sent to Factory', 'the card keeps its own words');
  assert.equal(row.detail.becomes, 'Sent to Factory', 'the arguments are the approved ones, copied');
  assert.equal(row.level, 'raise', 'a routine raises a card and nothing else');

  const again = await fails(
    `select public.silo_routine_save_from_action($1, 'Twice', null, null, 'manual')`, [CARD_DONE]);
  assert.ok(again && /already_a_routine/.test(again), 'one pin per thing, per person');
  const theirs = await fails(
    `select public.silo_routine_save_from_action($1, 'Not mine', null, null, 'manual')`, [CARD_THEIRS]);
  assert.ok(theirs && /not_your_action/.test(theirs), 'a routine runs as its owner, so it is saved from their own card');
  const unpressed = await fails(
    `select public.silo_routine_save_from_action($1, 'Never ran', null, null, 'manual')`, [CARD_OPEN]);
  assert.ok(unpressed && /action_not_done/.test(unpressed), 'a card nobody pressed proves nothing');
  const batch = await fails(
    `select public.silo_routine_save_from_action($1, 'Several', null, null, 'manual')`, [CARD_BATCH]);
  assert.ok(batch && /batch_not_a_pin/.test(batch), 'a card of several records is a rule, not a pin');

  await as(UB, B);
  const outside = await fails(
    `select public.silo_routine_save_from_action($1, 'Theirs', null, null, 'manual')`, [CARD_DONE]);
  assert.ok(outside && /not_your_action/.test(outside), 'another workspace sees no card to keep');

  await as(UA, A);
  await db.query('select public.silo_routine_delete($1)', [made.id]);
});

await test('AI: a clock routine cannot name a record, by constraint', async () => {
  // Not "the save path refuses it" -- the TABLE refuses it. A later caller,
  // a later migration or a hand-written insert cannot put one back.
  await asSuper();
  const forced = await fails(`insert into public.silo_routines
      (company_entity_id, name, card_title, capability, detail, target_table, target_id,
       firing, cadence_preset, timezone, created_by)
    values ($1, 'Locked to one', 'Locked to one', 'set_po_status', '{}'::jsonb, 'po_headers', $2,
            'clock', 'daily_0600', 'UTC', $3)`, [A, PO, UA]);
  assert.ok(forced && /silo_routines_clock_is_a_rule|violates check/i.test(forced),
    'a clock routine with a record is not a storable row');
  // And a clock routine with no rule at all is just as impossible.
  const ruleless = await fails(`insert into public.silo_routines
      (company_entity_id, name, card_title, capability, detail, firing, cadence_preset, timezone, created_by)
    values ($1, 'No rule', 'No rule', 'set_po_status', '{}'::jsonb, 'clock', 'daily_0600', 'UTC', $2)`, [A, UA]);
  assert.ok(ruleless && /silo_routines_clock_is_a_rule|violates check/i.test(ruleless),
    'a clock routine without a finder is not a storable row either');
  // A pin may not carry a rule's number.
  const mixed = await fails(`insert into public.silo_routines
      (company_entity_id, name, card_title, capability, detail, firing, timezone, finder_key, created_by)
    values ($1, 'Pin with a rule', 'Pin with a rule', 'set_po_status', '{}'::jsonb, 'manual', 'UTC', 'test_drafts', $2)`,
  [A, UA]);
  assert.ok(mixed && /silo_routines_clock_is_a_rule|violates check/i.test(mixed), 'a pin is not a rule');
});

await test('AI: a rule is saved from the list, with its number held inside its own bounds', async () => {
  await as(UA, A);
  const id = await saveRule('test_drafts_named', 999);
  const row = await one('select * from public.silo_routines where id = $1', [id]);
  assert.equal(row.finder_key, 'test_drafts_named');
  assert.equal(row.finder_param, 50, 'a number past the rule’s own maximum is held at it, never stored');
  assert.equal(row.target_id, null, 'a rule names no record');
  assert.equal(row.card_title,
    'Every purchase order still a draft whose name is longer than 50 characters',
    'the card says the rule, with the number in it');
  assert.equal(row.detail.becomes, 'Sent to Factory', 'and what it would set');
  assert.equal(row.next_run_at, null, 'the clock arms it, not the caller');

  await db.query('select public.silo_routine_set_param($1, 4)', [id]);
  const tuned = await one('select finder_param, card_title from public.silo_routines where id = $1', [id]);
  assert.equal(tuned.finder_param, 4, 'the number can be changed without rebuilding the rule');
  assert.equal(tuned.card_title,
    'Every purchase order still a draft whose name is longer than 4 characters',
    'and the title is rewritten with it, so the row and the card cannot drift');

  const twice = await fails(`select public.silo_routine_save_rule('test_drafts_named', 4, 'daily_0600', null, null)`);
  assert.ok(twice && /already_a_routine/.test(twice), 'one rule per sentence, per person');

  const unknown = await fails(`select public.silo_routine_save_rule('no_such_rule', 1, 'daily_0600', null, null)`);
  assert.ok(unknown && /no_such_rule/.test(unknown), 'a rule this workspace does not have is not a rule');

  // A value the workspace does not offer: 'Approved' is in po_status_options
  // with ai_settable false, which is how approving stays a person's.
  const notOffered = await fails(`select public.silo_routine_save_rule('test_approve_everything', null, 'daily_0600', null, null)`);
  assert.ok(notOffered && /value_not_offered/.test(notOffered),
    'a rule cannot be kept to write a step the workspace does not offer');

  const badCadence = await fails(`select public.silo_routine_save_rule('test_drafts', null, 'hourly_0600', null, null)`);
  assert.ok(badCadence && /bad_cadence/.test(badCadence), 'an unknown cadence is refused where it can still be said');

  // Another workspace is offered neither this company's rules nor its records.
  await as(UB, B);
  const theirs = await fails(`select public.silo_routine_save_rule('test_drafts', null, 'daily_0600', null, null)`);
  assert.ok(theirs && /no_such_rule/.test(theirs), 'a company’s own sentence belongs to that company');

  await as(UA, A);
  await db.query('select public.silo_routine_delete($1)', [id]);
});

await test('AI: the page is offered sentences, with what each one matches now', async () => {
  await as(UA, A);
  const offered = await rows('select * from public.silo_routine_rules_available()');
  const keys = offered.map(r => r.finder_key);
  assert.ok(keys.includes('test_drafts'), 'this workspace’s own rules are offered');
  assert.ok(!keys.includes('test_approve_everything'),
    'a rule whose value the workspace does not offer is not on the list at all');
  const draft = offered.find(r => r.finder_key === 'test_drafts');
  assert.ok(draft.matches_now >= 2, `a rule says how many records it would act on now (${draft.matches_now})`);
  assert.equal(draft.kept, false, 'and whether this person already keeps it');
  assert.equal(draft.noun, 'purchase-order step', 'in the words the capability uses');
  assert.equal(draft.becomes_label, 'Sent to Factory');
  assert.equal(draft.title, 'Every purchase order still a draft', 'a sentence, capitalised');
  // NOT A CAPABILITY ID ANYWHERE. Blake's screenshot of the live page had
  // call_connected_tool and send_po_email on it.
  const text = JSON.stringify(offered);
  for (const id of ['set_po_status', 'call_connected_tool', 'send_po_email', 'po_headers', 'select ']) {
    assert.ok(!text.includes(id), `the page is never handed ${id}`);
  }

  const id = await saveRule('test_drafts');
  const after = await rows('select * from public.silo_routine_rules_available()');
  assert.equal(after.find(r => r.finder_key === 'test_drafts').kept, true, 'a kept rule says so');
  await db.query('select public.silo_routine_delete($1)', [id]);

  // Another workspace is offered the rules SILO SHIPS -- which is the point of
  // shipping them -- and none of this company's own.
  await as(UB, B);
  const theirs = (await rows('select * from public.silo_routine_rules_available()')).map(r => r.finder_key);
  assert.ok(!theirs.some(k => k.startsWith('test_')), 'none of this company’s own sentences');
});

await test('Y: nobody but the clock writes a routine, and nobody writes the slot', async () => {
  await as(UA, A);
  const forged = await fails(`insert into public.silo_routines
      (company_entity_id, name, card_title, capability, detail, firing, cadence_preset, timezone, finder_key, created_by)
    values ($1, 'Forged', 'Forged', 'set_po_status', '{}'::jsonb, 'clock', 'daily_0600', 'UTC', 'test_drafts', $2)`, [A, UA]);
  assert.ok(forged && /permission denied|policy/i.test(forged), 'there is no insert route for a client');

  const id = await saveRule('test_drafts');
  const moved = await fails('update public.silo_routines set next_run_at = now() where id = $1', [id]);
  assert.ok(moved && /permission denied|policy/i.test(moved), 'a client must not bring a slot forward');
  const removed = await fails('delete from public.silo_routines where id = $1', [id]);
  assert.ok(removed && /permission denied|policy/i.test(removed), 'removal goes through the function too');
  const run = await fails(`insert into public.silo_routine_runs (company_entity_id, routine_id, outcome)
    values ($1, $2, 'raised')`, [A, id]);
  assert.ok(run && /permission denied|policy/i.test(run), 'the run log is the clock’s');
  const seen = await fails(`insert into public.silo_routine_record_runs (company_entity_id, routine_id, target_id)
    values ($1, $2, $3)`, [A, id, PO]);
  assert.ok(seen && /permission denied|policy/i.test(seen),
    'and so is the once-per-record log -- a client writing it could silence a rule, or make it ask again');

  await db.query('select public.silo_routine_set_paused($1, true, $2)', [id, 'Not now']);
  const paused = await one('select is_paused, paused_reason from public.silo_routines where id = $1', [id]);
  assert.equal(paused.is_paused, true);
  assert.equal(paused.paused_reason, 'Not now');
  await db.query('select public.silo_routine_delete($1)', [id]);
});

await test('AN: the finders are ours, and every one is a self-scoping SELECT', async () => {
  await as(UA, A);
  const denied = await fails(`insert into public.silo_routine_finders
      (finder_key, company_entity_id, capability, sentence, becomes, query)
    values ('mine', $1, 'set_po_status', 'every purchase order, mine now', 'Sent to Factory',
            'select h.id, h.po_name as label from public.po_headers h where h.company_entity_id = $1')`, [A]);
  assert.ok(denied && /permission denied|policy/i.test(denied),
    'a person picks a sentence and never writes SQL: there is no write route at all');
  const edited = await fails(`update public.silo_routine_finders set query = 'select 1' where finder_key = 'test_drafts'`);
  assert.ok(edited && /permission denied|policy/i.test(edited), 'nor edits one');

  // Another workspace's own sentence is not even readable; the shipped ones are.
  await as(UB, B);
  const visible = (await rows('select finder_key, company_entity_id from public.silo_routine_finders'))
  assert.ok(!visible.some(f => f.finder_key.startsWith('test_')),
    'a company sees the rules SILO ships plus its own, and nobody else’s');
  assert.ok(visible.length >= 5 && visible.every(f => f.company_entity_id === null),
    'and what it does see is what SILO ships');

  // And the shape every row is held to.
  await asSuper();
  const all = await rows('select finder_key, query, becomes from public.silo_routine_finders');
  assert.ok(all.length >= 6, 'the shipped rules and the fixture’s own');
  for (const f of all) {
    assert.match(f.query, /^\s*select\s/i, `${f.finder_key}: one SELECT`);
    assert.ok(!f.query.includes(';'), `${f.finder_key}: one statement`);
    assert.ok(f.query.includes('company_entity_id = $1'),
      `${f.finder_key}: scopes itself to the company, which in a definer function IS the boundary`);
    assert.ok(!/\y(insert|update|delete|drop|alter|grant|revoke|create|truncate)\y/i.test(f.query),
      `${f.finder_key}: reads only`);
  }
  // The CHECK is what makes that true of a row nobody has written yet.
  const bad = await fails(`insert into public.silo_routine_finders
      (finder_key, capability, sentence, becomes, query)
    values ('unscoped', 'set_po_status', 'every purchase order anywhere at all', 'Sent to Factory',
            'select h.id, h.po_name as label from public.po_headers h')`);
  assert.ok(bad && /query_shape|violates check/i.test(bad), 'a read that does not scope itself cannot be stored');
  const writes = await fails(`insert into public.silo_routine_finders
      (finder_key, capability, sentence, becomes, query)
    values ('writer', 'set_po_status', 'every purchase order, and move it myself', 'Sent to Factory',
            'select h.id from public.po_headers h where h.company_entity_id = $1; update public.po_headers set status = $$x$$')`);
  assert.ok(writes && /query_shape|violates check/i.test(writes), 'nor can a second statement');
});

await test('AO: every record_write declaration names a column that exists', async () => {
  // THE TEST THAT WAS MISSING. set_payment_request_state declared `status` on
  // payment_requests, whose column is `workflow_status`, from 20261207060000
  // until 20261209190000 -- and the old fixture happened to have a `status`
  // column, so nothing here noticed. The catalog is the only honest judge.
  await asSuper();
  const caps = await rows(`select capability, target_table, record_write->>'column' as col,
      record_write->>'find_by' as find_by
    from public.silo_action_capabilities where active and record_write is not null`);
  assert.ok(caps.length >= 3, 'there are declarations to check');
  let checked = 0;
  for (const c of caps) {
    // This fixture holds some of production's tables and not others; a table
    // that is not here is checked by the verify fragment instead, which runs
    // against the real database.
    const present = await one(`select count(*)::int as n from information_schema.tables
       where table_schema = 'public' and table_name = $1`, [c.target_table]);
    if (!present.n) continue;
    const col = await one(`select count(*)::int as n from information_schema.columns
       where table_schema = 'public' and table_name = $1 and column_name = $2`, [c.target_table, c.col]);
    assert.equal(col.n, 1, `${c.capability} writes public.${c.target_table}.${c.col}, which does not exist`);
    if (c.find_by) {
      const fb = await one(`select count(*)::int as n from information_schema.columns
         where table_schema = 'public' and table_name = $1 and column_name = $2`, [c.target_table, c.find_by]);
      assert.equal(fb.n, 1, `${c.capability} finds records by ${c.find_by}, which does not exist`);
    }
    checked += 1;
  }
  assert.ok(checked >= 3, `the declarations this fixture can judge were judged (${checked})`);
});

await test('Z: a routine is its owner’s and the workspace admin’s', async () => {
  await as(UA, A);
  const id = await saveRule('test_drafts');
  assert.equal((await rows('select id from public.silo_routines')).length, 1, 'the owner sees it');

  await as(UC, A);   // the workspace admin in this fixture
  assert.equal((await rows('select id from public.silo_routines')).length, 1,
    'an admin can find the thing raising cards in their workspace');
  await db.query('select public.silo_routine_set_paused($1, true, $2)', [id, 'Admin stopped it']);

  await as(UB, B);
  assert.equal((await rows('select id from public.silo_routines')).length, 0, 'another workspace sees none of it');
  const theirReach = await fails('select public.silo_routine_delete($1)', [id]);
  assert.ok(theirReach && /not_yours/.test(theirReach), 'and cannot reach it by id');

  await as(UA, A);
  await db.query('select public.silo_routine_set_paused($1, false)', [id]);
  await db.query('select public.silo_routine_delete($1)', [id]);
});

// The firing path. Every one of these forces the slot into the past as the
// owner of the database (no client may write it, which is test Y) and then
// calls the clock's own function, so what runs is the real wiring.
const forceDue = async (id) => {
  await asSuper();
  await db.query(`update public.silo_routines set next_run_at = now() - interval '1 minute' where id = $1`, [id]);
};
const fire = async () => {
  await asSuper();
  return (await one('select public.silo_routines_raise_due(50) as out')).out;
};
const lastRun = async (id) => {
  await asSuper();
  return one(`select outcome, reason, action_id, detail from public.silo_routine_runs
     where routine_id = $1 order by fired_at desc, id desc limit 1`, [id]);
};
/** Every draft purchase order of this workspace, which is what the fixture's
 *  rule matches -- so a test can say what the card should hold. */
const draftPos = async () => {
  await asSuper();
  return (await rows(`select id, po_name from public.po_headers
     where company_entity_id = $1 and status = 'Draft' order by po_name`, [A]));
};
/** Clears whatever a previous test left open, so a firing is not judged on
 *  somebody else's card. */
const clearCards = async () => {
  await asSuper();
  // 'skipped' is a target's own word for "not carried out"; 'cancelled' is the
  // CARD's. Mixing them up is a check violation, which is the constraint doing
  // its job.
  await db.query(`update public.silo_action_request_targets set status = 'skipped', settled_at = now()
     where status = 'pending'`);
  await db.query(`update public.silo_action_requests set status = 'cancelled', updated_at = now()
     where status in ('proposed', 'approved', 'running')`);
};

await test('AB: the first tick arms a new routine and fires nothing', async () => {
  await clearCards();
  await as(UA, A);
  const id = await saveRule('test_drafts');
  const armed = await fire();
  assert.equal(Number(armed.armed), 1, 'the slot is filled in');
  assert.equal(Number(armed.raised), 0, 'and nothing is raised on the minute it was saved');
  await asSuper();
  const row = await one('select next_run_at, last_run_at from public.silo_routines where id = $1', [id]);
  assert.ok(row.next_run_at && new Date(row.next_run_at) > new Date(), 'the first run is its first whole slot');
  assert.equal(row.last_run_at, null, 'arming is not a firing');
  assert.equal((await rows('select id from public.silo_routine_runs where routine_id = $1', [id])).length, 0,
    'and it leaves no run in the log');
  globalThis.__rule = id;
});

await test('AJ: a firing asks the rule and raises ONE card of every match', async () => {
  const id = globalThis.__rule;
  const drafts = await draftPos();
  assert.ok(drafts.length >= 3, `the fixture has drafts to find (${drafts.length})`);

  await forceDue(id);
  const out = await fire();
  assert.equal(Number(out.raised), 1, 'one card, however many records matched');

  // Every draft this person may move, up to the card's cap of 25. The fixture
  // holds one purchase order the authority stub refuses (PO_LOCKED) and one in
  // another workspace, and neither may be on the card.
  const eligible = drafts.filter(d => d.id !== PO_LOCKED);
  const expected = Math.min(eligible.length, 25);
  const run = await lastRun(id);
  assert.equal(run.outcome, 'raised');
  assert.ok(run.action_id, 'a raised run carries the card it raised');
  assert.equal(Number(run.detail.records), expected, 'and says how many records went on it');

  const card = await one('select * from public.silo_action_requests where id = $1', [run.action_id]);
  assert.equal(card.status, 'proposed', 'a routine raises a proposal, never an approval');
  assert.equal(card.requested_by, UA, 'attributed to the person whose routine it is');
  assert.equal(card.capability, 'set_po_status');
  assert.equal(card.target_id, null, 'the card names no single record: its records are its own rows');
  assert.equal(card.target_table, null);
  assert.equal(card.title, 'Every purchase order still a draft', 'the card is the rule, in words');
  assert.equal(card.detail.becomes, 'Sent to Factory', 'and what it would set');
  assert.equal(card.detail.routine_id, id, 'the card says which routine raised it');
  assert.equal(card.detail.from_rule, true);
  assert.ok(new Date(card.expires_at) > new Date(), 'and it has the ordinary deadline');

  const targets = await rows(`select target_id, target_table, label, status
     from public.silo_action_request_targets where action_id = $1 order by label`, [run.action_id]);
  assert.equal(targets.length, expected, 'one row per record the rule matched');
  assert.ok(targets.every(t => eligible.some(d => d.id === t.target_id)),
    'every row is a record the rule found in this workspace');
  assert.ok(!targets.some(t => t.target_id === PO_THEIRS), 'and nothing from another workspace');
  assert.ok(targets.every(t => t.target_table === 'po_headers'), 'each row names the capability’s own table');
  assert.ok(targets.every(t => t.status === 'pending'));

  // THE POINT: it is an ordinary batch card, so the ordinary approval works.
  await as(UA, A);
  const approved = await one('select public.silo_action_approve($1, null) as out', [run.action_id]);
  assert.equal(approved.out.status, 'approved', 'a person presses it through the path that was already there');
  assert.equal(Number(approved.out.records), expected, 'and approves every record on it at once');
});

await test('AK: once per record, for good -- even after the person said no', async () => {
  const id = globalThis.__rule;
  // The person refuses the whole card. A refusal is an answer, and asking
  // again tomorrow because of it is exactly what the dedupe prevents.
  await clearCards();
  await asSuper();
  const seen = await rows('select target_id from public.silo_routine_record_runs where routine_id = $1', [id]);
  const drafts = await draftPos();
  // One row per record that went on the card -- the cap's worth, since the
  // previous test's rule matched more than 25.
  assert.equal(seen.length, 25, 'every record it asked about is remembered');

  // What is left over is picked up first; only once every match has been asked
  // about does the rule go quiet.
  let guard = 0;
  let run;
  for (;;) {
    await clearCards();
    await forceDue(id);
    await fire();
    run = await lastRun(id);
    guard += 1;
    // 'no_authority' is the same silence for this purpose: what is left is a
    // record this person may not move (the fixture keeps one), and nothing is
    // written against it, so it is asked about again and never carded.
    if (run.reason === 'already_raised' || run.reason === 'no_authority' || guard > 6) break;
    assert.equal(run.outcome, 'raised', `firing ${guard} should either raise the rest or go quiet (${run.reason})`);
  }
  assert.equal(run.outcome, 'skipped');
  assert.ok(['already_raised', 'no_authority'].includes(run.reason),
    `it found the same records and had already asked about all of them (${run.reason})`);
  assert.ok(Number(run.detail.matched) >= drafts.length - 2, 'and says what it matched, so a quiet rule is readable');

  // A NEW record, though, is asked about.
  await asSuper();
  const fresh = 'cccccccc-0000-4000-8000-0000000000a1';
  await db.query(`insert into public.po_headers (id, company_entity_id, po_name, status)
    values ($1, $2, 'Zulu-900', 'Draft')`, [fresh, A]);
  await forceDue(id);
  const out = await fire();
  assert.equal(Number(out.raised), 1, 'a record it has not asked about raises a card');
  run = await lastRun(id);
  const targets = await rows('select target_id from public.silo_action_request_targets where action_id = $1', [run.action_id]);
  assert.deepEqual(targets.map(t => t.target_id), [fresh], 'and ONLY that record is on it');
});

await test('AM: a rule that matches nothing raises nothing, and says which silence it was', async () => {
  await clearCards();
  await asSuper();
  // No drafts at all: a different silence from "I already asked".
  await db.query(`update public.po_headers set status = 'Received' where company_entity_id = $1 and status = 'Draft'`, [A]);
  const id = globalThis.__rule;
  await forceDue(id);
  const out = await fire();
  assert.equal(Number(out.raised), 0, 'nothing to do is not a card');
  const run = await lastRun(id);
  assert.equal(run.reason, 'nothing_matched',
    'which is a different fact from already_raised: collapsing the two would make a broken rule look like a tidy workspace');
  assert.equal(Number(run.detail.matched), 0);
});

await test('AL: the cap is 25 on the CARD, and the rest is said rather than dropped', async () => {
  await clearCards();
  await asSuper();
  // 30 fresh drafts, none of them ever asked about.
  const ids = [];
  for (let i = 0; i < 30; i += 1) {
    const id = `cccccccc-0000-4000-8000-0000000b${String(i).padStart(4, '0')}`;
    ids.push(id);
    await db.query(`insert into public.po_headers (id, company_entity_id, po_name, status)
      values ($1, $2, $3, 'Draft')`, [id, A, `Cap-${String(i).padStart(3, '0')}`]);
  }
  await as(UA, A);
  const rule = await saveRule('test_drafts_named', 0, 'daily_0600');
  await fire();            // arms
  await forceDue(rule);
  const out = await fire();
  assert.equal(Number(out.raised), 1, 'one card');
  const run = await lastRun(rule);
  assert.equal(Number(run.detail.records), 25, '25 records on it, which is the cap the batch card enforces');
  assert.equal(Number(run.detail.left_over), Number(run.detail.new) - 25,
    'and what was left over is written down -- never a silent drop and never a second card');
  assert.ok(Number(run.detail.left_over) >= 5, `the rest is waiting (${run.detail.left_over})`);
  const targets = await rows('select target_id from public.silo_action_request_targets where action_id = $1', [run.action_id]);
  assert.equal(targets.length, 25);

  // The next firing picks up what was left, because nothing was recorded
  // against those records.
  await clearCards();
  await forceDue(rule);
  const second = await fire();
  assert.equal(Number(second.raised), 1, 'the next slot takes the rest');
  const secondRun = await lastRun(rule);
  assert.ok(Number(secondRun.detail.records) >= 5, 'the records the cap left behind');
  await as(UA, A);
  await db.query('select public.silo_routine_delete($1)', [rule]);
  await asSuper();
  await db.query('delete from public.po_headers where id = any($1::uuid[])', [ids]);
});

await test('AQ: a rule whose first 500 records are all answered still sees the newest one', async () => {
  // REVIEW CYCLE 1 OF THIS PR. A rule's read is oldest-first and bounded. When
  // the records it has already asked about were subtracted AFTER that bound,
  // a rule that had worked through its first 500 saw only those 500 for ever:
  // every firing said `already_raised`, the record that matched this morning
  // never reached a card, and nothing anywhere looked broken.
  await clearCards();
  await as(UA, A);
  const rule = await saveRule('payment_requests_new_stale', 1, 'daily_0600');
  await fire();                       // arms
  await asSuper();
  await db.query(`insert into public.payment_requests
      (id, company_entity_id, workflow_status, invoice_number, created_by, created_at)
    select ('eeeeeeee-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, $1, 'new',
           'BULK-' || lpad(i::text, 4, '0'), $2,
           now() - interval '30 days' + make_interval(mins => i)
      from generate_series(1, 505) i`, [A, UA]);
  // What a rule that has been running a while looks like: the oldest 500 have
  // each had their card.
  await db.query(`insert into public.silo_routine_record_runs (company_entity_id, routine_id, target_id)
    select $1, $2, p.id from public.payment_requests p
     where p.company_entity_id = $1 and p.invoice_number like 'BULK-%'
     order by p.created_at limit 500`, [A, rule]);

  await forceDue(rule);
  const out = await fire();
  assert.equal(Number(out.raised), 1, 'the 501st record still reaches a card');
  const run = await lastRun(rule);
  const targets = await rows(`select p.invoice_number from public.silo_action_request_targets t
     join public.payment_requests p on p.id = t.target_id
    where t.action_id = $1 order by p.created_at`, [run.action_id]);
  assert.deepEqual(targets.map(t => t.invoice_number),
    ['BULK-0501', 'BULK-0502', 'BULK-0503', 'BULK-0504', 'BULK-0505'],
    'and only the records it has not asked about');

  await as(UA, A);
  await db.query('select public.silo_routine_delete($1)', [rule]);
  await asSuper();
  await db.query(`delete from public.payment_requests where invoice_number like 'BULK-%'`);
});

await test('AR: 500 records on cards nobody answered do not hide the 501st', async () => {
  // REVIEW CYCLE 2 OF THIS PR, the same shape as cycle 1's finding one layer
  // along: the pending-card rule was also applied AFTER the bounded read, so
  // 500 records sitting on cards somebody else raised could keep a rule from
  // ever seeing the record behind them.
  await clearCards();
  await as(UA, A);
  const rule = await saveRule('payment_requests_new_stale', 1, 'daily_0600');
  await fire();                       // arms
  await asSuper();
  await db.query(`insert into public.payment_requests
      (id, company_entity_id, workflow_status, invoice_number, created_by, created_at)
    select ('eeeeeeee-0000-4000-8000-' || lpad((500000 + i)::text, 12, '0'))::uuid, $1, 'new',
           'PEND-' || lpad(i::text, 4, '0'), $2,
           now() - interval '20 days' + make_interval(mins => i)
      from generate_series(1, 505) i`, [A, UA]);
  const held = (await rows(`select id from public.payment_requests
     where company_entity_id = $1 and invoice_number like 'PEND-%'
     order by created_at limit 500`, [A])).map(r => r.id);
  // Twenty cards, because the batch cap is 25 records to a card -- so this is
  // what a workspace with a real backlog of open cards looks like.
  for (let g = 0; g < 20; g += 1) {
    const card = `ffffffff-0000-4000-8000-${String(900000 + g).padStart(12, '0')}`;
    await db.query(`insert into public.silo_action_requests
        (id, company_entity_id, capability, title, detail, status, requested_by, expires_at)
      values ($1, $2, 'set_payment_request_state', 'Waiting', $3, 'proposed', $4, now() + interval '30 minutes')`,
    [card, A, JSON.stringify({ becomes: 'in_review' }), UA]);
    await db.query(`insert into public.silo_action_request_targets
        (company_entity_id, action_id, capability, target_table, target_id, label)
      select $1, $2, 'set_payment_request_state', 'payment_requests', t, 'held'
        from unnest($3::uuid[]) t`, [A, card, held.slice(g * 25, g * 25 + 25)]);
  }

  await forceDue(rule);
  const out = await fire();
  assert.equal(Number(out.raised), 1, 'the records behind the backlog still reach a card');
  const run = await lastRun(rule);
  const targets = await rows(`select p.invoice_number from public.silo_action_request_targets t
     join public.payment_requests p on p.id = t.target_id
    where t.action_id = $1 order by p.created_at`, [run.action_id]);
  assert.deepEqual(targets.map(t => t.invoice_number),
    ['PEND-0501', 'PEND-0502', 'PEND-0503', 'PEND-0504', 'PEND-0505'],
    'and nothing that is already on somebody else’s card');

  // And when there is NOTHING behind the backlog, the silence says so: a rule
  // whose matches are all waiting on a person is not a rule that matched
  // nothing, and not one that has asked about everything either.
  await asSuper();
  await db.query(`delete from public.payment_requests
     where company_entity_id = $1 and invoice_number in ('PEND-0501','PEND-0502','PEND-0503','PEND-0504','PEND-0505')`, [A]);
  await forceDue(rule);
  await fire();
  const quiet = await lastRun(rule);
  assert.equal(quiet.outcome, 'skipped');
  assert.equal(quiet.reason, 'card_waiting',
    'which is its own silence, distinct from nothing_matched and already_raised');

  await as(UA, A);
  await db.query('select public.silo_routine_delete($1)', [rule]);
  await asSuper();
  await db.query(`delete from public.payment_requests where invoice_number like 'PEND-%'`);
  await clearCards();
});

await test('AP: a date rule reads the workspace’s day, not the database’s', async () => {
  // REVIEW CYCLE 1 OF THIS PR. The clock session's own day is UTC, so a
  // workspace behind UTC would have had "N days past its end date" raise its
  // card a local day early. The two zones below are 26 hours apart, so
  // whatever hour this test runs at their local dates differ by at least one
  // day -- which makes the boundary a fact rather than a coin toss.
  const setTz = async (tz) => {
    await asSuper();
    await db.exec(`create or replace function public.silo_company_timezone(p_company_entity_id uuid)
      returns text language sql stable as $$ select '${tz}'::text $$;`);
  };
  const TEST = 'eeeeeeee-0000-4000-8000-0000000fa001';
  await asSuper();
  await db.query(`insert into public.marketing_tests (id, company_entity_id, title, status, ends_on)
    values ($1, $2, 'Boundary', 'running', (now() at time zone 'Etc/GMT+12')::date - 1)`, [TEST, A]);
  const matches = async () => (await rows(
    `select id from public.silo_routine_find('tests_running_past_end', $1, null, 26)`, [A]))
    .some(r => r.id === TEST);

  await setTz('Etc/GMT+12');
  assert.equal(await matches(), false,
    'where the workspace works, the day it was due to end has only just passed');
  await setTz('Pacific/Kiritimati');
  assert.equal(await matches(), true,
    'and a workspace a day ahead is past it -- the same row, the same instant, the workspace’s own day');

  await setTz('America/Los_Angeles');     // the fixture's own zone, for what follows
  await asSuper();
  await db.query('delete from public.marketing_tests where id = $1', [TEST]);
});

await test('AD: the slot is a lease, so a second pass in the same minute raises nothing', async () => {
  await clearCards();
  await asSuper();
  await db.query(`update public.po_headers set status = 'Draft' where id = $1`, [PO]);
  const id = globalThis.__rule;
  await db.query(`update public.silo_routines set max_firings_per_day = 24 where id = $1`, [id]);
  await db.query('delete from public.silo_routine_record_runs where routine_id = $1', [id]);

  await forceDue(id);
  const first = await fire();
  const second = await fire();
  assert.equal(Number(first.raised), 1, 'the pass that claims the slot raises it');
  assert.equal(Number(second.raised), 0, 'the next pass finds the slot already advanced');
  assert.equal(Number(second.considered), 0, 'and does not even consider it');
});

await test('AC: every other skip is a reason — the ceiling, the step, authority, the workspace', async () => {
  const id = globalThis.__rule;

  // 1. The ceiling, counted over this company's own day.
  await clearCards();
  await asSuper();
  await db.query('delete from public.silo_routine_record_runs where routine_id = $1', [id]);
  await as(UA, A);
  await db.query('select public.silo_routine_update($1, null, null, null, 1)', [id]);
  await asSuper();
  await db.query(`insert into public.silo_routine_runs (company_entity_id, routine_id, outcome, action_id, fired_at)
    values ($1, $2, 'raised', $3, now())`, [A, id, CARD_DONE]);
  await forceDue(id);
  await fire();
  let run = await lastRun(id);
  assert.equal(run.reason, 'daily_ceiling', 'a routine stops at its ceiling instead of filling a chat');
  await as(UA, A);
  await db.query('select public.silo_routine_update($1, null, null, null, 24)', [id]);

  // 2. The step the rule writes is no longer one this workspace offers.
  await asSuper();
  await db.query(`update public.po_status_options set ai_settable = false
     where company_entity_id = $1 and name = 'Sent to Factory'`, [A]);
  await forceDue(id);
  await fire();
  run = await lastRun(id);
  assert.equal(run.reason, 'value_not_offered',
    'a rule whose step an admin took off the list raises nothing, rather than a card that must fail');
  await db.query(`update public.po_status_options set ai_settable = true
     where company_entity_id = $1 and name = 'Sent to Factory'`, [A]);

  // 3. The owner may move none of the records this morning. That is a QUIET
  // skip and NOT a pause: a rule matching one record that happens to be
  // somebody else's must come back the moment a different one matches, and
  // nothing is written against the refused records, so it recovers by itself.
  await asSuper();
  await db.exec(`create or replace function public.silo_api_may_set_po_status(p_user uuid, p_company uuid, p_po uuid)
    returns boolean language sql stable as $$ select false $$;`);
  await forceDue(id);
  await fire();
  run = await lastRun(id);
  assert.equal(run.reason, 'no_authority', 'authority is re-asked, per record, at every firing');
  let state = await one('select is_paused from public.silo_routines where id = $1', [id]);
  assert.equal(state.is_paused, false, 'a record that is not theirs does not stop the rule');
  await db.exec(`create or replace function public.silo_api_may_set_po_status(p_user uuid, p_company uuid, p_po uuid)
    returns boolean language sql stable as $$
      select p_user = '${UA}'::uuid and p_company = '${A}'::uuid
         and (p_po is null or p_po <> 'cccccccc-0000-4000-8000-0000000000ff'::uuid) $$;`);
  await forceDue(id);
  await fire();
  assert.equal((await lastRun(id)).outcome, 'raised', 'and it comes back on its own');
  await clearCards();
  await asSuper();
  await db.query('delete from public.silo_routine_record_runs where routine_id = $1', [id]);

  // 3b. The owner can no longer act in this workspace AT ALL. That is the
  // pause: every morning from here would be a refusal.
  await asSuper();
  await db.query('update public.profiles set is_active = false where id = $1', [UA]);
  await forceDue(id);
  await fire();
  run = await lastRun(id);
  assert.equal(run.reason, 'owner_gone', 'the one authority condition that stops a routine');
  const paused = await one('select is_paused, paused_reason from public.silo_routines where id = $1', [id]);
  assert.equal(paused.is_paused, true, 'it stops rather than failing every morning');
  assert.ok(/no longer/i.test(paused.paused_reason || ''), 'with a reason a person can read');
  await db.query('update public.profiles set is_active = true where id = $1', [UA]);
  await as(UA, A);
  await db.query('select public.silo_routine_set_paused($1, false)', [id]);

  // 4. A workspace switched off acts nowhere, routine or not.
  await asSuper();
  await db.query(`update public.entities set meta = '{}'::jsonb where id = $1`, [A]);
  await forceDue(id);
  await fire();
  run = await lastRun(id);
  assert.equal(run.reason, 'actions_off', 'the pilot flag governs a routine exactly as it governs a question');
  await db.query(`update public.entities set meta = '{"ask_silo_actions":"on"}'::jsonb where id = $1`, [A]);
});

await test('AC: a record the owner may not move is left off the card, not on it', async () => {
  // PO_LOCKED is a purchase order this person may not move (the authority stub
  // refuses it), and it is a Draft, so the rule finds it. A card holding it
  // would be refused whole at the press, naming it -- so it never goes on.
  const id = globalThis.__rule;
  await clearCards();
  await asSuper();
  await db.query('delete from public.silo_routine_record_runs where routine_id = $1', [id]);
  await db.query(`update public.po_headers set status = 'Draft' where id in ($1, $2)`, [PO, PO_LOCKED]);
  await forceDue(id);
  await fire();
  const run = await lastRun(id);
  assert.equal(run.outcome, 'raised');
  const targets = await rows('select target_id from public.silo_action_request_targets where action_id = $1', [run.action_id]);
  assert.ok(targets.length >= 1, 'the records they may move are on it');
  assert.ok(!targets.some(t => t.target_id === PO_LOCKED), 'and the one they may not is not');

  // Which means the card a rule raises is always approvable.
  await as(UA, A);
  const approved = await one('select public.silo_action_approve($1, null) as out', [run.action_id]);
  assert.equal(approved.out.status, 'approved', 'so the press cannot be refused by a record nobody could move');
});

await test('AE: the firing and the clock are nobody’s but the database’s', async () => {
  await asSuper();
  // Every one of these answers about a NAMED company rather than the session,
  // or runs SQL from a finder row with the clock's own privileges. A grant to
  // a client role turns any of them into a way to read another workspace.
  for (const fn of ['silo_routines_raise_due', 'silo_routines_tick',
    'silo_routine_find', 'silo_routine_finder_count', 'silo_routine_offered_values',
    'silo_routine_value_offered', 'silo_routine_owner_active', 'silo_action_may_edit_work_record']) {
    const who = await rows(`select r.rolname from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
        cross join (values ('anon'), ('authenticated'), ('silo_revoked'), ('silo_integration')) v(rolname)
        join pg_roles r on r.rolname = v.rolname
       where n.nspname = 'public' and p.proname = $1
         and has_function_privilege(r.rolname, p.oid, 'execute')
       order by r.rolname`, [fn]);
    assert.deepEqual(who.map(x => x.rolname), [],
      `${fn} is the clock's: no client role may run it`);
    const def = await one(`select p.prosecdef, p.proconfig from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = $1`, [fn]);
    assert.equal(def.prosecdef, true, `${fn} answers about a named company, so it is definer`);
    assert.ok((def.proconfig || []).some(c => /^search_path=/.test(c)), `${fn} pins its search_path`);
  }
  // The company-scoped sweep is the clock's too; the one the browser calls is
  // still the browser's (test U).
  const sweep = await rows(`select r.rolname from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      cross join (values ('anon'), ('authenticated')) v(rolname)
      join pg_roles r on r.rolname = v.rolname
     where n.nspname = 'public' and p.proname = 'silo_action_expire_overdue_for'
       and has_function_privilege(r.rolname, p.oid, 'execute')`);
  assert.deepEqual(sweep.map(x => x.rolname), [], 'a sweep that takes any company is not a client’s to call');
  // The authority probe takes ANY person, company and record and answers
  // whether that person may act there, so a client grant is a cross-workspace
  // oracle over rows the caller cannot read -- and it would reach
  // silo_api_may_set_po_status, which is revoked from clients on purpose.
  // Its only callers are definer functions, which run as the owner.
  // (Review cycle 1 of PR #1625.)
  const probe = await rows(`select r.rolname from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      cross join (values ('anon'), ('authenticated'), ('silo_revoked'), ('silo_integration')) v(rolname)
      join pg_roles r on r.rolname = v.rolname
     where n.nspname = 'public' and p.proname = 'silo_action_authority_ok'
       and has_function_privilege(r.rolname, p.oid, 'execute')
     order by r.rolname`);
  assert.deepEqual(probe.map(x => x.rolname), [],
    'silo_action_authority_ok answers about other people: no client role may run it');
});

await test('AF: there is ONE authority CASE, and it knows every authority a capability may declare', async () => {
  await asSuper();
  const defs = await rows(`select p.proname, pg_get_functiondef(p.oid) as def from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('silo_action_authority_ok', 'silo_action_approve')`);
  const def = (name) => {
    const found = defs.find(d => d.proname === name)?.def || '';
    assert.ok(found, `${name} must exist`);
    return found;
  };

  // Approve holds NO case of its own any more: it asks. Before 20261209190000
  // the same CASE was written three times, so adding an authority meant
  // editing three places, and missing one meant either a card nobody could
  // approve or a clock that refused what approve would have allowed.
  const approve = def('silo_action_approve');
  assert.ok(!/case\s+v_cap\.authority/.test(approve), 'approve must not carry an authority CASE of its own');
  assert.ok((approve.match(/silo_action_authority_ok\(/g) || []).length >= 2,
    'it asks the one function -- once per record on the card, and once for a card of one');

  // And that one CASE knows every authority the table will accept. An
  // authority in the CHECK and not in the CASE is a capability that can be
  // declared and never approved.
  const known = [...new Set([...def('silo_action_authority_ok').matchAll(/when\s+'([a-z_]+)'\s+then/g)].map(m => m[1]))].sort();
  const allowed = await one(`select pg_get_constraintdef(c.oid) as def from pg_constraint c
      join pg_class t on t.oid = c.conrelid
     where t.relname = 'silo_action_capabilities' and c.conname = 'silo_action_capabilities_authority_check'`);
  const inCheck = [...new Set([...allowed.def.matchAll(/'([a-z_]+)'/g)].map(m => m[1]))].sort();
  assert.deepEqual(known, inCheck,
    'every authority a capability may declare must be one this CASE knows, and the other way round');

  // An unrecognised authority is NULL, which every caller treats as no.
  const unknown = await one(`select public.silo_action_authority_ok($1, $2, 'file_invoice_as_payment_request', null, null) as ok`, [UA, A]);
  assert.equal(unknown.ok, true, 'local_only is recognised and needs nothing');
});

await test('AG: the clock records its tick the way every other job does', async () => {
  await asSuper();
  await db.query('delete from public.test_cron_calls where job_key = $1 and outcome <> $2', ['silo_routines_due', 'defined']);
  const res = await one('select public.silo_routines_tick() as out');
  assert.ok(res.out, 'the tick answers with its summary');
  const recorded = await one(`select outcome, steps, detail from public.test_cron_calls
     where job_key = 'silo_routines_due' and outcome <> 'defined' order by id desc limit 1`);
  assert.ok(['ok', 'skipped'].includes(recorded.outcome), 'one run row, with an outcome the watchdog understands');
  assert.ok(recorded.detail && 'raised' in recorded.detail, 'and the summary is kept with it');

  // The job is in the manifest, on a cadence that can honour a wall-clock minute.
  const defined = await one(`select detail from public.test_cron_calls
     where job_key = 'silo_routines_due' and outcome = 'defined' order by id desc limit 1`);
  assert.equal(defined.detail.command, 'select public.silo_routines_tick();', 'the clock calls the tick and nothing else');
  assert.match(defined.detail.schedule, /^\d+-\d+\/10 \* \* \* \*$/,
    'every ten minutes: a cadence is a wall-clock minute, so an hourly clock could be 59 minutes late');
});

// AH: the verify fragment must RUN. Every statement in
// verify_v2_schema.d/silo_routines.sql is sent to production by the drift
// check, split by the same splitter used here -- and a statement that cannot
// run is reported as "could not run", which is indistinguishable at a glance
// from the race the drift check has after every merge. Two real faults went to
// production this way on 2026-12-08: pg_get_constraintdef(c) instead of
// pg_get_constraintdef(c.oid), and a read of silo_cron_jobs.command, a column
// that does not exist (the command lives in cron.job). This test executes the
// fragment against the fixture, so both would have failed here.
await test('AH: the routines verify fragment runs, and passes on a correct database', async () => {
  await asSuper();
  const { splitSqlStatements, isReadOnlyStatement } = await import('../lib/sql-statements.mjs');
  // Both fragments this migration owns: its own, and the card-expiry one,
  // whose three-guard predicate had to move when the sweep gained a company
  // argument -- asserting all three against the WRAPPER is what turned main
  // red at the merge, with nothing wrong in the database.
  const texts = await Promise.all([
    'silo_routines.sql', 'silo_action_expire_overdue.sql', 'silo_routine_rules.sql',
  ].map((f) => readFile(new URL(`../../supabase/verify_v2_schema.d/${f}`, import.meta.url), 'utf8')));
  const statements = texts.flatMap((t) => splitSqlStatements(t));
  assert.ok(statements.length >= 2, 'the fragment has checks to run');
  let ran = 0;
  for (const s of statements) {
    assert.ok(isReadOnlyStatement(s.text), 'a verify fragment holds SELECT/WITH only');
    // pg_cron is not installed here, so the clock check cannot run on the
    // fixture -- it is proved against production instead. Everything else must
    // run, and must say ok.
    // pg_cron is not installed here, and a statement marked verify-only reads
    // tables production has and this fixture does not. Both are proved against
    // production by hand before the migration merges; everything else must run
    // and must say ok.
    // (the splitter strips comments, so the skip is keyed on the check's own
    // name rather than on the note above it in the fragment)
    if (/cron\.job/.test(s.text) || /silo_action_declarations_check/.test(s.text)) continue;
    const res = await db.query(s.text);
    const cell = Object.values(res.rows[0])[0];
    assert.equal(cell, 'ok', `${Object.keys(res.rows[0])[0]} should pass on a database built from the migration, got: ${cell}`);
    ran += 1;
  }
  assert.ok(ran >= 5, 'the record, firing, expiry, rule and finder-row checks all ran');
});

await test('AS: every value a new card offers is one its table will accept', async () => {
  // The fault class is a card that can only ever fail. ad_ideas CHECKs that
  // 'live' needs named ads, so the declaration must not offer it -- and the
  // only way to know that is to WRITE each offered value and see.
  await asSuper();
  const caps = await rows(`select capability, target_table, authority, active,
                                  record_write->>'column' as col, record_write->'options' as options
                             from public.silo_action_capabilities
                            where capability in ('set_ad_idea_status', 'set_launch_status')
                            order by capability`);
  assert.equal(caps.length, 2, 'both new capabilities are declared');
  for (const c of caps) {
    assert.equal(c.active, true, `${c.capability} is live`);
    assert.equal(c.authority, 'work_record_edit', `${c.capability} uses the existing gate, not a new one`);
    const opts = typeof c.options === 'string' ? JSON.parse(c.options) : c.options;
    assert.ok(Array.isArray(opts) && opts.length >= 2, `${c.capability} offers steps`);
    const ROW = '1a1a1a1a-0000-4000-8000-00000000000' + (c.capability === 'set_ad_idea_status' ? '1' : '2');
    await db.query(`insert into public.${c.target_table} (id, company_entity_id, title) values ($1, $2, 'Honesty check')`,
      [ROW, A]);
    for (const o of opts) {
      const failed = await fails(
        `update public.${c.target_table} set ${c.col} = $1 where id = $2`, [o.value, ROW]);
      assert.equal(failed, null,
        `${c.capability} offers ${o.value}, so ${c.target_table}.${c.col} must accept it -- a card that cannot be written is a card that can only fail`);
    }
    await db.query(`delete from public.${c.target_table} where id = $1`, [ROW]);
  }
});

await test('AT: the three new rules find what their sentence says, and nothing else', async () => {
  await asSuper();
  const day = `(now() at time zone public.silo_company_timezone('${A}'))::date`;
  await db.query(`insert into public.ad_ideas (id, company_entity_id, title, status, created_at) values
    ('2a000000-0000-4000-8000-000000000001', $1, 'IDEA-old',    'idea',     now() - interval '100 days'),
    ('2a000000-0000-4000-8000-000000000002', $1, 'IDEA-fresh',  'idea',     now() - interval '10 days'),
    ('2a000000-0000-4000-8000-000000000003', $1, 'IDEA-moved',  'approved', now() - interval '100 days')`, [A]);
  await db.query(`insert into public.launch_calendar (id, company_entity_id, title, status, launch_date) values
    ('2b000000-0000-4000-8000-000000000001', $1, 'LAUNCH-soon',  'planned', ${day} + 5),
    ('2b000000-0000-4000-8000-000000000002', $1, 'LAUNCH-far',   'planned', ${day} + 60),
    ('2b000000-0000-4000-8000-000000000003', $1, 'LAUNCH-ready', 'ready',   ${day} + 5)`, [A]);
  await db.query(`insert into public.shipment_bookings (id, company_entity_id, booking_ref, status, eta) values
    ('2c000000-0000-4000-8000-000000000001', $1, 'BOOK-late',   'Booked',     ${day} - 10),
    ('2c000000-0000-4000-8000-000000000002', $1, 'BOOK-soon',   'Booked',     ${day} + 7),
    ('2c000000-0000-4000-8000-000000000003', $1, 'BOOK-moving', 'In Transit', ${day} - 10)`, [A]);

  const found = async (key, param) => (await rows(
    `select label from public.silo_routine_find($1, $2, $3, 26)`, [key, A, param]))
    .map(r => r.label).sort();

  assert.deepEqual(await found('ad_ideas_stale_idea', 90), ['IDEA-old'],
    'an idea nobody picked up in 90 days, and not the fresh one or the one that moved on');
  assert.deepEqual(await found('launches_planned_near_date', 14), ['LAUNCH-soon'],
    'a launch still only planned with the date in sight, and not the far one or the ready one');
  // REVIEW CYCLE 1 OF THIS PR. A future ETA says nothing is late: a container
  // due in a week may be sailing tomorrow, and offering 'Delayed' for it would
  // record a false delay. Only a Booked container whose arrival day has GONE
  // BY never left -- and one already moving belongs to the shipped
  // bookings_in_transit_past_eta, not to this rule.
  assert.deepEqual(await found('bookings_booked_past_eta', 3), ['BOOK-late'],
    'a container still only booked after the day it was due, and neither the future one nor one already moving');

  // And the number is a number: widen it and the far ones come in.
  assert.ok((await found('launches_planned_near_date', 120)).includes('LAUNCH-far'),
    'the tunable number is what decides how far ahead it looks');
  assert.deepEqual(await found('bookings_booked_past_eta', 120), [],
    'and the number only ever looks FURTHER into the past, never forward');

  // Every new finder must still be a value its capability offers, or the apply
  // refuses it: that is the join the verify fragment makes, asserted here too.
  const bad = await rows(`select f.finder_key from public.silo_routine_finders f
                            join public.silo_action_capabilities c on c.capability = f.capability
                           where f.finder_key in ('ad_ideas_stale_idea', 'launches_planned_near_date', 'bookings_booked_past_eta')
                             and not exists (select 1 from jsonb_array_elements(c.record_write->'options') o
                                              where o->>'value' = f.becomes)`);
  assert.equal(bad.length, 0, `a rule writes a step its capability does not offer: ${bad.map(r => r.finder_key).join(', ')}`);
});

await test('AU: the launch rule reads the workspace’s day too', async () => {
  // Same 26-hour trick as AP: the two zones are always at least a day apart,
  // so a launch dated on the boundary is a fact rather than a coin toss.
  const setTz = async (tz) => {
    await asSuper();
    await db.exec(`create or replace function public.silo_company_timezone(p_company_entity_id uuid)
      returns text language sql stable as $$ select '${tz}'::text $$;`);
  };
  const ROW = '2b000000-0000-4000-8000-0000000000ff';
  await asSuper();
  await db.query(`insert into public.launch_calendar (id, company_entity_id, title, status, launch_date)
    values ($1, $2, 'LAUNCH-boundary', 'planned', (now() at time zone 'Etc/GMT+12')::date + 1)`, [ROW, A]);
  const matches = async () => (await rows(
    `select id from public.silo_routine_find('launches_planned_near_date', $1, 0, 26)`, [A]))
    .some(r => r.id === ROW);

  await setTz('Etc/GMT+12');
  assert.equal(await matches(), false, 'where the workspace works, the launch is still tomorrow');
  await setTz('Pacific/Kiritimati');
  assert.equal(await matches(), true, 'and a workspace a day ahead is already on the day');

  await setTz('America/Los_Angeles');
  await asSuper();
  await db.query('delete from public.launch_calendar where id = $1', [ROW]);
});

// 20261217013000 (live 2026-12-17 00:03): a card the runner refused before any
// run started stayed 'approved' and the one-open index blocked every retry.
let releaseSql = await readFile(new URL('../../supabase/migrations/20261217013000_silo_action_release_unstarted.sql', import.meta.url), 'utf8');
const releaseMutate = (from, to) => {
  assert.ok(releaseSql.includes(from), `mutation ${MUT}: pattern not found in 20261217013000`);
  releaseSql = releaseSql.split(from).join(to);
};
switch (MUT) {
  case 'releasestarted': releaseMutate("     and public.silo_action_unstarted_releasable(r.capability)\n     and not exists (select 1 from public.silo_action_runs x where x.action_request_id = r.id);",
    "     and public.silo_action_unstarted_releasable(r.capability);"); break;
  case 'startreleased': releaseMutate("    if not found then\n      return json_build_object('run_id', null, 'acquired', false, 'outcome', 'not_open');\n    end if;", ''); break;
  case 'sweepanykind': releaseMutate("       and r.updated_at < now() - interval '5 minutes'\n       and public.silo_action_unstarted_releasable(r.capability)",
    "       and r.updated_at < now() - interval '5 minutes'"); break;
}
await asSuper();
await db.exec(releaseSql);
await db.exec(releaseSql);

await test('AV: a card refused before any run started is released, and only that card', async () => {
  let n = 0;
  const card = async (capability, { by = UA, ago = '0 minutes' } = {}) => {
    n += 1;
    await asSuper();
    return (await one(`insert into public.silo_action_requests
        (company_entity_id, requested_by, capability, title, detail, connection_id, status, approved_by, approved_at, updated_at)
      values ($1, $2, $3, 'Card', jsonb_build_object('tool', 'send_message', 'arguments', jsonb_build_object('n', $4::int)), $5,
              'approved', $2, now(), now() - $6::interval) returning id`, [A, by, capability, n, saved.id, ago])).id;
  };
  const status = async (id) => { await asSuper(); return (await one('select status, settled_at from public.silo_action_requests where id = $1', [id])); };

  // Refused before the run: released, settled failed, the reason kept.
  const a = await card('call_connected_tool');
  await as(UA, A);
  assert.equal((await one(`select public.silo_action_release_unstarted($1, 'Gmail needs signing in again.') as r`, [a])).r, true);
  const sa = await status(a);
  assert.equal(sa.status, 'failed');
  assert.ok(sa.settled_at, 'settled, so it no longer counts as open');

  // A released card can never then start a run.
  await asService();
  const late = await one(`select public.silo_action_run_start($1, $2, $3, 'send_message', $4) as r`, [A, a, saved.id, `action:${a}`]);
  assert.equal(late.r.run_id, null, 'a run on a released card is refused');

  // A started card is never released.
  const b = await card('call_connected_tool');
  await asService();
  const started = await one(`select public.silo_action_run_start($1, $2, $3, 'send_message', $4) as r`, [A, b, saved.id, `action:${b}`]);
  assert.equal(started.r.acquired, true);
  await asSuper();
  await db.query(`update public.silo_action_requests set status = 'approved' where id = $1`, [b]);
  await as(UA, A);
  assert.equal((await one('select public.silo_action_release_unstarted($1, null) as r', [b])).r, false, 'a run exists: something may have left SILO');
  assert.equal((await status(b)).status, 'approved');

  // Only the approver, only in their workspace, only kinds that start with a run.
  const c = await card('call_connected_tool');
  await as(UC, A);
  assert.equal((await one('select public.silo_action_release_unstarted($1, null) as r', [c])).r, false, 'not the approver');
  await as(UB, B);
  assert.equal((await one('select public.silo_action_release_unstarted($1, null) as r', [c])).r, false, 'not this workspace');
  const po = await card('send_po_email');
  await as(UA, A);
  assert.equal((await one('select public.silo_action_release_unstarted($1, null) as r', [po])).r, false, 'a PO email claims before its run');
  assert.equal((await status(c)).status, 'approved');

  // The sweep: stranded for 5 minutes with no run, of a kind that starts with one.
  const old = await card('call_connected_tool', { ago: '10 minutes' });
  const fresh = await card('call_connected_tool', { ago: '1 minute' });
  const oldPo = await card('send_po_email', { ago: '10 minutes' });
  await as(UA, A);
  await one('select public.silo_action_expire_overdue() as n');
  assert.equal((await status(old)).status, 'failed', 'a stranded card clears itself');
  assert.equal((await status(fresh)).status, 'approved', 'one that may still be starting is left alone');
  assert.equal((await status(oldPo)).status, 'approved', 'a PO email is not this sweep’s to settle');

  await asSuper();
  await db.exec('set role anon;');
  const anonCall = await fails('select public.silo_action_release_unstarted($1, null)', [c]);
  await asSuper();
  assert.ok(anonCall && /permission denied/i.test(anonCall), 'anon cannot call it');
});

await db.close();
