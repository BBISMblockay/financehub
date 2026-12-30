// The figures and weekdays in an answer, against what was looked up. Every
// figure here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as F from './figures-lib.mjs';
import { renderQueryResult, QUERY_ROW_CAP } from './evidence-scope.mjs';

const week = (start, net, units) => net.map((n, i) => ({ day_date: `${start}-${String(i + 7).padStart(2, '0')}`, net_sales: n, units_sold: units[i] }));
const NOW = week('2031-03', [2410.5, 1980.25, 1705.1, 1522.4, 4890.75, 4911.2, 1604.8], [310, 295, 188, 141, 652, 709, 193]);
const THEN = week('2030-03', [3512.4, 2975.6, 2610.9, 2288.15, 3402.7, 3395.3, 3010.45], [418, 389, 352, 301, 387, 449, 398]);
// The shape of a real report: two sums made apart, then joined by day.
const REPORT = `with sales as materialized (
 select day_date, sum(total_net_sales) net_sales, sum(total_quantity_sold)::bigint units_sold from silo_sales_day_v where day_date between date '2031-03-07' and date '2031-03-13' group by 1
), ord as materialized (
 select day_date, sum(orders)::bigint orders from silo_orders_day_v where not is_cancelled group by 1
)
select coalesce(s.day_date,o.day_date) day_date, round(s.net_sales,2) net_sales,s.units_sold,o.orders
from sales s full join ord o using(day_date) order by 1`;
const results = [NOW, THEN].map((rows) => ({ sql: REPORT, rows }));
const of = (...sets) => ({ results: sets.map((rows) => ({ rows })) });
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
  assert.deepEqual(F.unmatchedFigures('Shops made $8,543 and the web $11,120, $2,577 more; all but C, $10,563.', of(byStore)), []);
  assert.deepEqual(F.unmatchedFigures('Net of refunds that is $4,100.', of([{ sales: 4600, refunds: 500 }])), []);
  assert.deepEqual(F.unmatchedFigures('It cost $4,100.25.', of([{ cost: '4100.25' }])), [], 'a number sent as text');
});

test('a follow-up is held to what was said before it, tables included', () => {
  const said = '| Store | Now | Then |\n|---|---:|---:|\n| **A** | $5,210 | $9,415 |\n| B | $3,333 | $4,010 |';
  assert.deepEqual(F.unmatchedFigures('A fell $4,205 of the $4,882 lost.', { texts: [said] }), []);
  assert.deepEqual(F.unmatchedFigures('A fell $5,205.', { texts: [said] }), ['$5,205']);
  assert.deepEqual(F.unmatchedFigures('Your 12,500 target', { texts: ['our target is 12,500 units'] }), []);
});

test('totals go with the rows, for columns that add and results that are whole', () => {
  assert.deepEqual(F.columnTotals(REPORT, THEN), { net_sales: 21195.5, units_sold: 2694 });
  assert.deepEqual(F.columnTotals('', [{ sku: '1001', order_id: 7, aov: 40, margin_pct: 3, unit_cost: 2, units: 5, note: 'a' }, { sku: '1002', order_id: 8, aov: 41, margin_pct: 4, unit_cost: 3, units: null, note: 'b' }]), { units: 5 });
  for (const none of [null, {}, [], [{ a: 1 }], [1, 2], [{ a: 'x' }, { a: 'y' }]]) assert.equal(F.columnTotals('', none), null);
  const sent = (rows) => JSON.parse(renderQueryResult('select * from sales_by_day', rows, new Map(), {}));
  assert.deepEqual(sent(THEN).column_totals, { net_sales: 21195.5, units_sold: 2694 });
  assert.ok(!('column_totals' in sent([{ a: 1 }])));
  assert.ok(!('column_totals' in sent(Array.from({ length: QUERY_ROW_CAP }, () => ({ units: 1 })))), 'a result that was cut off has no total');
});

