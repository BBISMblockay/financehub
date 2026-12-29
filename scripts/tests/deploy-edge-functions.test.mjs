/* What a merge's function deploy must still do now that it runs inside the
 * auto-apply job instead of as one called workflow per function.
 *
 * It runs the REAL script, scripts/deploy-edge-functions.sh, against a fake
 * `supabase` binary that records its arguments -- so what is pinned is what
 * the CLI would actually have been asked to do, not a reading of the source.
 *
 * No network, no install. Run:
 *   node scripts/tests/deploy-edge-functions.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SCRIPT = join(ROOT, 'scripts/deploy-edge-functions.sh');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

let failures = 0;
let count = 0;
function test(name, fn) {
  count++;
  try { fn(); console.log(`  ok   ${name}`); }
  catch (err) { failures++; console.log(`  FAIL ${name}\n       ${err.message}`); }
}
function eq(actual, expected, what) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}
function ok(cond, what) { if (!cond) throw new Error(what); }

const REAL_DEPLOY_WORKFLOW = read('.github/workflows/deploy-edge-function.yml');
const REAL_NO_JWT = /NO_JWT_FUNCTIONS="([^"]*)"/.exec(REAL_DEPLOY_WORKFLOW)[1].split(/\s+/).filter(Boolean);

/** A throwaway checkout: two functions, a fake CLI, and a deploy workflow
 * file to read the public list from. `failFor` makes the fake CLI fail for
 * those slugs. */
