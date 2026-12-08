/* The Beacon chart theme, and what the report suite does with it.
 *
 * Two things this suite exists to hold:
 *
 * 1. **The theme is the only source of a chart colour.** chart-adapter.js
 *    used to carry its own palette and its own ink, and both drifted away
 *    from beacon's tokens -- a #2b3038 ground painted inside a tile that is
 *    really #0f1519, and an ink two shades off the text above it. The
 *    adapter now REFUSES to load without the theme, because a fallback copy
 *    would be a second palette for scripts/check-chart-palette.mjs to miss,
 *    which is exactly the failure that let an unmeasured palette ship.
 *
 * 2. **The reading aids are defaults, not options.** Direct end labels
 *    instead of a legend, values on the marks of a short series, a ranking
 *    drawn horizontal and shaded by magnitude: each of those is what makes
 *    identity something other than colour alone, which is what the contrast
 *    check leans on. A default nothing asserts becomes an option, and then
 *    becomes absent.
 *
 * Mutation hook: CHART_THEME_MUTATION=<name> breaks one guard in the real
 * shipped source and this suite must then FAIL. The names are in MUTATIONS
 * below and the Unit job runs every one of them.
 */
'use strict';
const { loadV3, PURE_MODULES } = require('../lib/load');
const { createReporter } = require('../lib/assert');

const THEME = '../../v2/beacon-chart-theme.js';
const ADAPTER = 'chart-adapter.js';

/* Each mutation is a plain string replacement against the shipped file, so a
 * mutation that no longer applies (because the line it names was rewritten)
 * fails loudly here rather than quietly passing. */
