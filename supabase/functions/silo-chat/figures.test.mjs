// The figures and weekdays in an answer, against what was looked up. Every
// figure here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as F from './figures-lib.mjs';
import { renderQueryResult, QUERY_ROW_CAP } from './evidence-scope.mjs';

const week = (start, net, units) => net.map((n, i) => ({ day_date: `${start}-${String(i + 7).padStart(2, '0')}`, net_sales: n, units_sold: units[i] }));
const NOW = week('2031-03', [2410.5, 1980.25, 1705.1, 1522.4, 4890.75, 4911.2, 1604.8], [310, 295, 188, 141, 652, 709, 193]);
const THEN = week('2030-03', [3512.4, 2975.6, 2610.9, 2288.15, 3402.7, 3395.3, 3010.45], [418, 389, 352, 301, 387, 449, 398]);
const results = [NOW, THEN];
const miss = (text, o = {}) => F.unmatchedFigures(text, { results, ...o });

test('the miss this exists for: seven days added up in the head, out by a thousand', () => {
  assert.equal(THEN.reduce((a, r) => a + r.units_sold, 0), 2694);
  assert.deepEqual(miss('Net sales were $19,025 against $21,196. Units fell from 3,694 to 2,488.'), ['3,694']);
  assert.deepEqual(miss('Net sales were $19,025 against $21,196. Units fell from 2,694 to 2,488.'), []);
});

test('what an answer may fairly say is left alone', () => {
  for (const ok of [
    '| Day | Net |\n|---|---:|\n| 7 Mar | $2,410.50 |', 'down $2,170 in all', 'Mon to Thu ran about $7,600 against $11,400', '$9,802 across the 11th and 12th',
    'about $19k against $21.2K', 'an average day was $2,718', 'every day but the 7th came to $16,614', 'Orders over 5,000 units need sign-off',
    'PO 48213 and SKU 90-1,234', 'in 2031', 'up 1,250%', 'see `limit 5,000`', 'only 412 units',
  ]) assert.deepEqual(miss(ok), [], ok);
  const byStore = [{ store: 'A', kind: 'shop', net: 5210 }, { store: 'B', kind: 'shop', net: 3333 }, { store: 'C', kind: 'web', net: 9100 }, { store: 'D', kind: 'web', net: 2020 }];
  assert.deepEqual(F.unmatchedFigures('Shops made $8,543 and the web $11,120, $2,577 more; all but C, $10,563.', { results: [byStore] }), []);
  assert.deepEqual(F.unmatchedFigures('Net of refunds that is $4,100.', { results: [[{ sales: 4600, refunds: 500 }]] }), []);
  assert.deepEqual(F.unmatchedFigures('It cost $4,100.25.', { results: [[{ cost: '4100.25' }]] }), [], 'a number sent as text');
});

test('a follow-up is held to what was said before it, tables included', () => {
  const said = '| Store | Now | Then |\n|---|---:|---:|\n| **A** | $5,210 | $9,415 |\n| B | $3,333 | $4,010 |';
  assert.deepEqual(F.unmatchedFigures('A fell $4,205 of the $4,882 lost.', { texts: [said] }), []);
  assert.deepEqual(F.unmatchedFigures('A fell $5,205.', { texts: [said] }), ['$5,205']);
  assert.deepEqual(F.unmatchedFigures('Your 12,500 target', { texts: ['our target is 12,500 units'] }), []);
});

test('totals go with the rows, for columns that add and results that are whole', () => {
  assert.deepEqual(F.columnTotals(THEN), { net_sales: 21195.5, units_sold: 2694 });
  assert.deepEqual(F.columnTotals([{ sku: '1001', order_id: 7, aov: 40, margin_pct: 3, unit_cost: 2, units: 5, note: null }, { sku: '1002', order_id: 8, aov: 41, margin_pct: 4, unit_cost: 3, units: null, note: null }]), { units: 5 });
  for (const none of [null, {}, [], [{ a: 1 }], [1, 2], [{ a: 'x' }, { a: 'y' }]]) assert.equal(F.columnTotals(none), null);
  const sent = (rows) => JSON.parse(renderQueryResult('select * from sales_by_day', rows, new Map(), {}));
  assert.deepEqual(sent(THEN).column_totals, { net_sales: 21195.5, units_sold: 2694 });
  assert.ok(!('column_totals' in sent([{ a: 1 }])));
  assert.ok(!('column_totals' in sent(Array.from({ length: QUERY_ROW_CAP }, () => ({ units: 1 })))), 'a result that was cut off has no total');
});

test('a date on the wrong weekday is named, and a right one is not', () => {
  assert.deepEqual(F.wrongWeekdays('Mon 21 – Sun 27 Dec 2026 vs Mon 21 – Sun 27 Dec 2025', 2026), ['21 Dec 2025 was a Sunday, not a Monday', '27 Dec 2025 was a Saturday, not a Sunday']);
  assert.deepEqual(F.wrongWeekdays('Tuesday, December 21, 2026', 2026), ['21 December 2026 was a Monday, not a Tuesday']);
  assert.deepEqual(F.wrongWeekdays('Tue, Dec 25', 2026), ['25 Dec 2026 was a Friday, not a Tuesday'], 'no year said, and wrong in every year it could mean');
  for (const ok of ['Mon, Dec 21', 'Thu, Dec 25', 'Monday the 21st of December 2026', 'Sunday Dec 21, 2025', 'Sat 3 of 5', 'Mon 21 to Wed 23', 'the sun may 3 times']) assert.deepEqual(F.wrongWeekdays(ok, 2026), [], ok);
});

test('what is said about it', () => {
  assert.match(F.redoNote(['3,694'], ['21 Dec 2025 was a Sunday, not a Monday']), /3,694.*21 Dec 2025 was a Sunday, not a Monday\. Write the whole answer again/);
  assert.equal(F.unconfirmedNote([]), '');
  assert.match(F.unconfirmedNote(['3,694']), /Not confirmed:\*\* 3,694/);
});
