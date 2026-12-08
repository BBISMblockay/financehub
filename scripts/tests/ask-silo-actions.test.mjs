// Ask SILO can do things (20261205031000): the pins that do not belong to the
// runner's own behaviour tests.
//
// Three kinds of thing are checked here. The shared library that Ask SILO and
// the runner both read must stay byte-identical in both places, because they
// enforce the SAME draft rules at two moments and a drift between the copies
// is a rule enforced in one place only. The migration must be registered where
// a fresh database is built from, or a new workspace comes up without the
// tables. And a few invariants are asserted against the migration text because
// they are the difference between an email going to the person a buyer chose
// and an email going somewhere else.
//
// Run: node scripts/tests/ask-silo-actions.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { readSharedText, rebuildIncludeOrder } from '../lib/shared-file-fragments.mjs';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const LIB = 'connections-lib.mjs';
const MIGRATION = 'supabase/migrations/20261205031000_ask_silo_actions_and_mcp_connections.sql';
const sql = read(MIGRATION);

// The sender exemption is narrow by intent: a reply-to is where the vendor's
// answer goes, which is a place the conversation can be taken, so it is a
// recipient and stays inside the allowed list. This pins that nobody widens
// the exemption by adding it to the sender keys.
await test('only the sender keys are exempt from the recipient check', () => {
  const lib = read(`supabase/functions/silo-chat/${LIB}`);
  const keys = lib.match(/const SENDER_KEYS = new Set\(\[([^\]]*)\]\)/);
  assert.ok(keys, 'SENDER_KEYS must stay the one list the recipient walk skips');
  for (const forbidden of ['reply_to', 'replyto', 'to', 'cc', 'bcc', 'recipient']) {
    assert.ok(!keys[1].includes(`'${forbidden}'`),
      `${forbidden} is a place a message or its reply can be delivered; it must stay inside the recipient check`);
  }
});

await test('the shared draft rules are vendored byte for byte', () => {
  // supabase/functions/CLAUDE.md: "Verbatim copies are pinned by tests. Edit
  // the original, re-copy, and let the test confirm. Never edit only the copy."
  assert.equal(
    read(`supabase/functions/silo-action-run/${LIB}`),
    read(`supabase/functions/silo-chat/${LIB}`),
    `edit supabase/functions/silo-chat/${LIB} and re-copy it into silo-action-run/; never edit only the copy`,
  );
});