const MUTATIONS = {
  // The markers go back under the 8px hit-target floor.
  smallsymbol: [THEME, 'symbol: 8,', 'symbol: 7,'],
  // The ring that separates touching fills is dropped.
  noring: [ADAPTER, 'borderWidth: ringed ? MARKS.ring : 0,', 'borderWidth: 0,'],
  // End labels never appear, so a multi-line chart is colour plus a legend.
  nodirect: [ADAPTER, 'const directLabels = multi && allLines', 'const directLabels = false && multi && allLines'],
  // End labels appear AND the legend stays -- the chart says everything twice.
  bothkeys: [ADAPTER, 'legend: (multi && !directLabels && cfg.legend !== \'off\')', "legend: (multi && cfg.legend !== 'off')"],
  // The gutter the end labels are drawn into goes away, so they are clipped.
  nogutter: [ADAPTER, 'right: directLabels ? END_LABEL_GUTTER', 'right: false ? END_LABEL_GUTTER'],
  // End labels are printed even when two of them would land on each other.
  overprint: [ADAPTER, '&& endLabelsFit(shaped);', '&& true;'],
  // A ranking stays vertical, where its category names truncate.
  novertical: [ADAPTER, 'const horizontal = rankable && (labels.length <= HORIZONTAL_MAX_BARS || longLabels);',
    'const horizontal = rankable && longLabels;'],
  // A ranking is painted in eight identities instead of one stepped hue.
  noshading: [ADAPTER, 'const rankedShading = horizontal && !cfg.stacked', 'const rankedShading = false && horizontal && !cfg.stacked'],
  // The ramp runs against the ranking when the sort is ascending.
  rampbackwards: [ADAPTER, "color: cfg.sort === 'asc'", 'color: false'],
  // A date series goes horizontal too, so time stops reading left to right.
  datehorizontal: [ADAPTER, "const rankable = kind === 'bar' && !multi && !dateCategory && valueSorted;",
    "const rankable = kind === 'bar' && !multi && valueSorted;"],

  // Values come off the marks of a short series.
  novalues: [ADAPTER, 'return !multi && n > 0 && n <= MARKS.valueLabelMax;', 'return false;'],
  // An author's explicit show_values:false is ignored under the threshold.
  ignorefalse: [ADAPTER, 'if (cfg.show_values === false) return false;', ''],
  // Values are printed on a long series, where they smear.
  alwaysvalues: [ADAPTER, 'return !multi && n > 0 && n <= MARKS.valueLabelMax;', 'return !multi;'],
  // A click maps straight through the drawn index, which a horizontal chart
  // has reversed -- so clicking the smallest bar filters by the largest.
  rawclickindex: [ADAPTER, 'const i = order ? order[params.dataIndex] : params.dataIndex;', 'const i = params.dataIndex;'],
  // The drawn order is not carried, so nothing CAN map a click back.
  noorder: [ADAPTER, 'siloPointOrder: horizontal', 'siloPointOrderUnused: horizontal'],
  // A donut's Other slice is offered as if it were one row of the result.
  otherisarow: [ADAPTER, "siloPointOrder: data.map((d, i) => (d.siloSourceIndex === -1 ? -1 : i)),", 'siloPointOrder: data.map((d, i) => i),'],
  // legend:'off' leaves the end labels printed, so Hide draws MORE furniture.
  offkeepslabels: [ADAPTER, 'const directLabels = multi && allLines && !cfg.legend', "const directLabels = multi && allLines && cfg.legend !== 'on'"],
  // A date category is judged by one label rather than the column's profile.
  dateguessed: [ADAPTER, "const dateCategory = !!shaped.xIsDate\n      || labels.some((l) => DATE_RE.test(l))\n      || labels.every((l) => /^\\d{4}-\\d{2}$/.test(l) || l === '\u2014');", "const dateCategory = DATE_RE.test(String(labels[0] || ''));"],
  // A single line gets the ranking's ramp and is stroked in its palest step.
  shadedline: [ADAPTER, 'const rankedShading = horizontal && !cfg.stacked && !singleLine', 'const rankedShading = horizontal && !cfg.stacked'],
  // A horizontal bar's value label is drawn into a 14px margin and clipped.
  clippedvalues: [ADAPTER, '(horizontal && showValuesOnMarks(cfg, shaped, multi)) ? VALUE_LABEL_GUTTER', 'false ? VALUE_LABEL_GUTTER'],
  // Every grouped bar gets a ring, including bars thinner than the ring.
  ringeverything: [ADAPTER, 'const ringed = asLine ? multi : !!(cfg.stacked && sameSemantic);', 'const ringed = multi;'],
  // A chart ordered by its LABEL or by the query is treated as a ranking,
  // which is the only way a time column formatted as text ('Nov 2026') ever
  // gets caught -- no pattern catches those.
  sortignored: [ADAPTER, "const rankable = kind === 'bar' && !multi && !dateCategory && valueSorted;",
    "const rankable = kind === 'bar' && !multi && !dateCategory;"],
  // The end-label gap is measured against the data's own range instead of
  // against the axis, which includes zero -- so three series ending within
  // 3% of the plot pass the test and print on top of each other.
  gapvsdata: [ADAPTER, 'const hi = Math.max(...all, 0);\n    const lo = Math.min(...all, 0);',
    'const hi = Math.max(...all);\n    const lo = Math.min(...all);'],
  // The waterfall's checkbox reads the axis chart's default, so it renders
  // ticked over a bridge that draws no values.
  waterfallvalues: [ADAPTER, "if (visualType === 'waterfall') return !!(cfg || {}).show_values;", ''],
  // The adapter falls back to its own colours instead of refusing to load.
  softfallback: [ADAPTER, "throw new Error('chart-adapter: v2/beacon-chart-theme.js must load first');",
    "global.BeaconChartTheme = { MARKS: {}, SANS: '', MONO: '', isDark: () => false, theme: () => ({ palette: ['#3d63dd'] }) };"],
};

const mutation = process.env.CHART_THEME_MUTATION;
let transform;
if (mutation) {
  const spec = MUTATIONS[mutation];
  if (!spec) { console.log(`unknown CHART_THEME_MUTATION ${mutation}`); process.exit(2); }
  const [file, from, to] = spec;
  transform = (src, name) => {
    if (name !== file) return src;
    if (!src.includes(from)) {
      throw new Error(`mutation ${mutation} no longer applies: ${file} does not contain ${JSON.stringify(from)}`);
    }
    return src.replace(from, to);
  };
  console.log(`!! mutation ${mutation} applied -- this suite is EXPECTED to fail`);
}

const g = loadV3(PURE_MODULES, transform);
const C = g.SiloChart;
const T = g.BeaconChartTheme;
const R = createReporter('chart-theme');
const { test, ok, eq, truthy } = R;

// ── The theme is the source ───────────────────────────────────────────
console.log('\n── the theme is the source ──');

