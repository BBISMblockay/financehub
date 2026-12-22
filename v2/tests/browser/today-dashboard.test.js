/* /v2/today.html?canvas=beacon — a dashboard asked for is built ON the canvas.
 *
 * Blake, 2026-12-18: "make the reports and dashboards. work with the user
 * don't direct them away"; "this should have prompted reporting canvas tiles
 * etc, not just text"; "cuase this all youll get if saved/kept for today or
 * reruns" (a kept answer that re-ran as "n 68,245 / n oos 0"). Mockup:
 * https://claude.ai/artifact/6RRg7Rbo1scnMYUxn5zZk2
 *
 * What this suite holds:
 *   1. an answer that carries canvas_tiles is drawn as tiles: KPIs in one row,
 *      then the chart, then the table, beside the answer
 *   2. only the tiles' own statements are re-read, as the reader; a tile that
 *      names a schema look-up, a failed statement or SQL the answer did not
 *      run is never drawn or read
 *   3. figures are true: KPI deltas against their comparison, bars from zero
 *      (a value twice as large is a bar twice as tall)
 *   4. Keep saves ONE private report holding EVERY tile's statement in order
 *      and how each is drawn; Save dashboard reuses it and writes a private
 *      dashboard with one widget per tile
 *   5. a kept dashboard comes back on the next visit as tiles, re-reading
 *      every statement -- never the last one alone
 *   6. without tiles, the picture skips a schema look-up and a row-count
 *      probe for the statement that measures something
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS.
 */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('today-dashboard');

const MUT = process.env.TODAY_DASHBOARD_MUTATION || '';
const MUTATIONS = {
  // The receipt prints the outside address again beside its link.
  twiceurl: ['/today-canvas.js', "    if (outcome.externalUrl && said.indexOf(outcome.externalUrl) !== -1) {", "    if (false) {"],
  // The rows under an answer stay as read before the press.
  stalerows: ['/today-canvas.js', "          try { a.rows = await runAny(a.pictureSql);", "          try { void 0;"],
  keeprows: ['/today-canvas.js', "catch (e) { a.rows = null; a.plan = null; a.rowsError", "catch (e) { void 0; if (0) a.rowsError"],
  // A follow-up replaces the board with no way back.
  noprior: ['/today-canvas.js', "    if (S.preview && a.prior && a.prior.phase === 'done') {", "    if (false) {"],
  // The Workflows icon has no size again.
  blankflows: ['/today-canvas.css', ".tc-preview-beacon .tc-workflows-ico { width: 20px; height: 20px; }", ".tc-preview-beacon .tc-workflows-ico { width: 0; height: 0; }"],
  // The single last statement kept instead of the tile set.
  keeplast: ['/today-canvas.js', "      queries_run: date.plan ? date.plan.queries : (tileSql || [sql]),", "      queries_run: date.plan ? date.plan.queries : [sql],"],
  // Tiles trusted as sent, without checking they ran in this answer.
  trusttiles: ['/today-ask.js', "      if (!Number.isInteger(i) || good.indexOf(i) < 0 || queries[i] !== t.sql || isDiagnostic(t.sql)) return;", "      if (typeof t.sql !== 'string') return;"],
  // A chart axis that starts at the smallest value, not zero.
  notzero: ['/today-tiles.js', "    return { min: nice(lo), max: hi === 0 && lo === 0 ? 1 : nice(hi) };", "    var m = Infinity; points.forEach(function (p) { if (p.v !== null) m = Math.min(m, p.v); }); return { min: m * 0.9, max: nice(hi) };"],
  // The answer drawn as the old single picture even when tiles came back.
  notiles: ['/today-canvas.js', "    a.tiles = S.preview && res.tiles && window.SiloTodayTiles", "    a.tiles = false && res.tiles && window.SiloTodayTiles"],
  // A kept dashboard re-read as its last statement only.
  keptlast: ['/today-canvas.js', "        tiles: spec ? keptTiles(spec, q) : null };", "        tiles: null };"],
  // Save dashboard leaves the widgets unwritten.
  nowidgets: ['/today-canvas.js', "    var w = await S.db.from('dashboard_widgets').insert(", "    var w = { error: null }; void ("],
  // Widgets saved with no fields, so the v3 renderer guesses the column.
  emptyconfig: ['/today-canvas.js', "visual_config: T.widgetConfig(t, a.tiles.tiles[i].rows),", "visual_config: {},"],
  // Any second column treated as an earlier period of the same measure.
  pairasperiod: ['/today-tiles.js', "    if (!hit) return null;", "    if (!hit) return 'prior period';"],
  // A period-suffixed column of a DIFFERENT measure read as this one's past.
  suffixonly: ['/today-tiles.js', "    return base && base === stem(of) ? hit[0] : null;", "    return hit[0];"],
  // Every Monday mails only the report's default statement.
  mondayone: ['/today-canvas.js', "      ...(a.tiles ? { query_indices:", "      ...(false ? { query_indices:"],
  // The picture is the last clean statement whatever it is.
  probepicture: ['/today-ask.js', "        if (q && !isDiagnostic(q) && (pass === 1 || !isProbe(q))) return q;", "        if (q) return q;"],
  // Blake's 2026-12-19 test: two charts stacked, no KPI row, 11 channels as
  // colliding vertical bars, an id as a channel, snake_case names.
  stackcharts: ['/today-tiles.js', "      if (side.length && width >= 640) {", "      if (false) {"],
  nokpirow: ['/today-tiles.js', "    var made = kpis.length ? [] : derivedKpis(", "    var made = true ? [] : derivedKpis("],
  verticalmany: ['/today-tiles.js', "    return ser.points.length > TOP_N || (ser.points.length > 4 && long);", "    return false;"],
  rawid: ['/today-tiles.js', "    if (RAW_ID.test(t)) return 'Unnamed …' + t.slice(-4);", ""],
  snakenames: ['/today-tiles.js', "    if (SNAKE.test(t)) return cap(t.replace(/_/g, ' '));", ""],
  sumroas: ['/today-tiles.js', "  function additive(col) { return !!col && !NOT_ADDITIVE.test(col); }", "  function additive(col) { return !!col; }"],
};
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }
const transform = (rel, source) => {
  if (!MUT) {
    for (const [name, spec] of Object.entries(MUTATIONS)) {
      if (rel.endsWith(spec[0]) && !source.includes(spec[1])) { console.error(`mutation ${name}: pattern missing in ${rel}`); process.exit(3); }
    }
    return source;
  }
  const [file, from, to] = MUTATIONS[MUT];
  if (!rel.endsWith(file)) return source;
  if (!source.includes(from)) { console.error(`mutation ${MUT}: pattern missing in ${rel}`); process.exit(3); }
  return source.split(from).join(to);
};