function sandbox({ slugs = ['private-fn', 'public-fn'], workflow, failFor = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-fns-'));
  for (const slug of slugs) {
    mkdirSync(join(dir, 'supabase/functions', slug), { recursive: true });
    writeFileSync(join(dir, 'supabase/functions', slug, 'index.ts'), '// fixture\n');
  }
  mkdirSync(join(dir, 'bin'));
  const log = join(dir, 'calls.log');
  writeFileSync(join(dir, 'bin/supabase'),
    `#!/usr/bin/env bash\necho "$*" >> "${log}"\nfor f in ${failFor.join(' ')}; do [ "$3" = "$f" ] && exit 7; done\nexit 0\n`);
  chmodSync(join(dir, 'bin/supabase'), 0o755);
  const wf = join(dir, 'deploy.yml');
  if (workflow !== null) {
    writeFileSync(wf, workflow ?? '          NO_JWT_FUNCTIONS="other-fn public-fn another-fn"\n');
  }
  return { dir, log, wf };
}

function run(box, list, env = {}) {
  const listFile = join(box.dir, 'deploy-functions.txt');
  writeFileSync(listFile, list.join('\n') + (list.length ? '\n' : ''));
  const out = spawnSync('bash', [SCRIPT, listFile], {
    cwd: box.dir,
    encoding: 'utf8',
    env: {
      PATH: `${join(box.dir, 'bin')}:${process.env.PATH}`,
      GITHUB_REF: 'refs/heads/main',
      SUPABASE_PROJECT_REF: 'abcdefghijklmnopqrst',
      SUPABASE_ACCESS_TOKEN: 'not-a-real-token',
      DEPLOY_WORKFLOW_FILE: box.wf,
      ...env,
    },
  });
  const calls = existsSync(box.log) ? readFileSync(box.log, 'utf8').trim().split('\n').filter(Boolean) : [];
  return { status: out.status, text: out.stdout + out.stderr, calls };
}

test('a function on the public list is deployed with --no-verify-jwt, any other without', () => {
  const box = sandbox();
  const r = run(box, ['private-fn', 'public-fn']);
  eq(r.status, 0, 'exit');
  eq(r.calls, [
    'functions deploy private-fn --project-ref abcdefghijklmnopqrst --yes',
    'functions deploy public-fn --no-verify-jwt --project-ref abcdefghijklmnopqrst --yes',
  ], 'what the CLI was asked to do, in order');
});

test('a slug that only CONTAINS a public name is not made public', () => {
  const box = sandbox({ slugs: ['public', 'public-fn-two'] });
  const r = run(box, ['public', 'public-fn-two']);
  eq(r.status, 0, 'exit');
  ok(r.calls.every((c) => !c.includes('--no-verify-jwt')), `a partial match was deployed public: ${r.calls.join(' | ')}`);
});

test('a failed function does not stop the ones after it, and the run is red', () => {
  const box = sandbox({ failFor: ['private-fn'] });
  const r = run(box, ['private-fn', 'public-fn']);
  eq(r.status, 1, 'exit');
  eq(r.calls.length, 2, 'both were attempted');
  ok(/deploy of private-fn failed/.test(r.text), 'the failure names the function');
});

test('nothing deploys from a ref that is not main', () => {
  for (const ref of ['refs/heads/feature', 'refs/pull/1/merge', '']) {
    const box = sandbox();
    const r = run(box, ['private-fn'], { GITHUB_REF: ref });
    eq(r.status, 1, `exit for ${ref || 'no ref'}`);
    eq(r.calls, [], `CLI calls for ${ref || 'no ref'}`);
  }
});

test('a public list that cannot be read stops the run before any deploy', () => {
  const shapes = {
    'file missing': null,
    'line missing': 'jobs: {}\n',
    'list empty': '          NO_JWT_FUNCTIONS=""\n',
    'two lists': '  NO_JWT_FUNCTIONS="a"\n  NO_JWT_FUNCTIONS="b"\n',
  };
  for (const [what, workflow] of Object.entries(shapes)) {
    const box = sandbox({ workflow });
    const r = run(box, ['private-fn', 'public-fn']);
    eq(r.status, 1, `exit when ${what}`);
    eq(r.calls, [], `CLI calls when ${what}`);
  }
});

test('a value that is not a slug never reaches the CLI', () => {
  const box = sandbox();
  const r = run(box, ['private-fn; touch pwned', '../private-fn', 'public-fn/../private-fn', '--all', 'private-fn']);
  eq(r.status, 1, 'exit');
  eq(r.calls, ['functions deploy private-fn --project-ref abcdefghijklmnopqrst --yes'], 'only the real slug was deployed');
  ok(!existsSync(join(box.dir, 'pwned')), 'the value was executed');
});

test('a function with no index.ts, a missing token, a bad project ref and an empty list are all refused', () => {
  let box = sandbox();
  let r = run(box, ['ghost-fn']);
  eq([r.status, r.calls], [1, []], 'no index.ts');
  box = sandbox();
  r = run(box, ['private-fn'], { SUPABASE_ACCESS_TOKEN: '' });
  eq([r.status, r.calls], [1, []], 'no token');
  box = sandbox();
  r = run(box, ['private-fn'], { SUPABASE_PROJECT_REF: 'x --debug' });
  eq([r.status, r.calls], [1, []], 'bad project ref');
  box = sandbox();
  r = run(box, []);
  eq([r.status, r.calls], [1, []], 'empty list');
});

test('the real list is read whole from deploy-edge-function.yml', () => {
  ok(REAL_NO_JWT.length > 5, 'the real list looks too short to be the real list');
  const box = sandbox({ slugs: REAL_NO_JWT, workflow: REAL_DEPLOY_WORKFLOW });
  const r = run(box, REAL_NO_JWT);
  eq(r.status, 0, 'exit');
  eq(r.calls.length, REAL_NO_JWT.length, 'one deploy each');
  ok(r.calls.every((c) => c.includes('--no-verify-jwt')), 'every function on the real list is deployed public');
});

test('the workflow is wired the way the script assumes', () => {
  const wf = read('.github/workflows/auto-apply-migrations.yml');
  ok(!/NO_JWT_FUNCTIONS=/.test(wf) && !/no-verify-jwt"?\s/.test(wf.replace(/^\s*#.*$/gm, '')),
    'auto-apply-migrations.yml carries its own copy of the public list or flag');
  ok(!/^\s*uses:\s*\.\/\.github\/workflows\/deploy-edge-function\.yml/m.test(wf),
    'a per-function called workflow is back: every function is its own queued job again');
  const jobs = wf.slice(wf.indexOf('\njobs:'));
  eq((jobs.match(/^  [a-z][a-z0-9_-]*:\s*$/gm) || []).map((j) => j.trim()), ['migrate:'], 'jobs in the workflow');
  const at = (needle) => { const i = jobs.indexOf(needle); ok(i >= 0, `step missing: ${needle}`); return i; };
  const cli = at('uses: supabase/setup-cli@v1');
  const apply = at('node scripts/apply-new-migrations.mjs');
  const deploy = at('bash scripts/deploy-edge-functions.sh deploy-functions.txt');
  ok(cli < apply, 'the CLI must be installed before any migration is applied');
  ok(apply < deploy, 'functions must deploy after the migrations, never before');
  const deployStep = jobs.slice(jobs.lastIndexOf('- name:', deploy), deploy);
  ok(!/always\(\)|failure\(\)|continue-on-error/.test(deployStep),
    'the deploy step must not run when the apply step failed');
  ok(!/continue-on-error/.test(jobs.slice(apply - 400, apply + 200)), 'a failed apply must fail the job');
  ok(/github-token:\s*\$\{\{\s*secrets\.GITHUB_TOKEN\s*\}\}/.test(jobs), 'the CLI lookup must be authenticated');
});

test('a diff that cannot be read stops the run instead of reading as "nothing changed"', () => {
  // The two lists everything else acts on come from `git diff`. Each used to
  // head a pipeline ending in `|| true`, there for grep's "no match" exit --
  // which forgave git failing too: both lists empty, nothing applied, nothing
  // deployed, green run. So: no `git diff` line may feed a pipe, on its own
  // line or a continuation of it.
  const wf = read('.github/workflows/auto-apply-migrations.yml').replace(/^\s*#.*$/gm, '').replace(/\\\n\s*/g, ' ');
  const diffs = wf.split('\n').filter((line) => /\bgit diff\b/.test(line));
  eq(diffs.length, 2, 'git diff lines in the workflow');
  for (const line of diffs) {
    ok(!/\|/.test(line), `a git diff feeds a pipeline, so its failure can be forgiven: ${line.trim()}`);
    ok(/>\s*\S+\.txt\s*$/.test(line), `a git diff does not write straight to a file: ${line.trim()}`);
  }
  ok(/set -euo pipefail[\s\S]*git diff/.test(wf), 'the step is not running with errexit');
  ok(/DIFF_OUTCOME:\s*\$\{\{\s*steps\.changed\.outcome\s*\}\}/.test(wf),
    'the summary cannot tell a failed diff from a push that changed no function');
});

test('deploy routing can opt into hosted ARM without changing release serialization', () => {
  const apply = read('.github/workflows/auto-apply-migrations.yml');
  const probe = read('.github/workflows/release-runner-probe.yml');
  ok(/group: auto-apply-migrations\s+cancel-in-progress: false/.test(apply), 'release serialization changed');
  ok(/SILO_RELEASE_ARM == 'true' && 'ubuntu-24\.04-arm' \|\| 'ubuntu-latest'/.test(apply), 'missing safe fallback');
  ok(/node scripts\/report-release-queue\.mjs/.test(apply), 'missing queue timing');
  ok(/workflow_dispatch:/.test(probe) && /github\.ref == 'refs\/heads\/main'/.test(probe), 'probe is not manual main-only');
  ok(/ubuntu-latest, ubuntu-24\.04-arm/.test(probe), 'probe must compare both pools');
  ok(!/SUPABASE_ACCESS_TOKEN|SUPABASE_PROJECT_REF|db push|functions deploy/.test(probe), 'probe must never touch production');
});

test('only superseded read-only checks on an identical ref can be canceled', () => {
  for (const name of ['migration-versions', 'owner-pay-review-tests']) {
    const wf = read('.github/workflows/' + name + '.yml');
    ok(wf.includes('group: ' + name + "-${{ github.event_name == 'pull_request' && github.ref || github.run_id }}"), 'missing ref isolation');
    ok(/cancel-in-progress: true/.test(wf), 'stale test runs still compete for runners');
  }
});

console.log(`\n${count - failures}/${count} checks passed`);
process.exit(failures ? 1 : 0);
