import test from 'node:test';
import assert from 'node:assert/strict';
import { readMonthEndReview, readCardPaymentCandidates } from '../../v2/beacon-finance-reads.mjs';

const transactionId = 'b3edb49b-a8ef-4bf6-860a-fd8738efbc49';
function fixture({ company = 'A', actor = 'reader', target = { id: transactionId, amount: '-11.23', txn_date: '2026-12-10', status: 'approved' }, reply = [] } = {}) {
  const calls = [];
  const db = {
    auth: { getSession: async () => ({ data: { session: actor ? { user: { id: actor } } : null } }) },
    from(table) { calls.push(table); return this; },
    select(fields) { calls.push(fields); return this; },
    eq(key, value) { calls.push([key, value]); return this; },
    async maybeSingle() { return { data: target }; },
    async rpc(name, args) { calls.push([name, args]); return { data: reply }; }
  };
  const resolveCompany = async () => ({ id: company });
  return { db, calls, config: { ensureActiveCompany: resolveCompany }, resolveCompany, transactionId };
}

test('Month-end projects native review counts, leaves unknown counts unknown, and excludes raw financial rows', async () => {
  const f = fixture();
  const result = await readMonthEndReview({ ...f, period: '2026-12', loadOverview: async (args) => {
    assert.equal(args.db, f.db); assert.equal(args.period, '2026-12');
    return { company: { id: 'A' }, period: args.period, queues: { count: 0, needsReview: null },
      journals: { draft: 1, approved: 2, posted: 3 }, banks: { raw_private_balances: [12345] } };
  } });
  assert.equal(result.recordedBankPeriods, 0);
  assert.equal(result.bankPeriodsNeedingReview, null);
  assert.equal(result.postedJournals, 3);
  assert.ok(!('banks' in result));
  assert.match(result.note, /does not close or lock/);
});

test('Month-end does not mask a native permission error or return a mismatched model', async () => {
  const f = fixture();
  await assert.rejects(readMonthEndReview({ ...f, loadOverview: async () => { throw new Error('Finance access is required'); } }), /Finance access/);
  await assert.rejects(readMonthEndReview({ ...f, loadOverview: async () => ({ company: { id: 'B' } }) }), /Workspace changed/);
});

test('Card candidates use only exact scoped read and native options RPC, expose visible evidence, not action ids', async () => {
  const reply = [{ transaction_id: 'private-intent-id', txn_date: '2026-12-09', source_name: 'Bank',
    description: 'Payment', amount: '11.23', batch_status: 'posted', day_gap: 1, name_signal: 'other_source',
    accounting_treatment: 'not displayed', qbo_account_name: 'not displayed' }];
  const f = fixture({ reply });
  const result = await readCardPaymentCandidates({ ...f, days: 30 });
  assert.deepEqual(f.calls, ['card_transactions', 'id,amount,txn_date,status', ['company_entity_id','A'],
    ['id',transactionId], ['card_payment_match_options', { p_transaction_id: transactionId, p_days: 30 }]]);
  assert.deepEqual(result.candidates, [{ date: '2026-12-09', source: 'Bank', description: 'Payment',
    amount: 11.23, state: 'In QuickBooks', daysApart: 1, note: 'Names a different account' }]);
  assert.equal(result.resultLimitReached, false);
});

test('Invalid scope, invalid window and not-visible card stop before RPC', async () => {
  for (const f of [fixture({ actor:null }), fixture({ target:null }), fixture({ target:{ amount:1, txn_date:'2026-12-10' } })]) {
    await assert.rejects(readCardPaymentCandidates(f));
    assert.ok(!f.calls.some(call => Array.isArray(call) && call[0] === 'card_payment_match_options'));
  }
  const f = fixture();
  await assert.rejects(readCardPaymentCandidates({ ...f, days: 365 }), /7- or 30-day/);
  assert.deepEqual(f.calls, []);
});

test('Tenant change and malformed RPC response cannot become zero candidates', async () => {
  const f = fixture();
  let calls = 0;
  await assert.rejects(readCardPaymentCandidates({
    ...f, resolveCompany: async () => ({ id: ++calls === 1 ? 'A' : 'B' })
  }), /Workspace or session changed/);
  await assert.rejects(readCardPaymentCandidates(fixture({reply:null})), /Could not look/);
});
