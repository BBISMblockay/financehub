// Ask SILO can do things (20261205030000): the pins that do not belong to the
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

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const LIB = 'connections-lib.mjs';
const MIGRATION = 'supabase/migrations/20261205030000_ask_silo_actions_and_mcp_connections.sql';
const sql = read(MIGRATION);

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
    assert.match(source, /checkRecipients/, `${name} no longer checks who the draft would reach`);
    assert.match(source, /hasPlaceholder/, `${name} no longer requires the attachment placeholder`);
  }
});

await test('the migration is registered where a database is rebuilt from', () => {
  assert.match(
    read('supabase/apply_all_post_merge.sql'),
    /\\i migrations\/20261205030000_ask_silo_actions_and_mcp_connections\.sql/,
    'add the migration to apply_all_post_merge.sql, before the 20260922170000 include',
  );
  const apply = read('supabase/apply_all_post_merge.sql').trimEnd().split('\n');
  assert.match(apply[apply.length - 1], /20260922170000/, '20260922170000 must stay the last include');
  assert.match(read('supabase/verify_v2_schema.sql'), /'Ask SILO actions' as check_name/,
    'add an Ask SILO actions check to verify_v2_schema.sql');
  assert.match(read('supabase/README.md'), /20261205030000_ask_silo_actions_and_mcp_connections\.sql/,
    'document the migration in supabase/README.md');
  assert.match(read('docs/ops/CHANGELOG.md'), /Approve in the chat and SILO performs it/,
    'add the changelog row');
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
