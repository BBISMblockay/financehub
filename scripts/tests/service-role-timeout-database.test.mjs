// 20261222014500_service_role_statement_timeout.sql against real PostgreSQL
// (PGlite), read from disk. Proves:
//   - it applies, twice
//   - service_role ends up with a statement_timeout of its own, because
//     without one it inherits authenticator's 8s session budget and the sync's
//     writes run on a browser's clock
//   - the value is 60s: Blake's pick, bounded on purpose
//   - the verify fragment reads MISSING before, ok after, and CRITICAL when
//     the role is put back on 8s or given no budget at all -- a presence test
//     would pass for the exact fault this migration exists to fix (cycle 1)
//
// The one thing this cannot prove is the behaviour itself: whether PostgREST
// applies a role's settings is PostgREST's business, and PostgREST is not run
// here. What is pinned is the setting the running system was measured to be
// missing -- on production 2026-12-22, every role had a number except this one.
//
// Mutations: TIMEOUT_MUTATION=notimeout | browserbudget
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.TIMEOUT_MUTATION || '';
const db = new PGlite();
const q = async (sql, params = []) => (await db.query(sql, params)).rows;

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (e) { console.error(`FAILED: ${name}\n`, e); process.exit(1); }
}

const must = (next, before, name) => {
  if (next === before) throw new Error(`TIMEOUT_MUTATION=${name} matched nothing; the migration it rewrites was reformatted`);
  return next;
};

let sql = await readFile(new URL('../../supabase/migrations/20261222014500_service_role_statement_timeout.sql', import.meta.url), 'utf8');
if (MUT === 'notimeout') {
  sql = must(sql.replace("alter role service_role set statement_timeout = '60s';", ''), sql, 'notimeout');
}
if (MUT === 'browserbudget') {
  sql = must(sql.replace("set statement_timeout = '60s'", "set statement_timeout = '8s'"), sql, 'browserbudget');
}

// What Supabase gives every project, and the only part of it this migration
// touches: the roles, and authenticator's session budget that service_role
// inherits when it has nothing of its own.
await db.exec(`
  create role authenticator login;
  create role service_role;
  create role anon;
  create role authenticated;
  grant service_role, anon, authenticated to authenticator;
  alter role authenticator set statement_timeout = '8s';
  create schema if not exists supabase_migrations;
  create table if not exists supabase_migrations.schema_migrations (
    version text primary key, name text, statements text[]);
`);

const setting = async (role) => (await q(
  `select array_to_string(s.setconfig, ', ') as cfg from pg_db_role_setting s
     join pg_roles r on r.oid = s.setrole where r.rolname = $1`, [role]))[0]?.cfg || null;

const verifySql = await readFile(new URL('../../supabase/verify_v2_schema.d/service_role_statement_timeout.sql', import.meta.url), 'utf8');
// The fragment opens with a CTE, so take it from the first non-comment line
// rather than from the first `select` -- there is one inside the CTE.
const verifyBody = verifySql.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');
const verify = async () => (await q(verifyBody))[0].status;

await test('before the migration, service_role has nothing of its own', async () => {
  assert.equal(await setting('service_role'), null);
  assert.equal(await setting('authenticator'), 'statement_timeout=8s',
    'the 8s it would otherwise inherit');
  assert.match(await verify(), /^MISSING/, 'the drift check must say so');
});

await test('applies, and applies again', async () => {
  await db.exec(sql);
  await db.exec(sql);
});

await test('service_role carries a query budget of its own', async () => {
  const cfg = await setting('service_role');
  assert.ok(cfg, 'without one, every sync write runs on authenticator\'s 8s');
  assert.match(cfg, /statement_timeout/);
});

await test('and that budget is 60s, not the browser\'s 8', async () => {
  // 8s is what broke: shopify_commit_sales_day_rebuild failed on every store on
  // every run from 2026-12-20 while the disk was throttled, 55 times, on work
  // whose average is 485 staged rows.
  assert.match(await setting('service_role'), /statement_timeout=60s/);
  assert.equal(await verify(), 'ok');
});

await test('it is recorded as applied, so the drift check does not ask for it again', async () => {
  const [{ n }] = await q(`select count(*)::int n from supabase_migrations.schema_migrations
    where version = '20261222014500'`);
  assert.equal(n, 1);
});

await test('the drift check reads the VALUE, not just the key', async () => {
  // A role reset to the browser's 8s HAS a statement_timeout of its own, so a
  // presence test stays green while the sync fails again. Each of these is a
  // setting; only the last is a budget.
  for (const bad of ['8s', '8000', '3s', '0']) {
    await db.exec(`alter role service_role set statement_timeout = '${bad}'`);
    assert.match(await verify(), /^CRITICAL/, `${bad} must be CRITICAL, not ok`);
  }
  // And a later deliberate raise is not a false red.
  for (const good of ['60s', '90s', '120s']) {
    await db.exec(`alter role service_role set statement_timeout = '${good}'`);
    assert.equal(await verify(), 'ok', `${good} must read ok`);
  }
  await db.exec(`alter role service_role set statement_timeout = '60s'`);
});

await test('nothing else was given a number by accident', async () => {
  assert.equal(await setting('anon'), null, 'anon keeps whatever the platform set, not ours');
  assert.equal(await setting('authenticated'), null);
});

console.log(`\n${passed} checks passed`);