test('the adapter draws in the theme\'s palette, not its own', () => {
  eq(C.theme().palette, T.PALETTE_LIGHT);
});
test('both modes offer the same number of slots', () => {
  eq(T.PALETTE_DARK.length, T.PALETTE_LIGHT.length);
});
test('the dark ground is beacon\'s own surface token', () => {
  // #2b3038 was the adapter's own guess and is a visibly lighter grey box
  // inside the tile. oklch(0.19 0.013 240) is what --bcn-surface resolves to.
  eq(T.INK_DARK.surface, '#0f1519');
});
test('the adapter refuses to load without the theme', () => {
  let threw = null;
  try {
    // The same transform, so a mutation that replaces the throw with a
    // fallback palette is exercised here rather than bypassed.
    loadV3(['report-params.js', 'field-semantics.js', 'metrics.js', 'chart-adapter.js'], transform);
  } catch (err) { threw = err; }
  truthy(threw && /beacon-chart-theme/.test(threw.message), 'loaded anyway, with no theme');
});
test('markers clear the 8px hit-target floor', () => {
  truthy(T.MARKS.symbol >= 8, `symbol is ${T.MARKS.symbol}`);
});

// ── Direct labels instead of a legend ─────────────────────────────────
console.log('\n── direct labels ──');

const days = (n) => Array.from({ length: n }, (_, i) => {
  const d = `2026-11-${String(i + 1).padStart(2, '0')}`;
  return { day_date: d, retail: 1000 + i * 40, wholesale: 400 + i * 12, online: 2600 + i * 55 };
});
const lineCfg = { x_field: 'day_date', measures: ['retail', 'wholesale', 'online'], y_field: 'retail', sort: 'x_asc', limit: 0 };
const lineSem = { retail: 'currency', wholesale: 'currency', online: 'currency' };
const lineOpt = (over) => {
  const cfg = { ...lineCfg, ...(over || {}) };
  return C.optionFor('line', C.shape(days(30), cfg, lineSem), cfg);
};

test('three lines are named at their ends', () => {
  const o = lineOpt();
  truthy(o.series.every((sr) => sr.endLabel && sr.endLabel.show === true), 'some series has no end label');
});
test('...and the legend is dropped, so the chart says it once', () => {
  truthy(!lineOpt().legend, 'legend kept alongside the end labels');
});
test('an end label carries the series name AND its latest value', () => {
  const o = lineOpt();
  const text = o.series[0].endLabel.formatter({ value: 2200 });
  truthy(/Retail/.test(text) && /2/.test(text), `end label reads ${JSON.stringify(text)}`);
});
test('the right-hand gutter makes room for them', () => {
  truthy(lineOpt().grid.right >= 100, `gutter is ${lineOpt().grid.right}`);
});
test('past four series the legend comes back', () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    day_date: `2026-11-${String(i + 1).padStart(2, '0')}`,
    a: 100 + i, b: 400 + i * 2, c: 900 + i * 3, d: 1600 + i * 4, e: 2500 + i * 5,
  }));
  const cfg = { x_field: 'day_date', measures: ['a', 'b', 'c', 'd', 'e'], y_field: 'a', sort: 'x_asc', limit: 0 };
  const o = C.optionFor('line', C.shape(rows, cfg, {}), cfg);
  truthy(!!o.legend, 'five series drew no legend');
  truthy(o.series.every((sr) => !sr.endLabel || sr.endLabel.show === false), 'five series drew end labels');
});
test('two lines finishing on top of each other keep the legend', () => {
  // The whole reason endLabelsFit() exists: endLabel has no collision
  // avoidance across series, so two labels would print over one another --
  // strictly worse than the legend they replaced.
  const rows = Array.from({ length: 20 }, (_, i) => ({
    day_date: `2026-11-${String(i + 1).padStart(2, '0')}`, a: 1000 + i * 10, b: 1000 + i * 10 + 2,
  }));
  const cfg = { x_field: 'day_date', measures: ['a', 'b'], y_field: 'a', sort: 'x_asc', limit: 0 };
  const o = C.optionFor('line', C.shape(rows, cfg, {}), cfg);
  truthy(!!o.legend, 'overlapping ends drew no legend');
  truthy(o.series.every((sr) => !sr.endLabel || sr.endLabel.show === false), 'overlapping ends were labelled anyway');
});
test('a grouped BAR keeps its legend -- an end label has no meaning there', () => {
  const rows = [{ channel: 'Retail', net: 400, units: 30 }, { channel: 'Online', net: 280, units: 24 }];
  const cfg = { x_field: 'channel', measures: ['net', 'units'], y_field: 'net' };
  const o = C.optionFor('bar', C.shape(rows, cfg, {}), cfg);
  truthy(!!o.legend, 'a grouped bar lost its legend');
});
test('legend:off still means off, not end labels instead', () => {
  const o = lineOpt({ legend: 'off' });
  truthy(!o.legend, 'legend:off drew a legend');
});

