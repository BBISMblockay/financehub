/* /v2/today.html?canvas=beacon&board=<id> — one board (silo-boards.mjs).
 *
 * Blake, 2026-12-22: "okay ensure no trippin", "parts in place from other
 * work, don't dupe work". A saved dashboard opened on the canvas is that
 * dashboard: v3/dashboard.html's own parts, over the same rows.
 *
 *   1. every tile shows the same thing as on the dashboard's own page
 *   2. its editor works in place: the same Edit, the same write
 *   3. unsaved edits survive going back to Today, and opening another board
 *      never throws them away
 *   4. the address keeps the board and its filters; an unknown or private one
 *      says so
 *   5. Boards lists dashboards with builds, and finds one by name
 *   6. a question asked over a board carries what is on it
 *   7. Escape in the editor closes the editor, not the board
 *   8. it fits a phone, and Today itself loads none of it
 *  10. a board asked for by its saved name opens, with no question sent
 *   9. "Work on it" shows only where the company has it on
 *
 * V2_SHOT_DIR writes the screenshots used to compare it with its mockup.
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS. */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('silo-boards');
const SHOTS = process.env.V2_SHOT_DIR;

const MUT = process.env.SILO_BOARDS_MUTATION || '';
const MUTATIONS = {
  // A board asked for by name is a question again.
  notopened: ['/today-canvas.js', 'if (wanted) {', 'if (false) {'],
  // Two boards of one name: the first is taken for the person.
  picksone: ['/today-canvas.js', 'else if (found.length > 1) S.libraryUi.findBoards({ name: wanted, rows: found });', ''],
  // The boards a name fits are searched for again by their literal title.
  literalfind: ['/silo-builds.mjs', "tr.hidden = fits.size > 0 && !fits.has((b.dashboard ? 'd:' : 'b:') + b.id);", "tr.hidden = !!o.find && !b.title.toLowerCase().includes(o.find.rows[0].title.toLowerCase());"],
  // One that fits, older than the hundred listed, is left out.
  onlyrecent: ['/silo-builds.mjs', 'if (older.length && !r.error) {', 'if (false) {'],
  // A list that could not be read counts as empty.
  halfread: ['/silo-builds.mjs', 'if (bad) throw bad.error;', ''],
  // A slow lookup opens over the board asked for after it.
  overtaken: ['/today-canvas.js', '        if (!latest()) return;\n', ''],
  // So does a slow build.
  slowbuild: ['/today-canvas.js', 'if (!latest()) return; if (m)', 'if (m)'],
  // A late answer takes the page from the board opened since.
  latetakes: ['/today-canvas.js', 'if (!S.preview || stillViewing()) return go(', 'if (true) return go('],
  // A shared match that could not be read again is left out without a word.
  quietloss: ['/silo-builds.mjs', "sh.error ? 'Shared boards' : ", ''],
  // An answer landing meanwhile loses the board that was asked for.
  answerdrops: ['/today-canvas.js', 'if (!arrived) S.moves += 1;', 'S.moves += 1;'],
  // "Show me stock to buy" is taken for a board.
  toohungry: ['/silo-builds.mjs', "&& !new RegExp(`\\\\b${KIND}$`).test(name)) return '';", "&& false) return '';"],
  // Opening another board drops the edits on this one.
  dropsedits: ['/today-canvas.js', 'if (S.board && S.board.ctl.isDirty()) {', 'if (false) {'],
  // Another board opened over one leaves the first one's listeners and tiles alive.
  notclosed: ['/today-canvas.js', '    if (S.board) { S.board.work.destroy(); S.board.ctl.destroy(); }\n    var query', '    var query'],
  // A link that carries filters opens without them.
  nofilters: ['/today-canvas.js', "if (k.indexOf('f.') === 0) carried.set(k, v);", ''],
  // Opening another build drops the edits on this one.
  dropsbuild: ['/today-canvas.js', 'return S.unsavedBuilds = all.filter(', 'return all.filter('],
  // A build with unsaved edits reads like any other in the list.
  hidesunsaved: ['/silo-builds.mjs', "for (const u of o.unsaved || []) {", 'for (const u of []) {'],
  // A reload of a filtered board comes back unfiltered.
  dropsfilters: ['/today-canvas.js', "if (k.indexOf('f.') === 0) url.searchParams.set(k, v);", ''],
  // The way back from an answer leaves the board it was asked over.
  losesboard: ['/today-canvas.js', "    a.board = S.mode === 'board' && S.board ? S.board.id", "    a.board = false ? S.board.id"],
  // The address forgets which board is open.
  noaddress: ['/today-canvas.js', "    if (id) url.searchParams.set('board', id);", ''],
  // A question over a board is asked blind.
  blindask: ['/today-canvas.js', "if (S.mode === 'board' && S.board) return window.SiloBoards.describe(", "if (false) return window.SiloBoards.describe("],
  // Escape leaves the board while its editor is open.
  escapeleaves: ['/today-canvas.js', "(ev.key === 'Enter' || (window.SiloBoards && window.SiloBoards.hasOverlay()))", "ev.key === 'Enter'"],
  // Boards lists builds only.
  buildsonly: ['/silo-builds.mjs', '...(d.data || []).map(', '...[].map('],
  // A build with no figure named opens on a chart alone.
  nototals: ['/silo-boards.mjs', "if (!out.some((w) => w.visual_type === 'kpi')) {", 'if (false) {'],
  // 0.031 reads as 0.03%.
  rawpercent: ['/silo-boards.mjs', "(top <= 1.5 ? 'fraction' : 'percent')", "'percent'"],
  // The editor is drawn into the canvas a second time by a second open.
  leavesparts: ['/silo-boards.mjs', '      over.forEach((n) => n.remove());', ''],
  // Every company is offered the button.
  everyone: ['/dashboard-page.js', "(boardsOn === 'on' || (", "(true || ("],
  // Named people have it on, and so does everyone else.
  notnamed: ['/dashboard-page.js', ' && boardsOn.includes(user.id)', ''],
  // Named people have it on, and do not see it.
  onlyall: ['/dashboard-page.js', " || (Array.isArray(boardsOn) && boardsOn.includes(user.id))", ''],
  // A notice covers the command bar, and runs behind the tab bar.
  coversask: ['/today-canvas.css', 'position: absolute; right: 0; bottom: calc(100% + 8px);', 'position: fixed; right: 18px; bottom: 18px;'],
  // At home, on a phone, a notice runs behind the tab bar.
  behindtabs: ['/today-canvas.css', 'bottom: calc(68px + env(safe-area-inset-bottom, 0px)); max-width: none;', 'max-width: none;'],
  // The button loses the filters the person has set.
  worknofilter: ['/dashboard-page.js', "if (k.startsWith('f.')) to.append(k, v);", ''],
};
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }
const transform = (rel, source) => {
  for (const [name, [file, from, to]] of Object.entries(MUTATIONS)) {
    if (!rel.endsWith(file)) continue;
    if (!source.includes(from)) { console.error(`mutation ${name}: pattern missing in ${rel}`); process.exit(3); }
    if (name === MUT) return source.split(from).join(to);
  }
  return source;
};