await test('both halves actually read the shared rules, so the pin means something', () => {
  const chat = read('supabase/functions/silo-chat/index.ts');
  const runner = read('supabase/functions/silo-action-run/handler.mjs');
  for (const [name, source] of [['silo-chat', chat], ['silo-action-run', runner]]) {
    assert.match(source, new RegExp(`from '\\./${LIB}'`), `${name} no longer imports ${LIB}`);
  }
  // WHO THE DRAFT WOULD REACH is checked where the draft is BUILT and again
  // where it is SENT. Both are the runner's since 2026-12-08: the chat used
  // to build a purchase-order email from the model's own arguments and check
  // it there, and now carries the ask to the runner's draft instead -- so the
  // runner must hold the check twice, and the chat must build no card itself.
  assert.ok((runner.match(/checkRecipients\(/g) || []).length >= 2,
    'the runner must check who a draft would reach when it is built AND when it is sent');
  assert.ok((runner.match(/hasPlaceholder\(/g) || []).length >= 2,
    'the runner must require the attachment placeholder when a draft is built AND when it is sent');
  const branch = chat.slice(chat.indexOf("use.name === 'propose_po_email_send'"), chat.indexOf("use.name === 'offer_choice'"));
  assert.match(branch, /mode: 'draft',\s+capability: 'send_po_email'/, 'the chat no longer hands a PO email to the runner to draft');
  assert.doesNotMatch(branch, /\.from\('silo_action_requests'\)/, 'the chat is writing a PO email card of its own again, beside the runner\'s checks');
});

await test('the migration is registered where a database is rebuilt from', () => {
  assert.match(
    readSharedText('applyAll'),
    /\\ir? \.*\/?migrations\/20261205031000_ask_silo_actions_and_mcp_connections\.sql/,
    'register the migration in supabase/post_merge.d/, before the 20260922170000 include',
  );
  // apply_all_post_merge.sql is frozen and new includes arrive as fragments
  // in supabase/post_merge.d/, so the rebuild order is base + fragments.
  // 20260922170000 is still the last thing it replays, now because the
  // all-nines fragment name keeps it there.
  assert.match(rebuildIncludeOrder().at(-1), /20260922170000/, '20260922170000 must stay the last include');
  assert.match(readSharedText('verify'), /'Ask SILO actions' as check_name/,
    'add an Ask SILO actions check to supabase/verify_v2_schema.d/');
  assert.match(readSharedText('supabaseReadme'), /20261205031000_ask_silo_actions_and_mcp_connections\.sql/,
    'document the migration in supabase/README.d/');
  assert.match(readSharedText('changelog'), /Approve in the chat and SILO performs it/,
    'add the changelog fragment');
});

await test('the migration obeys the applier and the company rules', () => {
  assert.doesNotMatch(sql, /^\s*(begin|commit)\s*;/im,
    'auto-apply-migrations refuses a migration that controls its own transaction');
  assert.match(sql, /attach_stamp_company_entity_id_triggers/,
    'the company-stamp backstop is the insert guard for a company-scoped table');
  assert.match(sql, /refresh_chat_schema_catalog/,
    'Ask SILO reads its schema map from the catalog; refresh it after adding public tables');
  for (const table of ['silo_mcp_connections', 'silo_action_requests', 'silo_action_runs', 'silo_mcp_results']) {
    assert.match(sql, new RegExp(`create table if not exists public\\.${table}`), `${table} is missing`);
    assert.match(sql, new RegExp(`alter table public\\.${table}\\s+enable row level security`),
      `${table} has no RLS, and RLS is the security boundary`);
  }
  // Nothing company-specific may reach code or a migration (project rule).
  assert.doesNotMatch(sql.toLowerCase(), /baseballism|3bd934c9/,
    'a company fact belongs in data, never in a migration');
});

await test('the customer\u2019s own credential is never readable by a browser', () => {
  assert.match(sql, /revoke all on public\.silo_mcp_connections from anon, authenticated/,
    'the table holding auth_token must grant the browser nothing');
  assert.match(sql, /security_invoker = true/,
    'the view the browser reads must apply the caller\u2019s RLS');
  // A policy is not a privilege: security_invoker runs as the caller, so the
  // caller needs a grant on the base table or every read is refused. The
  // grant is per column, and the token is not one of them.
  assert.match(sql, /grant select \(id, company_entity_id, label, server_url, auth_kind, has_token,/,
    'the browser needs a column grant to read its own connections at all');
  const grantBlock = sql.slice(sql.indexOf('grant select (id, company_entity_id'));
  assert.doesNotMatch(grantBlock.slice(0, grantBlock.indexOf(';')), /auth_token/,
    'the credential column must never be granted');
  assert.match(sql, /has_token boolean not null generated always as/,
    'has_token is stored, so no read path reads the token to compute it');
  // A connection is a person's own account. Both the policy and the view say
  // so, and the runner re-checks it where the service role reads the token.
  assert.match(sql, /owner_user_id is null or owner_user_id = auth\.uid\(\)/,
    'the select policy must scope to the caller\u2019s own connections');
  assert.match(sql, /c\.owner_user_id is null or c\.owner_user_id = auth\.uid\(\)/,
    'the view must scope to the caller\u2019s own connections');
  const runner = read('supabase/functions/silo-action-run/handler.mjs');
  assert.ok((runner.match(/connection\.owner_user_id && connection\.owner_user_id !== userId/g) || []).length >= 3,
    'every service-role read of a connection re-checks whose it is');
  const view = sql.slice(sql.indexOf('create or replace view public.silo_mcp_connections_v'));
  const body = view.slice(0, view.indexOf(';'));
  assert.ok(!body.includes('auth_token'),
    'the view must read the stored has_token column, never the credential');
  assert.match(body, /has_token/, 'the page needs to know whether a token is stored');
});

await test('only the service role may claim, mark sent, or settle an outside attempt', () => {
  for (const fn of ['silo_action_po_email_claim', 'silo_action_po_email_mark_sent',
    'silo_action_run_start', 'silo_action_run_settle']) {
    const revoke = new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\)\\s*\\n?\\s*from [^;]*authenticated`);
    assert.match(sql, revoke, `${fn} must be revoked from authenticated: a browser that could call it could mark an email sent that never went`);
    assert.match(sql, new RegExp(`grant execute on function public\\.${fn}\\([^)]*\\)\\s*\\n?\\s*to service_role`),
      `${fn} is called by the runner with the service role`);
  }
  assert.match(sql, /grant execute on function public\.silo_action_approve\(uuid, jsonb\)\s*\n?\s*to authenticated/,
    'approval is the person\u2019s own call and must stay callable by them');
});

await test('an approved action can only be attempted once per key', () => {
  assert.match(sql, /create unique index if not exists silo_action_runs_key_unique\s*\n?\s*on public\.silo_action_runs \(action_request_id, idempotency_key\)/,
    'two attempts under one key would be two emails');
  assert.match(sql, /create unique index if not exists silo_action_requests_one_open_per_target/,
    'suggestions must not pile up on one record');
  assert.match(sql, /where write_allowlist <@ tool_allowlist|check \(write_allowlist <@ tool_allowlist\)|write_allowlist <@ tool_allowlist/,
    'a tool marked as changing something must first be allowed at all');
});

await test('a stored result keeps the time the far side gave it, or none at all', () => {
  const lib = read(`supabase/functions/silo-chat/${LIB}`);
  assert.match(lib, /coalesced to\s*\n?\/\/\s*now/i,
    'resultAsOf must leave as_of null when the server did not say');
  assert.match(sql, /must not be coalesced to it/,
    'the column comment is where the next person reads that rule');
});

await test('acting outside SILO is off until a workspace is switched on, in data', () => {
  // The pilot gate. It is a flag in the workspace's OWN row, exactly like
  // meta.nav_profile, so switching a workspace on is an update and never a
  // company named in code.
  assert.match(sql, /create or replace function public\.silo_actions_enabled\(p_company uuid default null\)/,
    'the gate function is what every path asks');
  assert.match(sql, /meta->>'ask_silo_actions'/,
    'the flag is the workspace’s own data');
  assert.match(sql, /in \('on', 'true', 'enabled'\)\s*\n?[\s\S]{0,200}?\), false\)/,
    'anything other than an on-value, including unset, must read as OFF');
  assert.doesNotMatch(sql, /ask_silo_actions[\s\S]{0,400}?default true/,
    'the flag must not default on');

  // Setup, approval and the execution claim each refuse a workspace that is
  // not switched on, so calling the RPC directly is refused too.
  const gated = (fn) => {
    const start = sql.indexOf(`create or replace function public.${fn}(`);
    assert.ok(start > 0, `${fn} is missing`);
    const body = sql.slice(start, sql.indexOf('\n$$;', start));
    assert.match(body, /if not public\.silo_actions_enabled\(/,
      `${fn} must refuse a workspace that is not switched on`);
    assert.match(body, /actions_disabled/, `${fn} must say why it refused`);
  };
  for (const fn of ['silo_mcp_connection_save', 'silo_mcp_connection_remove',
    'silo_action_approve', 'silo_action_po_email_claim']) gated(fn);

  // And a card cannot even be proposed in a workspace that is off.
  const insertPolicy = sql.slice(sql.indexOf('create policy silo_action_requests_insert'));
  assert.match(insertPolicy.slice(0, insertPolicy.indexOf(';')),
    /public\.silo_actions_enabled\(company_entity_id\)/,
    'the insert policy must carry the gate');

  // The server is the gate, not the page: the runner asks before it parses
  // the body, so probe, read and send are all refused together.
  const runner = read('supabase/functions/silo-action-run/handler.mjs');
  const gateAt = runner.indexOf("rpc('silo_actions_enabled'");
  assert.ok(gateAt > 0, 'the runner must ask the gate itself');
  assert.ok(gateAt < runner.indexOf('await req.json()'),
    'the gate is asked before the request body is even read, so no mode can slip past it');
  assert.match(runner, /actionsEnabled !== true[\s\S]{0,200}?actions_disabled/,
    'anything other than an explicit yes is a refusal');
  // The chat function offers no connected tool when the workspace is off.
  const chat = read('supabase/functions/silo-chat/index.ts');
  assert.match(chat, /rpc\('silo_actions_enabled'[\s\S]{0,400}?silo_mcp_connections_v/,
    'silo-chat must ask the gate before it reads connections');
});

await test('a send is confirmed by one result that both affirms and identifies it', () => {
  const client = read('supabase/functions/silo-action-run/mcp-client.mjs');
  // Structured: the affirmation and the id come from the same node.
  assert.match(client, /const SENT_STATES = \['sent', 'delivered', 'accepted'\]/,
    'only send-specific states affirm a send; ok/success/completed must not');
  // Prose: an explicit phrase, an id, and no denying word anywhere.
  assert.match(client, /TEXT_AFFIRMS_SEND/, 'a prose receipt needs an explicit send phrase');
  assert.match(client, /TEXT_DENIES_SEND/, 'and any denying word in it refuses the answer');
  const textPath = client.slice(client.indexOf('export function proofFromText'));
  assert.ok(textPath.indexOf('TEXT_DENIES_SEND') < textPath.indexOf('TEXT_AFFIRMS_SEND'),
    'the denial is checked FIRST, so "sent successfully, scheduled for Friday" cannot pass');
  assert.match(textPath, /carries no id to look the message up by/,
    'a claim with no id is not proof');
  // A structured result is judged on itself; prose cannot rescue it.
  const structured = client.slice(client.indexOf('export function pickSendProof'), client.indexOf('export function proofFromText'));
  assert.match(structured, /if \(!structured \|\| typeof structured !== 'object'\) \{\s*\n\s*return proofFromText\(text\);/,
    'the text is read only when there is no structured result at all');
});
