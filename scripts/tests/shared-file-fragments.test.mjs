/* The four shared files stay frozen and readable, and the checker that keeps
 * them that way really fails.
 *
 * WHAT THIS IS FOR. docs/ops/CHANGELOG.md, supabase/verify_v2_schema.sql,
 * supabase/apply_all_post_merge.sql and supabase/README.md carried almost every
 * merge conflict in this repo: 23, 15, 14 and 14 of the last 25 merges appended
 * to the end of them. They are frozen now and changes go one file per PR into a
 * fragment directory. Two things can silently undo that:
 *
 *   * the convention note disappears from a base file, and the next PR appends
 *     again -- so the sentinel is asserted here and by the checker;
 *   * a reader keeps reading only the frozen base, so a NEW check or entry is
 *     invisible to it -- so the composed read is asserted here, and the
 *     production drift check is asserted to use it.
 *
 * It also pins the one thing that must not move: `20260922170000` runs LAST in
 * the rebuild. It was the last `\i` in apply_all_post_merge.sql and is now the
 * all-nines fragment; a rebuild that replays it earlier trims report-catalog
 * rows that later migrations then re-seed, which is the opposite of what it is
 * for.
 *
 * No database, no network, no install. Run:
 *   node --test scripts/tests/shared-file-fragments.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  REPO_ROOT, SHARED_FILES, SHARED_KEYS, CONVENTION_NOTE,
  fragmentNames, fragmentPaths, readShared, readSharedText, includesIn,
} from '../lib/shared-file-fragments.mjs';
import { SENTINEL, MUTATIONS, FROZEN_DIGESTS, digestOf, checkAll } from '../check-shared-fragments.mjs';
import { isReadOnlyStatement, splitSqlStatements } from '../lib/sql-statements.mjs';

const read = (p) => readFileSync(join(REPO_ROOT, p), 'utf8');

test('all four shared files are declared, each with a base, a directory and a naming rule', () => {
  assert.deepEqual(SHARED_KEYS.sort(), ['applyAll', 'changelog', 'supabaseReadme', 'verify']);
  for (const key of SHARED_KEYS) {
    const s = SHARED_FILES[key];
    assert.ok(existsSync(join(REPO_ROOT, s.base)), `${key}: base ${s.base} exists`);
    assert.ok(existsSync(join(REPO_ROOT, s.dir)), `${key}: directory ${s.dir} exists`);
    assert.ok(s.name instanceof RegExp, `${key}: has a naming rule`);
    assert.ok(s.nameHint && s.nameHint.length > 10, `${key}: the rule is explained in words`);
  }
});

test('every base file carries the sentinel, names its directory, and the directory explains itself', () => {
  for (const key of SHARED_KEYS) {
    const s = SHARED_FILES[key];
    const text = read(s.base);
    assert.ok(text.includes(SENTINEL), `${s.base} carries "${SENTINEL}"`);
    assert.ok(text.includes(s.dir), `${s.base} names ${s.dir}`);
    assert.ok(
      existsSync(join(REPO_ROOT, s.dir, CONVENTION_NOTE)),
      `${s.dir}/${CONVENTION_NOTE} exists`,
    );
  }
});

test('the checker passes on the repo as it stands', () => {
  // '' explicitly: checkAll defaults to SHARED_FRAGMENTS_MUTATION, and that
  // variable is often still set in a shell where a mutation was reproduced by
  // hand.
  assert.deepEqual(checkAll(REPO_ROOT, ''), [], 'no problems');
});

test('an append to a frozen base file is caught, not just a deleted banner', () => {
  // The one edit this whole arrangement exists to prevent. Asserting that the
  // FROZEN banner is still PRESENT does not catch it: an append after the
  // banner leaves it there. The digest does.
  const found = checkAll(REPO_ROOT, 'appended');
  for (const key of SHARED_KEYS) {
    const base = SHARED_FILES[key].base;
    assert.ok(
      found.some((p) => p.where === base && /has CHANGED/.test(p.message)),
      `${base}: an append is refused`,
    );
  }
});

test('the frozen digests are the files as they stand, and none is a placeholder', () => {
  for (const key of SHARED_KEYS) {
    const base = SHARED_FILES[key].base;
    assert.notEqual(FROZEN_DIGESTS[key], 'PLACEHOLDER', `${base}: digest recorded`);
    assert.equal(
      digestOf(read(base)),
      FROZEN_DIGESTS[key],
      `${base}: recorded digest matches the file (run \`node scripts/check-shared-fragments.mjs --freeze\` after a deliberate correction)`,
    );
  }
});

test('deleting the stays-last slot is caught by the checker, not only by this suite', () => {
  const found = checkAll(REPO_ROOT, 'noslot');
  assert.ok(
    found.some((p) => /99999999999999_record_report_catalog_cleanup/.test(p.where) && /missing/.test(p.message)),
    'the checker refuses a rebuild with no catalog-cleanup slot',
  );
});

/* Mutation sweep. Each one is a way the convention decays quietly; the checker
 * must fail on every one. Run through the real script in a child process,
 * because its exit code is what CI reads. */