// ── A ranking ─────────────────────────────────────────────────────────
console.log('\n── a ranking ──');

const ranked = [
  { channel: 'Retail', net: 412000 }, { channel: 'Online', net: 286000 },
  { channel: 'Wholesale', net: 174000 }, { channel: 'Amazon', net: 96000 },
  { channel: 'Faire', net: 41000 },
];
const rankOpt = (over) => {
  const cfg = { x_field: 'channel', y_field: 'net', ...(over || {}) };
  return C.optionFor('bar', C.shape(ranked, cfg, { net: 'currency' }), cfg);
};

test('a ranking goes horizontal, so a category name cannot truncate', () => {
  eq(rankOpt().yAxis.type, 'category');
});
test('...even when every name is short', () => {
  // The old rule only flipped on a label over 14 characters, so 'Retail' and
  // 'Online' stayed vertical and a longer sibling name got an ellipsis.
  truthy(ranked.every((r) => r.channel.length <= 14), 'fixture no longer tests short names');
  eq(rankOpt().yAxis.type, 'category');
});
test('one hue stepped by magnitude, not five identities', () => {
  const o = rankOpt();
  eq(o.series[0].colorBy, 'data');
  eq(o.color.length, 5);
  // Palest step first: the axis puts index 0 at the bottom, which with a
  // descending sort is the smallest bar.
  truthy(o.color[0] !== o.color[4], 'the ramp has one colour');
});
test('the palest bar is still a bar you can see', () => {
  // Every step of this ramp is a MARK -- a bar here, a cell in a heatmap --
  // and a mark has to be visible on its own ground. The palest tint of the
  // hue, #e5f2ff, is 1.14:1 against white: an invisible bar.
  const pale = rankOpt().color[0];
  eq(pale, T.INK_LIGHT.seqLow);
});
test('an ascending sort reverses the ramp with it', () => {
  const desc = rankOpt({ sort: 'desc' }).color;
  const asc = rankOpt({ sort: 'asc' }).color;
  eq(asc, desc.slice().reverse());
});
test('an UNsorted bar chart is not shaded -- it has no order to show', () => {
  const o = rankOpt({ sort: 'none' });
  truthy(!o.color || o.color === C.theme().palette, 'an unsorted chart was shaded by value');
  truthy(!o.series[0].colorBy, 'an unsorted chart coloured by data');
});
test('a date series stays vertical -- time reads left to right', () => {
  const rows = days(10).map((r) => ({ day_date: r.day_date, retail: r.retail }));
  const cfg = { x_field: 'day_date', y_field: 'retail', sort: 'x_asc', limit: 0 };
  const o = C.optionFor('bar', C.shape(rows, cfg, {}), cfg);
  eq(o.xAxis.type, 'category');
});
test('a long ranking falls back to vertical, where it still fits a tile', () => {
  const many = Array.from({ length: 26 }, (_, i) => ({ sku: 'S' + i, net: 1000 - i * 20 }));
  const cfg = { x_field: 'sku', y_field: 'net', limit: 0 };
  const o = C.optionFor('bar', C.shape(many, cfg, {}), cfg);
  eq(o.xAxis.type, 'category');
});

// ── A click goes back to the row it was drawn from ────────────────────
console.log('\n── click maps back ──');

