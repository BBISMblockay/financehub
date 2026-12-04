// scripts/tests/sync-progress.test.mjs -- the channel a running sync reports
// its progress through, and the three promises it makes:
//
//   1. OFF BY DEFAULT. Without the bootstrap env vars the reporter writes
//      nothing at all, which is what keeps the nightly workflows and the edge
//      functions that import the same cores byte-for-byte unaffected.
//   2. IT NEVER INVENTS A NUMBER. A report with no total stores no total, so
//      the page can tell measured progress from a bare count and refuse to
//      draw a percentage for the second.
//   3. IT NEVER FAILS A SYNC. A database error, a thrown client, a missing
//      table -- all swallowed, warned once, and the sync carries on. A sync
//      that died reporting its own progress would be self-inflicted.
//
// Mutations confirmed to fail this suite:
//   * drop the `attempts` match from the write -> a dying child overwrites
//     its successor's progress
//   * drop the throttle -> a chatty loop writes once per row
//   * store `total: null` instead of omitting it -> the page cannot tell an
//     unmeasured stage from a measured one
//   * let the write's error propagate -> a progress failure fails the sync

import assert from 'node:assert/strict';
import {
  progressEnv, readProgressEnv, progressPatch, createProgressReporter,
} from '../lib/sync-progress.mjs';

let count = 0;
let failures = 0;
async function test(name, fn) {
  count += 1;
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (err) { failures += 1; console.error(`  FAIL ${name}\n       ${err.message}`); }
}

const JOB = '11111111-1111-4111-8111-111111111111';
const env = (over = {}) => ({
  ...progressEnv({ job: { id: JOB, attempts: 2 }, stage: 'sales_history', stageIndex: 1, stageCount: 2 }),
  ...over,
});

/** A Supabase-shaped double recording every update it is asked for. */
function fakeDb({ error = null, throws = false } = {}) {
  const writes = [];
  return {
    writes,
    from(table) {
      const filters = {};
      const chain = {
        update(patch) { filters.patch = patch; filters.table = table; return chain; },
        eq(col, val) { filters[col] = val; return chain; },
        then(resolve, reject) {
          if (throws) { reject(new Error('client exploded')); return; }
          writes.push({ ...filters });
          resolve({ error });
        },
      };
      return chain;
    },
  };
}

await test('no bootstrap env means no reporter and no writes', async () => {
  const db = fakeDb();
  const r = createProgressReporter({ db, env: {} });
  assert.equal(r.enabled, false);
  assert.equal(await r.report({ done: 3, total: 9 }), false);
  assert.deepEqual(db.writes, []);
});

await test('a job id that is not a uuid is not a bootstrap stage', () => {
  assert.equal(readProgressEnv({ SILO_BOOTSTRAP_JOB_ID: 'evil' }), null);
  assert.equal(readProgressEnv({}), null);
});

await test('the write names the job AND the attempt that owns it', async () => {
  const db = fakeDb();
  const r = createProgressReporter({ db, env: env() });
  assert.equal(r.enabled, true);
  await r.report({ done: 4, total: 12, unit: 'date ranges' });
  assert.equal(db.writes.length, 1);
  const w = db.writes[0];
  assert.equal(w.table, 'integration_bootstrap_jobs');
  assert.equal(w.id, JOB);
  // The ownership generation: a stage killed by a lost lease must not write
  // over the progress of the runner that claimed the job after it.
  assert.equal(w.attempts, 2);
  assert.deepEqual(w.patch.progress, {
    stage: 'sales_history',
    stage_index: 1,
    stage_count: 2,
    at: w.patch.progress.at,
    done: 4,
    total: 12,
    unit: 'date ranges',
  });
});

await test('a count with no total stores no total', () => {
  const ctx = readProgressEnv(env());
  const patch = progressPatch(ctx, { done: 500, unit: 'orders' });
  assert.equal(patch.done, 500);
  assert.ok(!('total' in patch), 'total must be ABSENT, not null: the page tests for its presence');
});

await test('nothing measurable at all still records which stage is running', () => {
  const ctx = readProgressEnv(env());
  const patch = progressPatch(ctx, {});
  assert.deepEqual(Object.keys(patch).sort(), ['at', 'stage', 'stage_count', 'stage_index']);
});

await test('a note is kept short and a unit shorter', () => {
  const ctx = readProgressEnv(env());
  const patch = progressPatch(ctx, { note: 'x'.repeat(400), unit: 'y'.repeat(100) });
  assert.equal(patch.note.length, 160);
  assert.equal(patch.unit.length, 40);
});

await test('a chatty loop is collapsed, and the last report is never eaten', async () => {
  const db = fakeDb();
  let t = 1_000_000;
  const r = createProgressReporter({ db, env: env(), now: () => new Date(t), minIntervalMs: 4000 });
  await r.report({ done: 1, total: 700 });        // writes
  await r.report({ done: 2, total: 700 });        // throttled
  t += 1000;
  await r.report({ done: 3, total: 700 });        // throttled
  t += 4000;
  await r.report({ done: 4, total: 700 });        // writes
  // force is what a stage's FINAL report uses, so the finished count is never
  // the one the throttle dropped.
  await r.report({ done: 700, total: 700 }, { force: true });
  assert.deepEqual(db.writes.map((w) => w.patch.progress.done), [1, 4, 700]);
});

await test('a database error warns once and never throws', async () => {
  const warned = [];
  const db = fakeDb({ error: { message: 'relation does not exist' } });
  const r = createProgressReporter({ db, env: env(), minIntervalMs: 0, log: { warn: (m) => warned.push(m) } });
  assert.equal(await r.report({ done: 1, total: 2 }), false);
  assert.equal(await r.report({ done: 2, total: 2 }), false);
  assert.equal(warned.length, 1, 'one warning, not one per report');
  assert.match(warned[0], /sync continues/);
});

await test('a client that throws does not take the sync with it', async () => {
  const r = createProgressReporter({
    db: fakeDb({ throws: true }), env: env(), minIntervalMs: 0, log: { warn: () => {} },
  });
  assert.equal(await r.report({ done: 1, total: 2 }), false);
});

console.log(`sync-progress: ${count - failures}/${count} passed`);
if (failures) process.exit(1);