for (const mutation of MUTATIONS) {
  test(`mutation ${mutation} fails the checker`, () => {
    let threw = false;
    try {
      execFileSync(process.execPath, [join(REPO_ROOT, 'scripts/check-shared-fragments.mjs')], {
        cwd: REPO_ROOT,
        env: { ...process.env, SHARED_FRAGMENTS_MUTATION: mutation },
        stdio: 'pipe',
      });
    } catch (err) {
      threw = true;
      assert.equal(err.status, 1, `${mutation} exits 1`);
      assert.match(String(err.stderr), /problem/i, `${mutation} says what is wrong`);
    }
    assert.ok(threw, `mutation ${mutation} did not fail the checker -- the rule it breaks is unchecked`);
  });
}

test('every mutation names a problem in the FILE it injects, not a check it switched off', () => {
  // A mutation that disabled a check would pass for free whenever the
  // directory it guards is empty -- which is how a sweep credits itself with
  // coverage it does not have. Each one must therefore produce a problem, and
  // the injected-fragment ones must name a file that is not in the repo.
  for (const mutation of MUTATIONS) {
    const found = checkAll(REPO_ROOT, mutation);
    assert.ok(found.length > 0, `${mutation} produces a problem`);
    if (['badname', 'badinclude', 'writestatement', 'noheading', 'stayslast'].includes(mutation)) {
      const injectedProblem = found.find((p) => /injected|Not A Valid Name/.test(p.where));
      assert.ok(injectedProblem, `${mutation} fails on the fragment it injected: ${JSON.stringify(found.map((p) => p.where))}`);
    }
  }
  assert.deepEqual(checkAll(REPO_ROOT, ''), [], 'and the repo itself is clean');
});

test('a fragment that sorts after the stays-last slot is refused', () => {
  // This is the guard that REPLACED a rule people had to remember
  // ("20260922170000 must stay the LAST include", supabase/CLAUDE.md), so it
  // is the one that most needs proving. The mutation injects
  // 99999999999999_zzz_injected.sql, which sorts after the cleanup.
  const found = checkAll(REPO_ROOT, 'stayslast');
  assert.ok(
    found.some((p) => /99999999999999_zzz_injected/.test(p.where) && /last thing a rebuild replays/.test(p.message)),
    `a fragment sorting after the cleanup is refused: ${JSON.stringify(found.map((x) => x.where))}`,
  );
});

test('an unresolvable include in a fragment is refused', () => {
  const found = checkAll(REPO_ROOT, 'badinclude');
  assert.ok(
    found.some((p) => /20991231000000_injected/.test(p.where) && /does not resolve/.test(p.message)),
    'the injected 2099 fragment is caught by its unresolvable include',
  );
});

test('a fragment directory\'s README.md is the note, not a fragment', () => {
  for (const key of SHARED_KEYS) {
    assert.ok(
      !fragmentNames(key).includes(CONVENTION_NOTE),
      `${SHARED_FILES[key].dir}: ${CONVENTION_NOTE} is not read as a fragment`,
    );
  }
});

test('reading a shared file is base first, then fragments in filename order', () => {
  const { parts, text } = readShared('applyAll');
  assert.equal(parts[0].path, SHARED_FILES.applyAll.base, 'base is first');
  const names = parts.slice(1).map((p) => p.path);
  assert.deepEqual(names, [...names].sort(), 'fragments in filename order');
  assert.ok(text.includes(read(SHARED_FILES.applyAll.base).trimEnd()), 'the base is in the composed text whole');
  for (const p of parts.slice(1)) {
    assert.ok(text.includes(p.text.trimEnd()), `${p.path} is in the composed text whole`);
  }
  assert.equal(readSharedText('applyAll'), text, 'readSharedText is the same text');
});

test('20260922170000 is still the last migration a rebuild replays', () => {
  const order = execFileSync(
    process.execPath,
    [join(REPO_ROOT, 'scripts/build-post-merge.mjs'), '--list'],
    { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 },
  ).trim().split('\n');
  assert.equal(
    order.at(-1),
    'supabase/migrations/20260922170000_record_report_catalog_cleanup.sql',
    'the report-catalog cleanup runs last',
  );
  assert.equal(
    order.filter((p) => p.endsWith('20260922170000_record_report_catalog_cleanup.sql')).length,
    1,
    'and only once',
  );
  assert.ok(order.length > 400, `the whole rebuild is still composed (${order.length} migrations)`);
});

test('the all-nines slot is the only version that may sit at or above it', () => {
  for (const name of fragmentNames('applyAll')) {
    const version = name.slice(0, 14);
    if (version === '99999999999999') continue;
    assert.ok(
      version < '99999999999999',
      `${name}: a fragment at or above the stays-last slot would run after the report-catalog cleanup`,
    );
  }
});

