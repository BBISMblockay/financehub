/* Calculated measures: a formula saved on a report, right in every group,
 * filter and total.
 *
 * The trap is always the same. Margin % per row cannot be added or averaged
 * to give margin % for the month; it has to be worked out again from the two
 * sums. So most of these ask for the same measure at two different grains and
 * insist that both are the formula, not arithmetic on the other's answer. */
'use strict';
const { loadV3, PURE_MODULES } = require('../lib/load');
const { createReporter } = require('../lib/assert');

const R = createReporter('measures');
const { test, eq, has, truthy } = R;

function suite(g, { test: t = test } = {}) {
  const M = g.SiloMetrics; const C = g.SiloChart; const P = g.SiloReportParams;
  const rows = [
    { month: '2026-01-01', channel: 'Online', region: 'North', sales: 100, cost: 90, orders: 1 },
    { month: '2026-01-01', channel: 'Store', region: 'North', sales: 900, cost: 300, orders: 9 },
    { month: '2026-02-01', channel: 'Online', region: 'South', sales: 500, cost: 100, orders: 5 },
    { month: '2026-02-01', channel: 'Store', region: 'South', sales: 0, cost: 0, orders: 0 },
  ];
  const sem = { month: 'date', channel: 'category', region: 'category', sales: 'currency', cost: 'currency', orders: 'count' };
  const make = (formulas, inputs, from = rows) => M.withMeasures(from,
    Object.fromEntries(Object.entries(formulas).map(([k, f]) => [k, typeof f === 'string' ? { formula: f, semantic: 'number' } : f])),
    { columns: C.profileColumns(from), semantics: sem, inputs: inputs || {} });
  const whole = (formula, inputs) => M.aggregate(make({ m: formula }, inputs), 'm', 'number', { aggregate: 'sum' }).value;
  const near = (a, b) => eq(a === null ? null : Math.round(a * 1e6) / 1e6, b === null ? null : Math.round(b * 1e6) / 1e6);
  const margin = { margin: { formula: '(sales - cost) / sales', semantic: 'fraction' } };

  t('margin % of everything divides the sums', () => near(whole('(sales - cost) / sales'), 1010 / 1500));
  t('...and of each month divides that month\'s', () => {
    const s = C.shape(make(margin), { x_field: 'month', y_field: 'margin', sort: 'x_asc' }, { ...sem, margin: 'fraction' });
    near(s.points[0].value, 610 / 1000); near(s.points[1].value, 400 / 500);
  });
  t('a matrix works out its cells and totals the same way', () => {
    const g2 = C.grid2dOf(make(margin), { row_field: 'month', x_field: 'region', y_field: 'margin' }, { ...sem, margin: 'fraction' });
    near(g2.data[0][2], 0.61);
    const html = C.matrixHtml(make(margin), { row_field: 'channel', x_field: 'month', y_field: 'margin', totals: 'both' }, { ...sem, margin: 'fraction' });
    has(html, '67.3%'); has(html, '61%'); has(html, '68.3%');
  });
  t('a table total is the formula, not a sum of rows', () => {
    has(C.tableHtml(make(margin), { totals: true }, { ...sem, margin: 'fraction' }, {}).split('<tfoot>')[1], '67.3%');
  });
  t('a KPI shows it', () => has(C.kpiHtml(make(margin), { y_field: 'margin' }, { ...sem, margin: 'fraction' }), '67.3%'));
  t('a cut-off group\'s remainder is worked out from its rows', () => {
    const s = C.shape(make({ aov: 'sales / orders', margin: '(sales - cost) / sales' }), { x_field: 'channel', y_field: 'margin', limit: 1 }, sem);
    near(s.remainder.margin, s.points[0].label === 'Store' ? 410 / 600 : 600 / 900);
  });
  t('asking for an average still gives the formula', () => {
    near(M.aggregate(make(margin), 'margin', 'fraction', { aggregate: 'avg' }).value, 1010 / 1500);
  });

  t('sum with a filter reads only matching rows', () => near(whole('sum(sales, channel = "online")'), 600));
  t('two filters both apply', () => near(whole('sum(sales, channel = "Online", month >= "2026-02-01")'), 500));
  t('parts under different filters pool, though no single row has both', () => {
    const m = make({ mix: 'sum(sales, channel = "Online") / sum(sales, channel = "Store")' });
    eq(m.map((r) => r.mix), [null, 0, null, null]);
    near(M.aggregate(m, 'mix', 'number').value, 600 / 900);
    has(C.kpiHtml(m, { y_field: 'mix' }, sem), '0.67');
  });
  t('a chart divides each bar\'s own sums, whatever the measure is called', () => {
    const s = C.shape(make({ unit_cost: 'cost / orders' }), { x_field: 'channel', y_field: 'unit_cost' }, sem);
    eq(s.points.map((p) => [p.label, Math.round(p.value * 100) / 100]), [['Store', 33.33], ['Online', 31.67]]);
  });
  t('a measure with no value in any single row is still a number column', () => {
    const m = make({ mix: 'average(sales, channel = "Online") / average(orders, channel = "Store")' });
    eq(m.map((r) => r.mix), [null, null, null, null]);
    eq(C.profileColumns(m).find((c) => c.name === 'mix').type, 'number');
  });
  t('no matching rows is zero for a sum', () => near(whole('sum(sales, channel = "Fax")'), 0));
  t('count, average, min and max', () => {
    near(whole('count()'), 4); near(whole('count(sales, sales > 0)'), 3);
    near(whole('average(sales)'), 375); near(whole('max(sales) - min(sales)'), 900);
  });
  t('share of total ignores the grouping', () => {
    const s = C.shape(make({ share: 'sales / total(sales)' }), { x_field: 'channel', y_field: 'share', sort: 'desc' }, sem);
    near(s.points[0].value, 0.6); near(s.points[1].value, 0.4);
  });
  t('a measure can use measures, by key or by name', () => {
    const f = { profit: { formula: 'sales - cost', label: 'Gross profit', semantic: 'currency' }, pm: '[gross profit] / sales', per: 'profit / orders' };
    near(M.aggregate(make(f), 'pm', 'number').value, 1010 / 1500); near(M.aggregate(make(f), 'per', 'number').value, 1010 / 15);
  });
  t('a filter reaches through a measure', () => {
    near(M.aggregate(make({ pm: '(sales - cost) / sales', on: 'sum(pm, channel = "Online")' }), 'on', 'number').value, 410 / 600);
  });

  t('typed inputs, and a percent sign', () => {
    near(whole('orders * {{weeks}} / {{sell}}%', { weeks: '13', sell: '70' }), 15 * 13 / 0.7);
    near(whole('orders * {{weeks}}', { weeks: '' }), null);
  });
  t('dividing by zero has no value', () => { near(whole('sales / 0'), null); near(whole('1 + sales / 0'), null); });
  t('if, round and order of work', () => {
    near(whole('if(sales > 1000, 1, 2)'), 1); near(whole('if(sales <= 1000, 1, 2)'), 2);
    near(whole('round(10 / 3, 2)'), 3.33); near(whole('2 + 3 * 4 - -(1 + 1)'), 16);
    near(whole('min(orders, 3) + max(orders, 3)'), 18);
  });

  t('a filter and its opposite add back to the total, blanks included', () => {
    const part = [{ ch: 'Online', s: 10 }, { ch: 'Store', s: 5 }, { ch: null, s: 2 }, { ch: '', s: 1 }];
    const over = (f) => M.aggregate(make({ m: f }, {}, part), 'm', 'number').value;
    eq([over('sum(s, ch = "Online")'), over('sum(s, ch <> "Online")'), over('sum(s)')], [10, 8, 18]);
    eq(over('sum(s, ch <> "Online", ch <> "")'), 5);
  });

  const check = (f, extra) => M.checkFormula(f, { columns: C.profileColumns(rows), semantics: sem, measures: {}, inputs: [], ...extra });
  t('a mistake is named, never guessed at', () => {
    has(check('slaes / orders').error, 'Nothing here is called slaes');
    has(check('channel / orders').error, 'channel is not a number');
    has(check('sales +').error, 'Add a column or a number at the end'); has(check('sales orders').error, 'missing before');
    has(check('sales * {{weeks}}').error, 'Add an input called weeks');
    has(check('constructor(1)').error, 'No function called constructor');
    has(check('sales; drop').error, "Can't read"); has(check('').error, 'Add a formula');
    has(check('average(pm)', { measures: { pm: { formula: 'sales / orders' } } }).error, 'pm is a measure');
  });
  t('a loop between measures is refused', () => {
    has(check('b + 1', { key: 'a', measures: { b: { formula: 'a + 1' } } }).error, 'refers back to itself');
    has(check('a + 1', { key: 'a', measures: {} }).error, 'refers back to itself');
    eq(make({ a: 'b + 1', b: 'a + 1' })[0].a, undefined);
  });
  t('only a formula whose parts add up can fill a donut', () => {
    eq([check('sales - cost').addsUp, check('sales * 0.8').addsUp, check('sum(sales, channel = "Online")').addsUp], [true, true, true]);
    eq([check('sales / orders').addsUp, check('average(sales)').addsUp, check('sales * orders').addsUp], [false, false, false]);
    const m = make({ aov: 'sales / orders', profit: 'sales - cost' });
    truthy(!C.validateVisual('donut', m, { x_field: 'channel', y_field: 'aov' }, sem).ok);
    truthy(C.validateVisual('donut', m, { x_field: 'channel', y_field: 'profit' }, sem).ok);
  });
  t('it takes its unit from what it adds up', () => eq([check('sales - cost').semantic, check('orders * 2').semantic, check('sales / orders').semantic], ['currency', 'count', 'number']));

  t('a report with no measures gets its own rows back', () => truthy(M.withMeasures(rows, {}, {}) === rows));
  t('one written for another query of the report is left out', () => eq(Object.keys(make({ x: 'clicks / 2' })[0]).includes('x'), false));
  t('the working never shows up as a column', () => {
    eq(Object.keys(make({ x: 'sales' })[0]), Object.keys(rows[0]).concat('x'));
    truthy(!JSON.stringify(make({ x: 'sales' })).includes('defs'));
  });

  const w = (cfg, type = 'bar') => ({ id: 'w', visual_type: type, query_sql: 'select {{from}}', visual_config: cfg,
    report_parameters: [{ key: 'from', type: 'text' }, { key: 'weeks', type: 'number', default: '13' }],
    report_columns_metadata: { need: { formula: 'orders * {{weeks}}', label: 'Need' }, twice: { formula: '[Need] * 2' } } });
  t('an input shows only where a measure that reads it is drawn', () => {
    eq(P.widgetTokens(w({ y_field: 'sales' })), ['from']);
    eq(P.widgetTokens(w({ y_field: 'twice' })), ['from', 'weeks']);
    eq(P.widgetTokens(w({}, 'table')), ['from', 'weeks']);
    eq(P.mergeDeclarations([w({ y_field: 'need' })]).map((d) => [d.key, d.filters]), [['from', true], ['weeks', false]]);
  });
  t('a ratio built in the report builder pools the same way', () => {
    const B = g.SiloReportBuilder;
    const src = { relname: 't', columns: [{ name: 'sales', type: 'numeric' }, { name: 'spend', type: 'numeric' }] };
    const ratio = { calc: 'ratio', agg: 'sum', column: 'sales', agg2: 'sum', column2: 'spend', alias: 'back' };
    const both = B.metadataForMeasures(src, [{ agg: 'sum', column: 'sales', alias: 'rev' }, { agg: 'sum', column: 'spend' }, ratio]);
    eq(both.back.formula, 'rev / sum_spend');
    const r = [{ d: 'a', rev: 10, sum_spend: 1, back: 10 }, { d: 'b', rev: 10, sum_spend: 9, back: 1.1111 }];
    near(M.aggregate(make(both, {}, r), 'back', 'number', { aggregate: 'sum' }).value, 2);
    const alone = make(B.metadataForMeasures(src, [ratio]), {}, [{ d: 'a', back: 10 }, { d: 'b', back: 1 }]);
    const refused = M.aggregate(alone, 'back', 'number', { aggregate: 'sum' });
    truthy(refused.refused && refused.value === null); has(refused.note, 'sum_sales');
    eq(alone.map((x) => x.back), [10, 1]);
  });
}

