// 20261208100000_silo_chat_found_items.sql on real PostgreSQL (PGlite),
// applied TWICE, the way apply_all_post_merge.sql re-runs a file.
//
// The table holds what a person's Ask SILO conversation read from their own
// connected apps -- an email subject, a board name -- so every guarantee is
// about who else can see a row and how much a row can carry:
//
//   A  a person reads and writes only their OWN rows, in their active company
//   B  a colleague in the same workspace sees none of them, and neither does
//      a platform admin
//   C  a row cannot be filed under somebody else, or another company
//   D  the same thing found twice in one conversation is one row, and the
//      insert the function uses (ON CONFLICT DO NOTHING) does not raise
//   E  a row is bounded: label length and no line break, ids an object of
//      bounded size, a conversation id of the page's shape
//   F  nobody may UPDATE a row, and anon may do nothing
//   G  the verify fragment says MISSING before, ok after, BROKEN when opened
//
// Mutations (CI runs each and requires the suite to FAIL):
//   FOUND_ITEMS_MUTATION=workspacewide  the read policy drops user_id
//   FOUND_ITEMS_MUTATION=anyowner       the insert check drops user_id
//   FOUND_ITEMS_MUTATION=anycompany     the insert check drops the company
//   FOUND_ITEMS_MUTATION=unbounded      the label CHECK is removed
//   FOUND_ITEMS_MUTATION=editable       authenticated may update
//   FOUND_ITEMS_MUTATION=twice          the once-per-conversation index is not unique
//   FOUND_ITEMS_MUTATION=idsonly        a thing is told apart by its ids alone
//   FOUND_ITEMS_MUTATION=anytool        ...or without the tool that returned it
//
// Run: node --test scripts/tests/ask-silo-found-items-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { readSharedText } from '../lib/shared-file-fragments.mjs';