const USER = 'test-user';
const CO = { id: '11111111-1111-1111-1111-111111111111', title: 'Acme', entity_key: 'acme' };
const BASE = () => ({
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }],
  silo_today_checks: [],
  silo_board_areas: [
    { area_key: 'sales', label: 'Sales', slot: 70, open_href: '/v2/sales.html', active: true },
    { area_key: 'marketing', label: 'Marketing', slot: 50, open_href: '/v2/ads.html', active: true },
    { area_key: 'purchasing', label: 'Purchasing', slot: 20, open_href: '/v2/po-builder.html', active: true },
  ],
  silo_today_record_sources: [
    { table_name: 'sales_by_day', area_key: 'sales', noun: 'day', nouns: 'days', active: true },
  ],
  silo_today_watch_offers: [], silo_today_watch_mutes: [],
  company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  silo_today_kept: [], silo_chat_saved_reports: [], silo_chat_responses: [],
  report_email_schedules: [], supported_business_timezones: [],
  dashboards: [], dashboard_widgets: [],
});

const Q = {
  schema: "select table_name from information_schema.tables where table_name ilike '%sales%'",
  sales7: 'select sum(total_net_sales) as net_sales, sum(net_sales_ly) as net_sales_ly from sales_by_day where KPISALES',
  mer: 'select 3.4 as mer, 3.7 as mer_prior from marketing_kpis_daily where KPIMER',
  late: 'select count(*) as late_pos from v_po_incoming_summary where KPILATE',
  daily: 'select day_date, orders, net_sales, net_sales_ly from sales_by_day where DAILYSALES',
  pos: 'select po_name, factory_name, days_late from v_po_incoming_summary where LATEPOS',
  broken: 'select nope from sales_by_day where BROKEN',
  probe: 'SELECT count(*) AS n, count(qty_sold_30d) AS n_oos FROM inventory_on_hand_current_v where PROBE',
};
const RUN = [Q.schema, Q.sales7, Q.mer, Q.late, Q.daily, Q.pos, Q.broken];
const tile = (i, kind, title, extra) => Object.assign({ query_index: i, sql: RUN[i], kind, title }, extra || {});
const DASH_ANSWER = {
  answer: 'Sales are up 17% on last year this week. Marketing efficiency slipped and three POs are late.',
  queries_run: RUN,
  successful_query_indices: [0, 1, 2, 3, 4, 5],
  canvas_tiles: { title: 'Business this week', tiles: [
    tile(0, 'table', 'Tables'),                                         // schema look-up: never
    tile(6, 'kpi', 'Broken'),                                           // failed: never
    Object.assign(tile(1, 'kpi', 'Forged'), { sql: 'select * from secrets' }), // not what ran: never
    tile(5, 'table', 'POs past ship date'),
    tile(4, 'bars', 'Net sales by day vs last year', { label: 'day_date', value: 'net_sales', compare: 'net_sales_ly', format: 'money' }),
    tile(1, 'kpi', 'Net sales · 7d', { value: 'net_sales', compare: 'net_sales_ly', format: 'money' }),
    tile(2, 'kpi', 'MER · 7d', { value: 'mer', compare: 'mer_prior', format: 'ratio' }),
    tile(3, 'kpi', 'POs past ship date', { value: 'late_pos', format: 'number' }),
  ], next: [{ label: 'Chase late POs', ask: 'Draft a nudge to the factories with late POs' }, { label: 'Add margin', ask: 'Add gross margin to this board' }, { label: '', ask: 'blank label is dropped' }] },
};
const PROBE_ANSWER = {
  answer: 'Inventory on hand by type.',
  queries_run: ['select product_type, units from demand_coverage_by_type_v where BYTYPE', Q.probe, Q.schema],
  successful_query_indices: [0, 1, 2],
};