const USER = 'test-user';
const CO = { id: '11111111-1111-1111-1111-111111111111', title: 'Acme', entity_key: 'acme' };
const D1 = '22222222-2222-4222-8222-222222222221';
const D2 = '22222222-2222-4222-8222-222222222222';
const report = (id, title, sql, extra) => ({ report_id: id, report_title: title, query_sql: sql, query_index: 0, report_query_count: 1, report_source: 'ask_silo',
  report_visibility: 'company', report_columns_metadata: null, report_parameters: null, ...extra });
const REGION = { report_parameters: [{ key: 'region', type: 'enum', label: 'Region', default: 'All', options: ['All', 'North', 'South'] }] };
const widget = (id, dash, title, visual_type, visual_config, layout, r) => ({ id, dashboard_id: dash, title, visual_type, visual_config, layout, sort_order: layout.y * 12 + layout.x, ...r });
const TYPES = report('R1', 'Types', "select TYPES where {{region}} = 'All' or region = {{region}}", REGION);
const DAYS = report('R2', 'Days', 'select DAYS');
const TABLES = (more) => ({
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }],
  silo_today_checks: [], silo_board_areas: [{ area_key: 'sales', label: 'Sales', slot: 70, open_href: '/v2/sales.html', active: true }],
  silo_today_record_sources: [], silo_today_watch_offers: [], silo_today_watch_mutes: [],
  company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  silo_today_kept: [], silo_chat_saved_reports: [], silo_chat_responses: [], report_email_schedules: [], supported_business_timezones: [],
  silo_build_versions: [], dashboard_filter_views: [],
  silo_builds: [{ id: 'b-1', title: 'Vendor tracker', company_entity_id: CO.id, created_by: USER, version: 1, shared: false, updated_at: '2026-12-20T10:00:00Z',
    spec: { sources: [], blocks: [{ type: 'grid', title: 'Vendors', columns: [{ name: 'Vendor', type: 'text' }] }] }, rows: [], schedule: null },
  { id: 'b-2', title: 'Launch notes', company_entity_id: CO.id, created_by: USER, version: 1, shared: false, updated_at: '2026-12-18T10:00:00Z',
    spec: { sources: [], blocks: [{ type: 'grid', title: 'Launches', columns: [{ name: 'Launch', type: 'text' }] }] }, rows: [], schedule: null }],
  dashboards_v: [
    { id: D1, name: 'Stock to buy', description: 'What to reorder', visibility: 'company', source: 'user', created_by: USER, created_by_name: 'Jenny', company_entity_id: CO.id, updated_at: '2026-12-21T10:00:00Z', filter_state: {}, widget_count: 5 },
    { id: D2, name: 'Sales week', description: null, visibility: 'company', source: 'system', created_by: null, created_by_name: 'SILO', updated_at: '2026-12-19T10:00:00Z', filter_state: {}, widget_count: 1 }],
  dashboard_widgets_v: [
    widget('K1', D1, 'Net sales', 'kpi', { y_field: 'net_sales', aggregate: 'sum', abbreviate: true }, { x: 0, y: 0, w: 6, h: 2 }, TYPES),
    widget('K2', D1, 'On hand', 'kpi', { y_field: 'on_hand', aggregate: 'sum' }, { x: 6, y: 0, w: 6, h: 2 }, TYPES),
    widget('C1', D1, 'Sales by day', 'line', { x_field: 'day_date', y_field: 'net_sales', measures: ['net_sales'], sort: 'x_asc' }, { x: 0, y: 2, w: 7, h: 4 }, DAYS),
    widget('C2', D1, 'On hand by type', 'bar', { x_field: 'product_type', y_field: 'on_hand' }, { x: 7, y: 2, w: 5, h: 4 }, TYPES),
    widget('T1', D1, 'Types', 'table', {}, { x: 0, y: 6, w: 12, h: 5 }, TYPES),
    widget('Z1', D2, 'Week sales', 'kpi', { y_field: 'net_sales', aggregate: 'sum' }, { x: 0, y: 0, w: 6, h: 2 }, DAYS)],
  ...more,
});
const RPC = {
  chat_run_readonly_query: (args) => {
    const q = String((args && args.query) || '');
    if (q.includes('DAYS')) return Array.from({ length: 14 }, (_, i) => ({ day_date: '2026-12-' + String(i + 1).padStart(2, '0'), net_sales: 40000 + (i * 7919) % 26000 }));
    if (!q.includes('TYPES')) return [];
    const all = [['Shorts', 'North', 530000, 4600], ['Tees', 'South', 520000, 5700], ['Hoodies', 'North', 200000, 900], ['Caps', 'South', 150000, 4100]]
      .map(([product_type, region, net_sales, on_hand]) => ({ product_type, region, net_sales, on_hand }));
    return q.includes("'North'") ? all.filter((r) => r.region === 'North') : all;
  },
  silo_business_timezone: () => 'America/Los_Angeles',
};
const EDGE = { 'silo-chat': { body: { answer: 'Hoodies first.', queries_run: [] } } };

