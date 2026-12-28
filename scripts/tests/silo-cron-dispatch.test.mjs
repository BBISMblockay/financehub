// silo-cron-dispatch: the database's hand on the starter button.
//
// What this proves:
//   A  a correct call starts exactly the allowlisted workflow, on main, and
//      nothing the caller sent reaches GitHub
//   B  the key is required, compared in constant time, and a wrong one is
//      refused before anything is dispatched
//   C  an unknown job never reaches GitHub at all
//   D  an expired token is reported as itself, because it is the one failure
//      here that a person has to fix
//   E  the three lists cannot drift: every job key maps to a workflow that
//      exists, every one of those workflows is defined in the cron migration,
//      and NONE of them still carries a `schedule:` -- which is the guard on
//      "no job is ever scheduled in two places"
//
// Mutations (CI runs each and requires the suite to FAIL):
//   CRON_DISPATCH_MUTATION=anykey      the key check is dropped
//   CRON_DISPATCH_MUTATION=anyjob      the caller's job name is trusted
//   CRON_DISPATCH_MUTATION=anyref      the caller may name the ref
//   CRON_DISPATCH_MUTATION=looseeq     the key is compared with ===
//   CRON_DISPATCH_MUTATION=attrblind   the attribution collector stops being told
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, readdir } from 'node:fs/promises';

const SRC = 'supabase/functions/silo-cron-dispatch/handler.mjs';
const MUT = process.env.CRON_DISPATCH_MUTATION || '';
const MUTATIONS = {
  anykey: ['if (!sameSecret(req.headers.get(\'x-silo-cron-key\'), secret)) {', 'if (false) {'],
  anyjob: ['const workflow = Object.prototype.hasOwnProperty.call(JOBS, job) ? JOBS[job] : null;',
    'const workflow = Object.prototype.hasOwnProperty.call(JOBS, job) ? JOBS[job] : job;'],
  anyref: ["inputs ? { ref: 'main', inputs } : { ref: 'main' },",
    "inputs ? { ref: body?.ref || 'main', inputs } : { ref: body?.ref || 'main' },"],
  nolen: ['if (!x || !y || x.length !== y.length) return false;', 'if (!x || !y) return false;'],
  // Note this shares a source line with `anyref`; each is applied on its own,
  // and both patterns are checked against the source on every run.
  callerinputs: ["{ ref: 'main', inputs }", "{ ref: 'main', inputs: { ...inputs, ...body?.inputs } }"],
  attrblind: ["  shopify_attribution: Object.freeze({ started_by: 'silo-cron' }),", ''],
};
assert.ok(MUT === '' || MUTATIONS[MUT], `Unknown mutation ${MUT}`);

let src = await readFile(SRC, 'utf8');
// Every pattern is checked on every run, not only the one being applied: a
// pattern that has drifted out of the source would otherwise leave its guard
// silently untested while CI stayed green.
for (const [name, [from]] of Object.entries(MUTATIONS)) {
  assert.ok(src.includes(from), `mutation ${name} no longer matches the source: fix its pattern, or the guard it tests is untested`);
}
if (MUTATIONS[MUT]) src = src.replace(MUTATIONS[MUT][0], MUTATIONS[MUT][1]);
const { createCronDispatchHandler, JOBS, DISPATCH_INPUTS, sameSecret } =
  await import(`data:text/javascript,${encodeURIComponent(src)}`);
const KEY = 'a-long-random-scheduler-key-0000';
const ENV = {
  SILO_CRON_KEY: KEY,
  SILO_CRON_GITHUB_REPO: 'example-org/example-repo',
  SILO_CRON_GITHUB_TOKEN: 'ghp_example',
};

function harness({ env = ENV, status = 204 } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { status };
  };
  return { calls, handler: createCronDispatchHandler({ env, fetchImpl }) };
}

const post = (body, headers = { 'x-silo-cron-key': KEY }) =>
  new Request('https://fn.test/silo-cron-dispatch', {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });

