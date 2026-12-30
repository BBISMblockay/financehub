// scripts/tests/integration-bootstrap-runner.test.mjs -- what running one
// first-connect bootstrap job does to its queue row.
//
// These are the cases that are unreachable through the real script without a
// Shopify store and a twenty-minute wait, and each one is a way this feature
// could quietly cost somebody money or data:
//
//   * a job for a connection that had ALREADY synced must not re-import 60
//     days of orders -- the Integrations page's Test button is the same
//     button on a store connected last year;
//   * a job somebody CANCELS from the page while a stage is running must stay
//     cancelled: the drainer's own terminal write must not resurrect it;
//   * a resumed job must run only what it still owes;
//   * a failed stage must not stop the stages after it, and must leave the
//     row retryable until the attempt cap;
//   * a deleted or switched-off connection is a cancelled job, not an error
//     retried every fifteen minutes.
//
// The runner takes its database and its stage launcher as arguments, so all
// of that is driven here with a fake of each. The fake db is deliberately
// literal about the PostgREST builder: a filter the runner forgets to apply
// (the `status = 'running'` guard, say) shows up as a missing filter in the
// recorded call, which is what the cancellation test asserts on.

import assert from 'node:assert/strict';
import { createRunner, STAGE_PROBES } from '../lib/integration-bootstrap-runner.mjs';

let count = 0;
let failures = 0;
async function test(name, fn) {
  count++;
  try { await fn(); console.log(`  ok   ${name}`); } catch (err) {
    failures++; console.error(`  FAIL ${name}\n       ${err.message}`);
  }
}

/** A fake of the slice of the Supabase client the runner uses.
 *
 * `rows` seeds the tables it reads. `writes` records every update, with the
 * filters it carried -- the guard that keeps a cancelled job cancelled is a
 * filter, so it can only be asserted by looking at them.
 */
function fakeDb({ connection = { id: 'conn-1', is_active: true, sync_enabled: true, company_entity_id: 'co-1' }, priorSyncJobs = [], jobRow = null, lostLease = false, readError = null } = {}) {
  const writes = [];
  const reads = [];
  const builder = (table, op, payload) => {
    const filters = {};
    const self = {
      select() { return self; },
      eq(col, val) { (filters[col] = filters[col] || []).push(val); return self; },
      neq(col, val) { (filters[`not.${col}`] = filters[`not.${col}`] || []).push(val); return self; },
      gt(col, val) { filters[`gt.${col}`] = val; return self; },
      lt(col, val) { filters[`lt.${col}`] = val; return self; },
      limit() { return self; },
      maybeSingle() { return self.then(); },
      then(resolve, reject) {
        const out = (() => {
          if (op === 'update') {
            writes.push({ table, patch: payload, filters });
            // The real policy-free service-role update returns no error and
            // the runner does not read row counts, so neither does this.
            return { data: lostLease ? [] : [{id: 'job-1'}], error: null };
          }
          reads.push({ table, filters });
          if (table === 'sync_jobs') return { data: priorSyncJobs, error: null };
          if (table === 'integration_bootstrap_jobs') return { data: jobRow, error: null };
          const err = readError?.(payload[0]);
          return err ? { data: null, error: err } : { data: connection, error: null };
        })();
        return Promise.resolve(out).then(resolve, reject);
      },
    };
    return self;
  };
  return {
    writes,
    reads,
    from(table) {
      return {
        select: (...a) => builder(table, 'select', a),
        update: (patch) => builder(table, 'update', patch),
      };
    },
  };
}

const silent = { log() {}, error() {} };
const job = (over = {}) => ({
  id: 'job-1',
  integration: 'shopify',
  company_entity_id: 'co-1',
  connection_id: 'conn-1',
  status: 'running',
  stages: {},
  attempts: 1,
  created_at: '2026-10-13T06:00:00.000Z',
  ...over,
});

// ── A connection that has already synced is not a first connect ───────────

