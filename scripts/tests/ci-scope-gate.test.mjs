// The CI scope gates: what makes them safe to trust.
//
// "v2 page tests" and "Sync logic tests" now decide per JOB whether a change
// could have broken what that job proves. That is a real saving (a narrow page
// change no longer spends twenty runners re-proving the Affiliate Studio
// guards, and a workflow-comment edit no longer spends an hour on PostgreSQL
// regressions) and it is also a new way to lose coverage SILENTLY: a gate that
// skips a job nobody notices is indistinguishable from a green check.
//
// Three failure modes, all of which have a cheap assertion:
//
//   1. A gate whose `if` does not carry the fail-safe clause. If the Scope job
//      itself errors, a plain `if: needs.scope.outputs.x == 'true'` SKIPS the
//      job -- the gate going quiet takes the test with it.
//   2. A gate reading an output the Scope job never writes. The expression
//      then evaluates to '' forever and the job never runs again.
//   3. A guard job whose own test file is not in its area's pattern. Editing
//      that suite would skip the job that runs it, which is the exact change
//      most in need of running it.
//
// It reads the workflow text rather than a schema: the gate IS text, and the
// bug each case above describes is a string that is missing.
//
// Run: node --test scripts/tests/ci-scope-gate.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');

const FILES = [
  '.github/workflows/v2-inventory-tests.yml',
  '.github/workflows/sync-tests.yml',
];

/** Every `  job-key:` block of a workflow, as raw text. */
function jobs(source) {
  const body = source.slice(source.indexOf('\njobs:\n'));
  const lines = body.split('\n');
  const starts = [];
  lines.forEach((line, i) => {
    if (/^ {2}[a-z][a-z0-9-]*:$/.test(line)) starts.push(i);
  });
  const out = new Map();
  starts.forEach((s, k) => {
    const end = k + 1 < starts.length ? starts[k + 1] : lines.length;
    out.set(lines[s].trim().replace(/:$/, ''), lines.slice(s, end).join('\n'));
  });
  return out;
}

const gatedIf = (text) => {
  const m = /^ {4}if: (.+)$/m.exec(text);
  return m ? m[1] : null;
};

test('every scope-gated job fails safe when the Scope job does not succeed', () => {
  for (const file of FILES) {
    const source = read(file);
    for (const [name, text] of jobs(source)) {
      const cond = gatedIf(text);
      if (!cond || !cond.includes('needs.scope.outputs.')) continue;
      assert.match(
        cond,
        /needs\.scope\.result != 'success'/,
        `${file}: job ${name} reads a scope output but would be SKIPPED if the `
        + 'Scope job errored. Add `needs.scope.result != \'success\' ||` so a '
        + 'broken gate runs the job instead of silencing it.',
      );
      assert.match(
        cond,
        /!cancelled\(\)/,
        `${file}: job ${name} overrides the default \`if\`, so it must say `
        + '`!cancelled()` or a cancelled run would still start it.',
      );
      assert.match(
        text,
        /^ {4}needs: scope$/m,
        `${file}: job ${name} reads needs.scope.outputs but does not declare `
        + '`needs: scope`, so the output is always empty.',
      );
    }
  }
});

test('a job that reads no scope output does not wait for the Scope job', () => {
  // `needs: scope` on an ungated job costs it a second trip through the runner
  // queue for nothing. Measured on main 2026-12-04 (run 47289082940): the
  // Scope job sat queued for thirteen minutes behind several merges, and the
  // five Browser shards -- which read no scope output -- sat behind it.
  for (const file of FILES) {
    const source = read(file);
    for (const [name, text] of jobs(source)) {
      if (name === 'scope') continue;
      if (!/^ {4}needs: scope$/m.test(text)) continue;
      assert.match(
        gatedIf(text) || '',
        /needs\.scope\.outputs\./,
        `${file}: job ${name} declares \`needs: scope\` but its \`if\` reads no `
        + 'scope output, so the wait buys it nothing. Drop the dependency, or '
        + 'gate the job on an area.',
      );
    }
  }
});

test('every scope output a gate reads is declared and written by the Scope job', () => {
  for (const file of FILES) {
    const source = read(file);
    const all = jobs(source);
    const scope = all.get('scope');
    assert.ok(scope, `${file}: no scope job`);

    const used = new Set();
    for (const [name, text] of all) {
      if (name === 'scope') continue;
      for (const m of (gatedIf(text) || '').matchAll(/needs\.scope\.outputs\.([a-z_]+)/g)) {
        used.add(m[1]);
      }
    }
    assert.ok(used.size, `${file}: a Scope job that nothing gates on is dead weight`);

    for (const key of used) {
      assert.match(
        scope,
        new RegExp(`^ {6}${key}: \\$\\{\\{ steps\\.[a-z]+\\.outputs\\.${key} \\}\\}$`, 'm'),
        `${file}: a gate reads needs.scope.outputs.${key}, which the Scope job `
        + 'does not declare under `outputs:` -- it would read as empty forever.',
      );
      // Written on BOTH paths: the per-area decision, and the "no usable diff,
      // everything is in scope" fallback.
      assert.ok(
        new RegExp(`(^|\\W)${key}(=true|'|"|\\s)`, 'm').test(scope)
          || scope.includes(`area ${key} `)
          || scope.includes(`${key}=true`),
        `${file}: the Scope job declares ${key} but never writes it to `
        + '$GITHUB_OUTPUT.',
      );
    }
  }
});

