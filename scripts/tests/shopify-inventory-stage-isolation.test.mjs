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
    orderFactsHeldElsewhere, runCommissions, runOutcomeReport, process,
    runPayoutsSync, currentConnection = async (c) => c, readDemoCompanies = async () => ({ companies: new Set(), error: null }) } = d;
  const BATCH_ID = 'test', DAYS_BACK = 1, SYNC_MODE = 'test', PLAN = {stages: []},
    OUTCOMES = [], SKIP_SUMMARY_REFRESH = true, CHAINED_LOOKBACK_DAYS = 7, ONLY_COMPANY_ID = '', ONLY_CONNECTION_ID = '';
  let STEP_ERROR = false, DEMO_COMPANIES = new Set();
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

// A step that fails without abandoning its store (payouts) has its own path to
// the exit code, and so does a stage error returned rather than thrown.
for (const [name, stage, demo, red] of [
  ["a demo store's payouts failure warns", 'payouts_sync', 'a', false],
  ["a real store's payouts failure fails the run", 'payouts_sync', 'b', true],
  ["a demo store's sales failure warns", 'incremental_sales', 'a', false],
  ["a real store's sales failure fails the run", 'incremental_sales', 'b', true],
]) test(name, async () => {
  const exits = [], out = [];
  const failing = async (_, c) => {
    if (c.id === 'a') throw new Error('refused');
    return { payouts_upserted: 0 };
  };
  await orchestrator({
    ensureShopifyAccessToken: async () => {}, reportSkippedStages: async () => {}, ensureOrderWebhooks: async () => ({}),
    stageEnabled: (k) => k === stage,
    startJob: async () => 1, finishJob: async () => {}, record() {},
    runPayoutsSync: failing, runIncrementalSales: failing,
    console: { log: (m) => out.push(m), error: (m) => out.push(m), warn() {} }, supabase: {},
    loadConnections: async () => ['a', 'b'].map((id) => ({ id, company_entity_id: id, shop_domain: `${id}.test` })),
    orderFactsHeldElsewhere: async () => ({}), runCommissions: async () => ({}), runOutcomeReport: () => ({ exitCode: 0 }),
    readDemoCompanies: async () => ({ companies: new Set([demo]), error: null }),
    process: { env: {}, exit: (code) => exits.push(code) },
  })();
  assert.deepEqual(exits, red ? [1] : []);
  assert.ok(out.some((m) => (red ? /^\[error\] a\.test.*refused/ : /^::warning title=Demo workspace store failed::a\.test.*refused/).test(m)), out.join('\n'));
});

test('an unreadable demo flag fails the run even when every store synced', async () => {
  const exits = [];
  await orchestrator({
    ensureShopifyAccessToken: async () => {}, reportSkippedStages: async () => {}, ensureOrderWebhooks: async () => ({}),
    stageEnabled: () => false, startJob: async () => 1, finishJob: async () => {}, record() {},
    console: { log() {}, warn() {}, error() {} }, supabase: {},
    loadConnections: async () => [{ id: 'a', company_entity_id: 'a', shop_domain: 'a.test' }],
    orderFactsHeldElsewhere: async () => ({}), runCommissions: async () => ({}), runOutcomeReport: () => ({ exitCode: 0 }),
    readDemoCompanies: async () => ({ companies: new Set(), error: 'permission denied' }),
    process: { env: {}, exit: (code) => exits.push(code) },
  })();
  assert.deepEqual(exits, [1]);
});

// This repository's Actions logs are public.
test("a company's no-SKU stock is stored with its run and never printed", async () => {
  const out = [], stored = [];
  const log = (...m) => out.push(m.join(' '));
  await orchestrator({
    ensureShopifyAccessToken: async () => {}, reportSkippedStages: async () => {}, ensureOrderWebhooks: async () => ({}),
    stageEnabled: (k) => k === 'inventory_snapshot',
    startJob: async () => 1, finishJob: async (_, status, payload) => stored.push(payload), record() {},
    runInventorySnapshot: async () => ({ inventory_rows_upserted: 2, no_sku_stock: { products: 3, units: 98765, value: 43210.5 } }),
    console: { log, error: log, warn: log }, supabase: {},
    loadConnections: async () => [{ id: 'a', company_entity_id: 'a', shop_domain: 'a.test' }],
    orderFactsHeldElsewhere: async () => ({}), runCommissions: async () => ({}), runOutcomeReport: () => ({ exitCode: 0 }),
    process: { env: {}, exit() {} },
  })();
  assert.equal(stored[0].no_sku_stock.units, 98765);
  assert.ok(out.some((m) => m.includes('inventory_rows_upserted')), 'the rest of the result is still printed');
  assert.ok(!/98765|43210|no_sku_stock/.test(out.join('\n')), out.join('\n'));
});