await test('a job for a connection with earlier sync history is cancelled, not run', async () => {
  const db = fakeDb({ priorSyncJobs: [{ id: 'sj-1' }] });
  const ran = [];
  const { runJob } = createRunner({ db, runStage: async (s) => { ran.push(s.stage); return { ok: true }; }, log: silent });
  const res = await runJob(job());
  assert.equal(res.status, 'cancelled');
  assert.deepEqual(ran, [], 'no stage may run: this would be a second paid import');
  const last = db.writes.at(-1);
  assert.equal(last.patch.status, 'cancelled');
  assert.match(last.patch.last_error, /already synced/);
});

await test('the history check ignores test_connection rows and anything queued after the job', async () => {
  const db = fakeDb({ priorSyncJobs: [] });
  const { runJob } = createRunner({ db, runStage: async () => ({ ok: true }), log: silent });
  await runJob(job());
  const read = db.reads.find((r) => r.table === 'sync_jobs');
  assert.ok(read, 'the runner must actually look for prior sync history');
  // Only a history import that SUCCEEDED counts: a failed one, a stock
  // snapshot or the catalog sync would cancel the import the store still needs.
  // And a resumed job writes sync_jobs rows of its own, so later rows are out.
  assert.deepEqual(read.filters.job_type, ['history_import']);
  assert.deepEqual(read.filters.status, ['success']);
  assert.equal(read.filters['lt.created_at'], '2026-10-13T06:00:00.000Z');
});

await test('a store that was closed and connected again is imported, history or not', async () => {
  const reopened = '2026-10-12T00:00:00.000Z';
  const db = fakeDb({ connection: { id: 'conn-1', is_active: true, sync_enabled: true, company_entity_id: 'co-1', reopened_at: reopened } });
  const ran = [];
  const { runJob } = createRunner({ db, runStage: async (s) => { ran.push(s.stage); return { ok: true }; }, log: silent });
  const res = await runJob(job());
  assert.equal(res.status, 'done');
  assert.deepEqual(ran, ['sales_history', 'storefront']);
  assert.equal(db.reads.find((r) => r.table === 'sync_jobs').filters['gt.created_at'], reopened,
    'only an import since the store was reopened may cancel this one');
});

await test('a worker live before the reopened_at column still imports', async () => {
  const db = fakeDb({ readError: (cols) => (cols.includes('reopened_at') ? { code: '42703', message: 'column does not exist' } : null) });
  const ran = [];
  const { runJob } = createRunner({ db, runStage: async (s) => { ran.push(s.stage); return { ok: true }; }, log: silent });
  assert.equal((await runJob(job())).status, 'done');
  assert.deepEqual(ran, ['sales_history', 'storefront']);
});

await test('a connection that cannot be read waits out a cooldown, and settles once its tries are spent', async () => {
  const readError = () => ({ code: '57014', message: 'timeout' });
  const db = fakeDb({ readError });
  const { runJob } = createRunner({ db, runStage: async () => ({ ok: true }), log: silent });
  await runJob(job());
  assert.equal(db.writes.at(-1).patch.status, 'pending');
  assert.ok(Date.parse(db.writes.at(-1).patch.lease_until) > Date.now() + 60_000, 'the same drain must not claim it again at once');
  await runJob(job({ attempts: 5 }));
  assert.equal(db.writes.at(-1).patch.status, 'error');
});

await test('redo has no connection_id, so the history check is skipped rather than matching every row', async () => {
  const db = fakeDb({ connection: { id: 'r-1', is_active: true, api_secret: 'tok', company_entity_id: 'co-1' } });
  const { runJob } = createRunner({ db, runStage: async () => ({ ok: true }), log: silent });
  await runJob(job({ integration: 'redo', connection_id: null }));
  assert.equal(db.reads.filter((r) => r.table === 'sync_jobs').length, 0);
});

// ── A job cancelled from the page while a stage runs stays cancelled ───────

