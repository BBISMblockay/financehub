// A tie-out's allowance (20261229001000), executed in a real PostgreSQL
// (PGlite) over made-up totals: the original table and runner, then the
// migration twice, then the runner and the nightly's own catalog query and
// classify() against the same rows. The two must agree on every verdict.
//
// Run: npm ci --prefix scripts/tests/finance-db && node scripts/tests/report-tieouts-tolerance-database.test.mjs
// TIEOUT_TOLERANCE_MUTATION breaks the rule; the suite must then exit 1.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { CATALOG_SQL, classify } from '../lib/report-tieouts-nightly.mjs';

const RULE = 'greatest(t.tolerance, t.tolerance_rate * greatest(abs(l), abs(r)))';
const MUTATIONS = {
  norate: [RULE, 't.tolerance'],
  loose: ['set tolerance_rate = 0.0001,', 'set tolerance_rate = 0.001,'],
  flatlost: [RULE, 't.tolerance_rate * greatest(abs(l), abs(r))'],
};
let migration = readFileSync('supabase/migrations/20261229001000_tieout_tolerance_rate.sql', 'utf8');
const mutation = process.env.TIEOUT_TOLERANCE_MUTATION;
if (mutation) {
  const [from, to] = MUTATIONS[mutation] || [];
  // Exit 3, not 1: a stale mutation must not look like a caught one.
  if (!from || !migration.includes(from)) { console.error(`mutation ${mutation} matched nothing`); process.exit(3); }
  migration = migration.replace(from, to);
}

const original = readFileSync('supabase/migrations/20260904300000_report_tieouts.sql', 'utf8');
const cut = original.indexOf('delete from public.silo_report_tieouts;');
assert.ok(cut > 0, 'the original table and runner end where its checks begin');

const db = new PGlite();
const q = async (sql) => (await db.query(sql)).rows;
let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (e) { console.error(`FAILED: ${name}\n`, e?.message || e); process.exit(1); }
};

const CREATIVE = 'c3000000-0000-4000-a000-00000000000a';
const OTHER = 'c3000000-0000-4000-a000-000000000001';
const SPEND = 'Ad-level spend agrees with campaign-level paid spend';
await db.exec(`create role anon; create role authenticated; create role service_role;
create table silo_chat_saved_reports(id uuid primary key, title text, queries_run text[] default '{}', parameters jsonb default '[]');
insert into silo_chat_saved_reports(id, title) values ('${CREATIVE}', 'Creative Performance'), ('${OTHER}', 'Business Overview');
create table sides(name text primary key, l numeric, r numeric);
${original.slice(0, cut)}
insert into silo_report_tieouts(report_id, name, kind, check_sql, tolerance) values
 ('${CREATIVE}', '${SPEND}', 'reconciliation', 'select l, r from sides where name = ''spend''', 1.00),
 ('${OTHER}', 'Net sales', 'reconciliation', 'select l, r from sides where name = ''net''', 0.01);
insert into sides values ('spend', 0, 0), ('net', 0, 0);`);

/** One check's verdict from the database and from the nightly. */
async function verdicts(side, name, l, r) {
  await db.query('update sides set l = $1, r = $2 where name = $3', [l, r, side]);
  const row = (await q('select * from run_report_tieouts()')).find((x) => x.check_name === name);
  const meta = (await q(CATALOG_SQL)).find((m) => m.check_name === name);
  return { db: row.verdict, nightly: classify(row, meta) };
}
const both = (v) => ({ db: v, nightly: v });

await test('before: a few parts per million on a large total fails the flat $1', async () => {
  await db.query("update sides set l = 999997, r = 1000000 where name = 'spend'");
  const row = (await q('select * from run_report_tieouts()')).find((x) => x.check_name === SPEND);
  assert.equal(row.verdict, 'MISMATCH');
});

await db.exec(migration);
await db.exec(migration);

await test('after: that gap passes, in the database and in the nightly', async () => {
  assert.deepEqual(await verdicts('spend', SPEND, 999997, 1000000), both('OK'));
  assert.deepEqual(await verdicts('spend', SPEND, 999900, 1000000), both('OK'), 'the edge of 0.01%');
});

await test('a gap past 0.01% still fails, whichever side is short', async () => {
  assert.deepEqual(await verdicts('spend', SPEND, 999899, 1000000), both('MISMATCH'));
  assert.deepEqual(await verdicts('spend', SPEND, 1000000, 999899), both('MISMATCH'));
});

await test('exactly 0.01% in cents passes in both, and one cent more fails in both', async () => {
  assert.ok(10200 - 10198.98 > 1.02, 'floating point alone would call the boundary a gap');
  assert.deepEqual(await verdicts('spend', SPEND, 10198.98, 10200), both('OK'));
  assert.deepEqual(await verdicts('spend', SPEND, 10198.97, 10200), both('MISMATCH'));
});

await test('a small total keeps the flat $1 and no more', async () => {
  assert.deepEqual(await verdicts('spend', SPEND, 99.2, 100), both('OK'));
  assert.deepEqual(await verdicts('spend', SPEND, 98.9, 100), both('MISMATCH'));
});

await test('no ad-level rows at all still fails the night', async () => {
  assert.deepEqual(await verdicts('spend', SPEND, null, 1000000), { db: 'NO DATA', nightly: 'MISMATCH' });
  assert.deepEqual(await verdicts('spend', SPEND, 0, 1000000), both('MISMATCH'));
});

await test('every other check keeps its exact allowance', async () => {
  assert.deepEqual(await verdicts('net', 'Net sales', 999999.98, 1000000), both('MISMATCH'));
  assert.deepEqual(await verdicts('net', 'Net sales', 999999.99, 1000000), both('OK'));
  const rates = await q('select name, tolerance_rate::float8 rate from silo_report_tieouts where tolerance_rate <> 0');
  assert.deepEqual(rates, [{ name: SPEND, rate: 0.0001 }]);
});

await test('a rate loose enough to stop reconciling is refused', async () => {
  await assert.rejects(db.exec('update silo_report_tieouts set tolerance_rate = 0.01'), /tolerance_rate_check/);
  await assert.rejects(db.exec('update silo_report_tieouts set tolerance_rate = -0.0001'), /tolerance_rate_check/);
});

await test('the production check reads ok once applied', async () => {
  const [row] = await q(readFileSync('supabase/verify_v2_schema.d/tieout_tolerance_rate.sql', 'utf8'));
  assert.equal(row.result, 'ok applied');
});

console.log(`\nreport-tieouts-tolerance-database: ${passed} passed`);
