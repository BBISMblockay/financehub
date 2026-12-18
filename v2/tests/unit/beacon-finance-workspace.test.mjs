import assert from 'node:assert/strict';
import test from 'node:test';
import { mountFinanceRead } from '../../beacon-finance-workspace.mjs';

const id = '12345678-1234-1234-1234-123456789abc';
function setup() {
  const calls = [];
  const auth = { getSession: async () => ({ data: { session: { user: { id: 'actor' } } } }) };
  let companyId = id;
  const config = { ensureActiveCompany: async () => ({ id: companyId }) };
  const builder = { select() { return this; }, eq(...args) { calls.push(args); return this; },
    maybeSingle: async () => ({ data: { amount: -11, txn_date: '2026-12-09', status: 'ok' } }) };
  const db = { auth, from: x => (calls.push(x), builder), rpc: async (name, params) => {
    calls.push([name, params]);
    return { data: [{ txn_date: '2026-12-10', source_name: 'Synthetic bank', amount: -11, batch_status: 'approved', day_gap: 1 }] };
  } };
  function node() { return { kids: [], textContent: '', setAttribute() {}, replaceChildren() { this.textContent = ''; this.kids = []; },
    appendChild(c) { this.kids.push(c); }, ownerDocument: { createElement: node } }; }
  const root = node();
  return { calls, root, options: { db, companyId: id, userId: 'actor' }, config, changeCompany: () => { companyId = 'different'; } };
}
test('month close mounts native overview, labels zero vs unresolved, and does not write', async () => {
  const f = setup();
  await mountFinanceRead(f.root, { id: 'finance_month_end', values: { period:'2026-12' } }, f.options, {
    config: f.config,
    loadOverview: async ({ period }) => ({ company: { id }, period, queues: { count: 2 }, journals: { draft: 0 } }),
  });
  const output = JSON.stringify(f.root);
  assert.ok(output.includes('Month-end readiness'));
  assert.ok(output.includes('Not verified'));
  assert.ok(output.includes('"textContent":"0"'));
  assert.deepEqual(f.calls, []);
});
test('card review reads native candidates and retains exact target, company and selected window', async () => {
  const f = setup();
  await mountFinanceRead(f.root, {id: 'finance_card_candidates', values: {transactionId: id, days: 30}}, f.options, {config:f.config});
  assert.ok(JSON.stringify(f.root).includes('Synthetic bank'));
  assert.deepEqual(f.calls, ['card_transactions', ['company_entity_id', id], ['id', id], ['card_payment_match_options', {p_transaction_id: id, p_days: 30}]]);
});
test('mixed workspace snapshot is never rendered', async () => {
  const f = setup();
  await mountFinanceRead(f.root, { id: 'finance_month_end', values: {} }, f.options, { config: f.config,
    loadOverview: async () => (f.changeCompany(), { company: { id }, period: '2026-12' }) });
  assert.ok(f.root.textContent.includes('Could not verify'));
  assert.deepEqual(f.root.kids, []);
});

test('native canvas routing claims read-only finance phrases, not matching and closing writes', async () => {
  const { readFile } = await import('node:fs/promises');
  const w = {};
  new Function('window', await readFile(new URL('../../beacon-native-work.js', import.meta.url), 'utf8'))(w);
  const route = q => w.SiloBeaconNativeWork.match(q, {});
  assert.equal(route('Check month-end readiness for 2026-12').id, 'finance_month_end');
  assert.equal(route('Find card payment candidates for ' + id + ' within 30 days').values.days, 30);
  assert.equal(route('Close month-end'), null);
  assert.equal(route('Match card payment'), null);
});