test('clicking the smallest bar of a ranking filters by the smallest', () => {
  const shaped = C.shape(ranked, { x_field: 'channel', y_field: 'net' }, { net: 'currency' });
  const o = C.optionFor('bar', shaped, { x_field: 'channel', y_field: 'net' });
  // Drawn bottom-to-top, so drawn index 0 is Faire -- the LAST of
  // shaped.points. Straight through the index it used to read Retail.
  eq(o.yAxis.data[0], 'Faire');
  eq(C.pointForClick(shaped, o, { dataIndex: 0, name: 'Faire' }), 'Faire');
  eq(C.pointForClick(shaped, o, { dataIndex: 4, name: 'Retail' }), 'Retail');
});
test('a vertical chart still maps straight through', () => {
  const rows = days(6).map((r) => ({ day_date: r.day_date, retail: r.retail }));
  const cfg = { x_field: 'day_date', y_field: 'retail', sort: 'x_asc', limit: 0 };
  const shaped = C.shape(rows, cfg, {});
  const o = C.optionFor('bar', shaped, cfg);
  eq(C.pointForClick(shaped, o, { dataIndex: 0 }), shaped.points[0].label);
});
test('a donut\'s Other slice is not offered as a row', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ channel: 'C' + i, net: 1200 - i * 80 }));
  const cfg = { x_field: 'channel', y_field: 'net', limit: 8 };
  const shaped = C.shape(rows, cfg, {});
  const o = C.optionFor('donut', shaped, cfg);
  const otherAt = o.series[0].data.findIndex((d) => /^Other/.test(d.name));
  truthy(otherAt >= 0, 'no Other slice');
  eq(o.siloPointOrder[otherAt], -1, 'the Other slice is not marked as "no row"');
  eq(C.pointForClick(shaped, o, { dataIndex: otherAt, name: 'Other (4)' }), null);
  eq(C.pointForClick(shaped, o, { dataIndex: 0, name: 'C0' }), 'C0');
});

// ── The inspector's three states ──────────────────────────────────────
console.log('\n── the inspector agrees with the chart ──');

test('legend:off means neither a legend nor end labels', () => {
  const o = lineOpt({ legend: 'off' });
  truthy(!o.legend, 'legend:off drew a legend');
  truthy(o.series.every((sr) => !sr.endLabel || sr.endLabel.show === false), 'Hide still printed end labels');
  truthy(o.grid.right < 100, 'Hide still reserved the end-label gutter');
});
test('legend:on asks for a legend instead of the end labels', () => {
  const o = lineOpt({ legend: 'on' });
  truthy(!!o.legend, 'legend:on drew no legend');
  truthy(o.series.every((sr) => !sr.endLabel || sr.endLabel.show === false), 'legend:on also printed end labels');
});
test('the Show-values box can report what the chart is really doing', () => {
  const shaped = C.shape(ranked, { x_field: 'channel', y_field: 'net' }, {});
  truthy(C.valuesOnMarks({}, shaped) === true, 'a five-bar chart reported no values');
  truthy(C.valuesOnMarks({ show_values: false }, shaped) === false, 'show_values:false reported values');
});

// ── Values on the marks ───────────────────────────────────────────────
console.log('\n── values on the marks ──');

