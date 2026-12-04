#!/usr/bin/env node
/* Test runner for /v2/.
 *
 *   node v2/tests/run.js            everything (browser suites skipped if
 *                                   playwright is not installed)
 *   node v2/tests/run.js --unit     unit only — needs nothing installed
 *   node v2/tests/run.js --browser  browser only
 *   node v2/tests/run.js slicers    any suite whose filename matches
 *   node v2/tests/run.js --shard 2/5   every 5th suite, offset 2
 *
 * --shard exists because the browser suites run serially and there are now
 * ninety of them: one runner takes over twenty minutes, which is long enough
 * that the answer arrives after the next commit. The split is round-robin over
 * the sorted list rather than contiguous blocks, so the handful of slow suites
 * (affiliate-studio, onboarding-pilot, transactions-filters) land on different
 * shards instead of stacking on the first one. Every suite is still run by
 * exactly one shard: shard N/M takes the suites whose index mod M is N - 1.
 *
 * Each suite is a standalone script that exits non-zero on failure, and the
 * runner spawns them as separate processes. That is deliberate: a browser
 * suite that hangs or leaks a Chromium cannot then poison the next suite,
 * and any single file can still be run directly while debugging it.
 */
'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const HERE = __dirname;
const args = process.argv.slice(2);
const wantUnit = !args.includes('--browser');
const wantBrowser = !args.includes('--unit');
const shardArg = (() => {
  const i = args.indexOf('--shard');
  if (i === -1) return null;
  const raw = args[i + 1] || '';
  const m = /^(\d+)\/(\d+)$/.exec(raw);
  if (!m) {
    console.error(`--shard wants N/M (for example --shard 2/5), not "${raw}".`);
    process.exit(2);
  }
  const index = Number(m[1]);
  const total = Number(m[2]);
  if (total < 1 || index < 1 || index > total) {
    console.error(`--shard ${raw} is out of range: N must be 1..M and M at least 1.`);
    process.exit(2);
  }
  return { index, total, raw };
})();
const filters = args
  .filter((a) => !a.startsWith('--'))
  .filter((a) => !(shardArg && a === shardArg.raw));

const list = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
  .filter((f) => f.endsWith('.test.js'))
  .sort()
  .map((f) => path.join(dir, f));

const match = (file) => !filters.length
  || filters.some((f) => path.basename(file).includes(f));

const suites = []
  .concat(wantUnit ? list(path.join(HERE, 'unit')) : [])
  .concat(wantBrowser ? list(path.join(HERE, 'browser')) : [])
  .filter(match);

if (!suites.length) {
  console.error('No suites matched.' + (filters.length ? ` Filters: ${filters.join(', ')}` : ''));
  process.exit(1);
}

if (shardArg) {
  // Round-robin, applied AFTER the filters so that a shard of a filtered run
  // is still a share of what was asked for and not of the whole directory.
  const mine = suites.filter((_, i) => (i % shardArg.total) === (shardArg.index - 1));
  console.log(`Shard ${shardArg.index} of ${shardArg.total}: ${mine.length} of ${suites.length} suite(s).`);
  // An empty shard is not a failure -- it means M is larger than the number of
  // suites, which is a shard count to lower, not a broken run. "No suites
  // matched" above stays a failure, because that is a filter that found
  // nothing and would otherwise report green having run nothing.
  suites.length = 0;
  suites.push(...mine);
  if (!suites.length) {
    console.log('Nothing for this shard.');
    process.exit(0);
  }
}

const playwrightAvailable = (() => {
  try { require.resolve('playwright', { paths: [HERE, path.resolve(HERE, '../../')] }); return true; }
  catch (e) { return false; }
})();

let failed = 0;
let skipped = 0;
const results = [];

for (const suite of suites) {
  const isBrowser = suite.includes(`${path.sep}browser${path.sep}`);
  const name = path.basename(suite, '.test.js');

  if (isBrowser && !playwrightAvailable) {
    console.log(`\n── ${name} ── SKIPPED (playwright not installed)`);
    skipped += 1;
    results.push({ name, status: 'skipped' });
    continue;
  }

  console.log(`\n── ${name} ─────────────────────────────────────────`);
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [suite], { stdio: 'inherit', cwd: HERE });
  const ms = Date.now() - t0;
  const okRun = r.status === 0;
  if (!okRun) failed += 1;
  results.push({ name, status: okRun ? 'pass' : 'fail', ms });
}

console.log('\n═══════════════════════════════════════════════════');
for (const r of results) {
  const tag = r.status === 'pass' ? 'PASS' : r.status === 'fail' ? 'FAIL' : 'SKIP';
  console.log(`  ${tag}  ${r.name}${r.ms ? `  (${(r.ms / 1000).toFixed(1)}s)` : ''}`);
}
console.log('═══════════════════════════════════════════════════');

if (skipped) {
  console.log(`\n${skipped} browser suite(s) skipped. To run them:`);
  console.log('  cd v3/tests && npm install && npx playwright install chromium');
}
if (failed) {
  console.log(`\n${failed} suite(s) FAILED.\n`);
  process.exit(1);
}
console.log(`\nAll ${results.length - skipped} suite(s) passed.\n`);
