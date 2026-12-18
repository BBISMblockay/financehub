'use strict';
/* A Beacon dashboard saved from the Today canvas (v2/today-tiles.js
 * widgetConfig) must reopen on /v3/dashboard.html showing the SAME columns
 * the canvas drew. Without a named field the v3 renderer plots the first
 * numeric column and a KPI with two measures shows none, so a "Net sales"
 * chart over (day_date, orders, net_sales, net_sales_ly) would plot orders.
 * Here the saved config goes through the real v3 renderer. */
const { loadV3 } = require('../lib/load');

const MUT = process.env.TODAY_TILES_WIDGET_MUTATION || '';
const g = loadV3(['../../v2/beacon-chart-theme.js', 'report-params.js', 'field-semantics.js', 'metrics.js', 'chart-adapter.js',
  '../../v2/today-ask.js', '../../v2/today-tiles.js'],
(src, file) => (MUT === 'emptyconfig' && /today-tiles\.js$/.test(file)
  ? src.replace('  function widgetConfig(tile, rows) {', '  function widgetConfig(tile, rows) { return {};')
  : src));
const C = g.SiloChart, T = g.SiloTodayTiles;
let fails = 0;
const ok = (n, c, d) => { if (c) console.log('  ok  ' + n); else { console.log('  FAIL ' + n + (d ? ' -- ' + d : '')); fails++; } };

const daily = [
  { day_date: '2026-12-10', orders: 5, net_sales: 10000, net_sales_ly: 20000 },
  { day_date: '2026-12-11', orders: 9, net_sales: 40000, net_sales_ly: 30000 },
  { day_date: '2026-12-12', orders: 7, net_sales: 20000, net_sales_ly: 25000 },
];
const bars = { kind: 'bars', title: 'Net sales by day', value: 'net_sales', compare: 'net_sales_ly', label: 'day_date', format: 'money' };
const cfg = T.widgetConfig(bars, daily);
const shaped = C.shape(daily, cfg);
ok('chart reopens on the chosen measure, not the first numeric column',
  !!shaped && shaped.series.map((s) => s.field).join() === 'net_sales,net_sales_ly', JSON.stringify(shaped && shaped.series.map((s) => s.field)));
ok('chart keeps the query order and every point', !!shaped && shaped.points.map((p) => p.label).join() === '2026-12-10,2026-12-11,2026-12-12');
ok('chart x axis is the label column', !!shaped && shaped.xField === 'day_date', shaped && shaped.xField);

const line = T.widgetConfig({ kind: 'line', title: 'Net sales', value: 'net_sales' }, daily);
ok('a line without a comparison carries one measure', JSON.stringify(line.measures) === '["net_sales"]', JSON.stringify(line));

const kpiRows = [{ orders: 41, net_sales: 343000, net_sales_ly: 293000 }];
const kcfg = T.widgetConfig({ kind: 'kpi', title: 'Net sales · 7d', value: 'net_sales', compare: 'net_sales_ly', format: 'money' }, kpiRows);
const khtml = C.kpiHtml(kpiRows, kcfg);
ok('KPI with several measures reopens with a value, not "no measure selected"', !/no measure selected/i.test(khtml), khtml.slice(0, 120));
ok('KPI shows the chosen figure', /343/.test(khtml.replace(/<[^>]+>/g, ' ')), khtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 160));
ok('KPI compares with the chosen column', kcfg.compare_field === 'net_sales_ly', JSON.stringify(kcfg));

ok('a table needs no fields', JSON.stringify(T.widgetConfig({ kind: 'table', title: 'POs' }, [{ a: 1 }])) === '{}');
ok('a missing column is never named', T.widgetConfig({ kind: 'kpi', value: 'nope' }, kpiRows).y_field !== 'nope');

if (fails) { console.log(fails + ' failed'); process.exit(1); }
console.log('today-tiles-widget: all passed');
