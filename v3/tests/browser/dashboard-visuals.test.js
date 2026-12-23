/* Bubble, treemap, range, bar targets, bars in cells, small charts,
 * calculated measures and their typed inputs, the picture picker and the Lead / Grid / Story layouts, on the real page.
 *
 * The last part is the one that matters most: an arranged board has to READ
 * the way it was arranged. The reading view re-flows an unarranged board into
 * halves and full rows, which is what hid every 8 + 4 row before.
 *
 * V3_SHOT_DIR writes the screenshots used to compare the page with its mockup. */
'use strict';
const assert = require('assert/strict');
const { startSuite, PERSIST_FAKE_DB } = require('../lib/harness');

const SHOTS = process.env.V3_SHOT_DIR;

/* type, group, net, styles, on hand, sold, before, after, low, typical, high */
const TYPES = [
  ['Shorts', 'Youth', 5300000, 190, 46000, 56000, 54000, 43000, 0.5, 3.6, 28.5],
  ['Tees', 'Youth', 5200000, 275, 57000, 95000, 90000, 51000, 2, 14.5, 52],
  ['Classic Tees', 'Adult', 3900000, 410, 72000, 52000, 44000, 32000, 0.4, 3.7, 13.7],
  ['Hoodies', 'Youth', 2000000, 110, 9000, 28000, 28000, 8600, 1.6, 8, 13.9],
  ['Crews', 'Adult', 1500000, 136, 13800, 13900, 12800, 6200, 1.6, 5.1, 10.5],
  ['Caps', 'Headwear', 1500000, 203, 41000, 21000, 18000, 11000, 0.2, 0.4, 7.2],
  ['Joggers', 'Adult', 1200000, 137, 21000, 10700, 10200, 9800, 1.6, 5.2, 9.2],
  ['Beanies', 'Headwear', 470000, 68, 10200, 8900, 8200, 3300, 0.7, 9.9, 22],
].map(([product_type, collection, net_sales, styles, units_on_hand, units_sold, units_before, units_after, low_units, typical_units, high_units]) => ({
  product_type, collection, net_sales, sales_per_style: Math.round(net_sales / styles), weeks_on_hand: Math.round((units_on_hand / (units_sold / 13)) * 10) / 10,
  units_on_hand, units_sold, units_before, units_after, low_units, typical_units, high_units,
}));
const MONTHS = Array.from({ length: 16 }, (_, i) => {
  const d = new Date(Date.UTC(2025, 7 + i, 1)).toISOString().slice(0, 10);
  const wave = [8, 7, 12, 53, 21, 11, 28, 16, 17, 14, 18, 41, 10, 11, 13, 53][i];
  return { month_start: d, online_sales: wave * 1e5, store_sales: (60 - wave) * 2e4, social_spend: wave * 2e4, search_spend: 3e4 + wave * 3e3 };
});
const REGIONS = MONTHS.flatMap((m, i) => ['North', 'South', 'West'].map((region, r) => ({ month_start: m.month_start, region, orders: 100 + i * (r + 1) * 5 })));