const MUT = process.env.FOUND_ITEMS_MUTATION || '';
const MUTS = ['workspacewide', 'anyowner', 'anycompany', 'unbounded', 'editable', 'twice'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const UA = 'aaaaaaaa-0000-4000-8000-000000000001';   // member of A
const UC = 'aaaaaaaa-0000-4000-8000-000000000003';   // a second member of A
const UP = 'aaaaaaaa-0000-4000-8000-000000000009';   // platform admin, active in A
const CONV = '6f1c2a9e-1b7d-4c58-9a51-0d6a4d1e2f33';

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
const INSERT = `insert into public.silo_chat_found_items
  (company_entity_id, user_id, conversation_id, connection_label, tool, label, ids, found_when)
  values ($1, $2, $3, 'Mailbox', 'search_threads', $4, $5::jsonb, '2026-12-07')`;
const add = (company, user, label, ids, conversation = CONV) =>
  fails(INSERT, [company, user, conversation, label, JSON.stringify(ids)]);

await db.exec(`
create role anon;
create role authenticated;
create role service_role bypassrls;
create schema auth;
create table auth.users (id uuid primary key);
insert into auth.users values ('${UA}'), ('${UC}'), ('${UP}');
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as
  $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.is_platform_admin() returns boolean language sql stable as
  $$ select auth.uid() = '${UP}'::uuid $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as $$ begin return; end $$;
grant usage on schema auth to anon, authenticated;
create table public.entities (id uuid primary key);
insert into public.entities values ('${A}'), ('${B}');
`);

const verify = readSharedText('verify');
const start = verify.indexOf('-- ── Ask SILO found items (20261208100000) ──');
assert.ok(start > 0, 'the found-items check must be in the verify fragments');
const check = verify.slice(start, verify.indexOf(';', start) + 1);
const said = async () => { await asSuper(); return Object.values(await one(check))[0]; };

const before = await said();

let sql = await readFile(new URL('../../supabase/migrations/20261208100000_silo_chat_found_items.sql', import.meta.url), 'utf8');
const mutate = (from, to) => {
  assert.ok(sql.includes(from), `mutation ${MUT}: pattern not found`);
  sql = sql.split(from).join(to);
};
const OWN = 'user_id = auth.uid() and company_entity_id = public.active_company_id()';
switch (MUT) {
  case 'workspacewide': mutate(`for select to authenticated\n  using (${OWN})`, 'for select to authenticated\n  using (company_entity_id = public.active_company_id())'); break;
  case 'anyowner': mutate(`with check (${OWN})`, 'with check (company_entity_id = public.active_company_id())'); break;
  case 'anycompany': mutate(`with check (${OWN})`, 'with check (user_id = auth.uid())'); break;
  case 'unbounded': mutate("check (length(label) between 1 and 140 and label !~ '[\\n\\r]')", 'check (true)'); break;
  case 'editable': sql += `\ngrant update on public.silo_chat_found_items to authenticated;
    create policy silo_chat_found_items_update on public.silo_chat_found_items for update to authenticated using (true) with check (true);\n`; break;
  case 'idsonly': mutate("md5(coalesce(connection_label, '') || chr(31) || coalesce(tool, '') || chr(31) || label || chr(31) || ids::text)", 'md5(ids::text)'); break;
  case 'anytool': mutate("coalesce(tool, '') || chr(31) || label", 'label'); break;
  case 'twice': mutate('create unique index if not exists silo_chat_found_items_once_idx', 'create index if not exists silo_chat_found_items_once_idx'); break;
}
await db.exec(sql);
if (MUT !== 'editable') await db.exec(sql);

test('G: the schema check says MISSING before the migration and ok after', async () => {
  assert.match(before, /^MISSING: silo_chat_found_items \(20261208100000 not applied\)/);
  assert.match(await said(), /^ok: /);
});

test('A: a person keeps and reads their own finds', async () => {
  await as(UA, A);
  assert.equal(await add(A, UA, 'FedEx Billing Online, Invoice Ready for Payment', { id: '1a250d734b1c63a0' }), null);
  const mine = await rows('select label, ids, ids_digest from public.silo_chat_found_items');
  assert.equal(mine.length, 1);
  assert.deepEqual(mine[0].ids, { id: '1a250d734b1c63a0' });
  assert.match(mine[0].ids_digest, /^[0-9a-f]{32}$/);
});

test('B: nobody else sees them -- not a colleague, not a platform admin, not from another workspace', async () => {
  await as(UC, A);
  assert.equal((await rows('select 1 from public.silo_chat_found_items')).length, 0, 'a colleague in the same workspace');
  await as(UP, A);
  assert.equal((await rows('select 1 from public.silo_chat_found_items')).length, 0, 'a platform admin');
  await as(UA, B);
  assert.equal((await rows('select 1 from public.silo_chat_found_items')).length, 0, 'the same person, active elsewhere');
});

test('C: a row cannot be filed under somebody else or another company', async () => {
  await as(UC, A);
  assert.match(String(await add(A, UA, 'planted', { id: 'x1' })), /row-level security/);
  await as(UA, A);
  assert.match(String(await add(B, UA, 'other company', { id: 'x2' })), /row-level security/);
  await asSuper();
  assert.equal((await one(`select count(*)::int as n from public.silo_chat_found_items where label in ('planted', 'other company')`)).n, 0);
});

test('D: the same thing found twice in one conversation is one row, and saying so does not raise', async () => {
  await as(UA, A);
  const SAME = 'FedEx Billing Online, Invoice Ready for Payment';
  assert.match(String(await add(A, UA, SAME, { id: '1a250d734b1c63a0' })), /silo_chat_found_items_once_idx/);
  assert.equal(await fails(`${INSERT} on conflict (user_id, conversation_id, ids_digest) do nothing`,
    [A, UA, CONV, SAME, JSON.stringify({ id: '1a250d734b1c63a0' })]), null);
  assert.equal(await add(A, UA, SAME, { id: '1a250d734b1c63a0' }, 'aaaaaaaa-bbbb-cccc'), null, 'another conversation');
  assert.equal((await rows('select 1 from public.silo_chat_found_items')).length, 2);
});

// Review, cycle 1: keyed on the ids alone, a second app (or a second kind of
// record) answering the same bare id was dropped without a word.
test('D2: two different things that happen to share an id are both kept', async () => {
  await as(UA, A);
  assert.equal(await add(A, UA, 'Board: Launch plan', { id: '1' }, 'dddddddd-1111-2222'), null);
  assert.equal(await add(A, UA, 'Team: Design', { id: '1' }, 'dddddddd-1111-2222'), null, 'another kind of record in the same app');
  assert.equal(await fails(INSERT.replace("'Mailbox'", "'Tracker'"),
    [A, UA, 'dddddddd-1111-2222', 'Board: Launch plan', JSON.stringify({ id: '1' })]), null, 'the same name and id in another app');
  // Review, cycle 2: one app's team and its board, same name, same id.
  assert.equal(await fails(INSERT.replace("'search_threads'", "'list_boards'"),
    [A, UA, 'dddddddd-1111-2222', 'Team: Design', JSON.stringify({ id: '1' })]), null, 'the same name and id from another tool');
  const kept = await rows(`select connection_label, tool, label from public.silo_chat_found_items where conversation_id = 'dddddddd-1111-2222' order by connection_label, label, tool`);
  assert.deepEqual(kept, [
    { connection_label: 'Mailbox', tool: 'search_threads', label: 'Board: Launch plan' },
    { connection_label: 'Mailbox', tool: 'list_boards', label: 'Team: Design' },
    { connection_label: 'Mailbox', tool: 'search_threads', label: 'Team: Design' },
    { connection_label: 'Tracker', tool: 'search_threads', label: 'Board: Launch plan' },
  ]);
});

test('E: a row is bounded', async () => {
  await as(UA, A);
  assert.match(String(await add(A, UA, 'x'.repeat(141), { id: 'l1' })), /label_check/);
  assert.match(String(await add(A, UA, 'Subject\n## New section', { id: 'l2' })), /label_check/);
  assert.match(String(await add(A, UA, '', { id: 'l3' })), /label_check/);
  assert.match(String(await add(A, UA, 'not an object', ['a'])), /ids_check/);
  assert.match(String(await add(A, UA, 'empty', {})), /ids_check/);
  assert.match(String(await add(A, UA, 'huge', { id: 'y'.repeat(2000) })), /ids_check/);
  assert.match(String(await add(A, UA, 'bad conversation', { id: 'c1' }, "x'; drop")), /conversation_check/);
});

test('F: nobody may edit a row; its owner may delete it; anon may do nothing', async () => {
  await as(UA, A);
  assert.match(String(await fails(`update public.silo_chat_found_items set label = 'edited'`)), /permission denied/);
  await as(UC, A);
  await db.query('delete from public.silo_chat_found_items');
  await asSuper();
  assert.equal((await one('select count(*)::int as n from public.silo_chat_found_items')).n, 6, 'a colleague deletes nothing');
  await as(null, null, 'anon');
  assert.match(String(await fails('select 1 from public.silo_chat_found_items')), /permission denied/);
  await as(UA, A);
  await db.query('delete from public.silo_chat_found_items');
  await asSuper();
  assert.equal((await one('select count(*)::int as n from public.silo_chat_found_items')).n, 0);
});