await test('every terminal write is guarded on the row still being running', async () => {
  const db = fakeDb();
  const { runJob } = createRunner({ db, runStage: async () => ({ ok: true }), log: silent });
  await runJob(job());
  const terminal = db.writes.filter((w) => w.patch.status && w.patch.status !== 'running');
  assert.ok(terminal.length, 'the job must end with a status write');
  for (const w of terminal) {
    assert.deepEqual(
      w.filters.status,
      ['running'],
      `a ${w.patch.status} write with no status guard would overwrite a cancellation made while the stage ran`,
    );
  }
});

await test('all progress writes are fenced by attempt, running status and unexpired lease', async () => {
  const db = fakeDb();
  const { runJob } = createRunner({ db, runStage: async () => ({ ok: true }), log: silent });
  await runJob(job());
  const progress = db.writes.filter((w) => w.patch.stages && !w.patch.status);
  assert.ok(progress.length >= 2, 'each stage records running then its result');
  assert.deepEqual(progress[0].filters.status, ['running']);
  assert.deepEqual(progress[0].filters.attempts, [1]);
  assert.ok(progress[0].filters['gt.lease_until']);
});

await test('a stale owner cannot write progress or start another stage', async () => {
  const db = fakeDb({ lostLease: true }); let ran = 0;
  const { runJob } = createRunner({ db, runStage: async () => { ran++; return {ok:true}; }, log: silent });
  await assert.rejects(runJob(job()), /Bootstrap lease lost/);
  assert.equal(ran, 0);
});

// ── Resume, failure and the attempt cap ───────────────────────────────────

await test('a resumed job runs only the stage it still owes', async () => {
  const db = fakeDb();
  const ran = [];
  const { runJob } = createRunner({ db, runStage: async (s) => { ran.push(s.stage); return { ok: true }; }, log: silent });
  const res = await runJob(job({ stages: { sales_history: { status: 'done' } } }));
  assert.deepEqual(ran, ['storefront']);
  assert.equal(res.status, 'done');
});

await test('a failed stage does not stop the next one, and the row goes back to pending', async () => {
  const db = fakeDb();
  const ran = [];
  const { runJob } = createRunner({
    db,
    runStage: async (s) => { ran.push(s.stage); return s.stage === 'sales_history' ? { ok: false, detail: 'exit code 1' } : { ok: true }; },
    log: silent,
  });
  const res = await runJob(job({ attempts: 1 }));
  assert.deepEqual(ran, ['sales_history', 'storefront'], 'losing the order history must not cost the store its stock levels');
  assert.equal(res.status, 'pending', 'attempts remain, so the failed stage is owed again');
  assert.equal(db.writes.at(-1).patch.finished_at, undefined, 'a job that will retry is not finished');
});

await test('at the attempt cap the same job settles as partial rather than retrying for ever', async () => {
  const db = fakeDb();
  const { runJob } = createRunner({
    db,
    maxAttempts: 3,
    runStage: async (s) => (s.stage === 'sales_history' ? { ok: false, detail: 'exit code 1' } : { ok: true }),
    log: silent,
  });
  const res = await runJob(job({ attempts: 3 }));
  assert.equal(res.status, 'partial');
  assert.ok(db.writes.at(-1).patch.finished_at, 'a settled job is finished');
});

// ── A connection that went away ───────────────────────────────────────────

await test('a deleted connection cancels the job instead of erroring every quarter of an hour', async () => {
  const db = fakeDb({ connection: null });
  const { runJob } = createRunner({ db, runStage: async () => ({ ok: true }), log: silent });
  const res = await runJob(job());
  assert.equal(res.status, 'cancelled');
  assert.match(db.writes.at(-1).patch.last_error, /no longer exists/);
});

await test('a switched-off connection is cancelled too', async () => {
  const db = fakeDb({ connection: { id: 'conn-1', is_active: false, sync_enabled: true, company_entity_id: 'co-1' } });
  const { runJob } = createRunner({ db, runStage: async () => ({ ok: true }), log: silent });
  const res = await runJob(job());
  assert.equal(res.status, 'cancelled');
  assert.match(db.writes.at(-1).patch.last_error, /inactive/);
});

// ── The job's target must belong to the job's company ────────────────────

