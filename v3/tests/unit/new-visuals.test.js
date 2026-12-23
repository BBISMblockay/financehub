/* Treemap, range, bars in cells, column rules and the one-press layouts: the
 * arithmetic behind each, where a wrong answer would still draw. */
'use strict';
const { loadV3, PURE_MODULES } = require('../lib/load');
const { createReporter } = require('../lib/assert');

const R = createReporter('new visuals');

function suite(g, test) {
  const { eq, has, truthy } = R;
  const C = g.SiloChart;
  const rows = [
    { type: 'Tees', group: 'Adult', net_sales: 60, units_sold: 6, units_on_hand: 2 },
    { type: 'Tees', group: 'Youth', net_sales: 30, units_sold: 3, units_on_hand: 9 },
    { type: 'Caps', group: 'Adult', net_sales: 8, units_sold: 2, units_on_hand: 1 },
    { type: 'Pins', group: 'Adult', net_sales: 2, units_sold: 1, units_on_hand: 1 },
    { type: 'Returns', group: 'Adult', net_sales: -5, units_sold: 0, units_on_hand: 0 },
  ];
  const draw = (type, cfg) => C.shapeFor(type, rows, cfg, {});

  test('a treemap keeps what it cuts, and says what it cannot draw', () => {
    const s = draw('treemap', { x_field: 'type', group_field: 'group', y_field: 'net_sales', limit: 2 }).shaped;
    eq(s.total, 100); eq(s.points.length, 2); eq(s.droppedCount, 2); eq(s.notDrawn, 1);
    eq(s.groups.map((x) => [x.label, x.value]), [['Adult', 70], ['Youth', 30]]);
  });
  test('one name under two groups stays two boxes', () => {
    const s = draw('treemap', { x_field: 'type', group_field: 'group', y_field: 'net_sales', limit: 0 }).shaped;
    eq(s.points.filter((p) => p.label === 'Tees').length, 2);
  });
  test('a treemap refuses a rate', () => {
    truthy(!C.validateVisual('treemap', rows.map((r) => ({ ...r, share_pct: 4 })), { x_field: 'type', y_field: 'share_pct' }, { share_pct: 'percent' }).ok);
  });
  test('a range never joins money to units', () => {
    const f = C.rangeFields(C.profileColumns(rows), { range_from: 'units_sold', range_to: 'net_sales' }, {});
    truthy(f.to !== 'net_sales', JSON.stringify(f)); eq(f.from, 'units_sold');
  });
  test('a target is rolled up like its bar', () => {
    const s = draw('bar', { x_field: 'type', y_field: 'units_on_hand', target_field: 'units_sold' }).shaped;
    const tees = s.points.find((p) => p.label === 'Tees');
    eq([tees.values.units_on_hand, tees.values.units_sold], [11, 9]);
    eq(s.series.length, 1);
  });
  test('a column rule reads its own row', () => {
    const rules = [{ col: 'units_on_hand', op: 'lt_col', value: 'units_sold', tone: 'neg' }];
    const html = C.tableHtml(rows, { columns: ['type', 'units_on_hand', 'units_sold'], rules, bar_columns: ['units_sold'] }, {}, {});
    eq((html.match(/dw-rule--neg/g) || []).length, 2); has(html, 'dw-cell-bar');
  });

  test('a table of many columns has a row to itself, and nothing moves past it', () => {
    const t = (id, visual_type, more = {}) => ({ id, visual_type, sort_order: Number(id), visual_config: {}, ...more });
    const cols = (n) => ({ visual_config: { columns: Array.from({ length: n }, (_, i) => `c${i}`) } });
    const at = (list, kind) => { const m = g.SiloDashboardLayouts.arrange(list, new Map(), kind); return list.map((w) => { const b = m.get(w.id); return [b.x, b.y, b.w]; }); };
    eq(at([t('1', 'bar'), t('2', 'table', cols(5))], 'lead'), [[0, 0, 5], [5, 0, 7]]);
    eq(at([t('1', 'bar'), t('2', 'table', cols(6))], 'lead'), [[0, 0, 12], [0, 5, 12]]);
    eq(at([t('1', 'table', { column_count: 9 }), t('2', 'bar'), t('3', 'bar')], 'lead'), [[0, 0, 12], [0, 5, 6], [6, 5, 6]]);
    eq(at([t('1', 'bar'), t('2', 'table', { column_count: 3 })], 'lead'), [[0, 0, 5], [5, 0, 7]]);
    eq(at([t('1', 'bar'), t('2', 'table')], 'lead'), [[0, 0, 12], [0, 5, 12]]);
    eq(at([t('1', 'bar'), t('2', 'bar'), t('3', 'table', cols(9)), t('4', 'bar'), t('5', 'bar')], 'grid').map((b) => b[2]), [6, 6, 12, 6, 6]);
  });

  const widgets = ['A', 'B', 'S', 'C', 'D'].map((id, i) => ({ id, sort_order: i, visual_type: id === 'S' ? 'section' : 'bar', visual_config: {} }));
  const at = new Map(widgets.map((w, i) => [w.id, { x: 0, y: i * 4, w: 12, h: 4 }]));
  for (const kind of ['lead', 'grid', 'story']) {
    test(`${kind}: every tile placed, none overlapping, none past the edge`, () => {
      const out = g.SiloDashboardLayouts.arrange(widgets, at, kind);
      eq(out.size, widgets.length);
      const boxes = [...out.values()];
      for (const b of boxes) truthy(b.x >= 0 && b.w > 0 && b.x + b.w <= 12, JSON.stringify(b));
      boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) =>
        truthy(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, 'overlap')));
      truthy(Math.min(out.get('C').y, out.get('D').y) > out.get('S').y && out.get('S').y > Math.max(out.get('A').y, out.get('B').y), 'sections keep their tiles');
    });
  }
}

suite(loadV3(PURE_MODULES), R.test);

const MUTATIONS = [
  ['if (p.value > 0) leaves.push', 'if (true) leaves.push', 'negatives drawn'],
  ['for (const l of cut) {', 'for (const l of []) {', 'the cut boxes lost'],
  ['const wanted = targetField ? fields.concat(targetField) : fields;', 'const wanted = fields;', 'target not rolled up'],
];
for (const [from, to, why] of MUTATIONS) {
  R.test(`breaking it is noticed: ${why}`, () => {
    let hit = false; let caught = 0;
    suite(loadV3(PURE_MODULES, (src, f) => { if (f !== 'chart-adapter.js' || !src.includes(from)) return src; hit = true; return src.replace(from, to); }),
      (_n, fn) => { try { fn(); } catch (e) { caught += 1; } });
    R.truthy(hit, 'the mutation found its line'); R.truthy(caught > 0, 'some check failed');
  });
}
const r = R.summary();
process.exit(r.fail ? 1 : 0);