test('a guard job is never skipped by a change to a suite it runs', () => {
  const file = '.github/workflows/v2-inventory-tests.yml';
  const source = read(file);
  const all = jobs(source);
  const scope = all.get('scope');

  // The `area <name> '<extended regexp>'` lines of the Scope job.
  const patterns = new Map();
  for (const m of scope.matchAll(/^ {10}area ([a-z_]+)\s+'(.+)'$/gm)) {
    patterns.set(m[1], new RegExp(m[2].replace(/\\\\/g, '\\')));
  }
  assert.ok(patterns.size >= 5, `only found ${patterns.size} area patterns`);

  for (const [name, text] of all) {
    const cond = gatedIf(text);
    if (!cond || !cond.includes('needs.scope.outputs.')) continue;
    const areas = [...cond.matchAll(/needs\.scope\.outputs\.([a-z_]+)/g)]
      .map((m) => m[1])
      .filter((a) => patterns.has(a));
    if (!areas.length) continue;

    const suites = new Set(
      [...text.matchAll(/(v2\/tests\/browser\/[A-Za-z0-9_.-]+\.test\.js)/g)].map((m) => m[1]),
    );
    for (const suite of suites) {
      assert.ok(
        areas.some((a) => patterns.get(a).test(suite)),
        `${file}: job ${name} runs ${suite}, but none of its areas `
        + `(${areas.join(', ')}) match that path -- so editing that very suite `
        + 'would skip the job that runs it. Add it to the area pattern.',
      );
    }
  }
});

test('the shared area covers what every v2 page mounts', () => {
  const scope = jobs(read('.github/workflows/v2-inventory-tests.yml')).get('scope');
  const m = /^ {10}area shared\s+'(.+)'$/m.exec(scope);
  assert.ok(m, 'no shared area pattern');
  const shared = new RegExp(m[1].replace(/\\\\/g, '\\'));
  // The Beacon shell, the stylesheets, the config and the browser harness:
  // a change to any of these can break any page, so it must run everything.
  for (const path of [
    'v2/silo-chrome.js',
    'v2/nav-config.js',
    'v2/v2-shell.js',
    'v2/beacon.css',
    'v2/silo-brand.css',
    'v2/v2-mobile.css',
    'pages/config.js',
    'v2/tests/lib/harness.js',
    'v2/tests/run.js',
    'package.json',
    'package-lock.json',
    '.github/workflows/v2-inventory-tests.yml',
  ]) {
    assert.ok(shared.test(path), `shared area does not match ${path}`);
  }
  // And does NOT match an ordinary page, or the gate saves nothing.
  for (const path of ['v2/inventory.html', 'v2/projections.html', 'docs/ops/bugs.md']) {
    assert.ok(!shared.test(path), `shared area matches ${path}, which defeats the gate`);
  }
});

test('the finance database shards hold every step once, and stay balanced', () => {
  const all = jobs(read('.github/workflows/sync-tests.yml'));
  const shards = [...all].filter(([k]) => /^finance-database-\d+$/.test(k));
  assert.ok(shards.length >= 2, 'the finance database job is no longer sharded');

  const counts = [];
  const seen = new Map();
  for (const [job, text] of shards) {
    const names = [...text.matchAll(/^ {6}- name: (.+)$/gm)].map((x) => x[1]);
    // The three-step prelude (install) is meant to repeat per shard.
    const tests = names.filter((n) => n !== 'Install isolated PostgreSQL test dependency');
    counts.push(tests.length);
    for (const n of tests) {
      assert.ok(
        !seen.has(n),
        `step "${n}" is in both ${seen.get(n)} and ${job} -- it would run twice `
        + 'and the shards are no longer a partition.',
      );
      seen.set(n, job);
    }
  }
  const spread = Math.max(...counts) - Math.min(...counts);
  assert.ok(
    spread <= 4,
    `the shards are lopsided (${counts.join(', ')} steps): the slowest decides `
    + 'the wall clock, so put a new step on the shard with the fewest.',
  );
});

test('run.js --shard partitions the browser suites exactly', () => {
  const runner = read('v2/tests/run.js');
  assert.match(runner, /--shard/, 'run.js no longer understands --shard');

  // Read the BROWSER job's own block: the affiliate guard sweep in the same
  // file also has a `shard:` matrix, on a different convention (0-based), and
  // reading that one instead would make this test pass on a broken matrix.
  const browser = jobs(read('.github/workflows/v2-inventory-tests.yml')).get('browser');
  assert.ok(browser, 'the Browser job is gone');

  const m = /--shard \$\{\{ matrix\.shard \}\}\/(\d+)/.exec(browser);
  assert.ok(m, 'the Browser job does not pass --shard');
  const total = Number(m[1]);

  const listed = /shard: \[([0-9, ]+)\]/.exec(browser);
  assert.ok(listed, 'the Browser job has no shard matrix');
  const values = listed[1].split(',').map((v) => Number(v.trim()));
  assert.deepEqual(
    values,
    Array.from({ length: total }, (_, i) => i + 1),
    `--shard N/${total} needs the matrix to list 1..${total}, or some suites are `
    + 'never run by any shard.',
  );

  // The same round-robin the runner applies, over the same sorted list.
  const suites = readdirSync(new URL('v2/tests/browser/', root))
    .filter((f) => f.endsWith('.test.js'))
    .sort();
  const covered = new Map();
  for (const shard of values) {
    for (const [i, f] of suites.entries()) {
      if (i % total === shard - 1) covered.set(f, (covered.get(f) || 0) + 1);
    }
  }
  const missed = suites.filter((f) => covered.get(f) !== 1);
  assert.deepEqual(missed, [], 'suites not run by exactly one shard');
});