await test("the connection read is filtered by the job's company, not the id alone", async () => {
  const db = fakeDb();
  const { runJob } = createRunner({ db, runStage: async () => ({ ok: true }), log: silent });
  await runJob(job());
  const read = db.reads.find((r) => r.table === 'shopify_connections');
  // connection_id carries no foreign key, so an admin of one company can
  // insert a job of their OWN company naming another tenant's store id. The
  // company filter is what turns that into an unplannable job instead of a
  // sync of somebody else's store.
  assert.deepEqual(read.filters.company_entity_id, ['co-1']);
  assert.deepEqual(read.filters.id, ['conn-1']);
});

await test("a connection in another company reads as missing and the job is cancelled", async () => {
  // The company-filtered read returns nothing, which is this case.
  const db = fakeDb({ connection: null });
  const ran = [];
  const { runJob } = createRunner({ db, runStage: async (s) => { ran.push(s.stage); return { ok: true }; }, log: silent });
  const res = await runJob(job());
  assert.equal(res.status, 'cancelled');
  assert.deepEqual(ran, []);
  assert.match(db.writes.at(-1).patch.last_error, /does not belong to this company/);
});

await test('an ad job whose connection is a different platform is cancelled', async () => {
  const db = fakeDb({ connection: { id: 'ad-9', is_active: true, sync_enabled: true, company_entity_id: 'co-1', platform: 'ga4' } });
  const ran = [];
  const { runJob } = createRunner({ db, runStage: async (s) => { ran.push(s.stage); return { ok: true }; }, log: silent });
  const res = await runJob(job({ integration: 'meta_ads', connection_id: 'ad-9' }));
  assert.equal(res.status, 'cancelled');
  assert.deepEqual(ran, [], 'a Meta sync must not run against a GA4 connection');
  assert.match(db.writes.at(-1).patch.last_error, /is ga4, not meta_ads/);
});

// ── Every planned integration must be registered HERE, not only in the plan ──
// A plan, a queue CHECK and a browser stage table can all name an integration
// while the runner does not, and the failure is invisible from any of them:
// loadConnection answers "not found" without reading the row and runJob
// cancels the job, so a valid, active, sync-enabled connection is told it no
// longer exists. That is how Amazon shipped its first commit, and it is why
// this asserts the KPI stage actually runs.
await test('an Amazon job reaches its KPI stage rather than being cancelled as missing', async () => {
  const db = fakeDb({ connection: { id: 'ad-am', is_active: true, sync_enabled: true, company_entity_id: 'co-1', platform: 'amazon_ads' } });
  const ran = [];
  const { runJob } = createRunner({ db, runStage: async (s) => { ran.push(s.stage); return { ok: true }; }, log: silent });
  const res = await runJob(job({ integration: 'amazon_ads', connection_id: 'ad-am' }));
  assert.equal(res.status, 'done', db.writes.at(-1)?.patch?.last_error || 'the job must run');
  assert.deepEqual(ran, ['kpis']);
});

await test('an Amazon job naming another platform\'s connection is still cancelled', async () => {
  const db = fakeDb({ connection: { id: 'ad-9', is_active: true, sync_enabled: true, company_entity_id: 'co-1', platform: 'tiktok_ads' } });
  const ran = [];
  const { runJob } = createRunner({ db, runStage: async (s) => { ran.push(s.stage); return { ok: true }; }, log: silent });
  const res = await runJob(job({ integration: 'amazon_ads', connection_id: 'ad-9' }));
  assert.equal(res.status, 'cancelled');
  assert.deepEqual(ran, []);
  assert.match(db.writes.at(-1).patch.last_error, /is tiktok_ads, not amazon_ads/);
});

await test('an Amazon connection in another company reads as missing', async () => {
  const db = fakeDb({ connection: null });
  const { runJob } = createRunner({ db, runStage: async () => ({ ok: true }), log: silent });
  const res = await runJob(job({ integration: 'amazon_ads', connection_id: 'ad-am' }));
  assert.equal(res.status, 'cancelled');
  const read = db.reads.find((r) => r.table === 'ad_platform_connections');
  assert.ok(read, 'the row must actually be read');
  assert.deepEqual(read.filters.company_entity_id, ['co-1'], "the read is scoped to the job's company");
});

