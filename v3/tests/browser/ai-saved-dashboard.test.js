/* A dashboard an AI saved, from the connector's own output to the real page.
 *
 * The board below goes through buildDashboard() (supabase/functions/mcp), which
 * is what the save tool sends to the database, and is then drawn by the real
 * dashboard.html. So a tile the connector accepts and the page cannot draw
 * fails here.
 *
 * V3_SHOT_DIR writes screenshots. */
'use strict';
const assert = require('assert/strict');
const { startSuite, PERSIST_FAKE_DB, REPO_ROOT } = require('../lib/harness');

const SHOTS = process.env.V3_SHOT_DIR;
const Q = (n) => `00000000-0000-4000-8000-00000000000${n}`;
const CHANNELS = ['Online', 'Retail', 'Wholesale'];
const DAYS = Array.from({ length: 28 }, (_, i) => new Date(Date.UTC(2026, 10, 25 + i)).toISOString().slice(0, 10));
const daily = DAYS.flatMap((day, i) => CHANNELS.map((channel, c) => ({
  day, channel, net_sales: (3 - c) * (9000 + 700 * ((i * 5) % 9)), last_year: (3 - c) * (8200 + 600 * ((i * 3) % 8)),
  orders: (3 - c) * (100 + ((i * 7) % 20)), sessions: (3 - c) * 4100, ad_spend: c === 0 ? 5200 + 200 * (i % 5) : 0 })));
const pos = Array.from({ length: 9 }, (_, i) => ({ po_name: `PO ${4100 + i}`, vendor: ['North Mill', 'Harbor Goods'][i % 2], units: 400 * (i + 2), received: 90 * i, cost: 5200 * (i + 1), late_days: i * 3 - 6 }));
const ads = ['Hook A', 'Hook B', 'Founder', 'Drill', 'Unboxing'].map((ad, i) => ({ ad, tag: ['UGC', 'Studio'][i % 2], spend: 4000 * (i + 1), credited: 9000 * (5 - i), clicks: 700 * (i + 2), goal: 20000 }));
// What the person was shown, which is not what the filters default to.
const SHOWN = { from: '2026-11-27', to: '2026-12-20' };

const kept = (n, sql, rows, parameters) => ({ id: Q(n), today: '2026-12-22', sql, parameters,
  columns: Object.entries(rows[0]).map(([name, v]) => ({ name, repeated: false, type: name === 'day' ? 'date' : typeof v === 'number' ? 'number' : 'string' })),
  runs: [{ params: parameters.length ? SHOWN : {}, rows_hash: 'a', row_count: rows.length, has_more: false, ms: 900 }] });
