// The live list of sources (20261223233000) against a REAL PostgreSQL
// (PGlite), as signed-in people.
//
// What it proves: the asker writes, changes, reads and removes the row of their
// own question and nobody else can do any of it, not a colleague, an executive
// or anon; it exists only inside the company it was asked in; it is bounded;
// labels are data on the catalog and outlive a catalog refresh.
//
// Run:  node scripts/tests/silo-chat-progress-database.test.mjs
// Needs: npm ci --prefix scripts/tests/finance-db
// Mutations (each must fail at least one assertion), SILO_PROGRESS_DB_MUTATION=
//   exec-reads | any-writer | no-company | unbounded | shown | no-labels
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUTATIONS = {
  'exec-reads': ['  using (created_by = (select auth.uid()) and', '  using ((created_by = (select auth.uid()) or public.is_exec_or_owner()) and'],
  'any-writer': ['  with check (created_by = (select auth.uid()) and', '  with check (true and'],
  'no-company': [' and company_entity_id = (select public.active_company_id()))\n  with check', ')\n  with check'],
  unbounded: ["check (jsonb_typeof(sources) = 'array' and jsonb_array_length(sources) <= 40 and length(sources::text) <= 12000)", 'check (true)'],
  shown: ['   set is_hidden = true, description', '   set description'],
  'no-labels': ['   set label = v.label', '   set label = null'],
};
const mutation = process.env.SILO_PROGRESS_DB_MUTATION || '';
assert.ok(!mutation || MUTATIONS[mutation], `Unknown mutation ${mutation}`);

const db = new PGlite();
const root = new URL('../../', import.meta.url);
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const co = randomUUID(), coB = randomUUID();
const asker = randomUUID(), colleague = randomUUID(), exec = randomUUID();
let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (e) { console.error(`not ok - ${name}`); throw e; }
};
async function as(role, user, fn) {
  await db.exec(`set role ${role}`);
  await q("select set_config('request.jwt.claim.sub', $1, false)", [user || '']);
  try { return await fn(); }
  finally { await db.exec('reset role'); await q("select set_config('request.jwt.claim.sub', '', false)"); }
}
const refused = (fn, what) => assert.rejects(fn, undefined, `${what}: expected a refusal`);

await db.exec(await readFile(new URL('./seo-db-bootstrap.sql', import.meta.url), 'utf8'));
await db.exec(`
  create or replace function public.attach_stamp_company_entity_id_triggers() returns void language sql as $$ select; $$;
  insert into public.silo_chat_schema_catalog (relname, relkind) values ('products_master', 'table'), ('launch_calendar', 'table'), ('profiles', 'table') on conflict do nothing;`);
let migration = await readFile(new URL('supabase/migrations/20261223233000_silo_chat_live_sources.sql', root), 'utf8');
if (mutation) {
  const [from, to] = MUTATIONS[mutation];
  assert.equal(migration.split(from).length, 2, 'pattern missing: the mutation is stale');
  migration = migration.replace(from, to);
}
for (let i = 0; i < 2; i += 1) await db.exec(migration);   // re-runnable
for (let i = 0; i < 2; i += 1) await db.exec(await readFile(new URL('supabase/migrations/20261229040000_silo_chat_stop.sql', root), 'utf8'));

await db.exec(`insert into public.entities (id, title) values ('${co}', 'Co'), ('${coB}', 'Co B')`);
for (const [id, role] of [[asker, 'admin'], [colleague, 'admin'], [exec, 'owner']]) {
  await db.exec(`insert into auth.users (id) values ('${id}');
    insert into public.profiles (id, role, is_active, active_company_id) values ('${id}', '${role}', true, '${co}')`);
}
const rid = randomUUID();
const put = (id, company, sources) => q(`insert into public.silo_chat_progress (request_id, company_entity_id, sources) values ($1, $2, $3)
  on conflict (request_id) do update set sources = excluded.sources, updated_at = now()`, [id, company, JSON.stringify(sources)]);
const read = (who) => as('authenticated', who, () => q('select * from public.silo_chat_progress'));