await test('sync switched off between queueing and draining cancels the job', async () => {
  // The cron is late often enough for this gap to be real, and running anyway
  // would override a decision somebody made in the UI.
  const db = fakeDb({ connection: { id: 'conn-1', is_active: true, sync_enabled: false, company_entity_id: 'co-1' } });
  const ran = [];
  const { runJob } = createRunner({ db, runStage: async (s) => { ran.push(s.stage); return { ok: true }; }, log: silent });
  const res = await runJob(job());
  assert.equal(res.status, 'cancelled');
  assert.deepEqual(ran, []);
  assert.match(db.writes.at(-1).patch.last_error, /switched off/);
});

// ── A stage whose prerequisite is missing ────────────────────────────────

await test('Redo without an API secret records both stages skipped and ends done', async () => {
  const db = fakeDb({ connection: { id: 'r-1', is_active: true, api_secret: null, company_entity_id: 'co-1' } });
  const ran = [];
  const { runJob } = createRunner({ db, runStage: async (s) => { ran.push(s.stage); return { ok: true }; }, log: silent });
  const res = await runJob(job({ integration: 'redo', connection_id: null }));
  assert.deepEqual(ran, [], 'a stage with no credential must not be launched');
  assert.equal(res.status, 'done');
  const last = db.writes.at(-1);
  assert.equal(last.patch.stages.returns_backfill.status, 'skipped');
  assert.match(last.patch.stages.returns_backfill.detail, /api_secret/);
});

await test('the Shopify stages are launched with the connection id and a manual run kind', async () => {
  const db = fakeDb();
  const envs = [];
  const { runJob } = createRunner({ db, runStage: async (s, env) => { envs.push(env); return { ok: true }; }, log: silent });
  await runJob(job());
  assert.equal(envs.length, 2);
  for (const env of envs) {
    assert.equal(env.SHOPIFY_ONLY_CONNECTION_ID, 'conn-1');
    // A first import is judged like a hand-dispatched backfill: a lost stage
    // must not be reported as success.
    assert.equal(env.SHOPIFY_RUN_KIND, 'manual');
  }
});

await test('contention defers immediately without burning retries or starting history', async () => {
  const connection = { id: 'conn-1', company_entity_id: 'co-1', platform: 'meta_ads', is_active: true, sync_enabled: true };
  let stages = {};
  for (let generation = 1; generation <= 6; generation++) {
    const db = fakeDb({ connection }); const ran = [];
    const runner = createRunner({ db, log: silent, maxAttempts: 5,
      runStage: async (s) => { ran.push(s.stage); return { ok: false, deferred: true, detail: 'connection busy' }; } });
    const before = Date.now();
    const out = await runner.runJob(job({ integration: 'meta_ads', attempts: generation, deferrals: generation - 1, stages }));
    assert.equal(out.status, 'pending'); assert.equal(out.deferred, true);
    assert.deepEqual(ran, ['recent_data'], 'do not start history after contention');
    const write = db.writes.at(-1);
    assert.equal(write.patch.deferrals, generation);
    assert.equal(write.patch.attempts, undefined, 'never roll back ownership generation');
    assert.deepEqual(write.filters.attempts, [generation]);
    assert.deepEqual(write.filters.status, ['running']);
    assert.ok(write.filters['gt.lease_until']);
    assert.equal(write.patch.last_error, null);
    assert.equal(write.patch.finished_at, undefined);
    const cooldown = Date.parse(write.patch.lease_until) - before;
    assert.ok(cooldown >= 15 * 60_000 && cooldown < 15 * 60_000 + 2000);
    stages = write.patch.stages;
    assert.equal(stages.recent_data.status, 'pending');
    assert.equal(stages.history, undefined);
  }
  const db = fakeDb({ connection }); const ran = [];
  const runner = createRunner({ db, log: silent, runStage: async (s) => { ran.push(s.stage); return {ok:true}; } });
  const out = await runner.runJob(job({integration:'meta_ads', attempts:7, deferrals:6, stages}));
  assert.equal(out.status, 'done');
  assert.deepEqual(ran, ['recent_data', 'history']);
});

