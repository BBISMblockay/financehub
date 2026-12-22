/* One tile open full size: the chart over its rows, a measure built in steps,
 * and columns brought in from another report, on the real page.
 *
 * The numbers are the point. An added column must total what its own report
 * totals however many rows share a day, and a measure across the two must be
 * total over total, never an average of rows.
 *
 * V3_SHOT_DIR writes the screenshots used to compare the page with its mockup. */
'use strict';
const assert = require('assert/strict');
const { startSuite, PERSIST_FAKE_DB } = require('../lib/harness');

const SHOTS = process.env.V3_SHOT_DIR;
const DAYS = Array.from({ length: 14 }, (_, i) => `2026-12-${String(8 + i).padStart(2, '0')}`);
// Two rows a day, so a joined ad column would be counted twice.
const SALES = DAYS.flatMap((day, i) => [['Online', 9000 + i * 400, 90 + i * 4], ['Stores', 4000 + (i % 5) * 300, 50 + i]].map(([channel, net_sales, orders]) => ({
  day, channel, net_sales, discounts: Math.round(net_sales * 0.12), orders, units: orders * 2,
})));
// Two rows a day here too, and one day the tile does not have.
const ADS = ['2026-12-07'].concat(DAYS).flatMap((spend_date, i) => ['Meta', 'Google'].map((platform, p) => ({ spend_date, platform, ad_spend: 900 + i * 20 + p * 300, ad_clicks: 400 + i * 10 })));
const TRAFFIC = DAYS.slice(0, 9).map((day, i) => ({ day, sessions: 3000 + i * 50 }));
// Oldest first, so every day the tile has is past the first page of 1,000.
const dayBefore = (n) => new Date(Date.UTC(2026, 11, 21) - n * 864e5).toISOString().slice(0, 10);
const OLDEST_FIRST = Array.from({ length: 1200 }, (_, i) => ({ sent_on: dayBefore(1199 - i), emails: 100 + i }));
const REPORTS = {
  SALES: { title: 'Daily sales', sql: 'select sales', rows: SALES, columns_metadata: { net_sales: { semantic: 'currency' }, discounts: { semantic: 'currency' }, day: { semantic: 'date' } } },
  ADS: { title: 'Ad spend by day', sql: 'select ads -- by platform', rows: ADS, columns_metadata: { ad_spend: { semantic: 'currency' } }, visibility: 'private' },
  TRAFFIC: { title: 'Store traffic', sql: 'select traffic', rows: TRAFFIC, columns_metadata: { day: { semantic: 'date' }, sessions: { semantic: 'count' } } },
  TYPES: { title: 'Product types', sql: 'select types', rows: [{ product_type: 'Tees', styles: 40 }, { product_type: 'Caps', styles: 12 }] },
  LATE: { title: 'Emails sent', sql: 'select emails', rows: OLDEST_FIRST },
  HUGE: { title: 'Every visit', sql: 'select visits', rows: Array.from({ length: 5200 }, (_, i) => ({ visitor: `v${i}`, visits: 1 })) },
  BROKEN: { title: 'Broken later', sql: 'select broken', rows: OLDEST_FIRST, fails_after: 1000 },
};
const BOARD = [
  { id: 'T1', report_id: 'SALES', title: 'Net sales', visual_type: 'combo', visual_config: { x_field: 'day', measures: ['net_sales'], y_field: 'net_sales', sort: 'none' }, layout: { x: 0, y: 0, w: 6, h: 4 } },
  { id: 'T2', report_id: 'SALES', title: 'By day', visual_type: 'table', visual_config: {}, layout: { x: 6, y: 0, w: 6, h: 4 } },
  { id: 'T3', report_id: 'SALES', title: 'Sales', visual_type: 'kpi', visual_config: { y_field: 'net_sales' }, layout: { x: 0, y: 4, w: 3, h: 2 } },
  { id: 'S1', report_id: null, title: 'Stores', visual_type: 'section', visual_config: {}, layout: { x: 0, y: 6, w: 12, h: 1 } },
];
const total = (rows, k) => rows.reduce((n, r) => n + r[k], 0);

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 1000 } });
  let n = 0;
  const ok = (name, cond, extra) => { assert.ok(cond, name + (extra === undefined ? '' : ` — got ${JSON.stringify(extra)}`)); n += 1; console.log('  ok   ' + name); };
  try {
    const prepare = async (page) => {
      page.setDefaultTimeout(8000);
      await page.addInitScript(PERSIST_FAKE_DB);
      await page.addInitScript((reports) => {
        window.__QUERIES__ = [];
        window.__FAKE_RPC_HANDLERS__ = Object.assign(window.__FAKE_RPC_HANDLERS__ || {}, {
          chat_run_readonly_query: async (args) => {
            const sql = String(args.query).trim();
            window.__QUERIES__.push(sql);
            const plain = reports.find((r) => sql === r.sql);
            const at = args.p_offset || 0;
            if (plain && plain.fails_after && at >= plain.fails_after) return { data: null, error: { message: 'connection lost' } };
            if (plain) return { data: plain.rows.slice(at, at + 1000), error: null };
            // What Postgres does with the one query shape Add data writes.
            const inner = reports.find((r) => sql.includes(`(\n${r.sql}\n) as added`));
            if (!inner) return undefined;
            const keys = [...sql.split('group by ')[1].split('order by')[0].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
            const sums = [...sql.matchAll(/sum\(nullif\("([^"]+)"/g)].map((m) => m[1]);
            const out = new Map();
            for (const r of inner.rows) {
              const k = JSON.stringify(keys.map((x) => r[x]));
              if (!out.has(k)) out.set(k, Object.fromEntries(keys.map((x) => [x, r[x]]).concat(sums.map((x) => [x, 0]))));
              for (const x of sums) out.get(k)[x] += Number(r[x]);
            }
            return { data: [...out.values()].slice(at, at + 1000), error: null };
          },
        });
      }, Object.values(REPORTS));
    };
    const seed = (page, reports = REPORTS, board = BOARD) => page.evaluate(({ tiles, reports: list }) => {
      const db = window.__FAKE_DB__;
      const base = db.silo_chat_saved_reports.find((r) => r.id === 'R1');
      db.silo_chat_saved_reports = Object.entries(list).map(([id, r]) => ({ ...base, id, title: r.title, queries_run: [r.sql], answer: null,
        columns_metadata: r.columns_metadata || {}, parameters: [], visibility: r.visibility || 'company', ...(r.source ? { source: r.source, company_entity_id: null } : {}) }));
      db.dashboard_widgets = tiles.map((w, i) => ({ dashboard_id: 'D1', query_index: 0, sort_order: i, ...w }));
      sessionStorage.setItem('__FAKE_DB_STATE__', JSON.stringify({ dashboards: db.dashboards, dashboard_widgets: db.dashboard_widgets,
        silo_chat_saved_reports: db.silo_chat_saved_reports, dashboard_filter_views: db.dashboard_filter_views }));
    }, { tiles: board, reports });
    const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(700); await page.screenshot({ path: `${SHOTS}/${name}.png`, animations: 'disabled' }); } };
    const { page, errors } = await suite.newPage();
    await prepare(page);
    const board = `${suite.BASE}/v3/dashboard.html?id=D1&edit=1`;
    await page.goto(board);
    await seed(page);
    await page.goto(board);
    await page.waitForSelector('[gs-id="T1"] canvas');
    const tile = (id) => page.evaluate((x) => { const w = window.__siloDashboard.runtime.getWidgets().find((y) => y.id === x); return { visual_type: w.visual_type, title: w.title, cfg: w.visual_config, preview: !!w.preview }; }, id);
    const report = (id) => page.evaluate((x) => window.__FAKE_DB__.silo_chat_saved_reports.find((r) => r.id === x), id);
    const open = async (id) => { await page.click(`.dw[data-widget-id="${id}"] [data-act="configure"]`); await page.waitForSelector('#inspector.open'); };
    const totals = () => page.$$eval('#inspRows table', ([t]) => Object.fromEntries([...t.tHead.rows[0].cells].map((c, i) => [c.querySelector('.v3-tog')?.textContent || 'label', t.tFoot.rows[0].cells[i].textContent])));
    const number = (s) => Number(String(s).replace(/[^0-9.-]/g, ''));

    const q = (sel) => page.locator(sel).count();
    const values = async (label) => { const at = await page.$$eval('#inspRows thead th', (ths, l) => ths.findIndex((t) => t.querySelector('.v3-tog')?.textContent === l), label);
      return page.$$eval('#inspRows tbody tr', (trs, i) => trs.map((r) => r.cells[i].textContent), at); };

    console.log('── the page ──');
    ok('the board uses the whole width while editing', await page.evaluate(() => document.getElementById('grid').clientWidth) > 1150);
    await open('T1');
    await page.waitForSelector('#inspStage canvas');
    ok('the tile itself is in the page, not a copy', await q('.dw[data-widget-id="T1"]') === 1 && await q('#inspStage .dw[data-widget-id="T1"]') === 1);
    ok('nothing behind it takes focus', await page.evaluate(() => document.getElementById('silo-app').inert));
    ok('the rows are the chart\'s own groups', await q('#inspRows tbody tr') === 14);
    ok('totals are over every row', number((await totals())['Net Sales']) === total(SALES, 'net_sales'), await totals());
    await page.click('#inspRows [data-measure="orders"]');
    ok('a heading puts its column on the chart', (await tile('T1')).cfg.measures.join() === 'net_sales,orders');
    ok('...and says so', await page.getAttribute('[data-measure="orders"]', 'aria-pressed') === 'true');
    await page.click('#inspRows [data-measure="orders"]');
    await page.click('#inspRows [data-measure="net_sales"]');
    ok('the last column stays, because a chart draws something', (await tile('T1')).cfg.measures.join() === 'net_sales');
    await page.selectOption('#inspSort', 'desc');
    ok('the rows are in the chart\'s order', (await page.textContent('#inspRows tbody th')) === '2026-12-21');
    await page.selectOption('#inspAgg', 'avg');
    ok('...and are combined the way the chart combines them', number((await values('Net Sales'))[0]) === 9550, await values('Net Sales'));
    await page.selectOption('#inspAgg', 'sum');
    await page.selectOption('#inspSort', 'none');

    console.log('\n── add data ──');
    await page.click('#btnAddData');
    await page.waitForSelector('[data-report="ADS"]');
    ok('reports that share a column come first, and say which', (await page.textContent('.v3-report-card >> nth=0')).includes('by Day') && await page.getAttribute('.v3-report-card >> nth=0', 'data-report') === 'TRAFFIC');
    ok('the tile\'s own report is not offered', await q('[data-report="SALES"]') === 0);
    await page.click('[data-report="TYPES"]');
    await page.waitForSelector('#addBody .v3-empty:has-text("Nothing in common")');
    await page.click('#addBody [data-act="back"]');
    await page.click('[data-report="LATE"]');
    await page.waitForSelector('#addBody .v3-match, #addBody .v3-empty:not([role])');
    ok('days past a report\'s first 1,000 rows are found', await q('.v3-match') === 1 && (await page.textContent('.v3-match b')) === '14 of 14', await page.textContent('#addBody'));
    ok('...and their totals are whole', number(await page.textContent('.v3-ticks label:has([data-add-col="emails"]) span')) === total(OLDEST_FIRST.slice(-14), 'emails'));
    await page.click('#addBody [data-act="back"]');
    await page.click('[data-report="HUGE"]');
    await page.waitForSelector('#addBody .v3-empty:not([role])');
    ok('a report too long to read through says how far it was read', (await page.textContent('#addBody .v3-empty')) === 'Nothing in common in this report\'s first 5,000 rows.', await page.textContent('#addBody'));
    await page.click('#addBody [data-act="back"]');
    await page.click('[data-report="BROKEN"]');
    await page.waitForSelector('#addBody .v3-empty:not([role])');
    ok('a report that stops part way is not called unrelated', (await page.textContent('#addBody .v3-empty')) === 'This report could not be read: connection lost.', await page.textContent('#addBody'));
    await page.click('#addBody [data-act="back"]');
    await page.click('[data-report="TRAFFIC"]');
    await page.waitForSelector('#btnAddColumns');
    ok('a partial match says how much', (await page.textContent('.v3-match b')) === '9 of 14');
    await page.click('#addBody [data-act="back"]');
    await page.click('[data-report="ADS"]');
    await page.waitForSelector('#btnAddColumns');
    ok('days are found by their values, whatever the column is called', (await page.textContent('.v3-match b')) === '14 of 14');
    const inRange = ADS.filter((r) => DAYS.includes(r.spend_date));
    ok('each column shows its total over what lines up', number(await page.textContent('.v3-ticks label:has([data-add-col="ad_spend"]) span')) === total(inRange, 'ad_spend'));
    await shot(page, 'add-match');
    await page.click('#btnAddColumns');
    await page.waitForSelector('#inspRows [data-measure="ad_spend"][aria-pressed="true"]');
    ok('two rows a day do not count it twice', number((await totals())['Ad Spend']) === total(inRange, 'ad_spend'), await totals());
    ok('...on any one day either', number((await values('Ad Spend'))[0]) === ADS.filter((r) => r.spend_date === DAYS[0]).reduce((x, r) => x + r.ad_spend, 0));
    ok('...and the tile\'s own totals are unmoved', number((await totals())['Net Sales']) === total(SALES, 'net_sales'));
    await shot(page, 'added');

    console.log('\n── a measure in steps ──');
    await page.click('[data-ms-new]');
    await page.waitForSelector('#readyBackdrop.open');
    await shot(page, 'ready');
    const ready = await page.$$eval('[data-ready]', (b) => b.map((x) => [x.querySelector('span').textContent, x.querySelector('b').textContent]));
    ok('ready-made measures come with their answer', ready.some(([l, v]) => l === 'Net Sales per order' && number(v) === Math.round(total(SALES, 'net_sales') / total(SALES, 'orders') * 100) / 100), ready);
    await page.click('[data-ready="blank"]');
    ok('it cannot be saved before it says something', await page.isDisabled('[data-ms-save]') && (await page.textContent('#msNeed')) === 'Pick a column');
    ok('...and Done waits for it', await page.isDisabled('#btnCloseInspector'));
    await page.keyboard.press('Escape');
    ok('Escape does not throw it away', await page.isVisible('#inspMeasure'));
    await page.selectOption('#st-0-field', 'net_sales');
    await page.click('[data-st-add="column"]');
    ok('an unfinished step says what it needs', (await page.textContent('#msNeed')) === 'Pick a column' && await q('.v3-step.is-gap') === 1);
    await page.selectOption('#inspX', 'channel');
    ok('the tile can still be regrouped while a measure is written', await q('#inspRows tbody tr') === 2, await q('#inspRows tbody tr'));
    await page.selectOption('#inspX', 'day');
    await page.selectOption('#st-1-field', 'ad_spend');
    ok('a step on added data cannot be split by a column it does not have', await q('[data-step="1"] [data-st-where]') === 0 && await q('[data-step="0"] [data-st-where]') === 1);
    await page.click('#msName');
    await page.keyboard.type('Sales per ad dollar', { delay: 5 });
    ok('typing keeps its place', await page.inputValue('#msName') === 'Sales per ad dollar');
    ok('the draft is a column in the rows', (await page.textContent('#inspRows th.is-draft')).includes('Sales per ad dollar'));
    ok('nothing unfinished is in what Save would write', !JSON.stringify((await tile('T1')).cfg).includes('draft') && (await tile('T1')).preview);
    ok('Save waits for a name and a column, then opens', await page.isEnabled('[data-ms-save]'));
    await shot(page, 'draft');
    await page.click('[data-ms-mode="formula"]');
    ok('Formula shows what the steps say', (await page.inputValue('#msFormula')) === 'net_sales / ad_spend');
    await shot(page, 'draft-formula');
    await page.click('[data-ms-mode="steps"]');
    ok('...and back again', (await page.inputValue('#st-1-field')) === 'ad_spend');
    await page.click('[data-ms-save]');
    await page.waitForSelector('#inspMeasure', { state: 'hidden' });
    const ratio = total(SALES, 'net_sales') / total(inRange, 'ad_spend');
    ok('its total is total over total', Math.abs(number((await totals())['Sales per ad dollar']) - ratio) < 0.01, [await totals(), ratio]);
    ok('a new measure goes on the chart', (await tile('T1')).cfg.measures.join() === 'sales_per_ad_dollar');
    ok('a measure over added data stays on the tile, not the report', !!(await tile('T1')).cfg.local_measures.sales_per_ad_dollar && !(await report('SALES')).columns_metadata.sales_per_ad_dollar);
    ok('data a measure needs cannot be taken away', await page.isDisabled('[data-set-remove]') && (await page.getAttribute('[data-set-remove]', 'title')).includes('Sales per ad dollar'));

    await page.click('[data-ms-new]');
    await page.click('[data-ready]:has-text("Net Sales per order")');
    await page.click('[data-step="0"] [data-st-where]');
    await page.selectOption('#st-0-wvalue', 'Stores');
    await page.click('[data-st-add="number"]');
    await page.fill('#st-2-label', 'Uplift');
    ok('a number needs its value', (await page.textContent('#msNeed')) === 'Type the number');
    await page.fill('#st-2-value', '2');
    await page.fill('#msName', 'Store sales per order');
    const stores = total(SALES.filter((r) => r.channel === 'Stores'), 'net_sales') / total(SALES, 'orders') * 2;
    ok('a where narrows one step only', Math.abs(number((await totals())['Store sales per order']) - stores) < 0.01, [await totals(), stores]);
    await page.click('[data-ms-save]');
    await page.waitForSelector('#inspMeasure', { state: 'hidden' });
    const saved = await report('SALES');
    ok('any other measure is saved on the report', saved.columns_metadata.store_sales_per_order.formula.includes('channel = "Stores"'), saved.columns_metadata);
    ok('...with its number as a filter people can move', saved.parameters.some((p) => p.key === 'uplift' && p.default === '2'), saved.parameters);
    await page.click('[data-ms-edit="store_sales_per_order"]');
    ok('Edit opens it as the same steps', await page.inputValue('#st-0-wvalue') === 'Stores' && await q('[data-step]') === 3);
    await page.fill('#msName', 'Store value');
    await page.click('[data-ms-save]');
    await page.waitForSelector('#inspMeasure', { state: 'hidden' });
    ok('renaming keeps the column tiles point at', (await report('SALES')).columns_metadata.store_sales_per_order.label === 'Store value');
    await page.click('[data-ms-edit="store_sales_per_order"]');
    await page.click('[data-ms-delete]');
    await page.waitForSelector('#inspMeasure', { state: 'hidden' });
    ok('a measure can be deleted', !(await report('SALES')).columns_metadata.store_sales_per_order && await q('[data-measure="store_sales_per_order"]') === 0);

    console.log('\n── every kind of tile ──');
    await page.click('#btnCloseInspector');
    ok('Done puts the tile back on the board', await q('#grid [gs-id="T1"] .dw[data-widget-id="T1"] canvas') === 1 && !(await page.isVisible('#inspector')));
    ok('...and the board can be used again', !(await page.evaluate(() => document.getElementById('silo-app').inert)));
    await open('T2');
    await page.click('[data-col-show="units"]');
    ok('a table picks its columns', !(await tile('T2')).cfg.columns.includes('units') && await q('#inspStage th:has-text("Units")') === 0);
    await page.fill('#inspStage [data-role="table-search"]', '2026-12-08');
    await page.waitForFunction(() => document.querySelectorAll('#inspStage .dw-table tbody tr').length === 2);
    ok('a table can be searched while it is open', true);
    await shot(page, 'table');
    await page.click('#btnCancelInspector');
    await page.waitForSelector('#inspector', { state: 'hidden' });
    ok('Cancel puts back what was there', (await tile('T2')).cfg.columns === undefined && await q('[gs-id="T2"] th:has-text("Units")') === 1);
    await open('T3');
    await page.click('[data-measure="orders"]');
    await page.waitForFunction(() => document.querySelector('#inspStage .dw-kpi-value')?.textContent.includes('2,415'));
    ok('a KPI is one heading away from another number', (await tile('T3')).cfg.y_field === 'orders');
    await page.keyboard.press('Escape');
    ok('Escape is Done', !(await page.isVisible('#inspector')) && (await tile('T3')).cfg.y_field === 'orders');
    await open('S1');
    await page.fill('#inspTitle', 'Our stores');
    await page.fill('#inspNote', 'Seven of them');
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => document.querySelector('[gs-id="S1"] .dw-section-note')?.textContent === 'Seven of them');
    ok('a section takes a title and a line under it', (await page.textContent('[gs-id="S1"] .dw-section-title')) === 'Our stores');
    await page.click('#btnCloseInspector');

    console.log('\n── saved, and opened again ──');
    await page.click('#btnSave');
    await page.waitForFunction(() => /saved/i.test(document.getElementById('status').textContent) && !window.__siloDashboard.builder.isDirty());
    ok('sharing the board shares the report it borrows from', (await report('ADS')).visibility === 'company');
    await page.evaluate(() => { const db = window.__FAKE_DB__; sessionStorage.setItem('__FAKE_DB_STATE__', JSON.stringify({ dashboards: db.dashboards, dashboard_widgets: db.dashboard_widgets,
      silo_chat_saved_reports: db.silo_chat_saved_reports, dashboard_filter_views: db.dashboard_filter_views })); });
    await page.goto(board);
    await page.waitForSelector('[gs-id="T1"] canvas');
    await open('T1');
    ok('a reload draws the same answer', Math.abs(number((await totals())['Sales per ad dollar']) - ratio) < 0.01, await totals());
    await page.click('[data-ms-edit="sales_per_ad_dollar"]');
    await page.click('[data-ms-delete]');
    await page.waitForSelector('#inspMeasure', { state: 'hidden' });
    await page.click('[data-measure="ad_spend"]');
    await page.click('[data-set-remove]');
    await page.waitForSelector('[data-set-remove]', { state: 'detached' });
    ok('taking the data away takes its columns off the chart', !JSON.stringify((await tile('T1')).cfg).includes('ad_spend') && await q('[data-measure="ad_spend"]') === 0, (await tile('T1')).cfg);
    await page.click('#btnCancelInspector');
    await page.waitForSelector('#inspector', { state: 'hidden' });
    ok('Cancel brings it back', (await tile('T1')).cfg.added.length === 1 && !!(await tile('T1')).cfg.local_measures.sales_per_ad_dollar);
    ok('...and leaves nothing to save', !(await page.evaluate(() => window.__siloDashboard.builder.isDirty())));

    console.log('\n── a report that is out of reach ──');
    await seed(page, { SALES: REPORTS.SALES, TYPES: REPORTS.TYPES }, [{ ...BOARD[0], visual_config: { ...BOARD[0].visual_config, measures: ['net_sales', 'ad_spend'],
      added: [{ report_id: 'ADS', query_index: 0, title: 'Ad spend by day', on: [{ base: 'day', theirs: 'spend_date' }], columns: [{ from: 'ad_spend', as: 'ad_spend', label: 'Ad spend', semantic: 'currency' }] }] } }]);
    await page.goto(board);
    await page.waitForSelector('[gs-id="T1"] canvas');
    ok('the tile keeps its own numbers and names what is missing', (await page.textContent('[gs-id="T1"] .dw-foot-warn')).includes('Ad spend by day is private to someone else or was deleted'));

    ok('no page errors', errors.length === 0, errors);

    console.log('\n── dark and phone ──');
    for (const [name, opts] of [['dark', { viewport: { width: 1440, height: 1000 }, colorScheme: 'dark' }], ['phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }]]) {
      const context = await suite.newContext(opts);
      const p = await context.newPage();
      await prepare(p);
      if (name === 'dark') await p.addInitScript(() => { const set = () => document.documentElement && document.documentElement.setAttribute('data-theme', 'dark'); set(); document.addEventListener('DOMContentLoaded', set); });
      await p.goto(board);
      await seed(p);
      await p.goto(board);
      await p.waitForSelector('[gs-id="T1"] canvas');
      await p.click('.dw[data-widget-id="T1"] [data-act="configure"]');
      await p.waitForSelector('#inspRows table');
      await shot(p, `${name}-open`);
      await p.click('[data-ms-new]');
      await p.click('[data-ready]:has-text("Net Sales per order")');
      ok(`${name}: the page does not scroll sideways`, await p.evaluate(() => { const e = document.getElementById('inspector'); return e.scrollWidth <= e.clientWidth; }));
      await shot(p, `${name}-draft`);
      await context.close();
    }
  } finally { await suite.close(); }
  console.log(`\n  tile editor: ${n} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