const REPORTS = {
  // The buy calculator: three measures over the report and two typed inputs.
  TYPES: { sql: 'select types', rows: TYPES,
    columns_metadata: Object.fromEntries(['low', 'typical', 'high'].map((k) => [`buy_${k}`, {
      semantic: 'count', source: 'measure', label: `Buy ${k}`, formula: `${k}_units * {{weeks}} / {{sell_through}}%` }])),
    parameters: [{ key: 'weeks', label: 'Weeks', type: 'number', default: '13' }, { key: 'sell_through', label: 'Sell through %', type: 'number', default: '70' }] },
  MONTHS: { sql: 'select months', rows: MONTHS },
  REGIONS: { sql: 'select regions', rows: REGIONS },
  // SILO's own report: nobody in a company can write to it.
  SYSTEM: { sql: 'select system', rows: REGIONS, source: 'system', company_entity_id: null },
};
const tile = (id, report_id, title, visual_type, visual_config, layout) => ({ id, report_id, title, visual_type, visual_config, layout });
const BOARD = [
  tile('K1', 'TYPES', 'Net sales', 'kpi', { y_field: 'net_sales', abbreviate: true }, { x: 0, y: 0, w: 3, h: 2 }),
  tile('K2', 'TYPES', 'Units on hand', 'kpi', { y_field: 'units_on_hand' }, { x: 3, y: 0, w: 3, h: 2 }),
  tile('K3', 'TYPES', 'Units sold', 'kpi', { y_field: 'units_sold' }, { x: 6, y: 0, w: 3, h: 2 }),
  tile('K4', 'MONTHS', 'Online sales', 'kpi', { y_field: 'online_sales', abbreviate: true }, { x: 9, y: 0, w: 3, h: 2 }),
  tile('BUB', 'TYPES', 'What to reorder', 'bubble', {
    x_field: 'product_type', bubble_x: 'weeks_on_hand', bubble_y: 'sales_per_style', bubble_size: 'net_sales',
    area: { label: 'Reorder first', x_max: 13, y_min: 13000 } }, { x: 0, y: 2, w: 6, h: 4 }),
  tile('TREE', 'TYPES', 'Sales by collection and type', 'treemap', { x_field: 'product_type', group_field: 'collection', y_field: 'net_sales' }, { x: 6, y: 2, w: 6, h: 4 }),
  tile('S1', null, 'Stock', 'section', { note: 'Hoodies sold 28,000 and has 9,000 on hand.' }, { x: 0, y: 6, w: 12, h: 1 }),
  tile('TGT', 'TYPES', 'On hand against sold', 'bar', { x_field: 'product_type', y_field: 'units_on_hand', target_field: 'units_sold' }, { x: 0, y: 7, w: 6, h: 4 }),
  tile('TAB', 'TYPES', 'Running short', 'table', {
    columns: ['product_type', 'units_on_hand', 'units_sold'], bar_columns: ['units_on_hand', 'units_sold'],
    rules: [{ col: 'units_on_hand', op: 'lt_col', value: 'units_sold', tone: 'neg' }] }, { x: 6, y: 7, w: 6, h: 4 }),
  tile('S2', null, 'Assortment', 'section', {}, { x: 0, y: 11, w: 12, h: 1 }),
  tile('GAP', 'TYPES', 'On hand and sold', 'range', { x_field: 'product_type', range_from: 'units_on_hand', range_to: 'units_sold' }, { x: 0, y: 12, w: 6, h: 4 }),
  tile('CHG', 'TYPES', 'After the holidays', 'range', { x_field: 'product_type', range_mode: 'change', range_from: 'units_before', range_to: 'units_after' }, { x: 6, y: 12, w: 6, h: 4 }),
  tile('RNG', 'TYPES', 'Units a week', 'range', { x_field: 'product_type', range_mode: 'range', range_from: 'low_units', range_to: 'high_units', range_mid: 'typical_units' }, { x: 0, y: 16, w: 6, h: 4 }),
  tile('BUY', 'TYPES', 'How many to buy', 'range', { x_field: 'product_type', range_mode: 'range', range_from: 'buy_low', range_to: 'buy_high', range_mid: 'buy_typical', sort: 'desc' }, { x: 6, y: 16, w: 6, h: 4 }),
  tile('S3', null, 'Ads', 'section', {}, { x: 0, y: 20, w: 12, h: 1 }),
  tile('SM', 'MONTHS', 'Ads and sales', 'line', { x_field: 'month_start', measures: ['social_spend', 'search_spend', 'online_sales', 'store_sales'], y_field: 'social_spend', sort: 'x_asc', split: 'measures' }, { x: 0, y: 21, w: 12, h: 4 }),
];

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 1000 } });
  let n = 0;
  const ok = (name, cond, extra) => { assert.ok(cond, name + (extra === undefined ? '' : ` — got ${JSON.stringify(extra)}`)); n += 1; console.log('  ok   ' + name); };
  try {
    const { page, errors } = await suite.newPage();
    page.setDefaultTimeout(8000);
    const prepare = async (p) => {
      await p.addInitScript(PERSIST_FAKE_DB);
      await p.addInitScript((reports) => {
        window.__FAKE_RPC_HANDLERS__ = Object.assign(window.__FAKE_RPC_HANDLERS__ || {}, {
          chat_run_readonly_query: async (args) => {
            const hit = reports.find((r) => String(args.query).trim().startsWith(r.sql));
            return hit ? { data: hit.rows, error: null } : undefined;
          },
        });
      }, Object.values(REPORTS));
    };
    await prepare(page);
    const seed = (p, tiles) => p.evaluate(({ tiles: t, reports }) => {
      const db = window.__FAKE_DB__;
      const base = db.silo_chat_saved_reports.find((r) => r.id === 'R1');
      for (const [id, r] of Object.entries(reports)) {
        if (!db.silo_chat_saved_reports.some((x) => x.id === id)) {
          db.silo_chat_saved_reports.push({ ...base, id, title: id, queries_run: [r.sql], columns_metadata: r.columns_metadata || {}, parameters: r.parameters || [],
            ...(r.source ? { source: r.source, company_entity_id: r.company_entity_id } : {}) });
        }
      }
      db.dashboard_widgets = t.map((w, i) => ({ dashboard_id: 'D1', query_index: 0, sort_order: i, ...w }));
      sessionStorage.setItem('__FAKE_DB_STATE__', JSON.stringify({
        dashboards: db.dashboards, dashboard_widgets: db.dashboard_widgets,
        silo_chat_saved_reports: db.silo_chat_saved_reports, dashboard_filter_views: db.dashboard_filter_views,
      }));
    }, { tiles, reports: REPORTS });
    // Tiles grow into place over 0.3s, so a size read before that ends is not the tile's.
    const settled = async (p, id) => {
      await p.waitForSelector(`[gs-id="${id}"] :is(canvas, .dw-table, .dw-kpi-value)`);
      await p.waitForFunction(() => ![...document.querySelectorAll('.grid-stack-item')].some((e) => e.getAnimations().length));
    };
    const shot = async (p, name, full) => {
      if (!SHOTS) return;
      await p.waitForTimeout(500);
      if (full) await p.evaluate(() => { for (const e of [document.body, ...document.querySelectorAll('.silo-app,.silo-main,.v3-canvas')]) { e.style.height = 'auto'; e.style.overflow = 'visible'; } });
      await p.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: !!full, animations: 'disabled' });
    };
    const open = async (p, q = '') => { await p.goto(`${suite.BASE}/v3/dashboard.html?id=D1${q}`); await p.waitForFunction(() => window.__siloDashboard); };

    await open(page);
    await seed(page, BOARD);
    await open(page);
    await settled(page, 'SM');
    await settled(page, 'RNG');
    const option = (id) => page.evaluate((i) => {
      const o = window.echarts.getInstanceByDom(document.querySelector(`[gs-id="${i}"] .dw-chart`)).getOption();
      return { types: o.series.map((s) => s.type), n: o.series[0].data.length };
    }, id);

    console.log('\n── every new visual draws ──');
    assert.deepEqual((await option('BUB')).types, ['scatter']); ok('bubble', (await option('BUB')).n === 8);
    ok('treemap groups by collection', (await option('TREE')).n === 3, await option('TREE'));
    ok('a target rides on the bars', (await option('TGT')).types.join() === 'bar,custom');
    for (const id of ['GAP', 'CHG', 'RNG']) ok(`${id} is a range`, (await option(id)).types.join() === 'custom');
    ok('one small chart per measure', await page.locator('[gs-id="SM"] .dw-split-chart canvas').count() === 4);
    ok('bars in both columns', await page.locator('[gs-id="TAB"] .dw-cell-bar').count() === 16);
    ok('a column rule compares the row, not a constant', await page.locator('[gs-id="TAB"] .dw-rule--neg').count() === 4,
      await page.locator('[gs-id="TAB"] .dw-rule--neg').count());

    console.log('\n── typed inputs move a measure everywhere it is drawn ──');
    const buy = (type) => page.evaluate((t) => {
      const rt = window.__siloDashboard.runtime;
      const r = rt.rowsFor('BUY').find((x) => x.product_type === t);
      return [r.buy_low, r.buy_typical, r.buy_high].map((v) => (v === null ? null : Math.round(v)));
    }, type);
    assert.deepEqual(await buy('Tees'), [37, 269, 966]); ok('low, typical and high at 13 weeks and 70%', true);
    ok('both inputs sit with the board\'s filters', await page.locator('[data-key="weeks"], [data-param="weeks"], #flt-weeks').count() > 0,
      await page.locator('#filterBar').innerHTML().catch(() => 'no #filterBar'));
    const asked = await page.evaluate(() => window.__FAKE_DB__.rpcCalls.length);
    await page.evaluate(() => window.__siloDashboard.runtime.setParamValues({ weeks: '26' }));
    ok('typing weeks recalculates', (await buy('Tees'))[1] === 539, await buy('Tees'));
    ok('...without running the report again', await page.evaluate(() => window.__FAKE_DB__.rpcCalls.length) === asked);
    await page.evaluate(() => window.__siloDashboard.runtime.setParamValues({ sell_through: '0' }));
    ok('dividing by zero gives no number', (await buy('Tees'))[1] === null, await buy('Tees'));
    await page.evaluate(() => window.__siloDashboard.runtime.setParamValues({ weeks: '13', sell_through: '70' }));
    ok('other tiles are not called unfiltered because of an input', await page.locator('.dw-nofilter').count() === 0);

    console.log('\n── a click carries the right value ──');
    const clicked = await page.evaluate(() => {
      const C = window.SiloChart; const rt = window.__siloDashboard.runtime;
      const rows = rt.rowsFor('TGT');
      const { shaped, cfg } = C.shapeFor('bar', rows, rt.getWidgets().find((w) => w.id === 'TGT').visual_config, {});
      const o = C.optionFor('bar', shaped, cfg);
      return [C.pointForClick(shaped, o, { dataIndex: 0 }), o.yAxis.data[0]];
    });
    ok('the bar under the pointer is the one reported', clicked[0] === clicked[1], clicked);

    console.log('\n── an unarranged board still re-flows, an arranged one does not ──');
    const boxes = (p, ids) => p.evaluate((list) => list.map((id) => {
      const r = document.querySelector(`[gs-id="${id}"]`).getBoundingClientRect();
      const g = document.querySelector('#grid').getBoundingClientRect();
      return { x: Math.round(((r.left - g.left) / g.width) * 12), w: Math.round((r.width / g.width) * 12), top: Math.round(r.top - g.top) };
    }), ids);
    ok('unarranged: the table takes a full row, as before', (await boxes(page, ['TAB']))[0].w === 12, await boxes(page, ['TAB']));
    await shot(page, 'reader-unarranged', true);

    await open(page);
    await settled(page, 'SM');
    await page.click('#btnEdit');
    ok('layouts appear with Edit', await page.locator('#layoutPicker').isVisible());
    const before = await page.evaluate(() => JSON.stringify([...window.__siloDashboard.runtime.layout()]));
    const queries = await page.evaluate(() => window.__FAKE_DB__.rpcCalls.length);
    for (const kind of ['story', 'grid', 'lead']) {
      await page.click(`[data-layout="${kind}"]`);
      await settled(page, 'SM');
      ok(`${kind} is pressed`, await page.getAttribute(`[data-layout="${kind}"]`, 'aria-pressed') === 'true');
    }
    ok('three layouts, no new queries', await page.evaluate(() => window.__FAKE_DB__.rpcCalls.length) === queries);
    await page.click('[data-layout="undo"]');
    await settled(page, 'SM');
    ok('Undo returns the arrangement from before the first press',
      await page.evaluate(() => JSON.stringify([...window.__siloDashboard.runtime.layout()])) === before);
    await page.click('[data-layout="lead"]');
    await settled(page, 'SM');
    await shot(page, 'edit-lead');
    await page.click('#btnSave');
    await page.waitForSelector('#status:has-text("Dashboard saved")');
    await open(page);
    await settled(page, 'SM');
    const [bub, tree, tgt, tab] = await boxes(page, ['BUB', 'TREE', 'TGT', 'TAB']);
    ok('read at 7 and 5 after a reload', bub.w === 7 && tree.w === 5 && bub.top === tree.top, { bub, tree });
    ok('...and the rows below split evenly', tgt.w === 6 && tab.w === 6 && tgt.top === tab.top, { tgt, tab });
    // A table on every column, laid out while its dates have no rows, is still
    // wide enough once they do.
    const chosen = await page.evaluate(async () => {
      const rt = window.__siloDashboard.runtime; const real = rt.rowsFor;
      const at = async (rows) => {
        const tab = rt.getWidgets().find((w) => w.id === 'TAB'); const was = tab.visual_config;
        tab.visual_config = { ...was, columns: undefined };
        rt.rowsFor = (id) => (id === 'TAB' ? rows : real(id));
        const saved = window.SiloDashboardLayouts.arrange; let got;
        window.SiloDashboardLayouts.arrange = (...a) => { got = saved(...a); return got; };
        document.querySelector('[data-layout="grid"]').click();
        await new Promise((r) => setTimeout(r, 300));
        window.SiloDashboardLayouts.arrange = saved; rt.rowsFor = real; tab.visual_config = was;
        return got.get('TAB').w;
      };
      document.querySelector('#btnEdit').click();
      return { empty: await at([]), few: await at([{ a: 1, b: 2 }]), many: await at([{ a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 }]) };
    });
    ok('a Layout button gives a table on every column the room it needs', chosen.empty === 12 && chosen.many === 12 && chosen.few === 6, chosen);
    await open(page);
    await settled(page, 'SM');
    const edges = await page.evaluate(() => {
      const box = (q) => document.querySelector(q).getBoundingClientRect();
      const card = (id) => box(`[gs-id="${id}"] .grid-stack-item-content`);
      const tops = [...document.querySelectorAll('.grid-stack-item:not([data-reader-kind="section"]) .grid-stack-item-content')]
        .map((e) => e.getBoundingClientRect().top).sort((a, b) => a - b);
      const gaps = [...document.querySelectorAll('.grid-stack-item[data-reader-kind="section"]')].map((head) => {
        const last = [...head.querySelectorAll('.dw-section-title, .dw-section-note')].pop().getBoundingClientRect().bottom;
        return tops.find((y) => y > last) - last;
      });
      return { page: box('#btnFilters').left, tile: card('BUB').left, gaps };
    });
    ok('tiles start on the same edge as the filters', Math.abs(edges.page - edges.tile) <= 1.5, edges);
    ok('every heading sits close to its tiles', edges.gaps.length > 1 && edges.gaps.every((v) => v > 0 && v < 32), edges);
    // The bubble chart can finish after the last tile, which is what settled() waited for.
    ok('charts fill their tiles', await page.waitForFunction(() => {
      const e = document.querySelector('[gs-id="BUB"] .dw-chart'); return !!e && e.getBoundingClientRect().height > e.closest('.dw-body').clientHeight * 0.85;
    }, null, { timeout: 5000 }).then(() => true, () => false));
    ok('nothing scrolls sideways', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await shot(page, 'reader-lead', true);

    console.log('\n── picking by picture ──');
    await open(page, '&edit=1');
    await settled(page, 'SM');
    const configure = async (id, tab2) => {
      if (await page.isVisible('#btnCloseInspector')) await page.click('#btnCloseInspector');
      await page.locator(`[gs-id="${id}"] [data-act="configure"]`).first().click();
      await page.click(`.v3-insp-tab[data-tab="${tab2}"]`);
    };
    await configure('GAP', 'build');
    ok('a picture for every visual', await page.locator('.v3-visual-opt svg').count() >= 12);
    await page.locator('.v3-visual-opts').scrollIntoViewIfNeeded();
    await shot(page, 'picker');
    await page.click('.v3-visual-opt:has(input[value="treemap"])');
    await page.waitForFunction(() => window.__siloDashboard.runtime.getWidgets().find((w) => w.id === 'GAP').visual_type === 'treemap');
    const cfg = () => page.evaluate(() => window.__siloDashboard.runtime.getWidgets().find((w) => w.id === 'GAP').visual_config);
    ok('switching to a treemap groups by the coarser dimension', (await cfg()).group_field === 'collection' && (await cfg()).x_field === 'product_type', await cfg());
    await page.selectOption('#inspGroup', '');
    ok('None removes the group', (await cfg()).group_field === undefined);
    await page.click('.v3-visual-opt:has(input[value="bubble"])');
    await page.click('.v3-insp-tab[data-tab="format"]');
    await page.waitForSelector('[data-area="x_max"]');
    await page.fill('[data-area="x_max"]', '13');
    await page.press('[data-area="x_max"]', 'Tab');
    ok('a shaded area is stored as a number', (await cfg()).area.x_max === 13, await cfg());
    await page.click('.v3-insp-tab[data-tab="build"]');
    await page.click('.v3-visual-opt:has(input[value="bar"])');
    await page.waitForSelector('#inspRows [data-measure]');
    await page.click('[data-measure="units_on_hand"]');
    await page.click('[data-measure="net_sales"]');
    await page.selectOption('#inspTarget', 'units_sold');
    await page.selectOption('#inspTargetFlag', 'above');
    ok('a target and which side is red', (await cfg()).target_field === 'units_sold' && (await cfg()).target_flag === 'above');
    console.log('\n── writing a formula ──');
    const answer = () => page.textContent('#inspRows tfoot .is-draft');
    const blank = async () => { await page.click('[data-ms-new]'); await page.click('[data-ready="blank"]'); await page.click('[data-ms-mode="formula"]'); };
    await blank();
    await page.fill('#msName', 'Sales per unit');
    await page.click('.v3-chip:text-is("Net Sales")');
    await page.keyboard.type(' / ');
    await page.click('.v3-chip:text-is("Units Sold")');
    await page.selectOption('#msFormat', 'number');
    ok('the formula shows its answer while it is written', (await answer()) === '73.8', await answer());
    await page.fill('#msFormula', 'net_sales / units_sld');
    ok('a wrong name is said, not guessed', /Nothing here is called units_sld/.test(await page.textContent('#msNeed')));
    ok('...and cannot be saved', await page.isDisabled('[data-ms-save]'));
    await page.fill('#msFormula', 'net_sales / units_sold');
    await page.selectOption('#msFormat', 'currency');
    await page.click('[data-ms-save]');
    await page.waitForSelector('[data-measure="sales_per_unit"]');
    const meta = () => page.evaluate(() => window.__FAKE_DB__.silo_chat_saved_reports.find((r) => r.id === 'TYPES'));
    assert.deepEqual((await meta()).columns_metadata.sales_per_unit, { semantic: 'currency', source: 'measure', label: 'Sales per unit', formula: 'net_sales / units_sold' });
    ok('it is saved once, on the report', true);
    ok('...beside the measures already there', !!(await meta()).columns_metadata.buy_low);
    ok('it is a column in every tile on that report', await page.evaluate(() => ['TAB', 'BUB', 'K1'].every((id) => 'sales_per_unit' in window.__siloDashboard.runtime.rowsFor(id)[0])));
    ok('it is on the chart', (await cfg()).measures.includes('sales_per_unit'));

    await blank();
    await page.fill('#msName', 'Sales after markdown');
    await page.click('.v3-chip:text-is("Net Sales")');
    await page.keyboard.type(' * ');
    await page.fill('#msInputName', 'Keep %');
    await page.fill('#msInputValue', '80');
    await page.click('[data-ms-input]');
    await page.keyboard.type('%');
    ok('a new input works before it is saved', (await answer()) === '$16,856,000', await answer());
    await shot(page, 'measure-edit');
    await page.click('[data-ms-save]');
    await page.waitForSelector('[data-measure="sales_after_markdown"]');
    ok('the input is saved on the report', (await meta()).parameters.some((x) => x.key === 'keep_pct' && x.default === '80'), (await meta()).parameters);
    ok('drawing it puts its input on the board', await page.evaluate(() => window.__siloDashboard.runtime.parameterDeclarations().some((d) => d.key === 'keep_pct')));

    await page.click('[data-ms-edit="sales_per_unit"]');
    await page.click('[data-ms-delete]');
    await page.waitForSelector('[data-measure="sales_per_unit"]', { state: 'detached' });
    ok('a measure can be deleted', !(await meta()).columns_metadata.sales_per_unit);

    await configure('TAB', 'format');
    await page.selectOption('#ruleOp', 'gt_col');
    ok('a column rule asks for a column', await page.isVisible('#ruleValueCol') && !(await page.isVisible('#ruleValue')));

    console.log('\n── a report that is not yours, and a report saved again ──');
    await seed(page, [tile('SYS', 'SYSTEM', 'Orders', 'table', {}, { x: 0, y: 0, w: 6, h: 4 }), tile('SYS2', 'SYSTEM', 'Orders too', 'table', {}, { x: 6, y: 0, w: 6, h: 4 })]);
    await open(page, '&edit=1');
    await settled(page, 'SYS2');
    await configure('SYS', 'build');
    await blank();
    await page.fill('#msName', 'Doubled');
    await page.fill('#msFormula', 'orders * 2');
    await page.click('[data-ms-save]');
    await page.waitForSelector('#inspStage th:has-text("Doubled")');
    ok('the measure stays on that tile', await page.locator('[gs-id="SYS2"] th:has-text("Doubled")').count() === 0);
    ok('...and the shared report is untouched', !(await page.evaluate(() => window.__FAKE_DB__.silo_chat_saved_reports.find((x) => x.id === 'SYSTEM').columns_metadata.doubled)));
    await page.click('#btnCloseInspector');
    await page.click('#btnSave');
    await page.waitForSelector('#status:has-text("Dashboard saved")');
    await open(page);
    await page.waitForSelector('[gs-id="SYS"] th:has-text("Doubled")');
    ok('it is there after a reload', true);

    await page.goto(`${suite.BASE}/v3/report-builder.html?id=TYPES`);
    await page.waitForSelector('#btnSave:has-text("Save changes")');
    await page.locator('.rb-preview-trigger:visible').first().click();
    await page.waitForFunction(() => window.__FAKE_DB__.rpcCalls.length > 0);
    await page.waitForTimeout(300);
    await page.click('#btnSave');
    await page.click('#btnConfirmSave');
    await page.waitForTimeout(500);
    const resaved = await meta();
    ok('saving the report again keeps its measures and inputs', !!resaved.columns_metadata.buy_low && resaved.parameters.length >= 2, resaved.columns_metadata);

    console.log('\n── moved by hand ──');
    await seed(page, BOARD.map((w) => ({ ...w, visual_config: { ...w.visual_config } })));
    await open(page, '&edit=1');
    await settled(page, 'SM');
    await page.click('#btnCloseInspector').catch(() => {});
    const head = await page.locator('[gs-id="BUB"] .dw-title').boundingBox();
    await page.mouse.move(head.x + 10, head.y + 6);
    await page.mouse.down();
    await page.mouse.move(head.x + 420, head.y + 30, { steps: 12 });
    await page.mouse.move(head.x + 560, head.y + 30, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(400);
    ok('dragging a tile makes the arrangement the person\'s own', await page.evaluate(() => window.__siloDashboard.runtime.arrangement()) === 'custom');

    console.log('\n── one per region, phone and dark ──');
    await seed(page, [tile('REG', 'REGIONS', 'Orders by region', 'bar', { x_field: 'month_start', y_field: 'orders', sort: 'x_asc', split: 'region' }, { x: 0, y: 0, w: 12, h: 4 })]
      .concat(BOARD.filter((w) => ['BUB', 'TREE', 'TGT', 'CHG', 'BUY', 'SM'].includes(w.id)))
      .map((w) => ({ ...w, visual_config: { ...w.visual_config, arranged: 'lead' } })));
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page);
    await settled(page, 'SM');
    ok('one chart per region', await page.locator('[gs-id="REG"] .dw-split-chart canvas').count() === 3);
    ok('one column on a phone', (await boxes(page, ['BUB', 'TREE'])).every((b) => b.w === 12), await boxes(page, ['BUB', 'TREE']));
    ok('the phone page does not scroll sideways', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2));
    ok('every small chart can be reached on a phone', await page.locator('[gs-id="REG"] .dw-split').evaluate((e) => {
      const b = e.closest('.dw-body');
      const inTile = e.lastElementChild.getBoundingClientRect().bottom <= b.getBoundingClientRect().bottom + 2;
      return inTile || [e, b].some((x) => ['auto', 'scroll'].includes(getComputedStyle(x).overflowY));
    }));
    await shot(page, 'phone', true);
    if (SHOTS) {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.evaluate(() => { document.documentElement.setAttribute('data-theme', 'dark'); window.__siloDashboard.runtime.retheme(); });
      await shot(page, 'dark', true);
    }
    assert.deepEqual(errors, []);
    console.log(`\n${n} checks passed`);
  } finally { await suite.close(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
