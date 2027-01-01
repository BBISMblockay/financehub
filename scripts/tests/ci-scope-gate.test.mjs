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
import { isListed, jobReads, logicJobs, pageReach, pathList } from '../lib/ci-scope.mjs';
import { inScope, problems } from '../lib/ci-passed.mjs';
import { PR_TEST_WORKFLOWS } from '../cancel-branch-ci.mjs';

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
  assert.equal(/each-guard-starts\.mjs share "\$starts" "\$\{\{ matrix\.shard \}\}" (\d+) \$all/.exec(text)?.[1], String(shards.length), 'the list is dealt over every shard');
  for (const line of ['all="$all $m"', `mine=$(node scripts/lib/each-guard-starts.mjs share "$starts" "\${{ matrix.shard }}" ${shards.length} $all) || exit 1`,
    "'node v2/tests/browser/affiliate-studio.test.js' -- $mine"]) assert.ok(text.split('\n').some((l) => l.trim() === line), `the whole list reaches the sweep: ${line}`);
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
  const defs = suite.slice(suite.indexOf('const MUTATIONS = {'));
  const known = [...defs.slice(0, defs.indexOf('\n};')).matchAll(/^ {2}([A-Za-z0-9_]+): \[/gm)].map((m) => m[1]);
  assert.deepEqual([...names].sort(), known.sort(), 'the list is exactly the guards the suite defines');
  const starts = 'v2/tests/browser/affiliate-studio.starts.json';
  const dealt = shards.flatMap((k) => execFileSync('node', [fileURLToPath(new URL('scripts/lib/each-guard-starts.mjs', root)), 'share',
    fileURLToPath(new URL(starts, root)), String(k), String(shards.length), ...names], { encoding: 'utf8' }).trim().split(' '));
  assert.deepEqual(dealt.sort(), [...names].sort(), 'every guard is dealt to one shard, once');
  // Only a start the suite has: any other ends its control, and so the shard.
  const parts = [...suite.matchAll(/^ {4}if \(part === (\d+)\) \{$/gm)].map((m) => Number(m[1]));
  assert.deepEqual(parts, parts.map((_, i) => i), 'parts count up from 0');
  assert.equal(Number(/^const PARTS = (\d+);$/m.exec(suite)[1]), parts.length);
  const map = JSON.parse(read(starts));
  assert.ok(Object.keys(map).every((k) => parts.includes(Number(k))));
  assert.deepEqual(Object.values(map).join(' ').split(' ').filter((n) => !names.includes(n)), [], 'a removed guard leaves the starts too');
  assert.ok(pathList(read(FILES[1])).includes('v2/tests/browser/affiliate-studio.test.js'), 'and a guard added to the suite alone runs this');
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
  for (const m of scope.matchAll(/^ {10}area ([a-z_]+)\s+'(.+)'(?: \/tmp\/shared\.txt)?$/gm)) {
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
  const m = /^ {10}area shared\s+'(.+)'(?: \/tmp\/shared\.txt)?$/m.exec(scope);
  assert.ok(m, 'no shared area pattern');
  const shared = new RegExp(m[1].replace(/\\\\/g, '\\'));
  // The Beacon shell, the stylesheets, the config and the browser harness:
  // a change to any of these can break any page, so it must run everything.
  for (const path of [
    'v2/silo-chrome.js',
    'v2/nav-config.js',
    'v2/v2-shell.js',
    'shared:v2/beacon.css',
    'pages/config.js',
    'pages/login.html',
    'v2/tests/lib/harness.js',
    'v2/tests/run.js',
    'package.json',
    'package-lock.json',
    '.github/workflows/v2-inventory-tests.yml',
  ]) {
    assert.ok(shared.test(path), `shared area does not match ${path}`);
  }
  assert.deepEqual(pageReach(['v2/beacon.css', 'v2/silo-brand.css', 'v2/beacon-mirrors-unified.css', 'v2/v2-mobile.css'], fileURLToPath(root)).sharedStyles.length, 4);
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
    // The install and the step that runs the rest are meant to repeat per shard.
    const tests = names.filter((n) => !['Install isolated PostgreSQL test dependency', 'Every step above has passed'].includes(n));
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
    spread <= 6,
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

const scopeHelper = fileURLToPath(new URL('scripts/lib/ci-scope.mjs', root));
const diffHelper = fileURLToPath(new URL('scripts/lib/ci-pr-merge-paths.sh', root));

function scopeHistory(t, addTopic, addBase = () => {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'silo-ci-scope-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (name, text = 'fixture\n') => {
    const path = join(cwd, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const commit = (name) => { git('add', '.'); git('commit', '-m', name); return git('rev-parse', 'HEAD'); };
  git('init', '-b', 'main');
  git('config', 'user.name', 'SILO scope fixture');
  git('config', 'user.email', 'scope@fixture.invalid');
  git('config', 'commit.gpgsign', 'false');
  write('supabase/migrations/old.sql');
  addBase({ cwd, write });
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
  const runWorkflowScope = (overrides = {}, file = FILES[0]) => {
    const output = join(cwd, 'scope-output.txt');
    writeFileSync(output, '');
    const workflow = jobs(read(file)).get('scope');
    const script = workflow.split('\n        run: |\n')[1].split('\n').map(line => line.slice(10)).join('\n')
      .replaceAll('/tmp/changed.txt', join(cwd, 'scope-changed.txt'))
      .replaceAll('/tmp/shared.txt', join(cwd, 'scope-shared.txt'))
      .replaceAll('/tmp/reach.txt', join(cwd, 'scope-reach.txt'))
      .replace('bash scripts/lib/ci-pr-merge-paths.sh', 'bash ' + JSON.stringify(diffHelper))
      .replaceAll('node scripts/lib/ci-scope.mjs', 'node ' + JSON.stringify(scopeHelper))
      .replace('.github/workflows/v2-inventory-tests.yml <', JSON.stringify(fileURLToPath(new URL(FILES[0], root))) + ' <');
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
      assert.ok(pathList(source).includes('scripts/lib/ci-*'));
      assert.match(scope, /area shared '.*scripts\/\(lib\/\(ci-\|each-guard\)/);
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
    write('v2/owner-pay-review.html', '<link href="owner-pay-review.css"><link href="owner-pay-letter.css"><script src="owner-pay-review.js">');
  });
  const { pages, ...guards } = comp.runWorkflowScope();
  assert.equal(pages, 'true', 'the browser net still runs');
  assert.ok(Object.values(guards).every(value => value === 'false'), JSON.stringify(guards));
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

/* ---- what a change reaches ---------------------------------------------- */

const tree = (t, files) => {
  const cwd = mkdtempSync(join(tmpdir(), 'silo-ci-reach-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), text);
  }
  return cwd;
};

test('a script counts as every page that loads it, through other scripts, and a page is where that ends', (t) => {
  const cwd = tree(t, {
    'pages/rates.js': '',
    'v2/helper.mjs': "import '../pages/rates.js';",
    'v2/affiliates/index.html': '<script type="module" src="../helper.mjs?v=3"></script>',
    'v2/elsewhere.html': '<a href="affiliates/index.html">Studio</a>',
    'v2/unrelated.html': 'rates.js is only prose here',
  });
  assert.deepEqual(pageReach(['pages/rates.js'], cwd).reached, ['pages/rates.js', 'v2/affiliates/index.html', 'v2/helper.mjs']);
});

test('a stylesheet is one page\'s own only when that can be seen', (t) => {
  const many = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`v2/p${n}.html`, '<link href="many.css">']));
  const cwd = tree(t, {
    ...many,
    'v2/own.css': '', 'v2/many.css': '', 'v2/orphan.css': '', 'v2/shellcss.css': '', 'v2/beacon.css': '',
    'v2/own.html': '<link rel="stylesheet" href="own.css?v=2"><link href="beacon.css">',
    'v2/silo-chrome.js': "load('shellcss.css')", 'v2/one.html': '<link href="shellcss.css">',
  });
  assert.deepEqual(pageReach(['v2/own.css'], cwd).sharedStyles, []);
  for (const path of ['v2/many.css', 'v2/orphan.css', 'v2/shellcss.css', 'v2/beacon.css', 'v2/deleted.css']) {
    assert.deepEqual(pageReach([path], cwd).sharedStyles, [path], `${path} must run everything`);
  }
});

test('on the real tree, one page\'s stylesheet does not start Affiliate Studio and its own does', () => {
  const affiliates = /^(v2\/affiliates\/|v2\/settings-company\.html|v2\/tests\/browser\/affiliate-)/;
  const now = fileURLToPath(root);
  for (const path of ['v2/canvas-finish.css', 'v2/today-canvas.css']) {
    const { reached, sharedStyles } = pageReach([path], now);
    assert.deepEqual(sharedStyles, []);
    assert.ok(reached.some((p) => p === 'v2/today.html'), `${path} reaches the canvas`);
    assert.ok(!reached.some((p) => affiliates.test(p)), `${path} does not reach Affiliate Studio`);
  }
  assert.ok(pageReach(['v2/affiliates/studio.js'], now).reached.some((p) => affiliates.test(p)));
});

test('every database job runs for anything that is not proven narrow', () => {
  const all = [...jobs(read(FILES[1]))].filter(([, text]) => /outputs\.run/.test(gatedIf(text) || '')).map(([name]) => name);
  assert.ok(all.length >= 10);
  const cwd = fileURLToPath(root);
  for (const path of [
    'supabase/migrations/20990101000000_x.sql', 'supabase/functions/silo-chat/index.ts', 'supabase/functions/_shared/x.mjs',
    'supabase/verify_v2_schema.d/x.sql', 'scripts/lib/shopify-sync-core.mjs', 'scripts/shopify-sync.mjs',
    'scripts/tests/finance-db/package-lock.json', 'scripts/lib/ci-scope.mjs', '.github/workflows/sync-tests.yml',
    'package.json', 'package-lock.json', 'server/index.mjs', 'somewhere/new.txt',
    'pages/login.html', 'pages/mfa.js', 'pages/config.js', 'v2/settings-company.html', 'v2/payment-request2.html',
    'v2/billing.html', 'v2/finance.html', 'v2/accounting-books.html', 'v2/transactions.html', 'v2/profile.html',
    'v2/backend.html', 'v2/request_manager.html', 'v2/product-margin.html', 'v2/je-composer.js', 'v2/new-invoice-page.html',
  ]) {
    assert.deepEqual(logicJobs([path, 'docs/ops/bugs.md'], cwd).run, all, `${path} must run every database job`);
  }
});

test('an ordinary page runs only the database jobs that read it, and a suite its own job', () => {
  const cwd = fileURLToPath(root);
  const source = read(FILES[1]);
  assert.deepEqual(logicJobs(['v2/owner-pay-letter.js', 'v2/owner-pay-review.html', 'scripts/tests/owner-pay-letter.test.mjs',
    'docs/ops/changelog.d/README.md'], cwd).run, []);
  assert.ok(logicJobs(['v2/today-board.js'], cwd).run.includes('suite-board-database'));
  assert.ok(logicJobs(['v2/silo-build-core.mjs'], cwd).run.includes('suite-today-watch-database'));
  // Every suite a gated job runs is a change that job runs for.
  for (const [name, text] of jobs(source)) {
    if (!/outputs\.run/.test(gatedIf(text) || '')) continue;
    const ran = new Set([...text.replace(/^\s*#.*$/gm, '').matchAll(/scripts\/tests\/[A-Za-z0-9_-]+\.test\.mjs/g)].map((m) => m[0]));
    const { files } = jobReads(text, cwd);
    for (const suite of ran) assert.ok(files.has(suite), `${suite} would skip ${name}`);
  }
});

test('a deleted or moved file runs every database job, through the real scope and verdict', (t) => {
  const source = read(FILES[1]);
  const gone = 'v2/today-canvas.js';
  const base = ({ write }) => { write(FILES[1], source); write(gone); write('v2/plain-page.html'); };
  const scoped = (change) => scopeHistory(t, change, base).runWorkflowScope({}, FILES[1]);
  const skipAll = (outputs) => Object.fromEntries([...jobs(source).keys()].filter((n) => n !== 'passed')
    .map((n) => [n, { result: /outputs\.run/.test(gatedIf(jobs(source).get(n)) || '') ? 'skipped' : 'success', outputs }]));
  for (const change of [
    ({ cwd }) => rmSync(join(cwd, gone)),
    ({ cwd }) => renameSync(join(cwd, gone), join(cwd, 'v2/today-moved.js')),
  ]) {
    const outputs = scoped(change);
    assert.match(outputs.run, /,suite-board-database,/);
    assert.ok(problems(skipAll(outputs), source, 'passed').length >= 10, 'skipping them is red');
  }
  const outputs = scoped(({ write }) => write('v2/plain-page.html', 'changed'));
  assert.equal(outputs.run, ',');
  assert.deepEqual(problems(skipAll(outputs), source, 'passed'), [], 'and an ordinary page may skip them');
});

test('a kind of file nobody can trace runs everything in both workflows, through the real scope and verdict', (t) => {
  const skipAll = (source, outputs) => Object.fromEntries([...jobs(source).keys()].filter((n) => n !== 'passed')
    .map((n) => [n, { result: /outputs\./.test(gatedIf(jobs(source).get(n)) || '') ? 'skipped' : 'success', outputs }]));
  for (const path of ['v2/new-layout.wasm', 'v2/data.json', 'v3/worker.ts', 'pages/noextension', 'v2/tests/browser/case.xyz', 'v2/Odd.HTML']) {
    // The file exists, on both sides and here, and an ordinary page beside it hides nothing.
    const h = scopeHistory(t, ({ write }) => { write(path, 'changed'); write('v2/plain-page.html', 'changed'); },
      ({ write }) => { write(FILES[1], read(FILES[1])); write(path); });
    for (const file of FILES) {
      const source = read(file);
      const outputs = h.runWorkflowScope({}, file);
      if (file === FILES[0]) assert.equal(outputs.shared, 'true', path);
      const gated = [...jobs(source)].filter(([, text]) => /outputs\./.test(gatedIf(text) || '')).map(([name]) => name);
      const red = problems(skipAll(source, outputs), source, 'passed').join('\n');
      assert.ok(gated.length >= 10, file);
      for (const name of gated) assert.ok(red.includes(name), `${path}: ${name} may not be skipped in ${file}`);
    }
  }
});

test('a name built at run time is read as everything it could be', (t) => {
  const cwd = tree(t, {
    'scripts/tests/a.test.mjs': "import './b.mjs';\n// v2/prose.html is only mentioned\n",
    'scripts/tests/b.mjs': "read(`../../v2/part-${x}.js`); read(new URL('../../v2/one.html', import.meta.url)); readSharedText('changelog');",
    'v2/one.html': '', 'v2/prose.html': '',
  });
  const { files, prefixes } = jobReads('run: node scripts/tests/a.test.mjs', cwd);
  assert.ok(files.has('v2/one.html') && !files.has('v2/prose.html'));
  assert.ok(prefixes.has('v2/part-') && prefixes.has('docs/ops/changelog.d/'));
});

test('a push to main is judged on what it changed, and anything unprovable runs everything', (t) => {
  const h = scopeHistory(t, ({ write }) => write('docs/topic.md'));
  const push = { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main', PUSH_BEFORE_SHA: h.base };
  const r = h.run(push);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'docs/topic.md\n');
  h.git('switch', '-c', 'elsewhere', h.stale);
  h.git('commit', '--allow-empty', '-m', 'Not in main');
  const foreign = h.git('rev-parse', 'HEAD');
  h.git('switch', 'main');
  for (const bad of [{ PUSH_BEFORE_SHA: '' }, { PUSH_BEFORE_SHA: '0'.repeat(40) }, { PUSH_BEFORE_SHA: foreign },
    { PUSH_BEFORE_SHA: h.merge }, { GITHUB_REF: 'refs/heads/other' }, { GITHUB_SHA: h.base }, { GITHUB_EVENT_NAME: 'schedule' }]) {
    assert.equal(h.run({ ...push, ...bad }).status, 1, JSON.stringify(bad));
  }
});

/* ---- the verdict -------------------------------------------------------- */

const verdictOf = (file) => {
  const source = read(file);
  const names = [...jobs(source).keys()].filter((n) => n !== 'passed');
  const outputs = Object.fromEntries([...jobs(source).get('scope').matchAll(/^ {6}([a-z_]+): \$\{\{ steps/gm)].map((m) => [m[1], m[1] === 'run' ? ',' : 'false']));
  const needs = (change = {}, scoped = {}) => Object.fromEntries(names.map((n) => {
    const gate = inScope(jobs(source).get(n), { outputs: { ...outputs, ...scoped } });
    return [n, { result: change[n] ?? (gate === false ? 'skipped' : 'success'), ...(n === 'scope' ? { outputs: { ...outputs, ...scoped } } : {}) }];
  }));
  return { source, names, needs, ask: (n) => problems(n, source, 'passed') };
};

test('the verdict job waits for every other job and always runs', () => {
  for (const file of FILES) {
    const all = jobs(read(file));
    const text = all.get('passed');
    assert.match(text, /^ {4}if: \$\{\{ always\(\) \}\}$/m, 'a skipped required check counts as passed');
    assert.deepEqual(/^ {4}needs: \[(.+)\]$/m.exec(text)[1].split(', ').sort(), [...all.keys()].filter((n) => n !== 'passed').sort());
    assert.match(read(file), /^ {2}pull_request:\n(?! {4}paths)/m, 'a path filter would leave the check unanswered');
  }
});

test('the verdict is red for anything but a pass or a proven skip', () => {
  for (const file of FILES) {
    const v = verdictOf(file);
    assert.deepEqual(v.ask(v.needs()), [], file);
    for (const name of v.names) {
      for (const result of ['failure', 'cancelled', 'weird', '']) {
        assert.ok(v.ask({ ...v.needs(), [name]: { ...v.needs()[name], result } }).length, `${file}: ${name} ${result}`);
      }
      const { [name]: gone, ...rest } = v.needs();
      assert.ok(gone && v.ask(rest).length, `${file}: ${name} missing`);
    }
    // Scope says it is needed and it did not run.
    const [key, on] = file === FILES[0] ? ['shared', 'true'] : ['run', 'all'];
    const gated = v.names.filter((n) => v.needs()[n].result === 'skipped');
    assert.ok(gated.length >= 5);
    for (const name of gated) assert.ok(v.ask(v.needs({ [name]: 'skipped' }, { [key]: on })).length, `${file}: ${name} skipped in scope`);
    // Scope wrote nothing: no skip is proven.
    const blank = v.needs(); blank.scope = { result: 'success', outputs: {} };
    assert.ok(v.ask(blank).length >= gated.length);
  }
});

/* ---- superseding -------------------------------------------------------- */

const PR_WORKFLOWS = readdirSync(new URL('.github/workflows/', root)).filter((f) => f.endsWith('.yml'))
  .map((f) => `.github/workflows/${f}`)
  .filter((f) => /^ {2}pull_request:/m.test(read(f)) && !f.endsWith('free-merged-branch-ci.yml'));

test('only an older run of the same pull request is ever superseded', () => {
  assert.ok(PR_WORKFLOWS.length >= 10);
  for (const file of PR_WORKFLOWS) {
    const source = read(file);
    const group = /^ {2}group: (.+)$/m.exec(source)?.[1];
    assert.match(group || '', /^[a-z0-9-]+-\$\{\{ github\.event_name == 'pull_request' && github\.ref \|\| github\.run_id \}\}$/, `${file}: ${group}`);
    assert.match(source, /^ {2}cancel-in-progress: true$/m, file);
  }
  const names = PR_WORKFLOWS.map((f) => /^ {2}group: ([a-z0-9-]+)-\$/m.exec(read(f))[1]);
  assert.equal(new Set(names).size, names.length, 'two workflows never share a group');
});

test('a closed pull request gives back every test workflow it started', () => {
  assert.deepEqual([...PR_TEST_WORKFLOWS].sort(), [...PR_WORKFLOWS].sort());
});

test('merging a pull request supersedes its own runs and nothing else', () => {
  const closer = read('.github/workflows/free-merged-branch-ci.yml');
  const job = /^ {2}supersede:\n([\s\S]*?)(?=^ {2}[a-z]+:\n)/m.exec(closer)?.[1] || '';
  const groups = /^ {8}group: \[(.+)\]$/m.exec(job)?.[1].split(', ') || [];
  const target = /^ {6}group: (.+)$/m.exec(job)?.[1] || '';
  const closing = (name, pr) => target.replace('${{ matrix.group }}', name).replace('${{ github.event.pull_request.number }}', pr);
  // What each test workflow calls its group for a pull request, and for anything else.
  const held = (event, ref, runId) => PR_WORKFLOWS.map((f) => /^ {2}group: ([a-z0-9-]+)-\$/m.exec(read(f))[1])
    .map((name) => `${name}-${event === 'pull_request' ? ref : runId}`);
  assert.ok(groups.length >= 4);
  const mine = groups.map((name) => closing(name, 41));
  const own = held('pull_request', 'refs/pull/41/merge', '900');
  for (const group of mine) assert.ok(own.includes(group), `${group} is a group a test workflow holds`);
  for (const other of [held('pull_request', 'refs/pull/410/merge', '901'), held('pull_request', 'refs/pull/4/merge', '902'),
    held('push', 'refs/heads/main', '41'), held('schedule', 'refs/heads/main', '903'), held('workflow_dispatch', 'refs/heads/main', '904')]) {
    assert.deepEqual(other.filter((group) => mine.includes(group)), []);
  }
  assert.match(job, /^ {6}cancel-in-progress: true$/m);
  assert.match(job, /^ {4}permissions: \{\}$/m, 'it holds no token');
  const condition = /^ {4}if: >-\n((?: {6}.+\n)+)/m.exec(job)?.[1] || '';
  assert.match(condition, /^ {6}github\.event\.pull_request\.merged == true\n(?: {6}&& .+\n)+$/, 'a closed one can reopen, and its new checks share these groups');
  assert.doesNotMatch(condition, /\|\|/);
  assert.match(job, /head\.repo\.full_name == github\.repository/, 'never a fork');
  assert.doesNotMatch(job, /^ {4}needs:/m, 'it waits for nothing');
  // A group on the whole workflow would hold these jobs behind an earlier close.
  assert.doesNotMatch(closer, /^concurrency:/m);
  assert.match(closer, /^on:\n {2}pull_request:\n {4}types: \[closed\]$/m);
});

test('everything still runs once a day', () => {
  for (const file of [...FILES, '.github/workflows/silo-chat-tests.yml']) {
    assert.match(read(file), /^ {2}schedule:\n {4}- cron: '\d+ \d+ \* \* \*'$/m, file);
  }
});

/* ---- the sweep runner --------------------------------------------------- */

test('each-guard fails for an untested, stale, hung or unknown mutation, and for a suite that is not green', (t) => {
  const cwd = tree(t, {
    'crash.test.mjs': "process.kill(process.pid, 'SIGSEGV'); await new Promise((r) => setTimeout(r, 2000));",
    'red.test.mjs': "import test from 'node:test'; test('x', () => { throw new Error('red'); });",
  });
  // Or `node --test` inside this one reports to it instead of printing.
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const run = (body, names = ['a', 'b', 'c'], limit = '3') => spawnSync('bash', [
    fileURLToPath(new URL('scripts/lib/each-guard.sh', root)), 'M', '2', limit, body, '--', ...names], { cwd, encoding: 'utf8', env });
  const base = 'case "${M:-}" in "") exit 0;; ';
  const good = run(`${base} *) exit 1;; esac`);
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.match(good.stdout, /All 3 guards hold/);
  const page = run(`: v2/tests/browser/x; ${base} a) printf '  FAIL the chip has been closed\\n\\n  x: stopped at the first failure\\n'; exit 1;; *) echo "page.waitForFunction: Timeout 8000ms exceeded."; exit 1;; esac`);
  assert.equal(page.status, 0, `an assertion, or a page that never got there, is a catch\n${page.stdout}`);
  const threw = (error, frame) => `: v2/tests/browser/x; ${base} b) printf '\\n  x: 9/9 passed\\n${error}\\n    at ${frame}\\n'; exit 1;; *) echo "  x: stopped at the first failure"; exit 1;; esac`;
  const own = '/w/v2/tests/browser/x.test.js:43:36';
  const thrown = run(threw('Error: the failure was not said: Closed. | []', own));
  assert.equal(thrown.status, 0, `an error the suite threw itself is a catch\n${thrown.stdout}`);
  for (const [why, body, says] of [
    ['untested', `${base} b) exit 0;; *) exit 1;; esac`, /mutation b did not fail/],
    ['stale', `${base} b) exit 3;; *) exit 1;; esac`, /mutation b is stale/],
    // Every way the swept suites say a mutation found nothing to change.
    ...['pattern missing in x', 'mutation b: pattern not found in 20261208020000', 'b is stale', 'unknown mutation b',
      'b: 20261219040000 no longer carries the value check', 'mutation b no longer matches the migration',
      'the b mutation matched nothing: it would prove nothing', 'mutation b did not apply', 'could not find its target',
    ].map((said) => [said, `${base} b) echo "${said}"; exit 1;; *) exit 1;; esac`, /mutation b no longer matches/]),
    ['broken run', `${base} b) echo "Error: Cannot find module x"; exit 1;; *) exit 1;; esac`, /mutation b never ran/],
    // A crash, or a command that never started, is not a failed assertion.
    ...[139, 134, 125, 126, 127, 2, 13].map((code) => [`exit ${code}`,
      `${base} b) exit ${code};; *) exit 1;; esac`, new RegExp(`mutation b ended abnormally \\(exit ${code}\\)`)]),
    ['a file that crashed under node --test', `${base} b) node --test crash.test.mjs;; *) node --test red.test.mjs;; esac`, /mutation b ended abnormally \(exit 1\)/],
    ...["browserType.launch: Failed to launch", 'page.goto: Target page, context or browser has been closed', 'Error: something else']
      .map((said) => [`a browser suite: ${said}`, `: v2/tests/browser/x; ${base} b) echo "${said}"; exit 1;; *) echo "  x: stopped at the first failure"; exit 1;; esac`,
        /mutation b ended without a failed assertion/]),
    // The same when the suite caught the error and reported it as a failed check.
    ...['Error: page.waitForFunction: Target page, context or browser has been closed', 'page.goto: net::ERR_CONNECTION_REFUSED at x', 'page.evaluate: Target crashed']
      .map((said) => [`a browser suite that reports: ${said}`,
        `: v2/tests/browser/x; ${base} b) printf '  FAIL opens\\n  ${said}\\n\\n  x: stopped at the first failure\\n'; exit 1;; *) echo "  x: stopped at the first failure"; exit 1;; esac`,
        /mutation b ended without a failed assertion/]),
    ['a Playwright call that gave up', threw('Error: page.route: something odd', own), /mutation b ended without a failed assertion/],
    ['an error from the harness', threw('Error: missing vendor.js', `load (/w/v2/tests/lib/harness.js:73:39)\\n    at ${own}`), /mutation b ended without a failed assertion/],
    ['a dead browser under a suite error', threw('Error: no CSV: page.evaluate: Target page, context or browser has been closed', own), /mutation b ended without a failed assertion/],
    ['hung', `${base} b) exit 4;; *) exit 1;; esac`, /mutation b hung twice/],
    ['red without any mutation', 'exit 1', /unmutated suite fails/],
  ]) {
    const r = run(body);
    assert.notEqual(r.status, 0, why);
    assert.match(r.stdout, says, why);
  }
  assert.notEqual(run(`${base} *) exit 1;; esac`, []).status, 0, 'no mutations');
  assert.notEqual(run(`${base} *) exit 1;; esac`, ['a', 'a']).status, 0, 'one listed twice');
});

test('each-guard starts a guard only where an unmutated run started there and passed', (t) => {
  const cwd = tree(t, { 'starts.json': '{"1": "b", "2": "c d"}' });
  const run = (body, starts = 'starts.json', jobs = '2', names = ['a', 'b', 'c', 'd']) => spawnSync('bash', [
    fileURLToPath(new URL('scripts/lib/each-guard.sh', root)), 'M', jobs, '3', `echo "\${M:-control} $V2_TEST_START" >> ran; ${body}`, '--', ...names],
  { cwd, encoding: 'utf8', env: { ...process.env, GUARD_STARTS: starts } });
  const good = run('[ -z "${M:-}" ]');
  assert.equal(good.status, 0, good.stdout + good.stderr);
  const ran = readFileSync(join(cwd, 'ran'), 'utf8').trim().split('\n');
  assert.deepEqual(ran.slice(0, 6), ['control 0', 'control 0', 'control 1', 'control 1', 'control 2', 'control 2'], 'every start has its own controls, two at a time');
  assert.deepEqual(ran.slice(6).sort(), ['a 0', 'b 1', 'c 2', 'd 2']);
  // One of the two failing is enough, whichever it is, and no guard runs then.
  for (const n of [2, 3]) {
    const half = run(`if [ -n "\${M:-}" ]; then exit 1; fi; case "$(readlink /proc/self/fd/2)" in */control-${n}.log) exit 1;; esac`);
    assert.notEqual(half.status, 0, `control ${n} failed\n${half.stdout}`);
    assert.equal(half.stdout.match(/unmutated suite fails with 2 at once \(from part 1\)/g)?.length, 1, half.stdout);
    assert.doesNotMatch(half.stdout, /^guard /m);
  }
  writeFileSync(join(cwd, 'starts'), 'a 0\nb 1\n'); writeFileSync(join(cwd, 'passed-0'), '');
  const one = (name) => spawnSync('bash', [fileURLToPath(new URL('scripts/lib/each-guard.sh', root)), '--one', 'M', '3', 'echo "  Ended in part 4, having started at 0"; exit 1', name],
    { cwd, encoding: 'utf8', env: { ...process.env, GUARD_LOGS: cwd } });
  assert.match(one('a').stdout, /^guard a \d+s, caught in part 4$/m);
  for (const name of ['b', 'c']) {
    assert.equal(one(name).status, 1);
    assert.match(one(name).stdout, new RegExp(`mutation ${name} has no passing control`));
  }
  const red = run('[ -z "${M:-}" ] && [ "$V2_TEST_START" != 2 ]');
  assert.notEqual(red.status, 0, 'one start that fails unmutated fails the sweep');
  assert.match(red.stdout, /unmutated suite fails with 2 at once \(from part 2\)/);
  assert.doesNotMatch(red.stdout, /^guard /m, 'and no guard is counted');
  // Names are compared as text: as numbers these two are the same.
  writeFileSync(join(cwd, 'numbers.json'), '{"1": "1e1"}');
  const numbers = run('[ -z "${M:-}" ]', 'numbers.json', '2', ['1e1', '10']);
  assert.equal(numbers.status, 0, numbers.stdout + numbers.stderr);
  for (const [bad, text] of [['gone.json'], ['bad.json', '{'], ['twice.json', '{"1": "a", "2": "a"}'], ['odd.json', '{"x": "a"}']]) {
    if (text) writeFileSync(join(cwd, bad), text);
    assert.notEqual(run('[ -z "${M:-}" ]', bad).status, 0, bad);
  }
});

/* ---- steps run several at a time ---------------------------------------- */

const KEEP = "bash scripts/lib/at-once.sh keep {0}";
test('a job that keeps its steps always ends by running every one of them', () => {
  let found = 0;
  for (const file of [...FILES, '.github/workflows/silo-chat-tests.yml']) {
    for (const [name, text] of jobs(read(file))) {
      if (!text.includes('at-once.sh')) continue;
      found += 1;
      assert.ok(text.includes(`\n    defaults: { run: { shell: '${KEEP}' } }\n`), `${name} keeps its steps`);
      const steps = text.split(/\n(?= {6}- )/).slice(1).map((x) => x.replace(/^ *#.*$/gm, '').trimEnd());
      assert.equal(steps.at(-1).trim(), ['- name: Every step above has passed', '        if: ${{ !cancelled() }}', '        shell: bash',
        '        run: bash scripts/lib/at-once.sh run 4'].join('\n'), `${name} must end by running them, whatever failed before, unless the run was cancelled`);
      for (const step of steps.slice(0, -1)) {
        const real = /^ {8}shell: /m.test(step);
        // An install in a step's own copy would empty the one it is linked to,
        // and a step let through on failure would go unreported.
        assert.equal(/\bnpm (ci|i|install)\b/.test(step), real, `${name}: only an install runs where it stands\n${step}`);
        assert.doesNotMatch(step, /^ {8}(working-directory|continue-on-error|if|timeout-minutes|id):/m, `${name}: ${step}`);
        assert.doesNotMatch(step, /GITHUB_(OUTPUT|ENV|PATH|STEP_SUMMARY)/, `${name}: a kept step hands nothing to the next`);
      }
      // Copies keep the checkout apart. /tmp is shared, so a name there is one step's.
      const names = steps.flatMap((x) => [...new Set([...x.matchAll(/\/tmp\/[A-Za-z0-9._-]+/g)].map((m) => m[0]))]);
      assert.equal(new Set(names).size, names.length, `${name}: two steps write the same /tmp file`);
    }
  }
  assert.ok(found >= 8, `${found} jobs`);
});

test('at-once passes only when every kept step ran and passed, each in its own copy', (t) => {
  const cwd = tree(t, { 'source.txt': 'whole\n' });
  const sh = fileURLToPath(new URL('scripts/lib/at-once.sh', root));
  execFileSync('bash', ['-c', 'git init -q && git add . && mkdir -p dep/node_modules && echo real > dep/node_modules/x'], { cwd });
  let k = 0;
  const go = (steps, before = () => {}) => {
    const dir = join(cwd, `.kept-${k += 1}`);
    const env = { ...process.env, GITHUB_WORKSPACE: cwd, AT_ONCE_DIR: dir };
    for (const [body, extra] of steps) {
      writeFileSync(join(cwd, 'step.sh'), body);
      const r = spawnSync('bash', [sh, 'keep', join(cwd, 'step.sh')], { cwd, encoding: 'utf8', env: { ...env, ...extra } });
      assert.equal(r.status, 0, r.stderr);
    }
    before(dir);
    return spawnSync('bash', [sh, 'run', '2'], { cwd, encoding: 'utf8', env });
  };
  // One edits the source for a while; the other must never see it.
  const good = go([
    ['echo broken > source.txt; sleep 1; grep -q broken source.txt'],
    ['for i in 1 2 3 4 5 6; do grep -q whole source.txt; sleep 0.2; done; grep -q real dep/node_modules/x'],
    ['test "$OWN" = "its own"', { OWN: 'its own' }],
  ]);
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.match(good.stdout, /3 of 3 steps passed/);
  assert.equal(readFileSync(join(cwd, 'source.txt'), 'utf8'), 'whole\n');
  for (const [why, steps] of [
    ['one fails', [['true'], ['echo the reason; exit 7']]],
    ['a line in the middle fails, as GitHub runs it', [['false\ntrue']]],
    ['none was kept', []],
  ]) assert.notEqual(go(steps).status, 0, why);
  assert.match(go([['echo the reason; exit 7']]).stdout, /the reason[\s\S]*failed with exit 7/);
  // A step that could not be written down is red where it stands, leaves
  // nothing half-written behind, and does not stop the others from running.
  const dir = join(cwd, '.kept-broken');
  const bin = join(cwd, 'bin');
  mkdirSync(bin);
  const env = { ...process.env, GITHUB_WORKSPACE: cwd, AT_ONCE_DIR: dir };
  const keep = (extra = {}) => spawnSync('bash', [sh, 'keep', join(cwd, 'step.sh')], { cwd, encoding: 'utf8', env: { ...env, ...extra } }).status;
  writeFileSync(join(cwd, 'step.sh'), 'true\ntrue\n');
  assert.equal(keep(), 0);
  for (const fake of ['exit 1', 'head -c 4 "${@: -2:1}" > "${@: -1}"; exit 0']) {
    writeFileSync(join(bin, 'cp'), `#!/bin/bash\n${fake}\n`, { mode: 0o755 });
    assert.notEqual(keep({ PATH: `${bin}:${process.env.PATH}` }), 0, `recording with cp: ${fake}`);
  }
  assert.equal(keep(), 0);
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.sh')), ['000.sh', '001.sh']);
  assert.match(spawnSync('bash', [sh, 'run', '2'], { cwd, encoding: 'utf8', env }).stdout, /2 of 2 steps passed/);
  // And one whose copy of the checkout could not be made never runs.
  writeFileSync(join(bin, 'tar'), '#!/bin/bash\nexit 1\n', { mode: 0o755 });
  rmSync(join(bin, 'cp'));
  const uncopied = spawnSync('bash', [sh, 'run', '2'], { cwd, encoding: 'utf8', env: { ...env, PATH: `${bin}:${process.env.PATH}` } });
  assert.notEqual(uncopied.status, 0);
  assert.match(uncopied.stdout, /never ran/);
  assert.notEqual(go([['true'], ['true']], (dir) => rmSync(join(dir, '001.env'))).status, 0, 'one that could not start');
});