await test('the asker writes, changes and reads the list of their own question', async () => {
  await as('authenticated', asker, async () => { await put(rid, co, [{ label: 'Orders', state: 'checking' }]); await put(rid, co, [{ label: 'Orders', state: 'read' }]); });
  const rows = await read(asker);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sources[0].state, 'read');
  assert.equal(rows[0].created_by, asker);
});
await test('nobody else reads, changes or removes it', async () => {
  for (const who of [colleague, exec]) {
    assert.equal((await read(who)).length, 0);
    await refused(() => as('authenticated', who, () => put(rid, co, [])), 'taking over the row');
    await as('authenticated', who, () => q('delete from public.silo_chat_progress'));
  }
  assert.equal((await read(asker)).length, 1, 'still there');
  await refused(() => as('anon', null, () => q('select * from public.silo_chat_progress')), 'anon');
});
await test('nobody writes one under another name or company', async () => {
  await refused(() => as('authenticated', colleague, () => q('insert into public.silo_chat_progress (request_id, company_entity_id, created_by) values ($1, $2, $3)', [randomUUID(), co, asker])), 'another name');
  await refused(() => as('authenticated', asker, () => put(randomUUID(), coB, [])), 'another company');
});
await test('only the asker can stop it, before or after the first source is listed', async () => {
  const stop = (id) => q(`insert into public.silo_chat_progress (request_id, company_entity_id, stopped_at) values ($1, $2, now())
    on conflict (request_id) do update set company_entity_id = excluded.company_entity_id, stopped_at = excluded.stopped_at`, [id, co]);
  await refused(() => as('authenticated', colleague, () => stop(rid)), 'a colleague');
  assert.equal((await read(asker))[0].stopped_at, null);
  const early = randomUUID();
  await as('authenticated', asker, async () => { await stop(rid); await stop(early); });
  // What SILO writes next about its sources does not lift the stop.
  await as('authenticated', asker, async () => { await put(rid, co, []); await put(early, co, []); });
  assert.ok((await read(asker)).every((r) => r.stopped_at));
  await as('authenticated', asker, () => q('delete from public.silo_chat_progress where request_id = $1', [early]));
});
await test('it is not seen from another company', async () => {
  await q('update public.profiles set active_company_id = $1 where id = $2', [coB, asker]);
  assert.equal((await read(asker)).length, 0);
  await q('update public.profiles set active_company_id = $1 where id = $2', [co, asker]);
});
await test('it is a short list and nothing else', async () => {
  await refused(() => as('authenticated', asker, () => put(randomUUID(), co, { rows: [1] })), 'not a list');
  await refused(() => as('authenticated', asker, () => put(randomUUID(), co, Array(41).fill({ label: 'x' }))), 'too many');
  await refused(() => as('authenticated', asker, () => put(randomUUID(), co, [{ label: 'x'.repeat(13000) }])), 'too long');
});
await test('the asker removes it when the answer is done', async () => {
  await as('authenticated', asker, () => q('delete from public.silo_chat_progress where request_id = $1', [rid]));
  assert.equal((await read(asker)).length, 0);
});
await test('SILO cannot read the list as data, and labels outlive a catalog refresh', async () => {
  assert.equal((await q("select is_hidden from public.silo_chat_schema_catalog where relname = 'silo_chat_progress'"))[0]?.is_hidden, true);
  await db.exec('select public.refresh_chat_schema_catalog()');
  assert.equal((await q("select label from public.silo_chat_schema_catalog where relname = 'products_master'"))[0]?.label, 'Products');
});
await test('its verify check reads it as in place', async () => {
  const sql = await readFile(new URL('supabase/verify_v2_schema.d/silo_chat_live_sources.sql', root), 'utf8');
  assert.equal((await q(sql))[0].silo_chat_live_sources, 'ok');
  const stop = await readFile(new URL('supabase/verify_v2_schema.d/silo_chat_stop.sql', root), 'utf8');
  assert.equal((await q(stop))[0].silo_chat_stop, 'ok');
});
console.log(`${passed} silo_chat_progress checks passed (local PostgreSQL only).`);