await test('history contention preserves recent stage and resumes history only', async () => {
  const connection = { id: 'conn-1', company_entity_id: 'co-1', platform: 'meta_ads', is_active: true, sync_enabled: true };
  const db = fakeDb({connection});
  const initial = {recent_data: {status:'done', detail:'3s'}};
  const runner = createRunner({db, log:silent, runStage:async()=>({deferred:true, detail:'busy'})});
  await runner.runJob(job({integration:'meta_ads', stages:initial}));
  const stages = db.writes.at(-1).patch.stages;
  assert.deepEqual(stages.recent_data,initial.recent_data);
  const ran=[]; const nextDb=fakeDb({connection});
  const next=createRunner({db:nextDb,log:silent,runStage:async(s)=>{ran.push(s.stage);return {ok:true};}});
  assert.equal((await next.runJob(job({integration:'meta_ads',attempts:2,deferrals:1,stages}))).status,'done');
  assert.deepEqual(ran,['history']);
});

await test('a failed stage followed by contention keeps the failure and spends the attempt', async () => {
  // The combination neither existing test covers: recent_data fails against
  // the provider, the scheduled sync then takes the connection's lease, and
  // history defers. Forgiving the whole claim would clear the recent_data
  // reason AND cancel out the attempt -- and because the SQL claim gate and
  // the settlement both read `attempts - deferrals`, a stage that fails every
  // time while a scheduled sync keeps taking the lease would retry for ever.
  const connection = { id: 'conn-1', company_entity_id: 'co-1', platform: 'meta_ads', is_active: true, sync_enabled: true };
  const failThenDefer = async (s) => (s.stage === 'recent_data'
    ? { ok: false, detail: 'Meta insights -> 500' }
    : { ok: false, deferred: true, detail: 'connection busy' });

  let stages = {};
  for (let attempt = 1; attempt <= 4; attempt++) {
    const db = fakeDb({ connection }); const ran = [];
    const runner = createRunner({ db, log: silent, maxAttempts: 5,
      runStage: async (s) => { ran.push(s.stage); return failThenDefer(s); } });
    const out = await runner.runJob(job({ integration: 'meta_ads', attempts: attempt, deferrals: 0, stages }));
    assert.deepEqual(ran, ['recent_data', 'history'], 'the deferral comes from the LATER stage');
    assert.equal(out.status, 'pending', `attempt ${attempt} still has attempts left`);
    const patch = db.writes.at(-1).patch;
    assert.equal(patch.deferrals, undefined, `attempt ${attempt}: a claim with a real failure is not forgiven`);
    assert.notEqual(patch.last_error, null, `attempt ${attempt}: the failure's reason is kept`);
    assert.equal(patch.finished_at, undefined);
    stages = patch.stages;
    assert.equal(stages.recent_data.status, 'error', 'the failure stands');
    assert.equal(stages.history.status, 'pending', 'the deferred stage is still owed');
  }

  // The final allowed attempt: with the budget spent it settles instead of
  // looping, and it settles as the failure it is.
  const db = fakeDb({ connection }); const ran = [];
  const runner = createRunner({ db, log: silent, maxAttempts: 5,
    runStage: async (s) => { ran.push(s.stage); return failThenDefer(s); } });
  const out = await runner.runJob(job({ integration: 'meta_ads', attempts: 5, deferrals: 0, stages }));
  assert.equal(out.status, 'error', 'at the ceiling it settles rather than retrying for ever');
  const patch = db.writes.at(-1).patch;
  assert.equal(patch.lease_until, null);
  assert.ok(patch.finished_at);
  assert.equal(patch.deferrals, undefined);

  // And contention with NO failed stage is still forgiven, as before.
  const clean = fakeDb({ connection });
  const forgiving = createRunner({ db: clean, log: silent, maxAttempts: 5,
    runStage: async () => ({ ok: false, deferred: true, detail: 'connection busy' }) });
  const ok = await forgiving.runJob(job({ integration: 'meta_ads', attempts: 3, deferrals: 2, stages: {} }));
  assert.equal(ok.deferred, true);
  assert.equal(clean.writes.at(-1).patch.deferrals, 3, 'contention alone still costs no retry');
  assert.equal(clean.writes.at(-1).patch.last_error, null);
});