test('every include in the rebuild resolves to a real migration', () => {
  const { parts } = readShared('applyAll');
  const all = parts.flatMap((p) => includesIn(p.text, { path: p.path }));
  assert.ok(all.length > 400, `the rebuild still includes migrations (${all.length})`);
  for (const inc of all) {
    assert.ok(
      existsSync(inc.resolved),
      `${inc.in}:${inc.line} ${inc.kind} ${inc.target} -> ${relative(REPO_ROOT, inc.resolved)} is missing`,
    );
  }
});

test('a fragment uses \\ir, which resolves against its own directory', () => {
  for (const name of fragmentNames('applyAll')) {
    const path = `${SHARED_FILES.applyAll.dir}/${name}`;
    const incs = includesIn(read(path), { path });
    assert.ok(incs.length > 0, `${name} includes at least one migration`);
    for (const inc of incs) {
      assert.equal(inc.kind, '\\ir', `${name}: \\i is relative to psql's cwd, not to this file`);
      assert.ok(existsSync(inc.resolved), `${name}: ${inc.target} resolves`);
    }
  }
});

test('the base file\'s own \\i lines are left exactly as they were', () => {
  // The 409 includes in the base resolve against supabase/, which is where
  // psql was expected to be run. Re-pointing them would be a rebuild-order
  // change dressed up as a conflict fix.
  const base = read(SHARED_FILES.applyAll.base);
  const incs = includesIn(base, { path: SHARED_FILES.applyAll.base });
  assert.equal(incs.length, 408, 'still the base\'s own 408 includes (409 less the one moved to the stays-last fragment)');
  for (const inc of incs) {
    assert.equal(inc.kind, '\\i', 'the base keeps \\i');
    assert.match(inc.target, /^migrations\//, 'relative to supabase/');
  }
});

test('every verify fragment is SELECT/WITH only, statement by statement', () => {
  for (const name of fragmentNames('verify')) {
    const rel = `${SHARED_FILES.verify.dir}/${name}`;
    for (const st of splitSqlStatements(read(rel))) {
      assert.ok(
        isReadOnlyStatement(st.text),
        `${rel}:${st.line} is not SELECT/WITH -- the drift check exits 2 on one of these and stops entirely`,
      );
    }
  }
});

test('the production drift check reads base + fragments, not the frozen base alone', () => {
  const remote = read('scripts/verify-schema-remote.mjs');
  assert.match(remote, /readShared\('verify'\)/, 'composes the verify file');
  assert.doesNotMatch(
    remote,
    /VERIFY_SQL_PATH \|\| 'supabase\/verify_v2_schema\.sql'/,
    'no longer defaults to the frozen base alone, which would never see a new check',
  );
  assert.match(remote, /file=\$\{s\.file\}/, 'a failure names the file it is really in');
});

test('the drift-check workflow reruns when the composing helper changes', () => {
  const wf = read('.github/workflows/deployment-drift-check.yml');
  assert.match(wf, /scripts\/lib\/shared-file-fragments\.mjs/, 'the helper is in its paths');
});

test('the conventions are written down where the next PR will look', () => {
  // CLAUDE.md and supabase/CLAUDE.md are what a session reads before editing
  // this area. A convention only this test knows about is not a convention.
  for (const [path, needles] of [
    ['CLAUDE.md', ['changelog.d', 'post_merge.d', 'verify_v2_schema.d', 'README.d']],
    ['supabase/CLAUDE.md', ['post_merge.d', 'verify_v2_schema.d', 'README.d']],
  ]) {
    const text = read(path);
    for (const needle of needles) {
      assert.ok(text.includes(needle), `${path} names ${needle}`);
    }
  }
});

test('no base file is named as an append target by the conventions any more', () => {
  const supa = read('supabase/CLAUDE.md');
  assert.doesNotMatch(
    supa,
    /must stay the LAST include in `apply_all_post_merge\.sql`/,
    'that rule is now kept by the all-nines filename, not by a person remembering it',
  );
});

test('fragmentPaths is repo-relative and matches fragmentNames', () => {
  for (const key of SHARED_KEYS) {
    const s = SHARED_FILES[key];
    assert.deepEqual(
      fragmentPaths(key),
      fragmentNames(key).map((n) => `${s.dir}/${n}`),
    );
  }
});

test('includesIn ignores a \\i inside prose and reads one per line', () => {
  const text = [
    '-- a comment mentioning \\i migrations/not_real.sql',
    '\\i migrations/a.sql',
    '  \\ir ../migrations/b.sql  ',
    'select 1; -- \\i migrations/c.sql',
  ].join('\n');
  const incs = includesIn(text, { path: 'supabase/post_merge.d/x.sql' });
  assert.deepEqual(incs.map((i) => i.target), ['migrations/a.sql', '../migrations/b.sql']);
  assert.equal(incs[0].kind, '\\i');
  assert.equal(incs[1].kind, '\\ir');
  assert.ok(incs[0].resolved.endsWith('/supabase/migrations/a.sql'), '\\i resolves against supabase/');
  assert.ok(incs[1].resolved.endsWith('/supabase/migrations/b.sql'), '\\ir resolves against the file');
});