test('a short single series prints its values', () => {
  truthy(rankOpt().series[0].label.show === true, 'five bars drew no values');
});
test('a long one does not', () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ sku: 'S' + i, net: 1000 - i * 20 }));
  const cfg = { x_field: 'sku', y_field: 'net', limit: 0 };
  const o = C.optionFor('bar', C.shape(many, cfg, {}), cfg);
  truthy(o.series.every((sr) => !sr.label || sr.label.show === false), '30 bars drew values');
});
test('several series do not, even when short -- they would overprint', () => {
  const rows = [{ channel: 'Retail', net: 400, units: 30 }, { channel: 'Online', net: 280, units: 24 }];
  const cfg = { x_field: 'channel', measures: ['net', 'units'], y_field: 'net' };
  const o = C.optionFor('bar', C.shape(rows, cfg, {}), cfg);
  truthy(o.series.every((sr) => !sr.label || sr.label.show === false), 'two series drew values');
});
test('show_values:false wins under the threshold', () => {
  truthy(rankOpt({ show_values: false }).series[0].label.show !== true, 'show_values:false was ignored');
});
test('a horizontal bar keeps room for the value it prints', () => {
  // The label sits OUTSIDE the bar, and containLabel reserves space for axis
  // labels only -- so without this the top-ranked figure is the clipped one.
  truthy(rankOpt().grid.right >= 40, `gutter is ${rankOpt().grid.right}`);
});
test('a single series drawn AS a line is never shaded as a ranking', () => {
  // A bar visual whose one measure is named in line_measures draws a line.
  // The ramp's palest step is a near-invisible line, and the area fill under
  // it is built from slot 0, so the two would not even agree.
  const cfg = { x_field: 'channel', y_field: 'net', line_measures: ['net'] };
  const o = C.optionFor('bar', C.shape(ranked, cfg, {}), cfg);
  eq(o.series[0].type, 'line');
  truthy(!o.series[0].colorBy, 'a line was coloured by data');
  eq(o.color, C.theme().palette);
});
test('a chart sorted by its LABEL is not a ranking', () => {
  // The only thing that catches a time column a report formatted as text --
  // 'Nov 2026', an ISO week -- which no pattern recognises and which, drawn
  // as a ranking, reads bottom to top.
  const rows = [{ m: 'Jan 2026', n: 40 }, { m: 'Feb 2026', n: 90 }, { m: 'Mar 2026', n: 20 }];
  const cfg = { x_field: 'm', y_field: 'n', sort: 'x_asc', limit: 0 };
  const o = C.optionFor('bar', C.shape(rows, cfg, {}), cfg);
  eq(o.xAxis.type, 'category');
  truthy(!o.series[0].colorBy, 'a label-sorted chart was shaded as a ranking');
});
test('a chart on the query\'s own order is not a ranking either', () => {
  const rows = [{ m: 'Jan 2026', n: 40 }, { m: 'Feb 2026', n: 90 }, { m: 'Mar 2026', n: 20 }];
  const cfg = { x_field: 'm', y_field: 'n', sort: 'none', limit: 0 };
  eq(C.optionFor('bar', C.shape(rows, cfg, {}), cfg).xAxis.type, 'category');
});
test('lines ending close together on a tall axis keep the legend', () => {
  // The axis includes zero, so three series at 1.00M / 1.02M / 1.05M span
  // under 3% of the plot even though they span 27% of their own range.
  const rows = Array.from({ length: 20 }, (_, i) => ({
    day_date: `2026-11-${String(i + 1).padStart(2, '0')}`,
    a: 950000 + i * 2500, b: 970000 + i * 2500, c: 1000000 + i * 2500,
  }));
  const cfg = { x_field: 'day_date', measures: ['a', 'b', 'c'], y_field: 'a', sort: 'x_asc', limit: 0 };
  const o = C.optionFor('line', C.shape(rows, cfg, {}), cfg);
  truthy(!!o.legend, 'three nearly-level series dropped the legend');
});
test('the waterfall checkbox reads the waterfall\'s own rule', () => {
  const rows = [{ step: 'Gross', v: 800 }, { step: 'Discounts', v: -60 }, { step: 'Net', v: 740 }];
  const cfg = { x_field: 'step', y_field: 'v', sort: 'none', limit: 0 };
  const shaped = C.shape(rows, cfg, { v: 'currency' });
  // A bridge prints values only when asked, so a ticked box over one that
  // draws none would make the user's first click do nothing visible.
  eq(C.valuesOnMarks(cfg, shaped, 'waterfall'), false);
  eq(C.valuesOnMarks({ ...cfg, show_values: true }, shaped, 'waterfall'), true);
  const o = C.optionFor('waterfall', shaped, cfg);
  truthy(o.series.every((sr) => !sr.label || sr.label.show === false), 'the bridge drew values anyway');
});
test('a YYYY-MM category is time too, and stays vertical', () => {
  const rows = [{ m: '2026-01', n: 40 }, { m: '2026-02', n: 90 }, { m: '2026-03', n: 20 }];
  const cfg = { x_field: 'm', y_field: 'n', limit: 0 };
  const o = C.optionFor('bar', C.shape(rows, cfg, {}), cfg);
  eq(o.xAxis.type, 'category');
  truthy(!o.series[0].colorBy, 'a month series was shaded as a ranking');
});
test('show_values:true still wins above it, up to 24 points', () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ sku: 'S' + i, net: 1000 - i * 20 }));
  const cfg = { x_field: 'sku', y_field: 'net', limit: 0, show_values: true };
  const o = C.optionFor('bar', C.shape(many, cfg, {}), cfg);
  truthy(o.series[0].label.show === true, 'show_values:true was ignored at 20 points');
});

// ── Marks ─────────────────────────────────────────────────────────────
console.log('\n── marks ──');