const ANSWERS = (args) => {
  const s = String((args && args.query) || '');
  if (s.includes('KPISALES')) return [{ net_sales: 343000, net_sales_ly: 293000 }];
  if (s.includes('KPIMER')) return [{ mer: 3.4, mer_prior: 3.7 }];
  if (s.includes('KPILATE')) return [{ late_pos: 3 }];
  if (s.includes('DAILYSALES')) return [[10, 20], [40, 30], [20, 25], [30, 30]].map((r, i) =>
    ({ day_date: '2026-12-1' + i, orders: 3 + i, net_sales: r[0] * 1000, net_sales_ly: r[1] * 1000 }));
  if (s.includes('LATEPOS')) return [{ po_name: 'K-1', factory_name: 'Cincor', days_late: 16 }, { po_name: 'SC-203', factory_name: 'SuperCrown', days_late: 9 }];
  if (s.includes('BYTYPE')) return [{ product_type: 'Tees', units: 120 }, { product_type: 'Hats', units: 80 }];
  if (s.includes('PROBE')) return [{ n: 68245, n_oos: 0 }];
  return [];
};
const RPC = { chat_run_readonly_query: ANSWERS, silo_business_timezone: () => 'America/Los_Angeles' };

const READY = () => !!document.querySelector('.tc-cmd input');
const text = (page, sel) => page.$eval(sel, (e) => e.textContent.trim());
const press = (page, sel) => page.evaluate((s) => document.querySelector(s).dispatchEvent(new MouseEvent('click', { bubbles: true })), sel);
const until = (page, fn, arg, ms) => page.waitForFunction(fn, arg, { timeout: ms || 6000 });
const inserts = (page, table) => page.evaluate((t) => (window.__QUERIES__ || []).filter((q) => q.table === t && q._op === 'insert').map((q) => q.rows), table);
const reads = (page) => page.evaluate(() => (window.__QUERIES__ || []).filter((q) => q.table === 'rpc:chat_run_readonly_query').map((q) => String(q.args.query)));
const askIt = async (page, q) => { await page.focus('.tc-cmd input'); await page.fill('.tc-cmd input', q); await page.keyboard.press('Enter'); };

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform, secureContext: true });
  try {
    // ── 1-3: drawn as tiles ─────────────────────────────────────────────
    const page = await suite.open('/v2/today.html?canvas=beacon', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC,
      edge: { 'silo-chat': { body: DASH_ANSWER } } });
    await askIt(page, 'make me a dashboard: sales trend, MER, late POs');
    await until(page, () => !!document.querySelector('[data-ask="done"] [data-canvas-tiles] [data-tile="bars"] rect'));

    if (process.env.TODAY_DASHBOARD_SHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: require('path').join(process.env.TODAY_DASHBOARD_SHOTS, 'dashboard.png') }); }
    R.test('a dashboard answer is drawn as a board under its headline: KPI row, chart, table', async () => {});
    R.eq(await text(page, '[data-ask] .tc-ask-heading'), 'Business this week', 'the dashboard names itself');
    const kinds = await page.$$eval('[data-canvas-tiles] [data-tile]', (es) => es.map((e) => e.getAttribute('data-tile')));
    R.eq(JSON.stringify(kinds), JSON.stringify(['kpi', 'kpi', 'kpi', 'bars', 'table']), 'KPIs, then the chart, then the table');
    R.eq(JSON.stringify(await page.$$eval('[data-board-next]', (es) => es.map((e) => e.textContent.trim()))), JSON.stringify(['Chase late POs', 'Add margin']),
      'what to do from the board follows it, the first one leading');
    R.ok('the board\'s words never explain its buttons', !/button/i.test(await text(page, '[data-ask] .tc-beacon-answer')));
    R.ok('the KPIs share one row', await page.$$eval('[data-tile="kpi"]', (es) => new Set(es.map((e) => Math.round(e.getBoundingClientRect().top))).size === 1));
    R.ok('the board runs full width under what stands out (signed-off mockup 2026-12-21)', await page.evaluate(() => {
      const words = document.querySelector('[data-ask] .tc-beacon-answer').getBoundingClientRect();
      const tiles = document.querySelector('[data-canvas-tiles]').getBoundingClientRect();
      return tiles.top >= words.bottom - 1 && tiles.width > words.width;
    }));
    R.ok('nothing is wider than its sheet', await page.evaluate(() => {
      const sheet = document.querySelector('[data-ask] .tc-sheet--ask').getBoundingClientRect();
      return [...document.querySelectorAll('[data-canvas-tiles] [data-tile]')].every((e) => e.getBoundingClientRect().right <= sheet.right + 1);
    }));

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    R.ok('at 390px nothing runs off the side', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.setViewportSize({ width: 1440, height: 900 });

    R.test('only the tiles\' own statements are re-read; probes, failures and forged SQL never', async () => {});
    const got = await reads(page);
    ['KPISALES', 'KPIMER', 'KPILATE', 'DAILYSALES', 'LATEPOS'].forEach((k) => R.ok(k + ' re-read', got.some((q) => q.includes(k))));
    R.ok('the schema look-up is not re-read', !got.some((q) => /information_schema/.test(q)));
    R.ok('the failed statement is not re-read', !got.some((q) => q.includes('BROKEN')));
    R.ok('the forged statement is never run', !got.some((q) => /secrets/.test(q)));
    R.ok('no tile is titled after them', !/Tables|Broken|Forged/.test(await text(page, '[data-canvas-tiles]')));

    R.test('figures are true: deltas against the comparison, bars from zero', async () => {});
    const kpiText = await page.$$eval('[data-tile="kpi"]', (es) => es.map((e) => e.textContent));
    R.has(kpiText[0], '$343k', 'net sales'); R.has(kpiText[0], '+17.1% vs last year', 'its change against last year');
    R.has(kpiText[1], '3.40×', 'MER as a ratio'); R.has(kpiText[1], '−0.30 vs prior period', 'its change in the ratio');
    R.has(kpiText[2], '3', 'late POs');
    const bars = await page.$$eval('[data-tile="bars"] rect.tc-tile-bar', (es) => es.map((e) => ({ h: +e.getAttribute('height'), y: +e.getAttribute('y') })));
    R.eq(bars.length, 4, 'one bar per day');
    R.ok('a value twice as large is a bar twice as tall (axis from zero)', Math.abs(bars[2].h / bars[0].h - 2) < 0.02, JSON.stringify(bars));
    R.ok('all bars stand on one baseline', new Set(bars.map((b) => Math.round(b.y + b.h))).size === 1);
    R.eq(await page.locator('[data-tile="bars"] rect.tc-tile-bar--down').count(), 2, 'the two days under last year are marked');
    R.eq(await page.locator('[data-tile="table"] tbody tr').count(), 2, 'the table rows');

    R.test('two different measures side by side: named by their columns, no up/down', async () => {});
    const pair = await page.evaluate(() => {
      const T = window.SiloTodayTiles;
      const rows = [{ day: '2026-12-01', ad_spend: 30000, online_net_sales: 90000 }, { day: '2026-12-02', ad_spend: 50000, online_net_sales: 40000 }];
      const node = T.draw({ title: 'x', tiles: [
        { tile: { kind: 'bars', title: 'Ad spend vs online net sales', value: 'ad_spend', compare: 'online_net_sales', label: 'day' }, rows },
        { tile: { kind: 'kpi', title: 'Ad spend', value: 'ad_spend', compare: 'online_net_sales', format: 'money' }, rows: rows.slice(0, 1) },
      ] }, 800);
      return { legend: node.querySelector('.tc-tile-legend').textContent, down: node.querySelectorAll('.tc-tile-bar--down').length,
        kpi: node.querySelector('[data-tile="kpi"]').textContent,
        cfg: T.widgetConfig({ kind: 'kpi', value: 'ad_spend', compare: 'online_net_sales' }, rows) };
    });
    const suffixed = await page.evaluate(() => {
      const T = window.SiloTodayTiles;
      const rows = [{ day: '2026-12-01', ad_spend: 30000, online_net_sales_ly: 90000 }, { day: '2026-12-02', ad_spend: 50000, online_net_sales_ly: 40000 }];
      const node = T.draw({ title: 'x', tiles: [
        { tile: { kind: 'bars', title: 'Spend vs sales LY', value: 'ad_spend', compare: 'online_net_sales_ly', label: 'day' }, rows },
        { tile: { kind: 'kpi', title: 'Ad spend', value: 'ad_spend', compare: 'online_net_sales_ly', format: 'money' }, rows: rows.slice(0, 1) },
      ] }, 800);
      return { legend: node.querySelector('.tc-tile-legend').textContent, down: node.querySelectorAll('.tc-tile-bar--down').length,
        kpi: node.querySelector('[data-tile="kpi"]').textContent,
        cfg: T.widgetConfig({ kind: 'kpi', value: 'ad_spend', compare: 'online_net_sales_ly' }, rows),
        same: [T.period('net_sales_ly', 'net_sales'), T.period('ly_net_sales', 'net_sales'), T.period('mer_prior', 'mer'), T.period('revenue_target', 'revenue'), T.period('online_net_sales_ly', 'ad_spend')] };
    });
    R.ok('a different measure with a last-year suffix is still a different measure', !/now|last year/.test(suffixed.legend), suffixed.legend);
    R.eq(suffixed.down, 0, 'no bar marked down against it');
    R.ok('no KPI change against it', !/vs /.test(suffixed.kpi), suffixed.kpi);
    R.eq(suffixed.cfg.compare_field, undefined, 'its saved widget compares with nothing');
    R.eq(JSON.stringify(suffixed.same), JSON.stringify(['last year', 'last year', 'prior period', 'plan', null]), 'a measure\'s own past or plan is still recognised');
    R.ok('legend names both measures, never "now"', !/now/.test(pair.legend) && /spend/i.test(pair.legend) && /online net sales/i.test(pair.legend), pair.legend);
    R.eq(pair.down, 0, 'no bar is marked down against a different measure');
    R.ok('a KPI shows no change against a different measure', !/vs /.test(pair.kpi) && !/%/.test(pair.kpi), pair.kpi);
    R.eq(pair.cfg.compare_field, undefined, 'and its saved widget compares with nothing');

    R.test('many channels, an id, snake_case and two charts read as one layout: KPI row, one main chart, table', async () => {});
    const live = await page.evaluate(() => {
      const T = window.SiloTodayTiles;
      const chan = ['Online Store','Retail (POS)','2944129761294','Shop App','Amazon','TikTok Shop','Draft Orders','Faire (Wholesale)','AfterSell Upsell','Instagram / Facebook','4131687301130']
        .map((c, i) => ({ channel: c, merch_sales: 4700000 / (i * i + 1) }));
      const spend = ['meta_ads','google_ads','tiktok_ads','snapchat_ads','amazon_ads'].map((p, i) => ({ platform: p, spend: 1100000 / (i + 1) }));
      const roas = spend.map((r, i) => ({ platform: r.platform, spend: r.spend, claimed_roas: 3.5 + i, claimed_conversions: 1000 * (5 - i) }));
      const node = T.draw({ title: 'x', tiles: [
        { tile: { kind: 'bars', title: 'Merch Sales by Channel (30d)', value: 'merch_sales', label: 'channel', format: 'money' }, rows: chan },
        { tile: { kind: 'bars', title: 'Ad Spend by Platform (30d)', value: 'spend', label: 'platform', format: 'money' }, rows: spend },
        { tile: { kind: 'table', title: 'Platform-Claimed ROAS (30d)' }, rows: roas },
      ] }, 1200);
      document.body.appendChild(node);
      const order = [...node.children].map((c) => c.className);
      const main = node.querySelector('.tc-tiles-band > [data-tile="bars"]');
      const kpis = [...node.querySelectorAll('[data-tile="kpi"]')].map((e) => e.textContent);
      const ticks = [...node.querySelectorAll('.tc-tile-tick')].map((e) => e.textContent).join('|');
      const out = { order, kpis, ticks,
        mainOrient: main && main.getAttribute('data-orient'),
        mainBars: main ? main.querySelectorAll('rect').length : 0,
        other: /Other/.test(main ? main.textContent : ''),
        side: node.querySelectorAll('.tc-tiles-side [data-tile="bars"]').length,
        heads: [...node.querySelectorAll('th')].map((e) => e.textContent),
        cells: [...node.querySelectorAll('[data-tile="table"] tbody td:first-child')].map((e) => e.textContent) };
      node.remove();
      return out;
    });
    R.ok('a KPI row leads even when the answer named none', live.order[0] === 'tc-tiles-kpis' && live.kpis.length >= 2, JSON.stringify(live.order));
    R.ok('its total is the channel total', live.kpis.some((k) => /Total merch sales/.test(k)), JSON.stringify(live.kpis));
    R.ok('a rate is never added up into a KPI', !live.kpis.some((k) => /roas/i.test(k)), JSON.stringify(live.kpis));
    R.eq(live.side, 1, 'the second chart sits beside the main one, not stacked under it');
    R.eq(live.mainOrient, 'horizontal', 'eleven channels read as horizontal bars');
    R.eq(live.mainBars, 8, 'the top seven and Other');
    R.ok('the rest are summed as Other', live.other);
    R.ok('an id is not printed as a channel name', !/2944129761294|4131687301130/.test(live.ticks), live.ticks);
    R.ok('snake_case names read as words', /Meta ads/.test(live.ticks) && live.cells[0] === 'Meta ads' && !/meta_ads/.test(live.ticks), live.ticks);
    R.ok('headers read as words with a capital', live.heads.includes('Claimed roas') && live.heads.includes('Platform'), JSON.stringify(live.heads));

    R.test('Keep saves one report holding every tile\'s statement; Save dashboard writes a board with a widget per tile', async () => {});
    R.eq(await text(page, '[data-ask] [data-save-dashboard]'), 'Save dashboard', 'saving is the press');
    await press(page, '[data-ask] [data-keep]');
    await until(page, () => /On Today/.test(document.querySelector('[data-ask] [data-keep]').textContent));
    let reps = await inserts(page, 'silo_chat_saved_reports');
    R.eq(reps.length, 1, 'one report');
    R.eq(reps[0].visibility, 'private');
    R.eq(JSON.stringify(reps[0].queries_run), JSON.stringify([Q.sales7, Q.mer, Q.late, Q.daily, Q.pos]), 'every tile, in drawn order');
    const spec = reps[0].builder_config && reps[0].builder_config.canvas_tiles;
    R.ok('how each tile is drawn is stored', !!spec && spec.tiles.length === 5 && spec.tiles[3].kind === 'bars' && spec.tiles[3].compare === 'net_sales_ly', JSON.stringify(spec));
    R.ok('no rows and no SQL in the drawing spec', !/KPISALES|343000/.test(JSON.stringify(spec)));
    R.eq(reps[0].title, 'Business this week');
    await press(page, '[data-ask] [data-save-dashboard]');
    await until(page, () => /Saved to Dashboards/.test(document.querySelector('[data-ask] [data-save-dashboard]').textContent));
    reps = await inserts(page, 'silo_chat_saved_reports');
    R.eq(reps.length, 1, 'still one report');
    const boards = await inserts(page, 'dashboards');
    R.eq(boards.length, 1, 'one dashboard');
    R.eq(boards[0].visibility, 'private', 'private to the asker');
    R.eq(boards[0].name, 'Business this week');
    const widgets = (await inserts(page, 'dashboard_widgets'))[0] || [];
    R.eq(widgets.length, 5, 'a widget per tile');
    R.eq(JSON.stringify(widgets.map((w) => w.query_index)), JSON.stringify([0, 1, 2, 3, 4]), 'each reading its own statement');
    R.eq(JSON.stringify(widgets.map((w) => w.visual_type)), JSON.stringify(['kpi', 'kpi', 'kpi', 'bar', 'table']));
    R.eq(JSON.stringify(widgets[0].visual_config), JSON.stringify({ y_field: 'net_sales', aggregate: 'first', compare_field: 'net_sales_ly' }), 'the KPI widget names its figure and comparison');
    R.eq(JSON.stringify(widgets[3].visual_config && widgets[3].visual_config.measures), JSON.stringify(['net_sales', 'net_sales_ly']), 'the chart widget names the drawn measures, not the first numeric column');
    R.eq(widgets[3].visual_config && widgets[3].visual_config.x_field, 'day_date', 'the chart widget names its axis');
    R.ok('all reading the one report', widgets.every((w) => w.report_id === 'fixture-inserted-id'));
    R.ok('KPIs across the top, then full-width rows', widgets[0].layout.y === 0 && widgets[2].layout.x === 8 && widgets[3].layout.w === 12 && widgets[4].layout.y > widgets[3].layout.y, JSON.stringify(widgets.map((w) => w.layout)));
    R.ok('Open dashboard appears', await page.locator('[data-ask] a[href^="/v3/dashboard.html?id="]').count() === 1);
    await press(page, '[data-ask] [data-monday]');
    await until(page, () => /✓ Every Monday/.test(document.querySelector('[data-ask] [data-monday]').textContent));
    const sch = await inserts(page, 'report_email_schedules');
    R.eq(sch.length, 1, 'one schedule');
    R.eq(sch[0].report_id, 'fixture-inserted-id', 'on the same report');
    R.eq(JSON.stringify(sch[0].query_indices), JSON.stringify([0, 1, 2, 3, 4]), 'Monday mails every tile');

    R.test('the header Workflows control is a visible icon', async () => {});
    R.ok('it has a size and a drawn icon', await page.evaluate(() => {
      const b = document.querySelector('header .tc-workflows-open');
      const i = b && b.querySelector('svg.tc-workflows-ico');
      const r = i && i.getBoundingClientRect();
      return !!r && r.width >= 16 && r.height >= 16;
    }));

    R.test('a follow-up from the board keeps the board one press away', async () => {});
    const boardAsk = await page.evaluate(() => document.querySelector('[data-ask="done"]').textContent.slice(0, 400));
    await press(page, '[data-board-next]');
    await until(page, () => !!document.querySelector('[data-ask="done"] [data-ask-prior]'));
    R.has(await text(page, '[data-ask-prior]'), 'Business this week', 'named by the board it came from');
    await press(page, '[data-ask-prior]');
    await until(page, () => !!document.querySelector('[data-ask="done"] [data-canvas-tiles]') && !document.querySelector('[data-ask-prior]'));
    R.eq(await page.evaluate(() => document.querySelector('[data-ask="done"]').textContent.slice(0, 400)), boardAsk, 'the same board, as it was');
    await page.close();

    // ── 5: a kept dashboard on the next visit ──────────────────────────
    R.test('a kept dashboard comes back as tiles, every statement re-read', async () => {});
    const t2 = BASE();
    t2.silo_today_kept = [{ id: 'k1', report_id: 'r1', area_key: 'sales', title: 'Business this week', created_at: '2026-12-18T09:00:00Z', created_by: USER, company_entity_id: CO.id }];
    t2.silo_chat_saved_reports = [{ id: 'r1', title: 'Business this week', visibility: 'private', created_by: USER,
      queries_run: [Q.sales7, Q.daily, Q.pos],
      builder_config: { canvas_tiles: { title: 'Business this week', tiles: [
        { kind: 'kpi', title: 'Net sales · 7d', query_index: 0, value: 'net_sales', compare: 'net_sales_ly', format: 'money' },
        { kind: 'bars', title: 'Net sales by day', query_index: 1, label: 'day_date', value: 'net_sales', compare: 'net_sales_ly', format: 'money' },
        { kind: 'table', title: 'Late POs', query_index: 2 },
        { kind: 'kpi', title: 'Points past the report', query_index: 9 },
      ] } } }];
    const back = await suite.open('/v2/today.html', t2, { cachedCompany: CO, ready: READY, rpc: RPC });
    await until(back, () => !!document.querySelector('[data-area="sales"] .tr-kept'));
    const again = await reads(back);
    ['KPISALES', 'DAILYSALES', 'LATEPOS'].forEach((k) => R.ok(k + ' re-read on the visit', again.some((q) => q.includes(k))));
    await back.evaluate(() => document.querySelector('[data-area="sales"]').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await until(back, () => !!document.querySelector('[data-open-kept="k1"]'));
    await press(back, '[data-open-kept="k1"]');
    await until(back, () => !!document.querySelector('[data-kept="k1"] [data-canvas-tiles]'));
    const keptKinds = await back.$$eval('[data-kept] [data-tile]', (es) => es.map((e) => e.getAttribute('data-tile')));
    R.eq(JSON.stringify(keptKinds), JSON.stringify(['kpi', 'bars', 'table']), 'drawn as the tiles it was kept as; a tile past the report is dropped');
    R.has(await text(back, '[data-kept] [data-tile="kpi"]'), '$343k');
    await back.close();

    // ── 6: no tiles: the picture skips probes ──────────────────────────
    R.test('without tiles, the picture is the statement that measures something, not a probe', async () => {});
    const plain = await suite.open('/v2/today.html?canvas=beacon', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC,
      edge: { 'silo-chat': { body: PROBE_ANSWER } } });
    await askIt(plain, 'inventory by type');
    await until(plain, () => !!document.querySelector('[data-ask="done"] [data-keep]'));
    await press(plain, '[data-ask] [data-keep]');
    await until(plain, () => /On Today/.test(document.querySelector('[data-ask] [data-keep]').textContent));
    const pr = await inserts(plain, 'silo_chat_saved_reports');
    R.eq(JSON.stringify(pr[0].queries_run), JSON.stringify([PROBE_ANSWER.queries_run[0]]), 'kept: the measure, not the probe or the schema look-up');
    await plain.close();

    // ── 7: a card that changed a record re-reads the rows under it ─────
    R.test('after an approved change, the rows under the answer show the new state', async () => {});
    const ACT = '0641e09c-9943-4d2e-9870-b119f87ec8cf';
    const cardRpc = Object.assign({}, RPC, { chat_run_readonly_query: (args) => (String((args && args.query) || '').includes('POSTATE')
      ? [{ po_name: 'BANK-PO-104', status: (typeof window !== 'undefined' && window.__poShipped) ? 'Shipped' : 'Confirmed' }] : ANSWERS(args)) });
    const moved = await suite.open('/v2/today.html?canvas=beacon', BASE(), { cachedCompany: CO, ready: READY, rpc: cardRpc, edge: {
      'silo-chat': { body: { answer: 'A card to move BANK-PO-104 to Shipped is waiting for your approval.',
        queries_run: ['select po_name, status from po_headers where POSTATE'], successful_query_indices: [0],
        proposed_actions: [{ id: ACT, kind: 'record_write', title: 'Move it to Shipped: BANK-PO-104' }] } },
      'silo-action-run': { body: { ok: true, status: 'done', outcome: 'ok', action_id: ACT, records: 1, changed_records: 1,
        per_record: [{ record: 'BANK-PO-104', value: 'Shipped', changed: true }] } } } });
    await askIt(moved, 'move BANK-PO-104 to Shipped');
    await until(moved, () => /Confirmed/.test((document.querySelector('[data-ask="done"]') || {}).textContent || '') && !!document.querySelector('[data-ask] [data-primary]'));
    await moved.evaluate(() => { window.__poShipped = true; });
    await press(moved, '[data-ask] [data-primary]');
    await until(moved, () => /when the action ran/.test(document.querySelector('[data-ask="done"]').textContent));
    await until(moved, () => [...document.querySelectorAll('[data-ask="done"] td')].some((td) => td.textContent.trim() === 'Shipped'), null, 4000).catch(() => {});
    const cells = await moved.$$eval('[data-ask="done"] td', (es) => es.map((e) => e.textContent.trim()));
    R.ok('the row now reads Shipped, not Confirmed', cells.includes('Shipped') && !cells.includes('Confirmed'), JSON.stringify(cells));
    await moved.close();

    R.test('a re-read that fails after the change never leaves the old rows as current', async () => {});
    const lostRpc = Object.assign({}, RPC, { chat_run_readonly_query: (args) => (String((args && args.query) || '').includes('POSTATE')
      ? ((typeof window !== 'undefined' && window.__poShipped) ? { not: 'rows' } : [{ po_name: 'BANK-PO-104', status: 'Confirmed' }]) : ANSWERS(args)) });
    const lost = await suite.open('/v2/today.html?canvas=beacon', BASE(), { cachedCompany: CO, ready: READY, rpc: lostRpc, edge: {
      'silo-chat': { body: { answer: 'A card to move BANK-PO-104 to Shipped is waiting for your approval.',
        queries_run: ['select po_name, status from po_headers where POSTATE'], successful_query_indices: [0],
        proposed_actions: [{ id: ACT, kind: 'record_write', title: 'Move it to Shipped: BANK-PO-104' }] } },
      'silo-action-run': { body: { ok: true, status: 'done', outcome: 'ok', action_id: ACT, records: 1, changed_records: 1,
        per_record: [{ record: 'BANK-PO-104', value: 'Shipped', changed: true }] } } } });
    await askIt(lost, 'move BANK-PO-104 to Shipped');
    await until(lost, () => /Confirmed/.test((document.querySelector('[data-ask="done"]') || {}).textContent || '') && !!document.querySelector('[data-ask] [data-primary]'));
    await lost.evaluate(() => { window.__poShipped = true; });
    await press(lost, '[data-ask] [data-primary]');
    await until(lost, () => /could not be read/.test(document.querySelector('[data-ask="done"]').textContent), null, 4000).catch(() => {});
    const lostCells = await lost.$$eval('[data-ask="done"] td', (es) => es.map((e) => e.textContent.trim()));
    R.ok('the pre-change Confirmed row is gone', !lostCells.includes('Confirmed'), JSON.stringify(lostCells));
    R.ok('the failed re-read is said', /could not be read/.test(await lost.$eval('[data-ask="done"]', (e) => e.textContent)));
    await lost.close();

    R.test('an outside result is linked once, not printed again beside its link', async () => {});
    const ACT2 = '1741e09c-9943-4d2e-9870-b119f87ec8cf';
    const URLX = 'https://linear.app/acme/issue/SIL-9/po-missing-date';
    const ext = await suite.open('/v2/today.html?canvas=beacon', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC, edge: {
      'silo-chat': { body: { answer: 'A card to create the issue in Linear is waiting for your approval.', queries_run: [], successful_query_indices: [],
        proposed_actions: [{ id: ACT2, kind: 'call_connected_tool', title: 'Save issue', via: 'Linear' }] } },
      'silo-action-run': { body: { ok: true, status: 'done', action_id: ACT2, message: 'Linear did it: ' + URLX + '.', external_url: URLX } } } });
    await askIt(ext, 'make a linear issue for it');
    await until(ext, () => !!document.querySelector('[data-ask] [data-primary]'));
    await press(ext, '[data-ask] [data-primary]');
    await until(ext, () => !!document.querySelector('[data-ask] .tc-result-link'));
    const receipt = await ext.$eval('[data-ask] .tc-result-link', (a) => ({ row: a.parentNode.textContent, text: a.textContent, href: a.href }));
    R.eq(receipt.href, URLX, 'the link goes to the result');
    R.eq(receipt.text, 'Open in linear.app', 'named by where it opens');
    R.ok('the address is not printed again on the receipt line', receipt.row.split(URLX).length === 1, receipt.row);
    await ext.close();
  } catch (e) {
    R.ok('suite ran without throwing', false, String(e && e.stack || e));
  } finally {
    await suite.close();
  }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