const RANGE = [{ key: 'from', type: 'date', label: 'From', default: 'today-27d', date_basis: 'company' }, { key: 'to', type: 'date', label: 'To', default: 'today', date_basis: 'company' }];
const KEPT = [
  kept(1, 'select daily from sales_v join traffic_v using (day) join spend_v using (day) where day between {{from}} and {{to}}', daily, RANGE),
  kept(2, "select pos from purchase_orders_v where due >= '2026-11-27'", pos, []),
  kept(3, "with tags(ad, tag) as (values ('Hook A', 'UGC')) select ads, 20000 as goal from ads_v join tags using (ad) where day between {{from}} and {{to}}", ads, RANGE),
];
const d = { query_id: Q(1) }; const p2 = { query_id: Q(2) }; const a = { query_id: Q(3) };
const ARGS = {
  name: 'Trading and ads', layout: 'lead', filter_values: SHOWN,
  queries: [
    { ...d, title: 'Sales, traffic and spend by day', columns: { net_sales: { label: 'Net sales', format: 'currency' }, last_year: { label: 'Last year', format: 'currency' }, ad_spend: { label: 'Ad spend', format: 'currency' } },
      measures: [{ name: 'Conversion', formula: 'orders / sessions', format: 'fraction' }, { name: 'MER', formula: 'net_sales / ad_spend', format: 'number' }] },
    { ...p2, title: 'Open purchase orders', columns: { po_name: { label: 'PO', record: 'po' }, cost: { format: 'currency' } }, fixed_dates: { label: 'due after Nov 27', dates: ['2026-11-27'] } },
    { ...a, title: 'Ads with their tags', columns: { spend: { format: 'currency' }, credited: { format: 'currency' } }, typed_list: 'Tags' },
  ],
  tiles: [
    { ...d, type: 'kpi', title: 'Net sales', values: ['net_sales'], compare_to: 'last_year', compare_label: 'the same 24 days last year' },
    { ...d, type: 'kpi', title: 'Conversion', values: ['Conversion'] },
    { ...d, type: 'kpi', title: 'MER', values: ['MER'] },
    { ...p2, type: 'kpi', title: 'On order', values: ['cost'] },
    { type: 'section', title: 'Sales' },
    { ...d, type: 'line', title: 'Sales against last year', across: 'day', values: ['net_sales', 'last_year'] },
    { ...d, type: 'bar', title: 'By channel', across: 'channel', values: ['net_sales'], target: 'last_year' },
    { ...d, type: 'combo', title: 'Spend and return', across: 'day', values: ['ad_spend', 'MER'] },
    { ...d, type: 'heatmap', title: 'Channel by day', down: 'channel', across: 'day', values: ['net_sales'] },
    { ...d, type: 'matrix', title: 'Orders grid', down: 'day', across: 'channel', values: ['orders'], totals: true },
    { ...d, type: 'donut', title: 'Mix', across: 'channel', values: ['net_sales'] },
    { ...d, type: 'waterfall', title: 'Build-up', across: 'channel', values: ['net_sales'] },
    { type: 'section', title: 'Ads and stock' },
    { ...a, type: 'bubble', title: 'Spend against credit', across: 'ad', values: ['spend', 'credited', 'clicks'] },
    { ...a, type: 'bar', title: 'Credit by ad', across: 'ad', values: ['credited'], target: 'goal' },
    { ...a, type: 'treemap', title: 'Spend by tag', across: 'ad', group: 'tag', values: ['spend'] },
    { ...p2, type: 'range', title: 'Ordered and received', across: 'po_name', values: ['units', 'received'] },
    { ...p2, type: 'table', title: 'What is late', columns: ['po_name', 'vendor', 'units', 'received', 'cost', 'late_days'], sort_by: 'late_days', bars_in: ['units'], highlight: [{ column: 'late_days', when: 'gt', value: 7, as: 'bad' }] },
    { type: 'snapshot', title: 'What to act on', text: 'Chase **PO 4108**.' },
  ],
};