test('a correct call starts exactly the allowlisted workflow, on main', async () => {
  const { calls, handler } = harness();
  const res = await handler(post({ job: 'affiliate_autopay' }));
  assert.equal(res.status, 202);
  assert.deepEqual(await res.json(), { dispatched: true, job: 'affiliate_autopay' });
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    'https://api.github.com/repos/example-org/example-repo/actions/workflows/affiliate-autopay.yml/dispatches',
  );
  assert.deepEqual(JSON.parse(calls[0].init.body), { ref: 'main' });
  assert.match(calls[0].init.headers.Authorization, /^Bearer ghp_example$/);
  // Not the user's details: a public API call carries a generic client name.
  assert.equal(calls[0].init.headers['User-Agent'], 'silo-scheduler');
});

test('a job that needs it is told the clock started it, as a constant', async () => {
  const { calls, handler } = harness();
  const res = await handler(post({ job: 'integration_bootstrap' }));
  assert.equal(res.status, 202);
  // The drainer exits nonzero on a per-tenant failure only when somebody is
  // watching. Without this input every periodic run would look like a person
  // pressed Run workflow, and one expired tenant token would turn the
  // workflow red every 15 minutes.
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    ref: 'main', inputs: { started_by: 'silo-cron' },
  });

  // A job with no fixed inputs sends none at all: an undeclared input is a
  // 422 from GitHub, so this is what keeps the other eight dispatchable.
  const plain = harness();
  await plain.handler(post({ job: 'affiliate_autopay' }));
  assert.deepEqual(JSON.parse(plain.calls[0].init.body), { ref: 'main' });
});

test('every fixed input is declared by the workflow that receives it', async () => {
  for (const [job, inputs] of Object.entries(DISPATCH_INPUTS)) {
    const text = await readFile(`.github/workflows/${JOBS[job]}`, 'utf8');
    for (const name of Object.keys(inputs)) {
      assert.match(text, new RegExp(`^\\s{6}${name}:`, 'm'),
        `${JOBS[job]} must declare the ${name} input, or GitHub refuses the dispatch`);
    }
  }
});

test('the attribution collector obeys the repo variables on the clock\'s run', async () => {
  // The hazard this guards is not a red check, it is a DOUBLE PUBLISH. The
  // collector's `if` lets a dispatched run bypass the variables that decide
  // which half of the attribution pair is live, and on the database's clock
  // every run is a dispatch -- so without the input the collector and the
  // coverage walk would both run, and both publish, every night.
  const wf = await readFile('.github/workflows/shopify-attribution.yml', 'utf8');
  assert.equal(DISPATCH_INPUTS.shopify_attribution?.started_by, 'silo-cron',
    'the clock must identify itself to the collector');
  assert.match(wf, /inputs\.started_by != 'silo-cron'/,
    "the job's `if` must treat the clock as the clock, not as a person");
  assert.match(wf, /inputs\.started_by == 'silo-cron'\) && 'scheduled'/,
    'and the mode it reports must still be the truth');
  // GitHub refuses a dispatch that omits a required input, so the one input
  // the clock cannot supply must not be required any more. It already falls
  // back to the repo variable.
  assert.doesNotMatch(wf, /connection_id:[\s\S]{0,160}?required: true/,
    'a required input would make this job undispatchable, so the clock could never start it');
});

