// 20261221040000 on real PostgreSQL (PGlite): a person's own canvas chats.
// Only its author, in the active company, reads or changes a chat; signed out
// nothing; the author and company cannot be moved; a chat is bounded.
//
// Mutations (BEACON_CHATS_MUTATION=<name>; CI requires each to FAIL):
//   readall     every chat in the company is readable
//   nobound     a chat may hold any number of turns
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.BEACON_CHATS_MUTATION || '';
const MUTS = {
  readall: ["  using (created_by = auth.uid() and company_entity_id = (select public.active_company_id()));\ndrop policy if exists beacon_chats_insert_own",
    "  using (company_entity_id = (select public.active_company_id()));\ndrop policy if exists beacon_chats_insert_own"],
  nobound: ['then jsonb_array_length(turns) <= 60 and octet_length(turns::text) <= 60000', 'then true'],
};
if (MUT && !MUTS[MUT]) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const U = 'aaaaaaaa-0000-4000-8000-000000000001';
const V = 'aaaaaaaa-0000-4000-8000-000000000002';
const C1 = 'cccccccc-0000-4000-8000-000000000001';
const C2 = 'cccccccc-0000-4000-8000-000000000002';
const as = async (uid, company) => {
  await db.exec('reset role;');
  await db.query('select set_config($1, $2, false), set_config($3, $4, false)', ['test.uid', uid || '', 'test.company', company || '']);
  await db.exec(uid ? 'set role authenticated;' : 'set role anon;');
};
const fails = async (sql, params = []) => { try { await db.query(sql, params); return null; } catch (e) { return String(e.message || e); } };
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;

await db.exec(`
create role anon; create role authenticated;
create schema auth;
create table auth.users (id uuid primary key);
insert into auth.users values ('${U}'), ('${V}');
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create table public.entities (id uuid primary key);
insert into public.entities values ('${A}'), ('${B}');
create function public.attach_stamp_company_entity_id_triggers() returns void language sql as $$ select $$;
grant usage on schema public, auth to authenticated, anon;
`);
let sql = await readFile(new URL('../../supabase/migrations/20261221040000_beacon_chats.sql', import.meta.url), 'utf8');
if (MUT) { assert.ok(sql.includes(MUTS[MUT][0]), `mutation ${MUT} is stale`); sql = sql.split(MUTS[MUT][0]).join(MUTS[MUT][1]); }
for (let i = 0; i < 2; i++) await db.exec(sql);

let pass = 0;
const check = async (name, fn) => { await fn(); pass += 1; console.log('ok', name); };

await check('the author saves a chat and adds turns; updated_at moves', async () => {
  await as(U, A);
  await db.query(`insert into public.beacon_chats (id, company_entity_id, title, turns) values ($1, $2, 'BANK-491 amount', '[{"q":"BANK-491 should be 140","request_id":"r1"}]')`, [C1, A]);
  const before = (await rows('select updated_at from public.beacon_chats where id = $1', [C1]))[0].updated_at;
  await db.query(`update public.beacon_chats set turns = turns || '[{"q":"and due Jan 8","request_id":"r2"}]'::jsonb where id = $1`, [C1]);
  const after = await rows('select turns, updated_at from public.beacon_chats where id = $1', [C1]);
  assert.equal(after[0].turns.length, 2);
  assert.ok(after[0].updated_at >= before);
});

await check('another person in the same company sees nothing and changes nothing', async () => {
  await as(V, A);
  assert.equal((await rows('select id from public.beacon_chats')).length, 0);
  await db.query(`update public.beacon_chats set title = 'mine now' where id = $1`, [C1]);
  await as(U, A);
  assert.equal((await rows('select title from public.beacon_chats where id = $1', [C1]))[0].title, 'BANK-491 amount');
});

await check('another workspace hides it, and a chat cannot be filed under another person or company', async () => {
  await as(U, B);
  assert.equal((await rows('select id from public.beacon_chats')).length, 0);
  assert.ok(await fails(`insert into public.beacon_chats (id, company_entity_id, title) values ($1, $2, 'x')`, [C2, A]), 'filed under a company not active');
  await as(U, A);
  assert.ok(await fails(`insert into public.beacon_chats (id, company_entity_id, created_by, title) values ($1, $2, $3, 'x')`, [C2, A, V]), 'filed as someone else');
  assert.ok(await fails('update public.beacon_chats set created_by = $2 where id = $1', [C1, V]), 'the author was moved');
  assert.ok(await fails('update public.beacon_chats set company_entity_id = $2 where id = $1', [C1, B]), 'the company was moved');
});

await check('signed out reads nothing', async () => {
  await as(null, null);
  assert.ok(await fails('select id from public.beacon_chats'), 'anon read a chat');
});

await check('a chat is bounded', async () => {
  await as(U, A);
  const many = JSON.stringify(Array.from({ length: 61 }, (_, i) => ({ q: 'q' + i, request_id: 'r' + i })));
  assert.ok(await fails('update public.beacon_chats set turns = $2::jsonb where id = $1', [C1, many]), '61 turns were kept');
});

await db.exec('reset role;');
console.log(`${pass} passed`);
