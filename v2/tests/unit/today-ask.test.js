'use strict';
// today-ask.js, with no browser: what an answer is reduced to, and which
// picture its rows make. Everything here is a claim the page draws from.
const assert = require('node:assert/strict');
const path = require('node:path');
require(path.join(__dirname, '..', '..', 'today-ask.js'));
const A = globalThis.SiloTodayAsk;

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok  ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + e.message); } };

t('the lead is the first sentence, not a decimal point', () => {
  const s = A.split('Sales were $596,215.40 this week, 8.2% under last year. The weekend beat it.');
  assert.equal(s.lead, 'Sales were $596,215.40 this week, 8.2% under last year.');
  assert.deepEqual(s.rest, ['The weekend beat it.']);
});
t('markdown becomes plain words: no tables, bold, links or images', () => {
  const p = A.plain('**Net** is up.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n[See it](https://x.example) ![x](https://evil.example/?d=1) `code`');
  assert.ok(!/\||\*\*|\]\(|!\[|`/.test(p), p);
  assert.match(p, /Net is up\./);
  assert.match(p, /See it/);
});
t('the picture is the last statement that ran clean', () => {
  const r = A.normalise(200, { answer: 'x', queries_run: ['q1', 'q2', 'q3'], successful_query_indices: [0, 1] });
  assert.equal(A.pictureQuery(r), 'q2');
});
t('an answer with no clean statement has no picture', () => {
  assert.equal(A.pictureQuery(A.normalise(200, { answer: 'x', queries_run: ['q1'], successful_query_indices: [] })), null);
  assert.equal(A.pictureQuery(A.normalise(200, { answer: 'x', queries_run: ['q1'] })), null);
});
t('an index outside the statements is ignored', () => {
  assert.equal(A.pictureQuery(A.normalise(200, { answer: 'x', queries_run: ['q1'], successful_query_indices: [5, -1, 0.5] })), null);
});
t('a card with no id is never offered', () => {
  const r = A.normalise(200, { answer: 'x', proposed_actions: [{ title: 'no id' }, { id: 'a1' }] });
  assert.deepEqual(r.actions.map((a) => a.id), ['a1']);
});
t('a refusal keeps the server\'s words; credit and spend limits cannot be retried', () => {
  const c = A.normalise(402, { error: 'Out of credit', credit_exhausted: true });
  assert.equal(c.ok, false); assert.equal(c.error, 'Out of credit'); assert.equal(c.retryable, false);
  assert.equal(A.normalise(503, { error: 'Busy', provider_busy: true }).retryable, true);
  assert.equal(A.normalise(503, { error: 'Cap', provider_spend_limit: true }).retryable, false);
  assert.equal(A.normalise(200, { error: 'body error' }).ok, false, 'a 200 that carries an error is not an answer');
});
t('one row of numbers is figures', () => {
  assert.deepEqual(A.plan([{ orders: 925, net_sales: 50705 }]), { kind: 'figures', cols: ['orders', 'net_sales'] });
});
t('a label and a number named like last year: bars with a shadow', () => {
  const p = A.plan([{ day: '2026-12-08', net_ly: 2, net: 1 }, { day: '2026-12-09', net_ly: 3, net: 4 }]);
  assert.deepEqual(p, { kind: 'bars', label: 'day', value: 'net', compare: 'net_ly', second: null });
});
t('two ordinary numbers: two series, no comparison claimed', () => {
  const p = A.plan([{ vendor: 'A', orders: 1, units: 3 }, { vendor: 'B', orders: 2, units: 4 }]);
  assert.equal(p.compare, null); assert.equal(p.second, 'units');
});
t('anything else is a table; empty columns are left out', () => {
  const p = A.plan([{ a: 'x', b: 'y', c: 1, d: 2, e: 3, n: null }, { a: 'z', b: 'w', c: 1, d: 2, e: 3, n: null }]);
  assert.equal(p.kind, 'table'); assert.ok(!p.cols.includes('n'));
});
t('no rows is no picture', () => { assert.equal(A.plan([]).kind, 'none'); });
t('money reads as money, a null never as $0', () => {
  assert.equal(A.fmt(50705, 'net_sales'), '$50,705');
  assert.equal(A.fmt(null, 'net_sales'), '—');
  assert.equal(A.fmt('', 'amount'), '—');
});

t('positional evidence is never a KPI, and named zero is still a value', () => {
  assert.equal(A.plan([[2, 0, 2, 6]], true).kind, 'unlabeled');
  assert.equal(A.plan([{ '0': 2, '1': 0, '2': 2, '3': 6 }], true).kind, 'unlabeled');
  assert.deepEqual(A.plan([{ '0': 2, total_spend: 0 }], true), { kind: 'figures', cols: ['total_spend'] });
  for (const value of [[], {}, ' ', true]) assert.equal(A.num(value), null);
});
t('Beacon shows only explicitly labeled platform spend as a platform chart', () => {
  const rows = [{ platform: 'Meta', spend: 500, roas: 3 }, { platform: 'TikTok', spend: 0, roas: 1 }];
  assert.deepEqual(A.plan(rows, true), { kind: 'platform_spend', label: 'platform', value: 'spend' });
  assert.equal(A.plan(rows).kind, 'bars');
  assert.notEqual(A.plan([{ platform: 'A', spend: 5 }, { platform: 'A', spend: 3 }], true).kind, 'platform_spend');
  assert.notEqual(A.plan([{ platform: 'A', spend: 5 }, { platform: 'B', spend: null }], true).kind, 'platform_spend');
});

console.log(`today-ask unit: ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