test('what may be counted twice has no total, sent or accepted', () => {
  const none = (sql, rows, sum) => {
    assert.equal(F.columnTotals(sql, rows), null, sql);
    assert.deepEqual(F.unmatchedFigures(`It came to ${sum}.`, { results: [{ sql, rows }] }), [sum], sql);
  };
  const days = [{ day: '2031-03-01', net_sales: 1000, total_sales: 3000 }, { day: '2031-03-02', net_sales: 2000, total_sales: 3000 }];
  // The period's own total on every row, with the window in sight and without.
  none('select day, sum(net_sales) net_sales, sum(sum(net_sales)) over () total_sales from s group by 1', days, '6,000');
  assert.deepEqual(F.columnTotals('select * from daily', days), { net_sales: 3000 });
  assert.deepEqual(F.unmatchedFigures('It came to 6,000.', { results: [{ sql: 'select * from daily', rows: days }] }), ['6,000']);
  none('select day, count(distinct customer_id) customers from s group by 1', [{ day: '2031-03-01', customers: 1400 }, { day: '2031-03-02', customers: 1250 }], '2,650');
  none('select * from daily', [{ day: '2031-03-01', customers: 1400 }, { day: '2031-03-02', customers: 1250 }], '2,650');
  // A store's total beside each of its products; a total among the rows; a name on none.
  none('', [{ store: 'A', sku: 'x', store_sales: 1500 }, { store: 'A', sku: 'y', store_sales: 1500 }, { store: 'B', sku: 'x', store_sales: 2200 }, { store: 'B', sku: 'y', store_sales: 2200 }], '7,400');
  none('', [{ store: 'A', net_sales: 1500 }, { store: 'B', net_sales: 2200 }, { store: 'Total', net_sales: 3700 }], '7,400');
  none('', [{ store: 'A', net_sales: 1500 }, { store: 'B', net_sales: 2200 }, { store: null, net_sales: 3700 }], '7,400');
  none('', [{ store: 'A', net_sales: 1500 }, { store: 'B', net_sales: 2200 }, { store: 'Company', net_sales: 3700 }], '7,400');
  // An order holds several products, so orders add down days and not down products.
  none('', [{ sku: 'x', orders: 1500 }, { sku: 'y', orders: 1300 }], '2,800');
  assert.deepEqual(F.columnTotals('', [{ day: '2031-03-01', orders: 1500 }, { day: '2031-03-02', orders: 1300 }]), { orders: 2800 });
});

test('a column is judged by what it is worked out from, not by its name', () => {
  const rows = (k) => [{ store: 'A', [k]: 1100 }, { store: 'B', [k]: 2100 }];
  for (const [sql, k] of [
    ['select store, max(net_sales) as peak_sales from s group by store', 'peak_sales'],
    ['select store, round(avg(s.net_sales), 2) typical_sales from s group by store', 'typical_sales'],
    ['select store, sum(net_sales) / count(*) as sales from s group by store', 'sales'],
    ['with d as (select store, day, max(net_sales) as m from s group by 1, 2) select store, sum(m) as net_sales from d group by store', 'net_sales'],
    ['with d as (select store, max(net_sales) as net_sales from s group by 1) select * from d', 'net_sales'],
    ['select store, (select sum(net_sales) from s) as net_sales from t', 'net_sales'],
    ['select store, total_of(x) from s', 'net_sales'],
  ]) {
    assert.equal(F.columnTotals(sql, rows(k)), null, sql);
    assert.deepEqual(F.unmatchedFigures('It came to $3,200.', { results: [{ sql, rows: rows(k) }] }), ['$3,200'], sql);
    assert.deepEqual(F.unmatchedFigures('B had $2,100, $1,000 more than A.', { results: [{ sql, rows: rows(k) }] }), [], sql);
  }
  for (const sql of ['select store, sum(net_sales) as net_sales, max(day) as last_day from s group by store', 'select t.store, t.net_sales from s t', 'select * from s',
    'with x as (select store, sum(units * price)::numeric(12,2) amt from s group by 1) select x.store, coalesce(round(x.amt, 2), 0) "net_sales" from x order by 2']) assert.deepEqual(F.columnTotals(sql, rows('net_sales')), { net_sales: 3200 }, sql);
});

