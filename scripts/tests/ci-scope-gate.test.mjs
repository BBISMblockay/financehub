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
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync, execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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

// Every guard reaches exactly one shard. A count changed in one place and not
// the others, or an extra step pinned to a shard that no longer runs, drops
// guards with every check still green.
test('every Affiliate Studio guard and step belongs to a shard that runs', () => {
  const text = jobs(read(FILES[0])).get('affiliate-guards');
  const shards = /^ {8}shard: \[(.+)\]$/m.exec(text)[1].split(', ').map(Number);
  assert.deepEqual(shards, shards.map((_, i) => i), 'shards count up from 0');
  assert.match(text, new RegExp(`name: Affiliate Studio guards \\(\\$\\{\\{ matrix\\.shard \\}\\}/${shards.length}\\)`));
  assert.equal(/\(i - 1\) % (\d+) \)\) = "\$\{\{ matrix\.shard \}\}"/.exec(text)?.[1], String(shards.length), 'the list is dealt over every shard');
  const steps = text.slice(text.indexOf('name: Install Chromium')).split(/^ {6}- /m).slice(1);
  assert.equal(steps.length, 3, 'the steps were found');
  steps.forEach((step, i) => {
    const pin = /^ {8}if: (.+)$/m.exec(step)?.[1];
    if (i === 0) return assert.equal(pin, undefined, 'the main list runs on every shard');
    assert.ok(shards.includes(Number(/^matrix\.shard == (\d+)$/.exec(pin)?.[1] ?? NaN)), `"${step.split('\n')[0]}" names no shard that runs`);
  });
  const names = /for m in (.+); do/.exec(steps[0])[1].split(' ');
  assert.equal(new Set(names).size, names.length, 'no guard is listed twice');
  // Both ways: eight guards sat in the suite for weeks in no shard's list.
  const suite = read('v2/tests/browser/affiliate-studio.test.js');
  const map = suite.slice(suite.indexOf('const MUTATIONS = {'));
  const known = [...map.slice(0, map.indexOf('\n};')).matchAll(/^ {2}([A-Za-z0-9_]+): \[/gm)].map((m) => m[1]);
  assert.deepEqual([...names].sort(), known.sort(), 'the list is exactly the guards the suite defines');
  assert.ok(read(FILES[1]).includes("'v2/tests/browser/affiliate-studio.test.js'"), 'and a guard added to the suite alone runs this');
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
  for (const m of scope.matchAll(/^ {10}area ([a-z_]+)\s+'(.+)'(?: \/tmp\/shared-changed\.txt)?$/gm)) {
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
  const m = /^ {10}area shared\s+'(.+)'(?: \/tmp\/shared-changed\.txt)?$/m.exec(scope);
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

const diffHelper = fileURLToPath(new URL('scripts/lib/ci-pr-merge-paths.sh', root));

function scopeHistory(t, addTopic) {
  const cwd = mkdtempSync(join(tmpdir(), 'silo-ci-scope-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (name) => {
    const path = join(cwd, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'fixture\n');
  };
  const commit = (name) => { git('add', '.'); git('commit', '-m', name); return git('rev-parse', 'HEAD'); };
  git('init', '-b', 'main');
  git('config', 'user.name', 'SILO scope fixture');
  git('config', 'user.email', 'scope@fixture.invalid');
  git('config', 'commit.gpgsign', 'false');
  write('supabase/migrations/old.sql');
  const stale = commit('Original PR base');
  git('switch', '-c', 'topic');
  addTopic({ cwd, write });
  const pr = commit('Topic change');
  git('switch', 'main');
  write('v2/beacon.css');
  const base = commit('New unrelated main change');
  git('merge', '--no-ff', 'topic', '-m', 'Synthetic pull request merge');
  const merge = git('rev-parse', 'HEAD');
  const run = (overrides = {}) => spawnSync('bash', [diffHelper], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/pull/1/merge',
      GITHUB_SHA: merge, PR_HEAD_SHA: pr, BASE_SHA: stale, ...overrides },
  });
  const runWorkflowScope = (overrides = {}) => {
    const output = join(cwd, 'scope-output.txt');
    writeFileSync(output, '');
    const workflow = jobs(read(FILES[0])).get('scope');
    const script = workflow.split('\n        run: |\n')[1].split('\n').map(line => line.slice(10)).join('\n')
      .replaceAll('/tmp/changed.txt', join(cwd, 'scope-changed.txt'))
      .replaceAll('/tmp/shared-changed.txt', join(cwd, 'scope-shared.txt'))
      .replace('bash scripts/lib/ci-pr-merge-paths.sh', 'bash ' + JSON.stringify(diffHelper));
    const result = spawnSync('bash', ['-c', script], {
      cwd, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: output, GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_REF: 'refs/pull/1/merge', GITHUB_SHA: merge, PR_HEAD_SHA: pr, ...overrides },
    });
    assert.equal(result.status, 0, result.stderr);
    return Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map(line => line.split('=')));
  };
  return { run, runWorkflowScope, git, stale, base, pr, merge };
}

test('scope compares the tested merge to its actual first parent, not stale event base', (t) => {
  const h = scopeHistory(t, ({ write }) => write('docs/topic.md'));
  assert.notEqual(h.stale, h.base);
  assert.match(h.git('diff', '--name-only', h.stale, h.merge), /v2\/beacon\.css/);
  const r = h.run();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'docs/topic.md\n');
});