await test('an error inherited from an earlier attempt does not make a waiting claim pay', async () => {
  // The row carries both Meta stages in error from a previous attempt. This
  // claim re-runs recent_data, which only hits contention: nothing was tried
  // against the provider, so it must still be free -- even though history,
  // untouched so far, still holds its old error.
  const connection = { id: 'conn-1', company_entity_id: 'co-1', platform: 'meta_ads', is_active: true, sync_enabled: true };
  let stages = { recent_data: { status: 'error', detail: 'Meta insights -> 500' },
                 history: { status: 'error', detail: 'Meta insights -> 500' } };
  for (let attempt = 2; attempt <= 5; attempt++) {
    const db = fakeDb({ connection }); const ran = [];
    const runner = createRunner({ db, log: silent, maxAttempts: 5,
      runStage: async (s) => { ran.push(s.stage); return { ok: false, deferred: true, detail: 'connection busy' }; } });
    const out = await runner.runJob(job({ integration: 'meta_ads', attempts: attempt, deferrals: attempt - 1, stages }));
    assert.deepEqual(ran, ['recent_data'], 'contention stops before history');
    assert.equal(out.deferred, true, `attempt ${attempt}: waiting is still waiting`);
    const patch = db.writes.at(-1).patch;
    assert.equal(patch.deferrals, attempt, 'the deferral is counted, so the attempt costs nothing');
    assert.equal(patch.last_error, null);
    assert.equal(patch.finished_at, undefined, 'a waiting claim never settles the job');
    stages = patch.stages;
    assert.equal(stages.history.status, 'error', 'the checkpointed error is preserved, not cleared');
  }
  // And when the contention finally lifts, both owed stages run.
  const db = fakeDb({ connection }); const ran = [];
  const runner = createRunner({ db, log: silent, maxAttempts: 5,
    runStage: async (s) => { ran.push(s.stage); return { ok: true }; } });
  assert.equal((await runner.runJob(job({ integration: 'meta_ads', attempts: 6, deferrals: 5, stages }))).status, 'done');
  assert.deepEqual(ran, ['recent_data', 'history'], 'history was still owed the whole time');
});

await test('ordinary failure cooldown uses real attempts minus deferrals', async () => {
  for (const [attempts, deferrals, expected] of [[7,6,'pending'],[11,6,'error']]) {
    const db=fakeDb(); const before=Date.now();
    const runner=createRunner({db,log:silent,maxAttempts:5,runStage:async()=>({ok:false,detail:'temporary outage'})});
    const out=await runner.runJob(job({attempts,deferrals}));
    assert.equal(out.status,expected);
    const patch=db.writes.at(-1).patch;
    if(expected==='pending') {
      assert.ok(Date.parse(patch.lease_until)-before>=15*60_000);
      assert.equal(patch.finished_at,undefined);
    } else assert.equal(patch.lease_until,null);
    assert.equal(patch.deferrals,undefined,'real failure does not become a deferral');
  }
});

// ── Live progress, and a stage that imported nothing ───────────────────────

