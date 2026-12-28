// Workflow logs carry what happened, never an amount of money.
// PUBLIC_LOG_MUTATION=helper lets amounts through; the suite must then fail.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { logJson as real } from '../lib/public-log.mjs';
import { runCommissions } from '../lib/affiliate-commissions-core.mjs';

const logJson = process.env.PUBLIC_LOG_MUTATION === 'helper' ? JSON.stringify : real;
const out = JSON.parse(logJson({ day: '2026-03-02', orders: 4, reused: 1, net_cents: 101, total_cents: 102, status: 'success',
  nested: { net_amount_cents: 103, rows: [{ total_revenue: 104, orders_changed: 2, spend: '105.00' }] } }));
assert.deepEqual(out, { day: '2026-03-02', orders: 4, reused: 1, status: 'success', nested: { rows: [{ orders_changed: 2 }] } });

// The commission run, end to end on a stub database that answers with an amount.
const lines = [];
const table = { select: () => table, in: () => table, eq: () => table, order: () => table, limit: () => table, insert: async row => { saved.push(row); return { error: null }; },
  then: done => done({ data: [{ id: 'p1', company_entity_id: 'c1', name: 'P', status: 'active' }], error: null }) };
const saved = [];
await runCommissions({ supabase: { from: () => table, rpc: async () => ({ data: { net_amount_cents: 987654, entries_accrued: 3, rows_written: 3 }, error: null }) },
  source: 'shopify_sync', log: l => lines.push(l) });
assert.ok(lines.some(l => l.includes('"entries_accrued":3')), 'the line still says what happened');
assert.ok(!lines.join('\n').includes('987654'), 'and not how much');
assert.ok(JSON.stringify(saved).includes('987654'), 'the amount stays in the stored job record');

// The attribution run is a script with no exports, so its two result shapes are held here.
const sync = await readFile(new URL('../shopify-attribution-sync.mjs', import.meta.url), 'utf8');
assert.ok(sync.includes("console.log(logJson({...result,status:'success'}))"));
assert.ok(!/JSON\.stringify\(\{\.\.\.result/.test(sync), 'the day result is never logged whole');
console.log('public log: ok');