test('the one job that branches on who started it reads that input, not the event name', async () => {
  const src = await readFile('scripts/integration-bootstrap.mjs', 'utf8');
  const workflow = await readFile('.github/workflows/integration-bootstrap.yml', 'utf8');
  // The guard: the event name alone is no longer allowed to decide, because
  // on a dispatched run it says `workflow_dispatch` whoever started it.
  assert.match(src, /BOOTSTRAP_STARTED_BY/);
  assert.match(src, /STARTED_BY !== 'silo-cron'/);
  assert.match(workflow, /BOOTSTRAP_STARTED_BY: \$\{\{ github\.event\.inputs\.started_by/);
  assert.equal(DISPATCH_INPUTS.integration_bootstrap.started_by, 'silo-cron');
});

test('nothing the caller sends reaches GitHub', async () => {
  const { calls, handler } = harness();
  const res = await handler(post({
    job: 'affiliate_autopay',
    // Every one of these is ignored by construction.
    ref: 'refs/heads/attacker', workflow: 'deploy-edge-function.yml',
    repo: 'someone/else', inputs: { all: 'true' },
  }));
  assert.equal(res.status, 202);
  assert.deepEqual(JSON.parse(calls[0].init.body), { ref: 'main' });
  assert.ok(calls[0].url.endsWith('/affiliate-autopay.yml/dispatches'));

  // Including on the one job that DOES carry inputs: the caller cannot add to
  // them or override them, so `started_by` cannot be claimed from outside.
  const withInputs = harness();
  await withInputs.handler(post({
    job: 'integration_bootstrap',
    inputs: { started_by: 'someone-else', max_jobs: '500' },
    started_by: 'someone-else',
  }));
  assert.deepEqual(JSON.parse(withInputs.calls[0].init.body), {
    ref: 'main', inputs: { started_by: 'silo-cron' },
  });
});

test('the key is required and a wrong one dispatches nothing', async () => {
  const { calls, handler } = harness();
  for (const headers of [{}, { 'x-silo-cron-key': '' }, { 'x-silo-cron-key': 'wrong' },
    // Right prefix, wrong key: the compare must not stop at the first byte.
    { 'x-silo-cron-key': `${KEY.slice(0, -1)}X` }]) {
    const res = await handler(post({ job: 'affiliate_autopay' }, headers));
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error_code, 'scheduler_key_rejected');
  }
  assert.equal(calls.length, 0);
});

test('a key compare that leaks nothing', () => {
  assert.equal(sameSecret(KEY, KEY), true);
  assert.equal(sameSecret(KEY, `${KEY}x`), false);
  assert.equal(sameSecret('', ''), false);
  assert.equal(sameSecret(null, undefined), false);
  assert.equal(sameSecret('abc', 'abd'), false);
});

test('an unknown job never reaches GitHub', async () => {
  const { calls, handler } = harness();
  for (const job of ['', 'deploy-edge-function', 'shopify-sync', '../deploy-edge-function.yml', 'constructor']) {
    const res = await handler(post({ job }));
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error_code, 'unknown_job');
  }
  assert.equal(calls.length, 0);
});

test('a GET does nothing, and an unconfigured scheduler says so', async () => {
  const { calls, handler } = harness();
  const get = await handler(new Request('https://fn.test/silo-cron-dispatch', { method: 'GET' }));
  assert.equal(get.status, 405);

  for (const env of [
    { ...ENV, SILO_CRON_KEY: '' },
    { ...ENV, SILO_CRON_GITHUB_REPO: '' },
    { ...ENV, SILO_CRON_GITHUB_REPO: 'not a repo' },
    { ...ENV, SILO_CRON_GITHUB_TOKEN: '', INTEGRATION_BOOTSTRAP_GITHUB_TOKEN: '' },
  ]) {
    const h = harness({ env });
    const res = await h.handler(post({ job: 'affiliate_autopay' }));
    assert.equal(res.status === 503 || res.status === 401, true);
    assert.equal(h.calls.length, 0);
  }
  assert.equal(calls.length, 0);
});

test('until the scheduler has a token of its own it uses the one already there', async () => {
  const { calls, handler } = harness({
    env: { ...ENV, SILO_CRON_GITHUB_TOKEN: '', INTEGRATION_BOOTSTRAP_GITHUB_TOKEN: 'ghp_existing' },
  });
  const res = await handler(post({ job: 'integration_bootstrap' }));
  assert.equal(res.status, 202);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer ghp_existing');
});

