import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';

// Exercise the orchestrator without evaluating its entry point or loading
// production credentials. Each site-specific stage gets a controlled fake.
const script = readFileSync(new URL('../shopify-sync.mjs', import.meta.url), 'utf8');
const source = script.slice(script.indexOf('async function syncInventory'), script.indexOf('async function purgeBetterReportsOverlap'))
  + script.slice(script.indexOf('async function main()'), script.indexOf('main().catch'));
const orchestrator = new Function('d', `
  const { ensureShopifyAccessToken, reportSkippedStages, ensureOrderWebhooks,
    stageEnabled, startJob, runIncrementalSales, finishJob, record,
    runInventorySnapshot, console, supabase, loadConnections,
    orderFactsHeldElsewhere, runCommissions, runOutcomeReport, process } = d;
  const BATCH_ID = 'test', DAYS_BACK = 1, SYNC_MODE = 'test', PLAN = {stages: []},
    OUTCOMES = [], STEP_ERROR = false, SKIP_SUMMARY_REFRESH = true, CHAINED_LOOKBACK_DAYS = 7;
  ${source}
  return main;
`);

for (const [name, salesFail, inventory, invFail] of [
  ['continues a scheduled snapshot after sales timeout', true, true, false],
  ['honors inventory skip on a light run', true, false, false],
  ['records two distinct failures and continues the next store', true, true, true],
  ['keeps successful sales and snapshots green', false, true, false],
]) test(name, async () => {
  const stages = [], jobs = [], snapshots = [], exits = [];
  let chained = [];
  await orchestrator({
    ensureShopifyAccessToken: async () => {}, reportSkippedStages: async () => {},
    ensureOrderWebhooks: async () => ({}),
    stageEnabled: (k) => k === 'incremental_sales' || (inventory && k === 'inventory_snapshot'),
    startJob: async (c, k) => [c.id, k],
    finishJob: async ([id, k], v) => jobs.push([id, k, v]),
    record: (c, k, v) => stages.push([c.id, k, v]),
    runIncrementalSales: async (_, c) => {
      if (c.id === 'a' && salesFail) throw new Error('statement timeout');
      return { sales_rows_upserted: 1 };
    },
    runInventorySnapshot: async (_, c) => {
      snapshots.push(c.id);
      if (c.id === 'a' && invFail) throw new Error('inventory write failed');
      return { inventory_rows_upserted: 2 };
    },
    console: { log() {}, error() {}, warn() {} }, supabase: {},
    loadConnections: async () => ['a', 'b'].map(id => ({ id, company_entity_id: id, shop_domain: `${id}.test` })),
    orderFactsHeldElsewhere: async () => ({}),
    runCommissions: async (o) => { chained = o.onlyCompanyIds; return {}; },
    runOutcomeReport: () => ({ exitCode: 0 }),
    process: { env: {}, exit: (code) => exits.push(code) },
  })();
  assert.deepEqual(snapshots, inventory ? ['a', 'b'] : []);
  assert.deepEqual(chained, salesFail ? ['b'] : ['a', 'b']);
  assert.deepEqual(exits, salesFail ? [1] : []);
  assert.deepEqual(jobs, stages);
  assert.deepEqual(jobs.filter(([id]) => id === 'a'), [
    ['a', 'incremental_sales', salesFail ? 'error' : 'success'],
    ...(inventory ? [['a', 'inventory_snapshot', invFail ? 'error' : 'success']] : []),
  ]);
});