suite(loadV3(PURE_MODULES));

/* Break one thing in the shipped source; at least one check above must fail. */
const MUTATIONS = [
  ['formula.js', 'b === 0 ? null : a / b', 'a / b || 0', 'division by zero'],
  ['formula.js', "evaluate(node.arg, env.all, env)", 'evaluate(node.arg, rows, env)', 'total over the group'],
  ['formula.js', 'node.where.every((c) =>', 'node.where.some((c) =>', 'filters joined with or'],
  ['formula.js', "return up(n.l) && isConstant(n.r);\n    return", "return true;\n    return", 'a ratio adds up'],
  ['formula.js', 'v === null ? null : v / 100', 'v', 'percent sign ignored'],
  ['metrics.js', 'if (measure && !PICKS_A_ROW.has(requested))', 'if (false)', 'summing a measure\'s rows'],
  ['metrics.js', "if (key && visit(key, []))", 'if (false)', 'loops allowed'],
  ['metrics.js', 'if (check.error && !own.has(key)) continue;', '', 'a broken measure becomes a column'],
  ['chart-adapter.js', 'M.isMeasure(g.rows, f) ||', '', 'chart groups summed'],
  ['chart-adapter.js', 'if (byRows) {', 'if (false) {', 'matrix totals summed'],
  ['chart-adapter.js', "if (global.SiloMetrics && global.SiloMetrics.isMeasure(rows, name)) type = 'number';", 'if (false) {}', 'all-blank measure vanishes'],
  ['report-params.js', 'Array.from(new Set(keys.concat(M.measureInputs(widget))))', 'keys', 'inputs not shown'],
  ['report-builder.js', "calc.id !== 'diff' &&", 'false &&', 'builder ratio not pooled'],
];
for (const [file, from, to, why] of MUTATIONS) {
  test(`breaking it is noticed: ${why}`, () => {
    let hit = false; let caught = 0;
    const quiet = (_n, fn) => { try { fn(); } catch (e) { caught += 1; } };
    const g = loadV3(PURE_MODULES, (src, f) => { if (f !== file || !src.includes(from)) return src; hit = true; return src.replace(from, to); });
    suite(g, { test: quiet });
    truthy(hit, 'the mutation found its line');
    truthy(caught > 0, 'some check failed');
  });
}
const r = R.summary();
process.exit(r.fail ? 1 : 0);
