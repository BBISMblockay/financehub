// 20261219042000 + 20261219044000 on real PostgreSQL (PGlite): a Beacon field edit is saved
// and receipted in one call, as the person; a receipt exists only for a
// change this transaction made (review of #1865).
//
// Mutations (BEACON_RECEIPT_MUTATION=<name>; CI requires each to FAIL):
//   noxmin       a receipt is kept without this transaction changing the record
//   anyop        any operation label may name any field
//   anycompanion a patch may set columns its operation does not
//   nochanges    the receipt leaves out companion columns it changed
//   noexpect     a record changed since review is overwritten
// (The read-back, workspace and actor guards in the trigger are second lines
// behind the xmin rule and RLS: no request can reach them alone.)
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.BEACON_RECEIPT_MUTATION || '';
const MUTS = {
  noxmin: ["  if v_xmin is distinct from (txid_current() % 4294967296)::text then", "  if false then"],
  anyop: ["     or p_table is distinct from v_rule.tbl or p_name_column is distinct from v_rule.name_col or p_column is distinct from v_rule.col\n", ""],
  anycompanion: ["    if not (v_key = v_rule.col or v_key = any (v_rule.companions)) then", "    if false then"],
  nochanges: ["    v_changes := v_changes || jsonb_build_object(v_key,", "    continue when v_key <> p_column;\n    v_changes := v_changes || jsonb_build_object(v_key,"],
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
create table public.launch_tasks (id uuid primary key, company_entity_id uuid, task_title text, due_date date, status text default 'open', completed_at timestamptz, completed_by uuid, priority text);
insert into public.launch_tasks (id, company_entity_id, task_title, due_date) values ('${TA}', '${A}', 'Review samples', '2027-01-12'), ('${TB}', '${B}', 'Other co', '2027-01-12');
create table public.other_tasks (id uuid primary key, company_entity_id uuid, task_title text, due_date date);
insert into public.other_tasks values ('${TA}', '${A}', 'Review samples', '2027-01-12');
grant select, update on public.other_tasks to authenticated;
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
await check('an operation fixes its field: a mislabelled or widened save is refused', async () => {
  await as(U, A);
  // a "complete" receipt for a due-date change
  assert.match(await fails(save, ['task_complete', 'launch_tasks', TA, 'task_title', 'Review samples', 'due_date',
    JSON.stringify({ due_date: '2027-06-01' }), JSON.stringify({ due_date: '2027-02-01' })]) || '', /Review the exact/);
  // a "priority" receipt for a due-date change
  assert.match(await fails(save, ['task_priority', 'launch_tasks', TA, 'task_title', 'Review samples', 'due_date',
    JSON.stringify({ due_date: '2027-06-01' }), JSON.stringify({ due_date: '2027-02-01' })]) || '', /Review the exact|not a field/);
  // a task due-date save aimed at another table with the same columns
  assert.match(await fails(save, ['task_due_date', 'other_tasks', TA, 'task_title', 'Review samples', 'due_date',
    JSON.stringify({ due_date: '2027-06-01' }), JSON.stringify({ due_date: '2027-01-12' })]) || '', /Review the exact/);
  // a due-date save that also changes the priority
  assert.match(await fails(save, ['task_due_date', 'launch_tasks', TA, 'task_title', 'Review samples', 'due_date',
    JSON.stringify({ due_date: '2027-06-01', priority: 'high' }), JSON.stringify({ due_date: '2027-02-01' })]) || '', /not a field/);
  // complete must set done
  assert.match(await fails(save, ['task_complete', 'launch_tasks', TA, 'task_title', 'Review samples', 'status',
    JSON.stringify({ status: 'blocked' }), JSON.stringify({ status: 'open' })]) || '', /Review the exact/);
  assert.match(await fails(save, ['nonsense', 'launch_tasks', TA, 'task_title', 'Review samples', 'id',
    JSON.stringify({ id: TB }), JSON.stringify({ id: TA })]) || '', /Review the exact/);
});
await check('the receipt carries every column the save changed, as the database read them', async () => {
  await as(U, A);
  const { rows: [{ r }] } = await db.query(save, ['task_complete', 'launch_tasks', TA, 'task_title', 'Review samples', 'status',
    JSON.stringify({ status: 'done', completed_at: '2026-12-19T01:00:00+00:00', completed_by: U }),
    JSON.stringify({ status: 'open', completed_at: null, completed_by: null })]);
  assert.ok(r?.receipt);
  await db.exec('reset role;');
  const { rows: [x] } = await db.query('select operation, field, changes from public.beacon_field_receipts where id = $1', [r.receipt]);
  assert.equal(x.operation, 'task_complete');
  assert.deepEqual(Object.keys(x.changes).sort(), ['completed_at', 'completed_by', 'status']);
  assert.deepEqual(x.changes.status, { was: 'open', becomes: 'done' });
  assert.equal(x.changes.completed_by.becomes, U);
});
await check('the database rule list is Beacon\'s rule list', async () => {
  const js = await readFile(new URL('../../v2/beacon-reviewed-fields.mjs', import.meta.url), 'utf8');
  const body = js.split('const RULES = Object.freeze({')[1].split('\n});')[0];
  const want = body.split(/\n  (?=[a-z_]+: Object\.freeze)/).map((p) => {
    const m = p.match(/^\s*([a-z_]+): Object\.freeze/); if (!m) return null;
    const g = (k) => (p.match(new RegExp(k + ":\\s*['\"]([a-z_]+)['\"]")) || [])[1];
    const ex = ((p.match(/extras:\s*\[([^\]]*)\]/) || [, ''])[1].match(/[a-z_]+/g) || []);
    return `('${m[1]}', '${g('table')}', '${g('labelColumn')}', '${g('column')}', array[${ex.map((e) => `'${e}'`).join(', ')}]::text[]`;
  }).filter(Boolean);
  assert.equal(want.length, 28);
  for (const row of want) assert.ok(sql.includes(row), `the database knows ${row}`);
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
