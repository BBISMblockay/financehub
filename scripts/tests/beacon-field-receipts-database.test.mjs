// 20261219042000 + 20261219044000 on real PostgreSQL (PGlite): a Beacon field edit is saved
// and receipted in one call, as the person; a receipt exists only for a
// change this transaction made (review of #1865).
//
// Mutations (BEACON_RECEIPT_MUTATION=<name>; CI requires each to FAIL):
//   noxmin       a receipt is kept without this transaction changing the record
//   anyfield     the record's id column can be set
//   noexpect     a record changed since review is overwritten
// (The read-back, workspace and actor guards in the trigger are second lines
// behind the xmin rule and RLS: no request can reach them alone.)
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.BEACON_RECEIPT_MUTATION || '';
const MUTS = {
  noxmin: ["  if v_xmin is distinct from (txid_current() % 4294967296)::text then", "  if false then"],
  anyfield: ["    if v_key in ('id', 'company_entity_id', 'created_at', 'created_by')\n       or not exists", "    if false\n       or not exists"],
  noexpect: ["    if (v_old -> v_key) is distinct from (p_expect -> v_key) then return null; end if;", "    null;"],
};
if (MUT && !MUTS[MUT]) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const U = 'aaaaaaaa-0000-4000-8000-000000000001';   // may edit tasks
const R = 'aaaaaaaa-0000-4000-8000-000000000002';   // may only read them
const TA = 'dddddddd-0000-4000-8000-00000000000a';
const TB = 'dddddddd-0000-4000-8000-00000000000b';
const as = async (uid, company) => {
  await db.exec('reset role;');
  await db.query('select set_config($1, $2, false), set_config($3, $4, false)', ['test.uid', uid, 'test.company', company]);
  await db.exec('set role authenticated;');
};
const fails = async (sql, params = []) => { try { await db.query(sql, params); return null; } catch (e) { return String(e.message || e); } };
const save = 'select public.beacon_save_reviewed_field($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb) as r';
const args = (id, name, before, after, field = 'due_date') => ['task_due_date', 'launch_tasks', id, 'task_title', name, field,
  JSON.stringify({ [field]: after }), JSON.stringify({ [field]: before })];
const count = async () => { await db.exec('reset role;'); const n = (await db.query('select count(*)::int n from public.beacon_field_receipts')).rows[0].n; return n; };

await db.exec(`
create role anon; create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create table public.entities (id uuid primary key);
insert into public.entities values ('${A}'), ('${B}');
create function public.active_company_id() returns uuid language sql stable as $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language sql as $$ select $$;
create table public.launch_tasks (id uuid primary key, company_entity_id uuid, task_title text, due_date date);
insert into public.launch_tasks values ('${TA}', '${A}', 'Review samples', '2027-01-12'), ('${TB}', '${B}', 'Other co', '2027-01-12');
alter table public.launch_tasks enable row level security;
create policy read_own on public.launch_tasks for select to authenticated using (company_entity_id = public.active_company_id());
create policy edit_own on public.launch_tasks for update to authenticated
  using (company_entity_id = public.active_company_id() and auth.uid() = '${U}'::uuid)
  with check (company_entity_id = public.active_company_id());
grant usage on schema public, auth to authenticated;
grant select, update on public.launch_tasks to authenticated;
`);
// The table as 20261219042000 made it, then the fix (20261219044000).
const base = await readFile(new URL('../../supabase/migrations/20261219042000_beacon_field_receipts.sql', import.meta.url), 'utf8');
let sql = await readFile(new URL('../../supabase/migrations/20261219044000_beacon_reviewed_field_save.sql', import.meta.url), 'utf8');
if (MUT) { assert.ok(sql.includes(MUTS[MUT][0]), `mutation ${MUT} is stale`); sql = sql.split(MUTS[MUT][0]).join(MUTS[MUT][1]); }
await db.exec(base); await db.exec(sql); await db.exec(base); await db.exec(sql);

let passed = 0;
const check = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };

await check('a save changes the record and keeps a receipt of old and new, read by the database', async () => {
  await as(U, A);
  const { rows: [{ r }] } = await db.query(save, args(TA, 'Review samples', '2027-01-12', '2027-02-01'));
  assert.equal(r.row.due_date, '2027-02-01');
  assert.ok(r.receipt);
  await db.exec('reset role;');
  const { rows: [x] } = await db.query('select company_entity_id, actor_id, field, was, becomes from public.beacon_field_receipts where id = $1', [r.receipt]);
  assert.deepEqual(x, { company_entity_id: A, actor_id: U, field: 'due_date', was: '2027-01-12', becomes: '2027-02-01' });
});
await check('a record changed since review is left alone and nothing is receipted', async () => {
  const before = await count();
  await as(U, A);
  const { rows: [{ r }] } = await db.query(save, args(TA, 'Review samples', '2027-01-12', '2027-03-01'));
  assert.equal(r, null);
  await db.exec('reset role;');
  assert.equal((await db.query('select due_date::text d from public.launch_tasks where id = $1', [TA])).rows[0].d, '2027-02-01');
  assert.equal(await count(), before);
});
await check('a member who may only read gets no change and no receipt', async () => {
  const before = await count();
  await as(R, A);
  const { rows: [{ r }] } = await db.query(save, args(TA, 'Review samples', '2027-02-01', '2027-04-01'));
  assert.equal(r, null);
  assert.equal(await count(), before);
});
await check('a direct receipt insert without the change is refused, even for the current value', async () => {
  for (const who of [R, U]) {
    await as(who, A);
    assert.match(await fails(`insert into public.beacon_field_receipts (company_entity_id, actor_id, operation, target_table, target_id, field, was, becomes)
      values ($1, $2, 'task_complete', 'launch_tasks', $3, 'due_date', '2020-01-01', '2027-02-01')`, [A, who, TA]) || '', /only with the change/);
  }
});
await check('a record in another workspace is never saved', async () => {
  await as(U, A);
  const { rows: [{ r }] } = await db.query(save, args(TB, 'Other co', '2027-01-12', '2027-05-01'));
  assert.equal(r, null);
  await db.exec('reset role;');
  assert.equal((await db.query('select due_date::text d from public.launch_tasks where id = $1', [TB])).rows[0].d, '2027-01-12');
});
await check('identity columns are refused', async () => {
  await as(U, A);
  assert.match(await fails(save, ['task_due_date', 'launch_tasks', TA, 'task_title', 'Review samples', 'id',
    JSON.stringify({ id: TB }), JSON.stringify({ id: TA })]) || '', /not a field/);
});
await check('receipts are read only within the active workspace and cannot be edited', async () => {
  await as(U, B);
  assert.equal((await db.query('select count(*)::int n from public.beacon_field_receipts')).rows[0].n, 0);
  await as(U, A);
  assert.ok((await db.query('select count(*)::int n from public.beacon_field_receipts')).rows[0].n >= 1);
  assert.match(await fails("update public.beacon_field_receipts set becomes = 'x'") || '', /permission denied/);
  assert.match(await fails('delete from public.beacon_field_receipts') || '', /permission denied/);
});
console.log(`# pass ${passed}`);
