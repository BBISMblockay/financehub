/* Batch 2: totals, column selection, chart options.
 *
 * The rule under test throughout is the same one the rest of v3 follows:
 * refuse to state something the data does not support. A total of a rate is
 * not a smaller number, it is a wrong one, so it is blank. */
'use strict';
const { loadV3, PURE_MODULES } = require('../lib/load');
const { createReporter } = require('../lib/assert');

const g = loadV3(PURE_MODULES);
const C = g.SiloChart;
const R = createReporter('totals-columns');
const { test, eq, has, not, truthy } = R;

const SALES = [
  { product_title: 'Tee', net_sales: 100, units: 4, conversion_rate: 0.5 },
  { product_title: 'Shorts', net_sales: 250, units: 6, conversion_rate: 0.3 },
];
const SEM = { net_sales: 'currency', units: 'count', conversion_rate: 'percent',
              product_title: 'category' };

// ── Totals on a table ─────────────────────────────────────────────────
console.log('\n── table totals ──');
test('no totals unless asked', () =>
  not(C.tableHtml(SALES, {}, SEM), 'dw-total-row'));
test('currency and counts are summed', () => {
  const html = C.tableHtml(SALES, { totals: 'row' }, SEM);
  has(html, 'dw-total-row');
  has(html, '$350');
  has(html, '>10<');
});
test('a RATE is left blank, not summed or averaged', () => {
  const html = C.tableHtml(SALES, { totals: 'row' }, SEM);
  not(html, '80%');      // 0.5 + 0.3 summed
  not(html, '40%');      // averaged
});
test('the first column is labelled Total, not summed', () =>
  has(C.tableHtml(SALES, { totals: 'row' }, SEM), 'dw-total-label">Total<'));
test('a negative total is coloured like any other negative', () =>
  has(C.tableHtml([{ a: 'x', v: -5 }, { a: 'y', v: -3 }], { totals: 'row' }, { v: 'currency' }),
      'dw-num dw-neg'));
test('a truncated table SAYS the total covers only what is shown', () => {
  const many = Array.from({ length: 10 }, (_, i) => ({ a: 'r' + i, v: 1 }));
  has(C.tableHtml(many, { totals: 'row', limit: 3 }, { v: 'currency' }),
      'the total covers the rows shown');
});

// ── Column selection ──────────────────────────────────────────────────
console.log('\n── columns ──');
test('with no config every column shows, in query order', () => {
  const html = C.tableHtml(SALES, {}, SEM);
  truthy(html.indexOf('Product Title') < html.indexOf('Net Sales'), 'query order lost');
  has(html, 'Conversion Rate');
});
test('a column list HIDES the rest', () => {
  const html = C.tableHtml(SALES, { columns: ['product_title', 'net_sales'] }, SEM);
  has(html, 'Product Title');
  not(html, 'Conversion Rate');
});
test('the list also REORDERS', () => {
  const html = C.tableHtml(SALES, { columns: ['net_sales', 'product_title'] }, SEM);
  truthy(html.indexOf('Net Sales') < html.indexOf('Product Title'), 'not reordered');
});
test('a column the query no longer returns drops out rather than rendering blank', () => {
  const html = C.tableHtml(SALES, { columns: ['net_sales', 'gone_away'] }, SEM);
  has(html, 'Net Sales');
  not(html, 'Gone Away');
});
test('an empty list is ignored, not treated as "hide everything"', () =>
  has(C.tableHtml(SALES, { columns: [] }, SEM), 'Product Title'));

// ── Matrix totals ─────────────────────────────────────────────────────
console.log('\n── matrix totals ──');
const M = [
  { m: 'Jan', l: 'Income', v: 100 }, { m: 'Feb', l: 'Income', v: 200 },
  { m: 'Jan', l: 'Costs', v: 40 },   { m: 'Feb', l: 'Costs', v: 60 },
];
const MC = { row_field: 'l', x_field: 'm', y_field: 'v', aggregate: 'none' };

test('a total COLUMN sums across each row', () => {
  const html = C.matrixHtml(M, { ...MC, totals: 'column' }, { v: 'currency' });
  has(html, '$300');   // Income across Jan+Feb
  has(html, '$100');   // Costs across Jan+Feb
});
test('a total ROW sums down each column', () => {
  const html = C.matrixHtml(M, { ...MC, totals: 'row' }, { v: 'currency' });
  has(html, 'dw-total-row');
  has(html, '$140');   // Jan down
  has(html, '$260');   // Feb down
});
test('both gives a grand total in the corner', () => {
  const html = C.matrixHtml(M, { ...MC, totals: 'both' }, { v: 'currency' });
  has(html, '$400');
});
test('totals are REFUSED for a rate, and the tile says why', () => {
  const html = C.matrixHtml(M, { ...MC, totals: 'both' }, { v: 'percent' });
  not(html, 'dw-total-row');
  has(html, 'summing a rate is not meaningful');
});
test('no totals config means no totals markup at all', () =>
  not(C.matrixHtml(M, MC, { v: 'currency' }), 'dw-total'));