test('moving a sensitive file includes the removed path as well as its destination', (t) => {
  const h = scopeHistory(t, ({ cwd }) => {
    mkdirSync(join(cwd, 'docs'));
    renameSync(join(cwd, 'supabase/migrations/old.sql'), join(cwd, 'docs/old.sql'));
  });
  const r = h.run();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split('\n').sort(), ['docs/old.sql', 'supabase/migrations/old.sql']);
});

test('scope fails open for wrong events, refs, checkouts, heads and raw commits', (t) => {
  const h = scopeHistory(t, ({ write }) => write('docs/topic.md'));
  for (const env of [
    { GITHUB_EVENT_NAME: 'push' }, { GITHUB_EVENT_NAME: 'workflow_dispatch' },
    { GITHUB_REF: 'refs/pull/1/head' }, { GITHUB_SHA: h.pr },
    { PR_HEAD_SHA: h.base }, { PR_HEAD_SHA: '' },
  ]) {
    const r = h.run(env);
    assert.equal(r.status, 1, JSON.stringify(env));
    assert.equal(r.stdout, '');
  }
  h.git('switch', 'topic');
  assert.equal(h.run({ GITHUB_SHA: h.pr }).status, 1);
});

test('scope emits no partial paths when a filename cannot be represented safely', (t) => {
  const h = scopeHistory(t, ({ write }) => { write('docs/normal.md'); write('docs/z\nunsafe.md'); });
  const r = h.run();
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
});

test('both workflows use the helper with a full-coverage fallback', () => {
  for (const file of FILES) {
    const source = read(file);
    const scope = jobs(source).get('scope');
    assert.match(scope, /PR_HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
    assert.match(scope, /bash scripts\/lib\/ci-pr-merge-paths\.sh > \/tmp\/changed\.txt \\\n\s*\|\| (?:all_)?in_scope /);
    assert.doesNotMatch(scope, /github\.event\.pull_request\.base\.sha/);
    if (file.endsWith('v2-inventory-tests.yml')) {
      assert.equal(source.match(/- 'scripts\/lib\/ci-pr-merge-paths\.sh'/g)?.length, 2);
      assert.match(scope, /area shared '.*ci-pr-merge-paths/);
    }
  }
});

test('an empty but verified tested diff yields an empty list', (t) => {
  const h = scopeHistory(t, ({ write }) => write('v2/beacon.css'));
  const r = h.run();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
});

test('owner pay styles do not fan out unrelated guards but retain dedicated checks', (t) => {
  const comp = scopeHistory(t, ({ write }) => {
    for (const path of ['v2/owner-pay-review.css', 'v2/owner-pay-letter.css', 'v2/owner-pay-review.js',
      'scripts/tests/owner-pay-review-view.test.mjs']) write(path);
  });
  assert.ok(Object.values(comp.runWorkflowScope()).every(value => value === 'false'));
  const dedicated = read('.github/workflows/owner-pay-review-tests.yml');
  for (const pattern of ['v2/owner-pay-review.*', 'v2/owner-pay-letter.*']) {
    assert.equal(dedicated.split("'"+pattern+"'").length, 3, 'dedicated checks on main and PR');
  }
  assert.equal(comp.runWorkflowScope({GITHUB_EVENT_NAME: 'push'}).affiliates, 'true');
  assert.equal(comp.runWorkflowScope({GITHUB_EVENT_NAME: 'workflow_dispatch'}).affiliates, 'true');
  assert.equal(comp.runWorkflowScope({PR_HEAD_SHA: ''}).affiliates, 'true');
});

test('owner pay style exception cannot hide shared or explicitly affiliate changes', (t) => {
  for (const [path, area] of [
    ['v2/silo-brand.css', 'shared'],
    ['v2/unknown-future-style.css', 'shared'],
    ['v2/owner-pay-review-extra.css', 'shared'],
    ['v2/affiliates/index.html', 'affiliates'],
    ['v2/tests/browser/affiliate-programs.test.js', 'affiliates'],
  ]) {
    const h = scopeHistory(t, ({ write }) => {
      write('v2/owner-pay-review.css');
      write(path);
    });
    assert.equal(h.runWorkflowScope()[area], 'true', path);
  }
});

test('every step of the split board job belongs to a part that runs', () => {
  const text = jobs(read(FILES[0])).get('guards-today-board');
  const parts = /^ {8}part: \[(.+)\]$/m.exec(text)[1].split(', ');
  const steps = text.slice(text.indexOf('name: Install Chromium')).split(/^ {6}- /m).slice(1);
  assert.ok(steps.length > 20, 'the steps were found');
  const used = steps.map((step) => {
    const part = /^ {8}if: matrix\.part == '([a-z]+)'$/m.exec(step)?.[1];
    assert.ok(parts.includes(part), `"${step.split('\n')[0]}" names no part that runs, so it never would`);
    return part;
  });
  assert.deepEqual([...new Set(used)].sort(), [...parts].sort(), 'and every part has steps');
});

test('no job asks for a matrix value it does not have', () => {
  // Two splits of one job merged cleanly on 2026-12-29 and left steps saying
  // `if: matrix.part == ...` in a job with no matrix: never run, never red.
  for (const file of FILES) {
    for (const [name, text] of jobs(read(file))) {
      const code = text.replace(/^\s*#.*$/gm, '');
      for (const [, key] of code.matchAll(/\bmatrix\.([a-z_]+)/g)) {
        assert.match(code, new RegExp(`^ {4}strategy:[\\s\\S]*^ {8}(?:- )?${key}:`, 'm'), `${file}: job ${name} reads matrix.${key} and has none`);
      }
    }
  }
});
