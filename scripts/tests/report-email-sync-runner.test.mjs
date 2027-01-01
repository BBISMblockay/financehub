// The runner's whole path: select due -> claim -> deliver -> retry or reset.
//
// planRetry has its own unit tests in report-email-deliver.test.mjs. This
// suite exists because the failure that lost December's send was not in that
// arithmetic -- it was that NOTHING called it. The claim advanced next_run_at
// to the next month, the delivery failed, and the runner moved on. So these
// tests drive main() itself, with a fake Supabase client and a fake fetch.

import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
process.env.REPORT_EMAIL_CRON_SECRET = 'cron-secret';

const { main } = await import('../report-email-sync.mjs');

/** Enough of the PostgREST builder to record what the runner asks for. */
function fakeClient(schedules, log, afterSelect) {
  return {
    from(table) {
      const q = { table, filters: {}, payload: null, kind: 'select' };
      const self = {
        select() { return self; },
        eq(col, val) { q.filters[col] = val; return self; },
        lt(col, val) { q.filters[`lt:${col}`] = val; return self; },
        lte(col, val) { q.filters[`lte:${col}`] = val; return self; },
        not() { return self; },
        update(payload) { q.kind = 'update'; q.payload = payload; return self; },
        then(resolve) { return Promise.resolve(run()).then(resolve); },
      };
      function run() {
        log.push(q);
        if (q.kind === 'update' && table === 'report_email_schedules') {
          // The claim is a compare-and-swap on next_run_at: it wins only while
          // the stored value still matches.
          const row = schedules.find((r) => r.id === q.filters.id);
          if ('next_run_at' in q.filters && row?.next_run_at !== q.filters.next_run_at) {
            return { data: [], error: null };
          }
          if (row) Object.assign(row, q.payload);
          return { data: row ? [{ id: row.id }] : [], error: null };
        }
        if (q.kind === 'update') return { data: [], error: null };
        if (table === 'report_email_schedules') {
          const snapshot = schedules.map((r) => ({ ...r }));
          afterSelect?.();
          return { data: snapshot, error: null };
        }
        return { data: [], error: null };
      }
      return self;
    },
  };
}

// The schedule below is due 1 December. The clock is held there, or the next
// slot stops being January once the real January arrives.
mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-01T15:05:00.000Z') });

const monthly = () => ([{
  id: 'S1', name: 'Monthly export', cadence_preset: 'month_first_0700',
  timezone: 'America/Los_Angeles', next_run_at: '2026-12-01T15:00:00.000Z',
  consecutive_failures: 0,
}]);

const run = async (schedules, respond) => {
  const log = [];
  const exit = process.exit;
  let code = 0;
  process.exit = (c) => { code = c; };
  try {
    await main({ createClient: () => fakeClient(schedules, log), fetch: respond });
  } finally { process.exit = exit; }
  return { log, code };
};

await test('a failed send is re-armed, not skipped to the next month', async () => {
  const schedules = monthly();
  const { code } = await run(schedules, async () => ({
    ok: false, status: 500,
    json: async () => ({ error: 'canceling statement due to statement timeout' }),
  }));
  assert.equal(code, 1, 'the workflow still goes red');
  assert.equal(schedules[0].consecutive_failures, 1);
  const next = Date.parse(schedules[0].next_run_at);
  assert.ok(next < Date.parse('2027-01-01T00:00:00Z'),
    `a failed monthly send must not wait for January; got ${schedules[0].next_run_at}`);
  assert.ok(next > Date.now(), 'and it must be in the future, not re-run on this same pass');
});

await test('a send that goes out clears the failure streak and keeps its slot', async () => {
  const schedules = monthly();
  schedules[0].consecutive_failures = 2;
  const { code } = await run(schedules, async () => ({ ok: true, status: 200, json: async () => ({ rows: 11 }) }));
  assert.equal(code, 0);
  assert.equal(schedules[0].consecutive_failures, 0);
  assert.equal(schedules[0].next_run_at, '2027-01-01T15:00:00.000Z',
    'a successful send keeps the natural next slot the claim wrote');
});

await test('retries are spent, and the schedule then waits for its own slot', async () => {
  const schedules = monthly();
  schedules[0].consecutive_failures = 3;
  await run(schedules, async () => ({ ok: false, status: 500, json: async () => ({ error: 'boom' }) }));
  assert.equal(schedules[0].consecutive_failures, 4);
  assert.equal(schedules[0].next_run_at, '2027-01-01T15:00:00.000Z',
    'with retries spent the claimed slot stands rather than retrying for ever');
});

await test('a row another run already claimed is not delivered twice', async () => {
  const schedules = monthly();
  const log = [];
  let calls = 0;
  const client = fakeClient(schedules, log, () => {
    // The other run wins the swap in the gap between this run's select and
    // its own claim, which is the race the compare-and-swap exists for.
    schedules[0].next_run_at = '2027-01-01T15:00:00.000Z';
  });
  await main({
    createClient: () => client,
    fetch: async () => { calls += 1; return { ok: true, status: 200, json: async () => ({}) }; },
  });
  assert.equal(calls, 0, 'losing the compare-and-swap means another run owns this slot');
  assert.equal(schedules[0].consecutive_failures, 0, 'and a slot we never owned is not our failure');
});

await test('a run left mid-flight is closed as a failure by the next pass', async () => {
  const schedules = [];
  const log = [];
  await main({ createClient: () => fakeClient(schedules, log), fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }) });
  const sweep = log.find((q) => q.table === 'report_email_runs' && q.kind === 'update');
  assert.ok(sweep, 'every pass closes runs that never finished');
  assert.equal(sweep.filters.status, 'running');
  assert.equal(sweep.payload.status, 'failed');
  assert.ok(sweep.filters['lt:started_at'], 'and only ones old enough to be dead');
});