await test('a stage announces its place in the plan BEFORE it runs', async () => {
  const db = fakeDb();
  const envs = [];
  const { runJob } = createRunner({
    db,
    runStage: async (_s, env) => { envs.push(env); return { ok: true }; },
    log: silent,
  });
  await runJob(job());
  const envSeen = envs[0];
  const first = db.writes.find((w) => w.patch.progress?.stage === 'sales_history');
  assert.ok(first, 'the page must be able to draw a bar before a provider has reported anything');
  assert.equal(first.patch.progress.stage_index, 1);
  assert.equal(first.patch.progress.stage_count, 2, 'Shopify has two stages');
  assert.ok(first.patch.progress.started_at, 'elapsed time needs a start');
  // And the child is told which job and attempt to report against, or it
  // reports nothing at all -- which is what keeps the nightly unaffected.
  assert.equal(envSeen.SILO_BOOTSTRAP_JOB_ID, 'job-1');
  assert.equal(envSeen.SILO_BOOTSTRAP_ATTEMPT, '1');
  assert.equal(envSeen.SILO_BOOTSTRAP_STAGE, 'sales_history');
  assert.equal(envSeen.SILO_BOOTSTRAP_STAGE_INDEX, '1');
  // Each stage reports as itself, so a bar cannot credit one stage's count to
  // another.
  assert.equal(envs[1].SILO_BOOTSTRAP_STAGE, 'storefront');
  assert.equal(envs[1].SILO_BOOTSTRAP_STAGE_INDEX, '2');
  // The stage's own env survives alongside it.
  assert.equal(envSeen.SHOPIFY_ONLY_CONNECTION_ID, 'conn-1');
});

await test('the Shopify history probe reports the windows the store has actually committed', async () => {
  const db = fakeDb({
    connection: {
      id: 'conn-1', is_active: true, sync_enabled: true, company_entity_id: 'co-1',
      meta: { history_backfill: { windows_done: 7, windows_total: 25, orders_total: 48210 } },
    },
  });
  const probe = STAGE_PROBES['shopify:sales_history'];
  assert.ok(probe, 'the long stage must have a probe, or "stage 1 of 2" is all a two-hour import ever says');
  const out = await probe(db, job());
  assert.equal(out.done, 7);
  assert.equal(out.total, 25);
  assert.match(out.note, /48,210 orders/);
  const read = db.reads.find((r) => r.table === 'shopify_connections');
  // The company filter is the tenant boundary on every read of this path.
  assert.deepEqual(read.filters.company_entity_id, ['co-1']);
});

await test('a store that has not planned its windows yet reports nothing rather than zero of zero', async () => {
  const db = fakeDb({ connection: { id: 'conn-1', company_entity_id: 'co-1', meta: {} } });
  assert.equal(await STAGE_PROBES['shopify:sales_history'](db, job()), null);
});

await test('a stage that found the provider unconfigured is SKIPPED with its reason, never done', async () => {
  const db = fakeDb({
    connection: {
      id: 'conn-1', platform: 'amazon_ads', is_active: true, sync_enabled: true, company_entity_id: 'co-1',
    },
  });
  const { runJob } = createRunner({
    db,
    // What scripts/ad-platforms-sync.mjs exit code 76 becomes: it ran, and
    // imported nothing, because the server has no credentials for it. On
    // 2026-12-04 this exited 0 and Amazon's first sync was recorded complete
    // over an empty table.
    runStage: async () => ({ ok: false, skipped: true, detail: 'nothing was imported — this provider is not configured on the server' }),
    log: silent,
  });
  const res = await runJob(job({ integration: 'amazon_ads' }));
  const last = db.writes.at(-1);
  assert.equal(res.status, 'done', 'a missing credential is a configuration state, not five retries');
  const stage = last.patch.stages.kpis;
  assert.equal(stage.status, 'skipped');
  assert.match(stage.detail, /not configured on the server/);
  assert.equal(last.patch.last_error, null);
});

await test('a settled job stops claiming to be importing', async () => {
  const db = fakeDb();
  const { runJob } = createRunner({ db, runStage: async () => ({ ok: true }), log: silent });
  await runJob(job());
  const last = db.writes.at(-1);
  assert.deepEqual(last.patch.progress, {}, 'a stale running line outliving its import reads as stuck');
});

console.log(`\n${count - failures}/${count} passed`);
if (failures) process.exit(1);