const CANVAS = '/v2/today.html?canvas=beacon';
const until = (page, fn, arg, ms) => page.waitForFunction(fn, arg, { timeout: ms || 8000 });
const drawn = (page, n) => until(page, (want) => {
  const tiles = [...document.querySelectorAll('#grid .dw')];
  return tiles.length === want && tiles.every((t) => t.querySelector('canvas, table, .dw-kpi-value, .kpi-value, [class*="kpi"]'));
}, n);
/** What a reader sees on each tile, charts by the options they were drawn with. */
const seen = (page) => page.evaluate(() => [...document.querySelectorAll('#grid .dw')].map((t) => {
  const c = t.querySelector('canvas'); const at = c && c.closest('[_echarts_instance_]');
  const o = at && window.echarts.getInstanceByDom(at).getOption();
  return [t.dataset.widgetId, t.innerText.replace(/\s+/g, ' ').trim(), o ? JSON.stringify([o.series.map((s) => [s.type, s.data]), o.dataset]) : ''];
}));
const status = (page) => page.$eval('#status', (e) => (e.hidden ? '' : e.textContent));
const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(700); await page.screenshot({ path: `${SHOTS}/${name}.png` }); } };

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform, secureContext: true });
  const opts = (more) => ({ cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: RPC, edge: EDGE, ...more });
  try {
    const own = await suite.open('/v3/dashboard.html?id=' + D1, TABLES(), opts({ ready: () => document.querySelectorAll('#grid .dw').length === 5 }));
    await drawn(own, 5);
    const page = await suite.open(CANVAS + '&board=' + D1, TABLES(), opts());
    const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
    await drawn(page, 5);

    R.test('1. the board is the dashboard', async () => {});
    R.eq(JSON.stringify(await seen(page)), JSON.stringify(await seen(own)), 'every tile shows what its own page shows');
    R.eq(await page.$eval('#headerName', (e) => e.textContent), 'Stock to buy');
    R.eq(await own.locator('#btnWorkOn').isVisible(), false, '9. no "Work on it" where the company does not have it on');
    R.eq(await page.locator('#btnWorkOn, #btnReportView').filter({ visible: true }).count(), 0, 'and never on the canvas');
    const reads = (p) => p.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'rpc:chat_run_readonly_query').map((q) => q.args.query).sort());
    const both = [await reads(own), await reads(page)];
    R.ok('it runs the same queries', both[0].length > 0 && both[0].every((q) => both[1].includes(q)), JSON.stringify(both));
    await shot(own, 'own-page'); await shot(page, 'board');

    await own.close();

    R.test('6. a question over the board carries what is on it', async () => {});
    await page.fill('.tc-cmd input', 'what should I reorder first?'); await page.press('.tc-cmd input', 'Enter');
    await until(page, () => window.__EDGE_CALLS__.some((c) => c.name === 'silo-chat'));
    const asked = await page.evaluate(() => JSON.stringify(window.__EDGE_CALLS__.find((c) => c.name === 'silo-chat').body));
    R.ok('its name, its filter and its rows', /Stock to buy/.test(asked) && /Region = All/.test(asked) && /Hoodies/.test(asked), asked.slice(0, 1500));

    R.test('10. a board asked for by its saved name opens', async () => {});
    const named = await suite.open(CANVAS, TABLES(), opts());
    const say = async (q) => { await named.fill('.tc-cmd input', q); await named.press('.tc-cmd input', 'Enter'); };
    const sent = () => named.evaluate(() => window.__EDGE_CALLS__.filter((c) => c.name === 'silo-chat').length);
    await say('Pull up vendor tracker board');
    await until(named, () => !!document.querySelector('[data-silo-build="b-1"]'));
    await say('open my Stock to Buy dashboard please');
    await until(named, () => (document.getElementById('headerName') || {}).textContent === 'Stock to buy');
    R.eq(await sent(), 0, 'nothing is asked of the model');
    await say('show me stock to buy');
    await until(named, () => window.__EDGE_CALLS__.filter((c) => c.name === 'silo-chat').length === 1);
    R.ok('a question stays a question', true);
    await until(named, () => !!document.querySelector('[data-ask="done"]'));
    await say('pull up the returns board');
    await until(named, () => window.__EDGE_CALLS__.filter((c) => c.name === 'silo-chat').length === 2);
    R.ok('a name nothing is saved under goes to SILO', true);
    await named.close();
    const base2 = TABLES();
    const twice = await suite.open(CANVAS, TABLES({ silo_builds: [...base2.silo_builds, { ...base2.silo_builds[1], id: 'b-3', title: 'Vendor Tracker' }] }), opts());
    await twice.fill('.tc-cmd input', 'open vendor tracker'); await twice.press('.tc-cmd input', 'Enter');
    await until(twice, () => document.querySelectorAll('[data-build-list] tbody tr:not([hidden])').length === 2);
    R.eq(await twice.locator('[data-build-list] .sb-open').filter({ visible: true }).count(), 2, 'two of one name are both offered');
    R.eq(await twice.locator('[data-silo-build]').count(), 0, 'and neither is taken');
    await shot(twice, 'two-of-one-name');
    await twice.close();

    R.test('the boards offered are the ones the name fits', async () => {});
    const many = Array.from({ length: 101 }, (_, i) => ({ ...base2.silo_builds[1], id: 'n-' + i, title: 'Note ' + i, updated_at: '2026-12-21T10:00:00Z' }));
    const aging = (id, title, at) => ({ ...base2.silo_builds[1], id, title, updated_at: at });
    const fits = await suite.open(CANVAS, TABLES({
      silo_builds: [aging('a-new', 'AP – Aging', '2026-12-22T10:00:00Z'), aging('a-long', 'AP – Aging by vendor', '2026-12-22T09:00:00Z'), ...many, aging('a-old', 'AP Aging', '2026-01-02T10:00:00Z')],
      dashboards_v: [...base2.dashboards_v, { ...base2.dashboards_v[0], id: 'd-ap', name: 'AP aging board' }],
    }), opts());
    const offered = () => fits.evaluate(() => [...document.querySelectorAll('[data-build-list] tbody tr:not([hidden]) .sb-open')].map((b) => b.textContent));
    await fits.fill('.tc-cmd input', 'open AP aging'); await fits.press('.tc-cmd input', 'Enter');
    await until(fits, () => !!document.querySelector('[data-build-list] tbody tr'));
    R.eq(JSON.stringify((await offered()).sort()), JSON.stringify(['AP Aging', 'AP – Aging']), 'however each is punctuated, however old, and no longer name');
    await fits.fill('.sb-find', 'by vendor');
    R.eq(JSON.stringify(await offered()), JSON.stringify(['AP – Aging by vendor']), 'the box still searches the whole list');
    await fits.close();

    R.test('a list that cannot be read is not an empty one', async () => {});
    for (const table of ['silo_builds', 'dashboards_v']) {
      const half = await suite.open(CANVAS, TABLES({
        silo_builds: [{ ...base2.silo_builds[0], title: 'Stock to buy' }],
      }), opts());
      await half.evaluate((t) => { window.__FIXTURE_FAIL_ONCE__ = { [t]: true }; }, table);
      await half.fill('.tc-cmd input', 'open stock to buy'); await half.press('.tc-cmd input', 'Enter');
      await until(half, () => window.__EDGE_CALLS__.some((c) => c.name === 'silo-chat'));
      R.eq(await half.evaluate(() => document.querySelectorAll('[data-silo-build], #grid .dw').length), 0, table + ' failing sends it to SILO');
      await half.close();
    }

    R.test('the last thing asked for wins', async () => {});
    const race = await suite.open(CANVAS, TABLES(), opts());
    const tell = async (q) => { await race.fill('.tc-cmd input', q); await race.press('.tc-cmd input', 'Enter'); };
    const title = () => race.evaluate(() => (document.getElementById('headerName') || {}).textContent);
    // Holds the first read of a table (its columns matching) until let go.
    const hold = (table, cols) => race.evaluate(([t, c]) => {
      window.__HELD__ = null;
      window.__HOLD_READ__ = (q) => (!window.__HELD__ && q.table === t && q.columns === c ? new Promise((done) => { window.__HELD__ = done; }) : null);
    }, [table, cols]);
    const letGo = async () => { await race.evaluate(() => { window.__HOLD_READ__ = null; window.__HELD__(); }); await race.waitForTimeout(400); };
    await tell('open sales week');
    await until(race, () => (document.getElementById('headerName') || {}).textContent === 'Sales week');
    await hold('silo_builds', 'id, title');
    await tell('open vendor tracker');
    await until(race, () => !!window.__HELD__);
    await tell('open stock to buy');
    await until(race, () => (document.getElementById('headerName') || {}).textContent === 'Stock to buy');
    await letGo();
    R.eq(await race.locator('[data-silo-build]').count(), 0, 'a slow lookup does not open over a newer one');
    await race.evaluate(() => {
      const real = window.SiloBuilds;
      window.__HELD__ = null;
      window.SiloBuilds = { ...real, load: async (...a) => { const m = await real.load(...a); window.SiloBuilds = real; await new Promise((done) => { window.__HELD__ = done; }); return m; } };
    });
    await tell('open vendor tracker');
    await until(race, () => !!window.__HELD__);
    await tell('open sales week');
    await until(race, () => (document.getElementById('headerName') || {}).textContent === 'Sales week');
    await letGo();
    R.eq(await race.locator('[data-silo-build]').count(), 0, 'nor does a slow build');
    R.eq(await title(), 'Sales week');
    // An answer that arrives while a board is being found does not lose it.
    await race.evaluate(() => {
      const real = window.fetch;
      window.fetch = async (...a) => { const r = await real(...a); if (String(a[0] && a[0].url || a[0]).includes('silo-chat')) await new Promise((done) => { window.__ANSWER__ = done; }); return r; };
    });
    await tell('how did hoodies do');
    await until(race, () => !!window.__ANSWER__);
    await hold('silo_builds', 'id, title');
    await tell('open vendor tracker');
    await until(race, () => !!window.__HELD__);
    await race.evaluate(() => window.__ANSWER__());
    await until(race, () => !!document.querySelector('[data-ask="done"]'));
    await letGo();
    R.eq(await race.locator('[data-silo-build="b-1"]').count(), 1, 'an answer landing meanwhile does not lose the board');
    await race.close();

    R.test('an answer that comes late leaves the board that was opened', async () => {});
    const late = await suite.open(CANVAS, TABLES(), opts());
    await late.evaluate(() => {
      const real = window.fetch;
      window.fetch = async (...a) => { const r = await real(...a); if (String(a[0] && a[0].url || a[0]).includes('silo-chat')) await new Promise((done) => { window.__ANSWER__ = done; }); return r; };
    });
    await late.fill('.tc-cmd input', 'how did hoodies do'); await late.press('.tc-cmd input', 'Enter');
    await until(late, () => !!window.__ANSWER__);
    await late.fill('.tc-cmd input', 'open vendor tracker'); await late.press('.tc-cmd input', 'Enter');
    await until(late, () => !!document.querySelector('[data-silo-build="b-1"]'));
    await late.evaluate(() => window.__ANSWER__());
    await until(late, () => /SILO answered/.test(document.getElementById('status').textContent));
    await late.waitForTimeout(400);
    R.eq(await late.locator('[data-silo-build="b-1"]').filter({ visible: true }).count(), 1, 'the board is still there');
    R.eq(await late.locator('[data-ask]').filter({ visible: true }).count(), 0, 'and the answer is not over it');
    await late.close();

    R.test('a match that cannot be read again is said', async () => {});
    const lost = await suite.open(CANVAS, TABLES({ silo_builds: [{ ...base2.silo_builds[0], id: 'b-9' }] }), opts({ rpc: { ...RPC,
      silo_builds_shared: () => [{ id: 's-1', title: 'Vendor Tracker', created_by: 'other', shared: true, updated_at: '2026-12-01T10:00:00Z', spec: { sources: [], blocks: [] } }] } }));
    await lost.evaluate(() => {
      const real = window.SiloBuilds;
      window.SiloBuilds = { ...real, list: (host, o) => real.list(host, { ...o, db: { from: (t) => o.db.from(t),
        rpc: (n, a) => (window.__SECOND__ = (window.__SECOND__ || 0) + 1) === 1 ? Promise.resolve({ data: null, error: { message: 'down' } }) : o.db.rpc(n, a) } }) };
    });
    await lost.fill('.tc-cmd input', 'open vendor tracker'); await lost.press('.tc-cmd input', 'Enter');
    await until(lost, () => !!document.querySelector('[data-build-list] tbody tr'));
    R.ok('the shared boards that could not be read are named', /Shared boards could not be read/.test(await lost.locator('[data-build-list]').innerText()));
    await lost.locator('[data-build-list] button', { hasText: 'Try again' }).click();
    await until(lost, () => document.querySelectorAll('[data-build-list] tbody tr:not([hidden])').length === 2);
    R.eq(await lost.locator('[data-build-list] .sb-error').count(), 0, 'and trying again brings both');
    await lost.close();

    R.test('the words that ask for a board', async () => {});
    const words = await page.evaluate(() => {
      const B = window.SiloBuilds;
      const rows = ['Payables board', 'Sales', 'Open payment requests', 'Brett Emails — Action Item Tracker'].map((title) => ({ title }));
      const hit = (q) => { const n = B.namedIn(q); return n ? B.pickNamed(n, rows).map((x) => x.title).join('|') : null; };
      return [hit('Pull up payables board'), hit('can you open the payables?'), hit('show me the sales dashboard'), hit('open open payment requests'),
        hit("pull up Brett's emails action item tracker"), hit('open brett emails action item tracker'),
        hit('show me sales'), hit('open a new bill'), hit('pull up my board'), hit('show me what is on the payables board today'), hit('get me sales by store')];
    });
    R.eq(JSON.stringify(words), JSON.stringify(['Payables board', 'Payables board', 'Sales', 'Open payment requests', '', 'Brett Emails — Action Item Tracker', null, '', null, null, null]));

    R.test('4. the address keeps the board', async () => {});
    await until(page, () => !!document.querySelector('[data-ask="done"]'));
    R.eq(await page.evaluate(() => new URLSearchParams(location.search).get('board')), null, 'an answer on screen is not the board');
    const board = async (name) => {
      await page.getByRole('button', { name: 'Workflows', exact: true }).click();
      await page.getByRole('button', { name: 'Boards', exact: true }).click();
      await page.getByRole('button', { name, exact: true }).click();
    };
    R.eq(await page.$eval('[data-ask] .tc-back', (e) => e.textContent), '← Stock to buy', 'and it goes back to its board');
    await page.click('[data-ask] .tc-back');
    await until(page, (id) => new URLSearchParams(location.search).get('board') === id, D1);
    R.ok('the board on screen is', true);
    await drawn(page, 5);

    R.test('2. it is edited in place', async () => {});
    await page.click('#btnEdit');
    await page.click('.dw[data-widget-id="K2"] [data-act="configure"]');
    await until(page, () => document.getElementById('inspector').classList.contains('open'));
    R.test('7. Escape closes the editor, not the board', async () => {});
    await page.press('#btnCancelInspector', 'Escape');
    await until(page, () => !document.getElementById('inspector').classList.contains('open'));
    R.eq(await page.locator('#grid').isVisible(), true, 'the board is still there');
    await page.click('.dw[data-widget-id="K2"] [data-act="configure"]');
    await page.fill('#inspTitle', 'Units on hand');
    await page.click('#btnCloseInspector');
    await until(page, () => /Units on hand/.test(document.querySelector('.dw[data-widget-id="K2"]').innerText));
    await shot(page, 'board-editing');

    R.test('3. unsaved edits are never thrown away', async () => {});
    await page.click('.tc-board-nav .tc-back');
    await until(page, () => !document.querySelector('.tc-board-on'));
    R.eq(await page.locator('#grid').isVisible(), false, 'Today is back');
    await board('Sales week');
    R.eq(await page.$eval('#headerName', (e) => e.textContent), 'Stock to buy', 'another board does not open over them');
    R.has(await status(page), 'Stock to buy', 'and it says which board to save');
    R.has(await page.$eval('.dw[data-widget-id="K2"]', (e) => e.innerText), 'Units on hand', 'the edit is still there');
    await page.click('#btnSave');
    await until(page, () => window.__QUERIES__.some((q) => q.table === 'dashboard_widgets' && q._op !== 'select'));
    const wrote = await page.evaluate(() => JSON.stringify(window.__QUERIES__.filter((q) => q.table === 'dashboard_widgets' && q._op !== 'select').map((q) => [q._op, q.patch || q.rows, q.filters])));
    R.ok('Save writes that tile', /Units on hand/.test(wrote) && /K2/.test(wrote), wrote.slice(0, 600));
    await until(page, () => /Dashboard saved/.test(document.getElementById('status').textContent));

    await board('Sales week');
    await until(page, () => (document.getElementById('headerName') || {}).textContent === 'Sales week');
    await drawn(page, 1);
    R.eq(await page.locator('.v3-inspector').count(), 1, 'the first board is closed: one editor in the page');
    R.eq(await page.locator('#btnEdit').isVisible(), false, 'a SILO board is not edited');
    R.eq(await page.locator('#btnCopy').isVisible(), true, 'but it can be copied');
    const base = TABLES();
    // What the two inserts make, as the views then answer it.
    const COPY = 'fixture-inserted-id';
    const copier = await suite.open(CANVAS + '&board=' + D2, TABLES({
      dashboards_v: [...base.dashboards_v, { ...base.dashboards_v[0], id: COPY, name: 'Sales week (copy)', visibility: 'private' }],
      dashboard_widgets_v: [...base.dashboard_widgets_v, widget('Z2', COPY, 'Week sales', 'kpi', { y_field: 'net_sales', aggregate: 'sum' }, { x: 0, y: 0, w: 6, h: 2 }, DAYS)] }), opts());
    await drawn(copier, 1);
    await copier.click('#btnCopy');
    await until(copier, (id) => { const b = new URLSearchParams(location.search).get('board'); return b && b !== id; }, D2);
    await until(copier, () => document.body.classList.contains('is-editing-dashboard'));
    R.eq(await copier.$eval('#headerName', (e) => e.textContent), 'Sales week (copy)', 'the copy opens on the canvas, ready to edit');
    R.ok('and the SILO board itself is never written', await copier.evaluate((id) => !window.__QUERIES__.some((q) => /^dashboard/.test(q.table) && ['update', 'delete', 'upsert'].includes(q._op) && JSON.stringify(q.filters || []).includes(id)), D2));
    await copier.close();

    R.test('5. Boards lists dashboards with builds', async () => {});
    await page.getByRole('button', { name: 'Workflows', exact: true }).click();
    await page.getByRole('button', { name: 'Boards', exact: true }).click();
    await until(page, () => document.querySelectorAll('[data-build-list] tbody tr').length === 4);
    R.eq(JSON.stringify(await page.$$eval('[data-build-list] .sb-open', (es) => es.map((e) => e.textContent))), JSON.stringify(['Stock to buy', 'Vendor tracker', 'Sales week', 'Launch notes']), 'last changed first');
    R.eq(await page.locator(`[data-board-row="${D2}"] .bcn-pill`).innerText(), 'SILO');
    await shot(page, 'boards-list');
    await page.fill('.sb-find', 'vend');
    R.eq(JSON.stringify(await page.$$eval('[data-build-list] tbody tr', (es) => es.filter((e) => e.offsetParent).map((e) => e.querySelector('.sb-open').textContent))), JSON.stringify(['Vendor tracker']), 'found by name');

    R.test('3. a build edited, left for a dashboard and opened again still has the edit', async () => {});
    await page.click('[data-build-list] tbody tr:not([hidden]) .sb-open');
    await until(page, () => !!document.querySelector('[data-silo-build="b-1"] [data-build-title]'));
    const rename = async (to) => {
      await page.click('[data-silo-build] [data-build-title]');
      await page.fill('.sb-title-input', to); await page.press('.sb-title-input', 'Enter');
      await until(page, (t) => (document.querySelector('[data-silo-build] [data-build-title]') || {}).textContent === t, to);
    };
    await rename('Vendor tracker 2027');
    await board('Launch notes');
    await until(page, () => !!document.querySelector('[data-silo-build="b-2"]'));
    await board('Stock to buy');
    await until(page, () => (document.getElementById('headerName') || {}).textContent === 'Stock to buy');
    await page.click('.tc-board-nav .tc-back');
    await until(page, () => !document.querySelector('.tc-board-on'));
    await page.getByRole('button', { name: 'Workflows', exact: true }).click();
    await page.getByRole('button', { name: 'Boards', exact: true }).click();
    await until(page, () => document.querySelectorAll('[data-build-list] tbody tr').length === 4);
    R.eq(await page.$eval('[data-build-list] tbody tr', (e) => e.querySelector('.sb-open').textContent + ' | ' + e.querySelector('.bcn-pill').textContent), 'Vendor tracker 2027 | Not saved', 'the list says so, first');
    await page.click('[data-build-list] tbody tr .sb-open');
    await until(page, () => !!document.querySelector('[data-silo-build="b-1"]'));
    R.eq(await page.$eval('[data-silo-build] [data-build-title]', (e) => e.textContent), 'Vendor tracker 2027', 'the edit is there');
    R.eq(await page.$eval('[data-silo-build] [data-build-save]', (e) => e.textContent), 'Save', 'and waits for Save');
    R.eq(errors.length, 0, 'no page errors: ' + errors.join(' | '));

    R.test('a build\'s figures are the same tiles: totals lead when none is named, each read as its own format', async () => {});
    const w = await page.evaluate(() => window.SiloBoards.widgetsOf({ spec: {
      sources: [{ id: 'R1', kind: 'sql', sql: 'select channels' }, { id: 'R2', kind: 'sql', sql: 'select rates' }],
      blocks: [{ type: 'bars', title: 'Sales by channel', source: 'R1', label: 'channel', value: 'sales', format: 'money' },
        { type: 'table', title: 'Channels', source: 'R1' }, { type: 'grid', title: 'Mine', source: 'R1' },
        { type: 'line', title: 'Conversion', source: 'R2', label: 'day', value: 'conversion', compare: 'conversion_ly', format: 'percent' }] } },
    { R1: { rows: [{ channel: 'Shop', sales: 10, roas: 3 }, { channel: 'Retail', sales: 30, roas: 2 }] },
      R2: { rows: [{ day: '2026-12-01', conversion: 0.031, conversion_ly: 0.028 }, { day: '2026-12-02', conversion: 0.034, conversion_ly: 0.03 }] } })
      .map((x) => ({ title: x.title, type: x.visual_type, sql: x.query_sql, c: x.visual_config, l: x.layout })));
    R.eq(w[0].type + ' ' + w[0].title + ' ' + w[0].c.aggregate, 'kpi Total sales sum', 'the total leads');
    R.eq(w.filter((x) => x.type === 'kpi').length, 1, 'a rate is never added up');
    R.eq(w.filter((x) => x.title === 'Mine').length, 0, 'the editable table stays the build\'s own');
    const conv = w.find((x) => x.title === 'Conversion');
    R.eq(conv.c.field_semantics.conversion, 'fraction', '0.031 reads as 3.1%');
    R.eq(w.find((x) => x.title === 'Sales by channel').c.field_semantics.sales, 'currency');
    R.ok('no two tiles overlap', w.every((a, i) => w.every((b, k) => k <= i || a.l.x + a.l.w <= b.l.x || b.l.x + b.l.w <= a.l.x || a.l.y + a.l.h <= b.l.y || b.l.y + b.l.h <= a.l.y)), JSON.stringify(w.map((x) => x.l)));
    await page.close();

    const linked = await suite.open(CANVAS + '&board=' + D1 + '&f.region=North', TABLES(), opts());
    await drawn(linked, 5);
    await until(linked, () => /4\.6k|5,500|\$730/.test(document.querySelector('.dw[data-widget-id="K1"]').innerText));
    R.ok('4. a link\'s filters are applied', true);
    R.eq(await linked.evaluate(() => new URLSearchParams(location.search).get('f.region')), 'North', 'and stay in the address');
    await linked.close();
    const gone = await suite.open(CANVAS + '&board=33333333-3333-4333-8333-333333333333', TABLES(), opts());
    await until(gone, () => /does not exist, or it is private/.test(document.getElementById('status').textContent));
    R.ok('4. a board this person cannot read says so', true);
    await gone.close();

    R.test('9. "Work on it" where the company has it on', async () => {});
    const flagged = await suite.open('/v3/dashboard.html?id=' + D1 + '&f.region=South', TABLES(), opts({ cachedCompany: { ...CO, meta: { working_boards: 'on' } }, ready: () => document.querySelectorAll('#grid .dw').length === 5 }));
    await drawn(flagged, 5);
    R.eq(await flagged.locator('#btnWorkOn').isVisible(), true);
    await flagged.evaluate(() => document.getElementById('btnWorkOn').addEventListener('click', (e) => e.preventDefault()));
    await flagged.click('#btnWorkOn');
    R.eq(await flagged.getAttribute('#btnWorkOn', 'href'), CANVAS + '&board=' + D1 + '&f.region=South', 'it opens this board, filtered as it is');
    await flagged.close();
    for (const [who, sees] of [[[USER], true], [['someone-else'], false], [[], false]]) {
      const some = await suite.open('/v3/dashboard.html?id=' + D1, TABLES(), opts({ cachedCompany: { ...CO, meta: { working_boards: who } }, ready: () => document.querySelectorAll('#grid .dw').length === 5 }));
      await drawn(some, 5);
      R.eq(await some.locator('#btnWorkOn').isVisible(), sees, 'on for ' + (who.join() || 'nobody'));
      await some.close();
    }

    R.test('10. a notice never covers the command bar or the tab bar', async () => {});
    for (const [name, url, width, height] of [['board on a phone', CANVAS + '&board=' + D1, 390, 844], ['home on a phone', CANVAS, 390, 844], ['board', CANVAS + '&board=' + D1, 1280, 800]]) {
      const p = await suite.open(url, TABLES(), opts({ viewport: { width, height } }));
      await p.setViewportSize({ width, height });
      if (url !== CANVAS) await drawn(p, 5);
      await p.evaluate(() => { for (const key of ['a', 'b']) window.SiloTodayLoop.showLive({ key, title: 'Purchasing and orders', text: 'Someone updated 1 purchase order' }); });
      await p.waitForTimeout(500);
      const at = await p.evaluate(() => {
        const box = (q) => { const r = document.querySelector(q).getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, h: r.height }; };
        return { n: box('.tc-banners'), ask: box('.tc-cmd'), tabs: box('.silo-tabbar') };
      });
      const apart = (a, b) => !b.h || a.b <= b.t || a.t >= b.b || a.r <= b.l || a.l >= b.r;
      R.ok(name, at.n.h > 60 && at.n.t >= 0 && at.n.l >= 0 && at.n.r <= width && at.n.b <= height && apart(at.n, at.ask) && apart(at.n, at.tabs), JSON.stringify(at));
      await p.close();
    }

    R.test('8. a phone, dark, and Today without boards', async () => {});
    const today = await suite.open(CANVAS, TABLES(), opts());
    await today.waitForTimeout(400);
    R.eq(await today.evaluate(() => [typeof window.echarts, typeof window.GridStack, document.querySelectorAll('link[href*="v3/dashboard.css"]').length].join()), 'undefined,undefined,0', 'Today loads no chart library');
    await today.close();
    const phone = await suite.open(CANVAS + '&board=' + D1, TABLES(), opts({ viewport: { width: 390, height: 844 } }));
    await phone.setViewportSize({ width: 390, height: 844 });
    await drawn(phone, 5);
    await phone.waitForTimeout(500);
    R.eq(await phone.evaluate(() => document.documentElement.scrollWidth), 390, 'it fits a phone');
    R.eq(await phone.evaluate(() => [...document.querySelectorAll('#grid .dw')].every((t) => { const r = t.getBoundingClientRect(); return r.left >= 0 && r.right <= 391; })), true, 'every tile inside it');
    await shot(phone, 'board-phone');
    await phone.setViewportSize({ width: 1440, height: 900 });
    await phone.evaluate(() => localStorage.setItem('silo.theme', 'dark')); await phone.reload(); await drawn(phone, 5);
    await shot(phone, 'board-dark');
    await phone.close();
  } catch (e) {
    R.ok('suite ran without throwing', false, String(e && e.stack || e));
  } finally {
    await suite.close();
  }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