(async () => {
  const { buildDashboard, checkRequest } = await import(`file://${REPO_ROOT}/supabase/functions/mcp/save-dashboard.mjs`);
  assert.deepEqual(checkRequest(ARGS), []);
  const { problems, dashboard } = buildDashboard(ARGS, KEPT);
  assert.deepEqual(problems, []);

  const suite = await startSuite({ viewport: { width: 1440, height: 1000 } });
  let n = 0;
  const ok = (name, cond, extra) => { assert.ok(cond, name + (extra === undefined ? '' : ` — got ${JSON.stringify(extra)}`)); n += 1; console.log('  ok   ' + name); };
  try {
    const { page, errors } = await suite.newPage();
    page.setDefaultTimeout(8000);
    await page.addInitScript(PERSIST_FAKE_DB);
    await page.addInitScript((sets) => {
      window.__FAKE_RPC_HANDLERS__ = Object.assign(window.__FAKE_RPC_HANDLERS__ || {}, {
        chat_run_readonly_query: async (args) => {
          (window.__ASKED__ = window.__ASKED__ || []).push(String(args.query));
          const hit = Object.entries(sets).find(([word]) => new RegExp(`select ${word}\\b`).test(String(args.query)));
          return hit ? { data: hit[1], error: null } : undefined;
        },
      });
    }, { daily, pos, ads });
    const open = async (q = '') => { await page.goto(`${suite.BASE}/v3/dashboard.html?id=D1${q}`); await page.waitForFunction(() => window.__siloDashboard); };
    await open();
    // As silo_api_save_dashboard writes it.
    await page.evaluate(({ board, sqls }) => {
      const db = window.__FAKE_DB__;
      const base = db.silo_chat_saved_reports.find((r) => r.id === 'R1');
      board.reports.forEach((r, i) => db.silo_chat_saved_reports.push({ ...base, id: `AI${i}`, title: r.title, source: 'manual', visibility: 'private',
        answer: r.answer || null, queries_run: r.query_id ? [sqls[r.query_id].sql] : [], columns_metadata: r.columns ? Object.fromEntries(Object.entries(r.columns).map(([k, m]) => [k, r.records[k] ? { ...m, record: r.records[k] } : m])) : null, parameters: r.query_id ? sqls[r.query_id].parameters : null }));
      db.dashboard_widgets = board.tiles.map((t, i) => ({ id: `T${i}`, dashboard_id: 'D1', query_index: 0, sort_order: i, title: t.title,
        report_id: t.report === null ? null : `AI${t.report}`, visual_type: t.visual_type, visual_config: t.visual_config, layout: t.layout }));
      Object.assign(db.dashboards[0], { name: board.name, filter_state: board.filter_state, visibility: 'private', made_in: { app: 'Claude', saved_at: '2026-12-22T21:00:00Z', tiles: board.tiles.length, report_ids: [] } });
      sessionStorage.setItem('__FAKE_DB_STATE__', JSON.stringify({ dashboards: db.dashboards, dashboard_widgets: db.dashboard_widgets,
        silo_chat_saved_reports: db.silo_chat_saved_reports, dashboard_filter_views: db.dashboard_filter_views }));
    }, { board: dashboard, sqls: Object.fromEntries(KEPT.map((k) => [k.id, k])) });
    await open();

    const at = (title) => `[gs-id="T${ARGS.tiles.findIndex((t) => t.title === title)}"]`;
    for (const t of ARGS.tiles) {
      const want = { section: '.dw-section-title', kpi: '.dw-kpi-value', table: '.dw-table', matrix: 'table', snapshot: '.dw-answer' }[t.type] || 'canvas';
      await page.waitForSelector(`${at(t.title)} ${want}`);
    }
    ok(`all ${ARGS.tiles.length} tiles draw`, await page.locator('.dw-empty, .dw-error, .dw-notice').count() === 0, await page.locator('.dw-empty, .dw-error, .dw-notice').allTextContents());

    const asked = await page.evaluate(() => window.__ASKED__.filter((q) => / between /.test(q)));
    ok('it opens on the dates the person was shown', asked.length > 0 && asked.every((q) => q.includes("between date '2026-11-27' and date '2026-12-20'")), asked[0]);

    const total = (k) => daily.reduce((s, r) => s + r[k], 0);
    const kpi = async (title) => (await page.textContent(`${at(title)} .dw-kpi-value`)).trim();
    ok('a headline is the sum of every row', (await kpi('Net sales')) === `$${(total('net_sales') / 1e6).toFixed(1).replace('.0', '')}M`, await kpi('Net sales'));
    ok('a rate is pooled, not averaged', (await kpi('Conversion')) === `${Number((100 * total('orders') / total('sessions')).toFixed(2))}%`, await kpi('Conversion'));
    ok('a rate over two sources is too', Number(await kpi('MER')).toFixed(1) === (total('net_sales') / total('ad_spend')).toFixed(1), await kpi('MER'));
    ok('the headline says what it is against', (await page.textContent(at('Net sales'))).includes('last year'));

    // At 1440 and at a narrow laptop, where names and comparisons run long.
    for (const width of [1440, 1100]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.waitForTimeout(300);
      const cut = await page.evaluate(() => [...document.querySelectorAll('[data-reader-kind="kpi"]')].flatMap((t) => {
        const head = t.querySelector('.dw-head').getBoundingClientRect();
        const box = t.querySelector('.grid-stack-item-content').getBoundingClientRect();
        return [...t.querySelectorAll('.dw-kpi-value, .dw-kpi-label, .dw-kpi-delta')].map((e) => [t.textContent.trim().slice(0, 20), e.className, e.getBoundingClientRect()])
          .filter(([, , r]) => r.top < head.bottom - 1 || r.bottom > box.bottom + 1).map(([a, b]) => `${a} ${b}`);
      }));
      ok(`no headline number is cut off at ${width}`, cut.length === 0, cut);
      ok(`a wide table has the whole row at ${width}`, await page.evaluate((s) => document.querySelector(s).offsetWidth > document.querySelector('#grid').clientWidth * 0.95, at('What is late')));
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    ok('a headline is captioned with its column\'s label', /Net sales ·/.test(await page.textContent(`${at('Net sales')} .dw-kpi-label`)), await page.textContent(`${at('Net sales')} .dw-kpi-label`));

    const sub = (title) => page.textContent(`${at(title)} .dw-sub`);
    ok('typed dates are said on the tile', (await sub('What is late')).includes('Fixed: due after Nov 27'), await sub('What is late'));
    ok('a typed list says when it was typed', (await sub('Spend by tag')).includes('Tags from Dec 22'), await sub('Spend by tag'));
    ok('a typed goal says when it was typed', (await sub('Credit by ad')).includes('Goal from Dec 22'), await sub('Credit by ad'));
    ok('a live tile says neither', !/Fixed|from Dec/.test(await sub('By channel')));
    ok('written text is a dated snapshot', (await sub('What to act on')) === 'Snapshot: Dec 22', await sub('What to act on'));
    ok('the page says where it was made', (await page.textContent('#headerMadeIn')) === 'Made in Claude, saved Dec 22');
    const keys = await page.evaluate(() => [...new Set(window.__siloDashboard.runtime.getWidgets().flatMap((w) => (w.report_parameters || []).map((p) => p.key)))]);
    assert.deepEqual(keys, ['from', 'to']); ok('one From and one To for the whole board', true);
    // The canvas opens this same dashboard and turns these cells into records.
    ok('a PO column carries its record', dashboard.reports[1].records.po_name === 'po');
    if (SHOTS) {
      await page.waitForTimeout(600);
      await page.evaluate(() => { for (const e of [document.body, ...document.querySelectorAll('.silo-app,.silo-main,.v3-canvas')]) { e.style.height = 'auto'; e.style.overflow = 'visible'; } });
      await page.screenshot({ path: `${SHOTS}/ai-saved.png`, fullPage: true, animations: 'disabled' });
    }

    // Once somebody rewrites the SQL without the typed dates, the label goes.
    await page.evaluate(() => {
      const w = window.__siloDashboard.runtime.getWidgets().find((x) => x.title === 'What is late');
      const db = window.__FAKE_DB__;
      db.silo_chat_saved_reports.find((r) => r.id === w.report_id).queries_run = ['select pos from purchase_orders_v'];
      sessionStorage.setItem('__FAKE_DB_STATE__', JSON.stringify({ dashboards: db.dashboards, dashboard_widgets: db.dashboard_widgets,
        silo_chat_saved_reports: db.silo_chat_saved_reports, dashboard_filter_views: db.dashboard_filter_views }));
    });
    await open();
    await page.waitForSelector(`${at('What is late')} .dw-table`);
    ok('a rewritten query is not still called fixed', !(await sub('What is late')).includes('Fixed'));

    // Saving a report again in the Report Builder keeps what its columns are.
    await page.evaluate(() => {
      const db = window.__FAKE_DB__;
      db.silo_chat_saved_reports.find((x) => x.id === 'R10').columns_metadata = { platform: { label: 'Platform', record: 'vendor' }, gone: { record: 'po' }, sum_spend: { semantic: 'currency' } };
      sessionStorage.setItem('__FAKE_DB_STATE__', JSON.stringify({ dashboards: db.dashboards, dashboard_widgets: db.dashboard_widgets,
        silo_chat_saved_reports: db.silo_chat_saved_reports, dashboard_filter_views: db.dashboard_filter_views }));
    });
    const resaved = async (id, rows) => {
      await page.goto(`${suite.BASE}/v3/report-builder.html?id=${id}`);
      await page.waitForFunction(() => window.__siloReportBuilder && window.__siloReportBuilder.editing);
      await page.waitForTimeout(400);
      return page.evaluate(async (r) => {
        const answer = window.__FAKE_RPC_HANDLERS__.chat_run_readonly_query;
        window.__FAKE_RPC_HANDLERS__.chat_run_readonly_query = async (args) => (r ? { data: r, error: null } : answer(args));
        await window.__siloReportBuilder.preview();
        return window.__siloReportBuilder.reportPayload().columns_metadata;
      }, rows);
    };
    const guided = await resaved('R10', [{ platform: 'Meta', sum_spend: 5 }]);
    ok('a guided report keeps the record a column names', guided.platform && guided.platform.record === 'vendor', guided);
    ok('...and drops it with the column', !guided.gone, guided);
    const raw = await resaved('AI1');
    ok('a report written in SQL keeps its labels, formats and records', raw && raw.po_name.label === 'PO' && raw.po_name.record === 'po' && raw.cost.semantic === 'currency', raw);
    const none = await resaved('AI1', []);
    ok('...and a preview with no rows takes none of them away', none && none.po_name.label === 'PO' && none.po_name.record === 'po' && none.cost.semantic === 'currency', none);
    assert.deepEqual(errors, []); ok('no page errors', true);
    console.log(`\n${n} checks passed`);
  } finally { await suite.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