test('a first page has no total, sent or accepted; its rows still count', () => {
  const page = Array.from({ length: QUERY_ROW_CAP }, (_, i) => ({ sku: `s${i}`, net_sales: 1000 + i }));
  const given = { results: [{ sql: 'select sku, net_sales from s', rows: page }] };
  assert.equal(F.columnTotals('select sku, net_sales from s', page), null);
  assert.deepEqual(F.unmatchedFigures('Sales came to $1,499,500 in all.', given), ['$1,499,500']);
  assert.deepEqual(F.unmatchedFigures('The best made $1,999.', given), []);
  const whole = { results: [{ ...given.results[0], rows: page.slice(1) }] };
  assert.deepEqual(F.unmatchedFigures('Sales came to $1,498,500 in all.', whole), []);
});

test('a count is read with or without its comma; years and names are not counts', () => {
  for (const [text, want] of [['You sold 3694 units.', '3694'], ['Units fell from 3694 to 2488.', '3694'], ['| Units | 3694 |', '3694'], ['**3694** orders', '3694'], ['We sold 2031 units', '2031'], ['Total orders: 3694.', '3694'], ['**Total orders:** 3694', '3694'], ['Orders 3694', '3694'], ['- Units sold: 3694', '3694']]) assert.deepEqual(miss(text), [want], text);
  for (const ok of ['You sold 2694 units.', 'units sold in 2029', 'Sales in 2029 units', 'PO 48213 has 412 units', 'order 48213 shipped', 'order #3694', 'PO 3694 for units', 'Order: 48213 has units', 'Dec 2029 orders', 'opened at 1400']) assert.deepEqual(miss(ok), [], ok);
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
  assert.match(F.unconfirmedNote([], ['21 Dec 2025 was a Sunday, not a Monday']), /Not confirmed:\*\* 21 Dec 2025 was a Sunday/);
});

test('a change said the wrong way round is named from its own two figures', () => {
  assert.deepEqual(F.wrongDirections('Claimed conversions fell from 31 to 24, and their claimed value from $2,480 to $2,915, which is a claim.'), ['"fell from $2,480 to $2,915" is a rise, not a fall']);
  assert.deepEqual(F.wrongDirections('Sales **rose 6%, from $1.2M to $900k**.'), ['"rose from $1.2M to $900k" is a fall, not a rise']);
  assert.deepEqual(F.wrongDirections('Margin dropped from 21% in May to 34% in June.'), ['"fell from 21% in May to 34%" is a rise, not a fall']);
  for (const ok of [
    'Units rose from 504 to 537 (+6.5%), so the daily average rose about 10%, from $448.85 to $493.49.', 'fell from 28 to 22, while value went from 5 to 9', 'fell from 28 to 22, and value rose from 5 to 9',
    'Sales fell from 2024 to 2025', 'fell from 7 to 13 December', 'rose from 7 to 13 December', 'rose from 7 to 13 of December', 'rose from 21 to 113.5th', "Sales didn't fall from 52 to 71.", 'Sales didn’t fall from 52 to 71.', 'Sales never fell from 52 to 71.', 'The rank rose from 5 to 2', 'costs did not fall from 3 to 5', 'fell from 5% to 4,000', 'fell from -$200 to -$900',
    'a declining pattern after day one (day-one units ranged from 19 to 341)', 'sales fell; stores open from 9 to 17', 'spend rose even as its return moved from 4.7x to 2.1x', 'fell from 40 to 40',
  ]) assert.deepEqual(F.wrongDirections(ok), [], ok);
});