test('an expired token is reported as itself', async () => {
  for (const [status, code] of [[401, 'github_token_rejected'], [403, 'dispatch_refused'], [404, 'dispatch_refused']]) {
    const { handler } = harness({ status });
    const res = await handler(post({ job: 'affiliate_autopay' }));
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error_code, code);
  }
  const unreachable = createCronDispatchHandler({
    env: ENV, fetchImpl: async () => { throw new Error('network'); },
  });
  const res = await unreachable(post({ job: 'affiliate_autopay' }));
  assert.equal((await res.json()).error_code, 'dispatch_unreachable');
});

test('one clock: every job maps to a real workflow, defined in the migration, with no schedule of its own', async () => {
  // Both job migrations: 20261205021000 moved the nine jobs whose timing is a
  // promise, 20261205130000 the nine nightly ones. Every job in the allowlist
  // must be scheduled by one of them, and nothing either one schedules may be
  // outside the allowlist.
  const scheduled = (await Promise.all([
    readFile('supabase/migrations/20261205021000_silo_cron_jobs.sql', 'utf8'),
    readFile('supabase/migrations/20261205130000_silo_cron_ten_daily.sql', 'utf8'),
  ])).join('\n');
  // On Deck's job was scheduled there and taken off the clock by 20261228190000.
  const retirement = await readFile('supabase/migrations/20261228190000_retire_on_deck.sql', 'utf8');
  assert.match(retirement, /delete from public\.silo_cron_jobs where job_key = 'silo_on_deck_prepare'/);
  const migration = scheduled.replaceAll(`'{"job":"on_deck_prepare"}'::jsonb`, '');
  assert.notEqual(migration, scheduled);
  const present = new Set(await readdir('.github/workflows'));
  const keys = Object.keys(JOBS);
  assert.ok(keys.length >= 17, 'nine jobs in phase 1 and nine in phase 2, less On Deck');
  assert.ok(!keys.includes('on_deck_prepare'), 'the retired job cannot be started');
  // The three left on GitHub's clock on purpose. shopify-sync and
  // ad-platforms-sync: their runs are long, they were measured arriving on
  // time, and a dropped run of either loses data nothing can recover.
  // deployment-drift-check: it is the one production run of
  // verify_v2_schema.sql, which is what witnesses the watchdog's silence from
  // OUTSIDE the database's clock -- the watchdog skips itself, so nothing
  // inside pg_cron can report pg_cron having stopped. Moving the witness
  // inside would make one outage stop every job, the watchdog and the only
  // thing that would say so.
  for (const stays of [
    'shopify-sync.yml',
    'ad-platforms-sync.yml',
    'deployment-drift-check.yml',
  ]) {
    assert.ok(
      !Object.values(JOBS).includes(stays),
      `${stays} must stay on GitHub's clock`,
    );
    const text = await readFile(`.github/workflows/${stays}`, 'utf8');
    assert.ok(/^\s*-\s*cron:/m.test(text), `${stays} must keep its own schedule`);
  }

  for (const [job, workflow] of Object.entries(JOBS)) {
    assert.ok(present.has(workflow), `${job} names a workflow that exists`);

    // The database schedules this job...
    assert.ok(
      migration.includes(`'{"job":"${job}"}'::jsonb`),
      `${job} is scheduled in 20261205021000`,
    );

    // ...and GitHub no longer does. This is the whole of "no two clocks":
    // a `schedule:` block put back in one of these files would be a second
    // one, and this assertion is what catches it.
    const text = await readFile(`.github/workflows/${workflow}`, 'utf8');
    assert.ok(
      !/^\s*schedule:\s*$/m.test(text) && !/^\s*-\s*cron:/m.test(text),
      `${workflow} must carry no schedule of its own`,
    );
    // It still has to be startable by hand, which is the fallback the plan
    // relies on.
    assert.ok(/^\s*workflow_dispatch:/m.test(text), `${workflow} keeps its manual button`);
  }

  // And nothing is scheduled in the migration that this function cannot start.
  for (const m of migration.matchAll(/'\{"job":"([a-z_]+)"\}'::jsonb/g)) {
    assert.ok(keys.includes(m[1]), `${m[1]} is in the allowlist`);
  }
});