// ── Chart options ─────────────────────────────────────────────────────
console.log('\n── chart options ──');
const CHART = [{ platform: 'meta', spend: 100, clicks: 20 },
                { platform: 'google', spend: 80, clicks: 15 }];

const optionOf = (cfg) => {
  const shaped = C.shape(CHART, cfg, { spend: 'currency', clicks: 'count' });
  return C.optionFor(cfg.visual || 'bar', shaped, cfg);
};

// Values ON the marks is now the DEFAULT for a short single series: at two
// or ten bars the number is the point of the chart, and making the reader
// estimate a bar against a gridline is the habit the Beacon chart theme
// removes. The threshold is BeaconChartTheme.MARKS.valueLabelMax.
test('a short single series prints its values on the marks', () => {
  const o = optionOf({ x_field: 'platform', y_field: 'spend' });
  truthy(o.series.some((sr) => sr.label && sr.label.show === true), 'no labels on a two-bar chart');
});
test('an author can still turn them off under the threshold', () => {
  const o = optionOf({ x_field: 'platform', y_field: 'spend', show_values: false });
  truthy(o.series.every((sr) => !sr.label || sr.label.show === false), 'show_values:false ignored');
});
test('past the threshold they are off again unless asked for', () => {
  const many = Array.from({ length: 18 }, (_, i) => ({ platform: 'p' + i, spend: i }));
  const shaped = C.shape(many, { x_field: 'platform', y_field: 'spend', limit: 0 }, { spend: 'currency' });
  const o = C.optionFor('bar', shaped, { limit: 0 });
  truthy(o.series.every((sr) => !sr.label || sr.label.show === false), 'labels on an 18-bar chart');
});
test('show_values turns them on', () => {
  const o = optionOf({ x_field: 'platform', y_field: 'spend', show_values: true });
  truthy(o.series.some((sr) => sr.label && sr.label.show === true), 'labels not shown');
});
test('value labels are suppressed on a long series, where they would collide', () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ platform: 'p' + i, spend: i }));
  const shaped = C.shape(many, { x_field: 'platform', y_field: 'spend', limit: 0 }, { spend: 'currency' });
  const o = C.optionFor('bar', shaped, { show_values: true, limit: 0 });
  truthy(o.series.every((sr) => !sr.label || sr.label.show === false), 'labels not suppressed');
});
test('stacking is off by default', () => {
  const o = optionOf({ x_field: 'platform', measures: ['spend'], y_field: 'spend' });
  truthy(o.series.every((sr) => !sr.stack), 'stacked by default');
});
test('stacked bars stack when every series shares a semantic', () => {
  const rows = [{ p: 'a', x: 1, y: 2 }, { p: 'b', x: 3, y: 4 }];
  const shaped = C.shape(rows, { x_field: 'p', measures: ['x', 'y'], y_field: 'x' },
    { x: 'currency', y: 'currency' });
  const o = C.optionFor('bar', shaped, { stacked: true });
  truthy(o.series.every((sr) => sr.stack === 'total'), 'not stacked');
});
test('MIXED semantics refuse to stack — dollars on a ratio is a number that does not exist', () => {
  const rows = [{ p: 'a', spend: 1, roas: 2 }, { p: 'b', spend: 3, roas: 4 }];
  const shaped = C.shape(rows, { x_field: 'p', measures: ['spend', 'roas'], y_field: 'spend' },
    { spend: 'currency', roas: 'number' });
  const o = C.optionFor('bar', shaped, { stacked: true });
  truthy(o.series.every((sr) => !sr.stack), 'stacked across different semantics');
});
test('a LINE chart never stacks, even when asked', () => {
  const rows = [{ p: 'a', x: 1, y: 2 }, { p: 'b', x: 3, y: 4 }];
  const shaped = C.shape(rows, { x_field: 'p', measures: ['x', 'y'], y_field: 'x' },
    { x: 'currency', y: 'currency' });
  const o = C.optionFor('line', shaped, { stacked: true });
  truthy(o.series.every((sr) => !sr.stack), 'a stacked line is an area chart nobody asked for');
});

