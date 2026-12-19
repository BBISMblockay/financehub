// 20261219042000 on real PostgreSQL (PGlite): a Beacon field edit leaves a
// receipt only for what the record holds now, read back as the person.
//
// Mutations (BEACON_RECEIPT_MUTATION=<name>; CI requires each to FAIL):
//   noreadback   the receipt is kept whatever the record holds
//   anycompany   a record from another workspace can be receipted
//   anyactor     a receipt may name someone else as the actor
//   anyfield     the record's id column can be named as the field
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.BEACON_RECEIPT_MUTATION || '';
const MUTS = {
  noreadback: ['  if v_now is distinct from new.becomes then', '  if false then'],
  anycompany: ["execute format('select true, %I::text from public.%I where id = $1 and company_entity_id = $2', new.field, new.target_table)\n    into v_found, v_now using new.target_id, new.company_entity_id;",
               "execute format('select true, %I::text from public.%I where id = $1 and $2 is not null', new.field, new.target_table)\n    into v_found, v_now using new.target_id, new.company_entity_id;"],
  anyactor: ['  new.actor_id := auth.uid();\n', '  new.actor_id := coalesce(new.actor_id, auth.uid());\n'],
  anyfield: ["  if new.field in ('id', 'company_entity_id', 'created_at', 'created_by')\n     or not exists", "  if false\n     or not exists"],
};
if (MUT && !MUTS[MUT]) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const U = 'aaaaaaaa-0000-4000-8000-000000000001';
const U2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const TA = 'dddddddd-0000-4000-8000-00000000000a';
const TB = 'dddddddd-0000-4000-8000-00000000000b';
const as = async (uid, company) => {
  await db.exec('reset role;');
  await db.query('select set_config($1, $2, false), set_config($3, $4, false)', ['test.uid', uid, 'test.company', company]);
  await db.exec('set role authenticated;');
};
const fails = async (sql, params = []) => { try { await db.query(sql, params); return null; } catch (e) { return String(e.message || e); } };
const rpc = 'select public.beacon_record_field_receipt($1, $2, $3, $4, $5, $6, $7) as id';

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
grant usage on schema public, auth to authenticated;
grant select on public.launch_tasks to authenticated;
`);
let sql = await readFile(new URL('../../supabase/migrations/20261219042000_beacon_field_receipts.sql', import.meta.url), 'utf8');
if (MUT) { assert.ok(sql.includes(MUTS[MUT][0]), `mutation ${MUT} is stale`); sql = sql.split(MUTS[MUT][0]).join(MUTS[MUT][1]); }
await db.exec(sql); await db.exec(sql);

let passed = 0;
const check = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };

await check('a record that holds the saved value gets a receipt naming the person and workspace', async () => {
  await as(U, A);
  const { rows: [{ id }] } = await db.query(rpc, ['task_due_date', 'launch_tasks', TA, 'due_date', 'Review samples', null, '2027-01-12']);
  assert.ok(id);
  const { rows: [r] } = await db.query('select company_entity_id, actor_id, was, becomes from public.beacon_field_receipts where id = $1', [id]);
  assert.deepEqual(r, { company_entity_id: A, actor_id: U, was: null, becomes: '2027-01-12' });
});
await check('a value the record does not hold is never receipted', async () => {
  await as(U, A);
  assert.match(await fails(rpc, ['task_due_date', 'launch_tasks', TA, 'due_date', 'Review samples', null, '2030-01-01']) || '', /does not hold/);
});
await check('a record in another workspace is never receipted', async () => {
  await as(U, A);
  assert.match(await fails(rpc, ['task_due_date', 'launch_tasks', TB, 'due_date', 'Other co', null, '2027-01-12']) || '', /not readable/);
});
await check('a direct insert cannot name another actor or another workspace', async () => {
  await as(U, A);
  await db.query(`insert into public.beacon_field_receipts (company_entity_id, actor_id, operation, target_table, target_id, field, becomes)
    values ($1, $2, 'task_due_date', 'launch_tasks', $3, 'due_date', '2027-01-12')`, [A, U2, TA]);
  const { rows } = await db.query('select actor_id from public.beacon_field_receipts order by created_at desc limit 1');
  assert.equal(rows[0].actor_id, U);
  assert.match(await fails(`insert into public.beacon_field_receipts (company_entity_id, actor_id, operation, target_table, target_id, field, becomes)
    values ($1, $2, 'task_due_date', 'launch_tasks', $3, 'due_date', '2027-01-12')`, [B, U, TB]) || '', /row-level security|workspace/);
});
await check('identity columns and unknown tables are refused', async () => {
  await as(U, A);
  assert.match(await fails(rpc, ['task_due_date', 'launch_tasks', TA, 'id', 'x', null, TA]) || '', /not a field/);
  assert.match(await fails(rpc, ['task_due_date', 'nope', TA, 'due_date', 'x', null, '2027-01-12']) || '', /not a field|check constraint/);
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
