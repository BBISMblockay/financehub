// 20261208220000_silo_mcp_catalog_authorize_params.sql on real PostgreSQL
// (PGlite), applied TWICE, the way apply_all_post_merge.sql re-runs a file.
//
//   A  every existing row gets an empty object; the one measured row gets its
//      two parameters, and a second apply changes nothing
//   B  a row may ADD short plain parameters
//   C  a row may never set a parameter SILO itself sets, hold a non-string, a
//      URL, an odd key, or more than eight
//   D  the verify fragment says MISSING before, ok after
//
// The fixture is the directory table reduced to what this migration touches.
//
// Mutations (CI runs each and requires the suite to FAIL):
//   AUTHORIZE_PARAMS_MUTATION=reserved   the reserved list is emptied
//   AUTHORIZE_PARAMS_MUTATION=anyvalue   any string value is taken
//   AUTHORIZE_PARAMS_MUTATION=anykey     any key is taken
//   AUTHORIZE_PARAMS_MUTATION=unchecked  the CHECK is not added
//   AUTHORIZE_PARAMS_MUTATION=norow      the measured row is not set
//
// Run: node --test scripts/tests/mcp-catalog-authorize-params-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { readSharedText } from '../lib/shared-file-fragments.mjs';

const MUT = process.env.AUTHORIZE_PARAMS_MUTATION || '';
const MUTATIONS = {
  reserved: ["or e.key in (\n             'response_type', 'client_id', 'client_secret', 'redirect_uri', 'state', 'scope', 'resource',\n             'code_challenge', 'code_challenge_method', 'code', 'code_verifier', 'nonce', 'request',\n             'request_uri', 'response_mode', 'login_hint', 'id_token_hint')", "or e.key in ('redirect_uri_never')"],
  anyvalue: ["or (e.value #>> '{}') !~ '^[A-Za-z0-9_. -]{1,80}$'", ''],
  anykey: ["where e.key !~ '^[a-z][a-z0-9_]{0,39}$'", 'where false'],
  unchecked: ['check (public.silo_mcp_authorize_params_ok(authorize_params));', 'check (true);'],
  norow: [" where slug = 'gmail'", " where slug = 'nobody'"],
};
if (MUT && !MUTATIONS[MUT]) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const fails = async (sql, params = []) => {
  try { await db.query(sql, params); return null; } catch (error) { return String(error.message || error); }
};
const setParams = (slug, value) => fails(
  'update public.silo_mcp_catalog set authorize_params = $2::jsonb where slug = $1', [slug, JSON.stringify(value)]);

await db.exec(`
create role anon;
create role authenticated;
create role service_role;
create table public.silo_mcp_catalog (slug text primary key, name text not null, active boolean not null default true);
insert into public.silo_mcp_catalog (slug, name) values ('gmail', 'Mailbox'), ('tracker', 'Tracker');
`);

const verify = readSharedText('verify');
const start = verify.indexOf("-- ── A directory row's extra authorize parameters (20261208220000) ──");
assert.ok(start > 0, 'the authorize-params check must be in the verify fragments');
const check = verify.slice(start, verify.indexOf(';', start) + 1);
const said = async () => Object.values((await rows(check))[0])[0];

let sql = await readFile(new URL('../../supabase/migrations/20261208220000_silo_mcp_catalog_authorize_params.sql', import.meta.url), 'utf8');
if (MUT) {
  const [from, to] = MUTATIONS[MUT];
  assert.ok(sql.includes(from), `mutation ${MUT} must apply`);
  sql = sql.replace(from, to);
}

test('D0 before the migration the check says MISSING', async () => {
  assert.match(await said(), /^MISSING: silo_mcp_catalog\.authorize_params/);
});

test('A the migration applies twice and sets only the measured row', async () => {
  await db.exec(sql);
  const once = await rows('select slug, authorize_params from public.silo_mcp_catalog order by slug');
  await db.exec(sql);
  const twice = await rows('select slug, authorize_params from public.silo_mcp_catalog order by slug');
  assert.deepEqual(twice, once);
  assert.deepEqual(twice, [
    { slug: 'gmail', authorize_params: { access_type: 'offline', prompt: 'consent' } },
    { slug: 'tracker', authorize_params: {} },
  ]);
});

test('B a row may add short plain parameters', async () => {
  assert.equal(await setParams('tracker', { access_type: 'offline', audience: 'api.v2', prompt: 'select_account consent' }), null);
  assert.equal(await setParams('tracker', {}), null);
});

test('C a row may not set what SILO sets, or anything but a short plain string', async () => {
  for (const key of ['redirect_uri', 'client_id', 'state', 'scope', 'resource', 'code_challenge',
    'code_challenge_method', 'response_type', 'response_mode', 'login_hint', 'client_secret']) {
    assert.match(await setParams('tracker', { [key]: 'x' }) || 'accepted', /authorize_params_ok/, key);
  }
  for (const value of [
    { access_type: 5 }, { access_type: null }, { access_type: { a: 1 } }, { access_type: '' },
    { access_type: 'https://evil.example.net/?a=b' }, { access_type: 'x'.repeat(81) },
    { 'Bad-Key': 'x' }, { '': 'x' }, { '9lives': 'x' },
    Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, 'v'])),
  ]) {
    assert.match(await setParams('tracker', value) || 'accepted', /authorize_params_ok/, JSON.stringify(value));
  }
  for (const literal of ["'[]'", "'\"offline\"'", "'null'"]) {
    assert.match(await fails(`update public.silo_mcp_catalog set authorize_params = ${literal}::jsonb where slug = 'tracker'`) || 'accepted',
      /authorize_params_ok/, literal);
  }
  assert.match(await fails(`update public.silo_mcp_catalog set authorize_params = null where slug = 'tracker'`) || 'accepted', /null value|not-null/);
});

test('D the verify fragment says ok after', async () => {
  assert.match(await said(), /^ok: directory rows may add authorize parameters/);
});