test('stacked segments get a surface-coloured ring, which is what separates them', () => {
  // Two measures of the SAME semantic, or the adapter refuses to stack them
  // and there is nothing touching to separate.
  const rows = [{ channel: 'Retail', net: 400, fees: 30 }, { channel: 'Online', net: 280, fees: 24 }];
  const cfg = { x_field: 'channel', measures: ['net', 'fees'], y_field: 'net', stacked: true };
  const o = C.optionFor('bar', C.shape(rows, cfg, { net: 'currency', fees: 'currency' }), cfg);
  truthy(o.series.every((sr) => sr.stack === 'total'), 'the fixture did not stack');
  truthy(o.series.every((sr) => sr.itemStyle.borderWidth === T.MARKS.ring), 'stacked segments have no ring');
  eq(o.series[0].itemStyle.borderColor, T.INK_LIGHT.surface);
});
test('a lone bar does NOT -- a ring there is just a white outline', () => {
  eq(rankOpt().series[0].itemStyle.borderWidth, 0);
});
test('...and neither do GROUPED bars, which do not touch', () => {
  // ECharts' barGap is 30%, so adjacent series in a group already have a
  // gap. A ring there is the white outline, not a separator.
  const rows = [{ channel: 'Retail', net: 400, fees: 30 }, { channel: 'Online', net: 280, fees: 24 }];
  const cfg = { x_field: 'channel', measures: ['net', 'fees'], y_field: 'net' };
  const o = C.optionFor('bar', C.shape(rows, cfg, { net: 'currency', fees: 'currency' }), cfg);
  truthy(o.series.every((sr) => sr.itemStyle.borderWidth === 0), 'grouped bars were outlined');
});
test('the rounded end is anchored to the baseline', () => {
  // Horizontal: the far corners curve, the end on the axis stays square.
  eq(rankOpt().series[0].itemStyle.borderRadius, [0, T.MARKS.radius, T.MARKS.radius, 0]);
});
test('the line weight and marker size come from the theme', () => {
  const o = lineOpt();
  eq(o.series[0].lineStyle.width, T.MARKS.line);
  eq(o.series[0].symbolSize, T.MARKS.symbol);
});

// ── Ramps ─────────────────────────────────────────────────────────────
console.log('\n── ramps ──');

test('a heatmap that crosses zero uses the diverging ramp, neutral in the middle', () => {
  const rows = [
    { region: 'West', month: 'Jan', variance: -400 },
    { region: 'West', month: 'Feb', variance: 300 },
    { region: 'East', month: 'Jan', variance: 120 },
  ];
  const grid = C.grid2dOf(rows, { row_field: 'region', x_field: 'month', y_field: 'variance' }, {});
  const o = C.heatmapOption(grid, C.theme(), 'number');
  eq(o.visualMap.inRange.color, T.diverging(false));
});
test('a one-sign heatmap uses the single-hue ramp', () => {
  const rows = [
    { region: 'West', month: 'Jan', units: 40 },
    { region: 'West', month: 'Feb', units: 30 },
    { region: 'East', month: 'Jan', units: 12 },
  ];
  const grid = C.grid2dOf(rows, { row_field: 'region', x_field: 'month', y_field: 'units' }, {});
  const o = C.heatmapOption(grid, C.theme(), 'number');
  eq(o.visualMap.inRange.color, T.sequential(2, false));
});
test('a donut\'s remainder is the neutral, never a palette slot', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ channel: 'C' + i, net: 1200 - i * 80 }));
  const cfg = { x_field: 'channel', y_field: 'net', limit: 8 };
  const o = C.optionFor('donut', C.shape(rows, cfg, {}), cfg);
  const other = o.series[0].data.find((d) => /^Other/.test(d.name));
  truthy(other, 'no Other slice');
  eq(other.itemStyle.color, T.INK_LIGHT.other);
  truthy(!T.PALETTE_LIGHT.includes(other.itemStyle.color), 'the remainder wears a series colour');
});

const r = R.summary();
if (mutation) {
  // Under a mutation the suite is EXPECTED to fail. Reporting that as a pass
  // would make the Unit job's loop below useless, so the exit code is
  // inverted: a mutation that leaves every assertion green exits 1, which is
  // what tells the job that the guard it removed is untested.
  if (!r.fail) {
    console.log(`\n  mutation ${mutation} broke nothing -- the guard it removes is untested`);
    process.exit(1);
  }
  console.log(`\n  mutation ${mutation} failed ${r.fail} assertion(s), as it must`);
  process.exit(0);
}
process.exit(r.fail ? 1 : 0);
