// 20261208110000_silo_mcp_results_owner_read.sql on real PostgreSQL (PGlite),
// applied TWICE, the way apply_all_post_merge.sql re-runs a file.
//
// silo_mcp_results keeps what a connected app answered. A connection is one
// person's own, so:
//
//   A  the person an answer was fetched for reads it; a colleague in the same
//      workspace does not, and neither does the same person in another company
//   B  a connection's TOOL LIST is read by whoever may use the connection:
//      the owner of a personal one, everybody for a shared one
//   C  content read through a SHARED connection is still only the asker's
//   D  nobody signed in may write a row, and anon reads nothing
//   E  the verify fragment says MISSING before, ok after
//
// The fixture mirrors production's shapes (pg_policy and the view definition
// read live 2026-12-08): the base connections table is not selectable by
// authenticated, the view is.
//
// Mutations (CI runs each and requires the suite to FAIL):
//   RESULTS_READ_MUTATION=workspacewide  the policy drops created_by
//   RESULTS_READ_MUTATION=anytool        the tool-list exception covers every tool
//   RESULTS_READ_MUTATION=anyconnection  the tool-list exception ignores who may use the connection
//   RESULTS_READ_MUTATION=anycompany     the policy drops the active company
//
// Run: node --test scripts/tests/silo-mcp-results-owner-read-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { readSharedText } from '../lib/shared-file-fragments.mjs';

const MUT = process.env.RESULTS_READ_MUTATION || '';
const MUTATIONS = {
  workspacewide: ['created_by = auth.uid()\n      or', 'true\n      or'],
  anytool: ["tool_name = 'tools/list'\n        and exists", 'exists'],
  anyconnection: ['where v.id = silo_mcp_results.connection_id', 'where true'],
  anycompany: ['company_entity_id = public.active_company_id()\n    and', 'true\n    and'],
};
if (MUT && !MUTATIONS[MUT]) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const U1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const U2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const MINE = 'cccccccc-0000-4000-8000-000000000001';    // U1's own connection
const SHARED = 'cccccccc-0000-4000-8000-000000000002';  // no owner

const asSuper = () => db.exec('reset role;');
const as = async (uid, company, role = 'authenticated') => {
  await db.exec('reset role;');
  await db.query('select set_config($1, $2, false), set_config($3, $4, false)',
    ['test.uid', uid || '', 'test.company', company || '']);
  await db.exec(`set role ${role};`);
};
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const fails = async (sql, params = []) => {
  try { await db.query(sql, params); return null; } catch (error) { return String(error.message || error); }
};
const seen = async () => (await rows('select source, tool_name from public.silo_mcp_results order by source, tool_name'))
  .map(row => `${row.source}:${row.tool_name}`);

await db.exec(`
create role anon;
create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as
  $$ select nullif(current_setting('test.company', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated;

create table public.silo_mcp_connections (
  id uuid primary key, company_entity_id uuid not null, label text not null, owner_user_id uuid);
alter table public.silo_mcp_connections enable row level security;
create view public.silo_mcp_connections_v as
  select id, company_entity_id, label, owner_user_id from public.silo_mcp_connections c
   where company_entity_id = public.active_company_id()
     and (owner_user_id is null or owner_user_id = auth.uid());
grant select on public.silo_mcp_connections_v to authenticated;

create table public.silo_mcp_results (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  connection_id uuid, source text not null, tool_name text not null, args_digest text,
  payload jsonb not null default '{}'::jsonb, as_of timestamptz,
  created_at timestamptz not null default now(), created_by uuid);
alter table public.silo_mcp_results enable row level security;
grant select on public.silo_mcp_results to authenticated;
create policy silo_mcp_results_select on public.silo_mcp_results
  for select to authenticated using (company_entity_id = public.active_company_id());

insert into public.silo_mcp_connections values
  ('${MINE}', '${A}', 'Mailbox', '${U1}'), ('${SHARED}', '${A}', 'Tracker', null);
insert into public.silo_mcp_results (company_entity_id, connection_id, source, tool_name, created_by) values
  ('${A}', '${MINE}', 'Mailbox', 'tools/list', '${U1}'),
  ('${A}', '${MINE}', 'Mailbox', 'search_threads', '${U1}'),
  ('${A}', '${SHARED}', 'Tracker', 'tools/list', '${U1}'),
  ('${A}', '${SHARED}', 'Tracker', 'list_issues', '${U1}'),
  ('${B}', null, 'Elsewhere', 'search_threads', '${U1}');
`);

const verify = readSharedText('verify');
const start = verify.indexOf("-- ── Connected-app answers are the asker's own (20261208110000) ──");
assert.ok(start > 0, 'the owner-read check must be in the verify fragments');
const check = verify.slice(start, verify.indexOf(';', start) + 1);
const said = async () => { await asSuper(); return Object.values((await rows(check))[0])[0]; };

let sql = await readFile(new URL('../../supabase/migrations/20261208110000_silo_mcp_results_owner_read.sql', import.meta.url), 'utf8');
if (MUT) {
  const [from, to] = MUTATIONS[MUT];
  assert.ok(sql.includes(from), `mutation ${MUT} must apply`);
  sql = sql.replace(from, to);
}

test('E0 before the migration the check says the table is readable workspace-wide', async () => {
  assert.match(await said(), /^MISSING: .*workspace-wide/);
  await as(U2, A);
  assert.ok((await seen()).includes('Mailbox:search_threads'), 'the fixture reproduces the gap');
});

test('the migration applies twice', async () => {
  await asSuper();
  await db.exec(sql);
  await db.exec(sql);
});

test('A the asker reads their answers in the active company only', async () => {
  await as(U1, A);
  assert.deepEqual(await seen(),
    ['Mailbox:search_threads', 'Mailbox:tools/list', 'Tracker:list_issues', 'Tracker:tools/list']);
  await as(U1, B);
  assert.deepEqual(await seen(), ['Elsewhere:search_threads']);
});

test('A a colleague in the same workspace reads none of another person\'s content', async () => {
  await as(U2, A);
  const got = await seen();
  assert.ok(!got.includes('Mailbox:search_threads'));
  assert.ok(!got.includes('Mailbox:tools/list'), 'a personal connection\'s tool list is its owner\'s');
});

test('B C a shared connection shows its tool list to everyone, its content only to the asker', async () => {
  await as(U2, A);
  assert.deepEqual(await seen(), ['Tracker:tools/list']);
  await as(U2, B);
  assert.deepEqual(await seen(), []);
});

test('D nobody signed in writes a row, and anon reads nothing', async () => {
  await as(U1, A);
  assert.match(await fails(`insert into public.silo_mcp_results (company_entity_id, source, tool_name, created_by)
    values ('${A}', 'x', 'y', '${U1}')`), /permission denied|row-level security/);
  assert.match(await fails(`update public.silo_mcp_results set source = 'x'`) || 'no error', /permission denied/);
  await as('', '', 'anon');
  assert.match(await fails('select 1 from public.silo_mcp_results'), /permission denied/);
});

test('E the verify fragment says ok after', async () => {
  assert.match(await said(), /^ok: connected-app answers/);
});