// ── A stacked ranking ─────────────────────────────────────────────────
console.log('\n── stacked ranking ──');
const PIECES = ['shared', 'own', 'other'];
const PSEM = { shared: 'currency', own: 'currency', other: 'currency' };
// The longest bar on the chart is made almost entirely of its SECOND piece.
const ADS = [
  { item: 'Shared one', shared: 900, own: 0, other: 10 },
  { item: 'Shared two', shared: 800, own: 0, other: 5 },
  { item: 'Shared three', shared: 700, own: 0, other: 400 },
  { item: 'Own only, by far the biggest', shared: 2, own: 5000, other: 0 },
];
const stackCfg = { x_field: 'item', y_field: 'shared', measures: PIECES, sort: 'desc', stacked: true };
const names = (s) => s.points.map((p) => p.label);
test('a stacked bar is ranked and cut by its total, not its first piece', () => {
  const { shaped } = C.shapeFor('bar', ADS, { ...stackCfg, limit: 2 }, PSEM);
  eq(names(shaped).join('|'), 'Own only, by far the biggest|Shared three');
});
test('smallest first uses the total too', () =>
  eq(names(C.shapeFor('bar', ADS, { ...stackCfg, sort: 'asc' }, PSEM).shaped)[0], 'Shared two'));
test('pieces of both signs rank by what they come to, and the chart says so', () => {
  const rows = [{ item: 'Mostly returned', shared: 100, own: -99 }, { item: 'Kept', shared: 20, own: 0 }];
  const two = { ...stackCfg, measures: ['shared', 'own'], limit: 1 };
  const { shaped } = C.shapeFor('bar', rows, two, PSEM);
  eq(names(shaped).join('|'), 'Kept');
  eq(shaped.rankedByTotal, true);
  eq(C.shapeFor('bar', rows, { ...two, stacked: undefined }, PSEM).shaped.rankedByTotal, false);
  eq(C.shapeFor('bar', rows, { ...two, sort: 'none' }, PSEM).shaped.rankedByTotal, false);
});
test('side by side bars, and a line, still rank by the first measure', () => {
  eq(names(C.shapeFor('bar', ADS, { ...stackCfg, stacked: undefined }, PSEM).shaped)[0], 'Shared one');
  eq(names(C.shapeFor('line', ADS, stackCfg, PSEM).shaped)[0], 'Shared one');
});
test('mixed kinds do not stack, so they still rank by the first measure', () =>
  eq(names(C.shapeFor('bar', ADS, stackCfg, { ...PSEM, other: 'ratio' }).shaped)[0], 'Shared one'));
test('a small piece stays in the stack instead of becoming a line', () => {
  const rows = [1, 2, 3].map((i) => ({ item: `i${i}`, shared: 9000 * i, own: 3 * i, other: 100 * i }));
  const { cfg, shaped } = C.shapeFor('bar', rows, stackCfg, PSEM);
  const o = C.optionFor('bar', shaped, cfg);
  truthy(o.series.every((sr) => sr.type === 'bar' && sr.stack === 'total'), 'a piece left the stack');
  const loose = C.shapeFor('bar', rows, { ...stackCfg, stacked: undefined }, PSEM).shaped;
  truthy(loose.hasSecondAxis, 'side by side, a far smaller measure still gets its own axis');
});
test('a piece named as a line is not part of the length', () => {
  const { shaped } = C.shapeFor('bar', ADS, { ...stackCfg, line_measures: ['own'] }, PSEM);
  eq(names(shaped)[0], 'Shared three');
});
test('a stacked ranking over long names puts them beside the bars', () => {
  const { cfg, shaped } = C.shapeFor('bar', ADS, stackCfg, PSEM);
  const o = C.optionFor('bar', shaped, cfg);
  eq(o.yAxis.type, 'category');
  eq(o.yAxis.data[o.yAxis.data.length - 1], 'Own only, by far the biggest');
});
test('every bar is named while its row has room, and not after', () => {
  const { cfg, shaped } = C.shapeFor('bar', ADS, stackCfg, PSEM);
  const at = (hostHeight) => C.optionFor('bar', shaped, { ...cfg, hostHeight, hostWidth: 900 }).yAxis.axisLabel;
  eq(at(200).interval, 0);
  eq(at(80).interval, undefined);
  eq(at(80).hideOverlap, true);
  eq(at(200).formatter('Own only, by far the biggest'), 'Own only, by far the biggest');
});

const r = R.summary();
process.exit(r.fail ? 1 : 0);
