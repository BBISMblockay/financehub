/* /v2/today.html?canvas=beacon — asking about what is open (ask-about.mjs).
 *
 * Plan and mockup: https://claude.ai/artifact/UiKX8RD1pWYF2fENMD7WZM
 *
 *   1. rows ticked on a board, and a point pressed on its chart, are what the
 *      question is about: read again, sent beside the question, never in it
 *   2. the answer opens beside the board; the board stays
 *   3. a figure that moved is said; a row that is gone, or a board no longer
 *      there, is not asked about
 *   4. nothing picked: the whole open board or build, never Today
 *   5. a build's rows go by their own key, an email with its text, from the
 *      saved build as it is now
 *   6. switched off, everything is as it was
 *   7. it fits a phone, the answer over the board
 *
 * V2_SHOT_DIR writes screenshots. Mutations: see MUTATIONS. */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('ask-about');
const SHOTS = process.env.V2_SHOT_DIR;
const MUT = process.env.ASK_ABOUT_MUTATION || '';
const MUTATIONS = {
  // A question over an open build carries Today's readings again.
  todayagain: ['/today-canvas.js', "(!d && !revision && !sent && S.about ? S.about.take() : null)", 'null'],
  // The switch is on for everyone.
  everyone: ['/today-canvas.js', "return meta[k] === 'on';", 'return true;'],
  // What is sent is what was drawn, not what is there now.
  notreread: ['/ask-about.mjs', 'const now = pickedNow(s, got.rows, null);', 'const now = pickedNow(s, t.rows, null);'],
  // A row that has gone is asked about anyway.
  gonesent: ['/today-canvas.js', 'if (got && got.stop) return', 'if (false) return'],
  // A board taken away is asked about from the screen.
  goneboard: ['/ask-about.mjs', 'if (!live) return', 'if (false) return'],
  // A changed figure is not said.
  unsaid: ['/today-canvas.js', "if (a.phase === 'done' && a.moved && a.moved.length) {", 'if (false) {'],
  // The answer takes the page from the board.
  takespage: ['/today-canvas.js', 'if (besideNow() === a && !a.build) landed(a);\n    else if', 'if'],
  // Two rows nothing tells apart: the first is taken.
  firstlike: ['/ask-about.mjs', "return exact.length === 1 ? { row: exact[0] } : { why: 'unclear' };", 'return { row: like[0] };'],
  // The email's words go in the question, which is logged.
  inquestion: ['/today-canvas.js', 'if (about) asked = q;', "if (about) asked = q + ' ' + JSON.stringify([...document.querySelectorAll('tr.is-asked')].map((x) => x.innerText));"],
  // The row is asked about without its email.
  noemail: ['/ask-about.mjs', 'await open.build.full(r.key);', ';'],
  // What another session saved since is not looked at.
  oldbuild: ['/silo-builds.mjs', 'const saved = await stored(o, now.id);', 'const saved = clone(st.build);'],
  // The build goes on showing what it was.
  oldshown: ['/silo-builds.mjs', 'if (now.version !== was && ', 'if (false && '],
  // Figures worked out earlier are called current.
  oldcalledcurrent: ['/ask-about.mjs', 'as_of: got.asOf || null', 'as_of: null'],
  // A tile whose report was edited is asked about as it was.
  oldreport: ['/ask-about.mjs', 'live.get(s.block.id) !== t.widget.query_sql', 'false'],
  // A place in a list is taken for a row.
  placeisrow: ['/ask-about.mjs', 'keyed && !PLACE.test(String(row._key))', 'keyed'],
  // The other panels' rows go too.
  allpanels: ['/ask-about.mjs', 'called(r[p.panel.field]) === called(p.panel.value)', 'true'],
  // '01' and '1' are one panel.
  loosepanel: ['/ask-about.mjs', 'called(r[p.panel.field]) === called(p.panel.value)', 'same(r[p.panel.field], p.panel.value)'],
  // A typed value goes with the place, not the row.
  typedbyplace: ['/ask-about.mjs', 'if (block.byPlace && PLACE.test(String(row._key))) continue;', ''],
  mispaired: ['/silo-builds.mjs', 'if (byPlace) now.rows = saved;', ''],
  // An app's saved rows are called current.
  savedascurrent: ['/silo-builds.mjs', 'byPlace || fromApp(now)', 'false'],
  // What the screen shows is said to be read again.
  shownascurrent: ['/ask-about.mjs', 'as_shown: true', 'as_shown: false'],
  // The turn after one about a build no longer says it was private.
  forgetsprivate: ['/today-canvas.js', 'if (a.private) reply.private = true;', ''],
  // A figure of the tracker's rows goes as if it could not be read.
  figureslost: ['/ask-about.mjs', "      if (x.view && ['kpi'", "      if (false && ['kpi'"],
  // The answer has the new figure and the build beside it the old one.
  oldbeside: ['/silo-builds.mjs', '{ st.data = next; if (!st.arranging) showFigures(); }', '{}'],
  oldrowbeside: ['/silo-builds.mjs', '{ st.build.rows = rows; if (figures) figures.tiles.rows(st.build); drawRows(); }', '{}'],
  // A read that failed takes the figures off the page.
  failedshown: ['/silo-builds.mjs', '...Object.fromEntries(failed.filter((k) => had[k]).map((k) => [k, had[k]]))', ''],
  // One source that failed keeps every other figure old.
  onefailsall: ['/silo-builds.mjs', 'if (Object.keys(next).some((k) => !same(next[k], had[k])))', 'if (!failed.length && Object.keys(next).some((k) => !same(next[k], had[k])))'],
  // It is left old without a word.
  oldunsaid: ['/silo-builds.mjs', 'if (old.length) say(', 'if (false) say('],
  // A slow read lays its older rows over a note typed and saved meanwhile.
  slowread: ['/silo-builds.mjs', 'if (still() && now.version === version && !out.gridError', 'if (!out.gridError'],
  // A slow read's figure stands over a later one's.
  slowfigure: ['/silo-builds.mjs', 'if (st.asking === turn && st.data === shown && same(', 'if (same('],
  // A question takes the turn of a fill under way, which then never ends.
  fillkilled: ['/silo-builds.mjs', 'const turn = st.asking = {};', 'const turn = st.asking = st.turn = {};'],
  // Saved again since it was opened, the page stops being shown what moved.
  newerold: ['/silo-builds.mjs', 'const letGo = () => { st.turn = null;', 'const letGo = () => { st.turn = st.asking = null;'],
  // Rows known by their place go back to what was last saved.
  placeold: ['/silo-builds.mjs', '!out.gridError && !byPlace && ', '!out.gridError && '],
  // The rows of a version put back are read over.
  restoredlost: ['/silo-builds.mjs', '!byPlace && !st.wait && ', '!byPlace && '],
  // A change half typed goes with the redraw.
  halftyped: ['/silo-builds.mjs', 'if (figures) figures.tiles.rows(st.build); drawRows(); }', 'draw(); }'],
  // An email opened while the question is read closes again.
  textlost: ['/silo-builds.mjs', '(full.has(String(r._key)) ? { ...r, _full: full.get(String(r._key)) } : r)', 'r'],
  // Rows that could not be read are left old without a word.
  rowsunsaid: ['/silo-builds.mjs', 'if (out.gridError && (st.build.rows || []).length) old.push(', 'if (false) old.push('],
  // The line over the answer keeps the total from before.
  oldline: ['/today-canvas.js', 'if (got.said) a.about.said = got.said;', ''],
  // Money that moved reads as a bare number.
  baremoney: ['/today-canvas.js', 'm.money && !isNaN(Number(v))', 'false'],
  // A price is added up.
  addsrates: ['/ask-about.mjs', 'T.additive(c) && ', ''],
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
const B1 = '44444444-4444-4444-8444-444444444441';
const report = (id, title, sql) => ({ report_id: id, report_title: title, query_sql: sql, query_index: 0, report_query_count: 1, report_source: 'ask_silo',
  report_visibility: 'company', report_columns_metadata: null, report_parameters: null });
const LATE = report('R1', 'Late orders', 'select LATE from purchase_orders_v');
const widget = (id, title, visual_type, visual_config, layout) => ({ id, dashboard_id: D1, title, visual_type, visual_config, layout, sort_order: layout.y * 12 + layout.x, ...LATE });
const EMAIL = 'Hi Jenny,\n\nPlease approve invoice INV-20418 by Friday, the mill needs it.\n\nThanks,\nSam';
const TRACKER = () => ({ id: B1, title: 'Vendor emails', company_entity_id: CO.id, created_by: USER, version: 3, shared: false, updated_at: '2026-12-29T10:00:00Z', schedule: null,
  spec: { kind: 'tracker', sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', tool: 'search_threads', arguments: { query: 'newer_than:2d' } }],
    blocks: [{ type: 'grid', title: 'Vendor emails', source: 'C1', key: 'id', sort: { column: 'Units', dir: 'asc' }, detail: { tool: 'get_thread', argument: 'threadId', text: 'body' }, columns: [
      { name: 'Subject', type: 'text', field: 'subject' }, { name: 'Units', type: 'number' }, { name: 'Unit price', type: 'money' }, { name: 'Status', type: 'choice', options: ['New', 'Done'] }] }] },
  rows: [{ _key: 't1', _source: 'C1', Subject: 'Invoice INV-20418', Units: 20, 'Unit price': 4, Status: 'New' }, { _key: 't2', _source: 'C1', Subject: 'Samples due', Units: 12, 'Unit price': 5, Status: 'New', _full: 'Samples are due.' }] });
const TABLES = (meta = { ask_about: 'on' }) => ({
  entities: [{ id: CO.id, title: 'Acme', entity_key: 'acme', meta }],
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }],
  silo_today_checks: [], silo_board_areas: [{ area_key: 'sales', label: 'Sales', slot: 70, open_href: '/v2/sales.html', active: true }],
  silo_today_record_sources: [], silo_today_watch_offers: [], silo_today_watch_mutes: [],
  company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  silo_today_kept: [], silo_chat_saved_reports: [], silo_chat_responses: [], report_email_schedules: [], supported_business_timezones: [],
  silo_build_versions: [], dashboard_filter_views: [], beacon_chats: [], silo_builds: [TRACKER()],
  dashboards_v: [{ id: D1, name: 'Late orders', description: '', visibility: 'company', source: 'user', created_by: USER, created_by_name: 'Jenny', company_entity_id: CO.id, updated_at: '2026-12-29T10:00:00Z', filter_state: {}, widget_count: 3 }],
  dashboard_widgets_v: [
    widget('L1', 'Units by vendor', 'bar', { x_field: 'vendor', y_field: 'units', sort: 'none' }, { x: 0, y: 0, w: 6, h: 4 }),
    widget('T1', 'Orders', 'table', {}, { x: 0, y: 4, w: 12, h: 5 })],
});
// The figures, held in the page so a test can move them.
const RPC = {
  chat_run_readonly_query: (args) => window.__SLOW__ ? { __error: { message: 'canceling statement due to statement timeout', code: '57014' } } : String((args && args.query) || '').includes('SPLIT') ? [{ month: 'Nov', channel: 'Online', units: 5 }, { month: 'Dec', channel: 'Online', units: 9 }, { month: 'Nov', channel: 'Retail', units: 2 }, { month: 'Dec', channel: 'Retail', units: 3 }] : (String((args && args.query) || '').includes('LATE') ? (window.__LATE__ || [
    { po_number: 'PO-1', vendor: 'North Mill', units: 20, unit_price: 3 }, { po_number: 'PO-2', vendor: 'Harbor', units: 12, unit_price: 4 }, { po_number: 'PO-3', vendor: 'Slate', units: 7, unit_price: 5 }]) : []),
  silo_report_result_note_timeout: () => ({ state: 'ok', rows: [{ po_number: 'PO-1', vendor: 'North Mill', units: 20, unit_price: 3 }], computed_at: '2026-12-29T09:00:00Z' }),
  silo_business_timezone: () => 'America/Los_Angeles',
};
const EDGE = { 'silo-action-run': { body: { ok: true, structured: { body: EMAIL } } }, 'silo-chat': { body: { answer: 'Harbor slipped a week.', queries_run: [] } } };
const CANVAS = '/v2/today.html?canvas=beacon';
const until = (page, fn, arg, ms) => page.waitForFunction(fn, arg, { timeout: ms || 8000 });
const calls = (page) => page.evaluate(() => (window.__EDGE_CALLS__ || []).filter((c) => c.name === 'silo-chat').map((c) => c.body));
const ask = async (page, q) => { await page.fill('.tc-cmd input[name="q"]', q); await page.press('.tc-cmd input[name="q"]', 'Enter'); };
const answered = (page, n) => until(page, (want) => (window.__EDGE_CALLS__ || []).filter((c) => c.name === 'silo-chat').length === want && !!document.querySelector('[data-beside]:not([hidden]) [data-ask="done"]'), n);
const chip = (page) => page.$eval('[data-about-chip]', (e) => (e.hidden ? '' : e.firstChild.textContent));
const beside = (page) => page.$eval('[data-beside]:not([hidden])', (e) => e.innerText);
const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(700); await page.screenshot({ path: `${SHOTS}/${name}.png` }); } };
const tick = (page, name) => page.check(`input[aria-label="Ask about ${name}"]`);

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform, secureContext: true });
  const opts = (more) => ({ cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: RPC, edge: EDGE, ...more });
  const boardOpen = async (page) => { await until(page, () => document.querySelectorAll('#grid .dw').length === 2 && !!document.querySelector('#grid canvas') && !!document.querySelector('#grid input[data-ask-row]')); await page.waitForTimeout(300); };
  /** Press a bar where it is drawn. */
  const pressBar = async (page, i) => {
    const at = await page.evaluate((n) => {
      const c = document.querySelector('.dw[data-widget-id="L1"] canvas'), node = c.closest('[_echarts_instance_]'), chart = window.echarts.getInstanceByDom(node);
      const flat = chart.getOption().yAxis[0].type === 'category', p = chart.convertToPixel('grid', flat ? [2, n] : [n, 2]), r = node.getBoundingClientRect();
      return { x: r.x + p[0], y: r.y + p[1] };
    }, i);
    await page.mouse.click(at.x, at.y);
  };
  try {
    const page = await suite.open(CANVAS + '&board=' + D1, TABLES(), opts());
    const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
    await boardOpen(page);
    R.test('1. rows picked on a board', async () => {});
    R.eq(await page.$eval('.tc-cmd input[name="q"]', (e) => e.placeholder), 'Ask about this');
    R.eq(await chip(page), '', 'nothing picked, no chip');
    await tick(page, 'PO-1'); await tick(page, 'PO-2');
    R.eq(await chip(page), '2 selected · 32 units', 'the chip counts them and adds what can be added');
    await shot(page, 'board-picked');
    await ask(page, 'why are these late?');
    await answered(page, 1);
    let sent = (await calls(page))[0];
    R.eq(sent.history.at(-1).content, 'why are these late?', 'the question is only the question');
    R.eq(JSON.stringify([sent.canvas_about.kind, sent.canvas_about.id, sent.canvas_about.what, sent.canvas_about.block.id, sent.canvas_about.version]), JSON.stringify(['board', D1, 'rows', 'T1', '2026-12-29T10:00:00Z']), 'the item names its board, version and tile');
    R.eq(JSON.stringify(sent.canvas_about.rows.map((r) => [r.po_number, r.units])), JSON.stringify([['PO-1', 20], ['PO-2', 12]]), 'and holds those rows');
    R.has(sent.canvas_about.sql, 'LATE', 'with the statement behind them');
    R.test('2. the answer is beside the board', async () => {});
    R.has(await beside(page), 'Harbor slipped a week.');
    // What the signed-in check reads as the answer: the answer, and not the question over it.
    const { answerShown } = await import('../../../scripts/beacon-bank/live/ask-about.mjs'), read = await page.evaluate(answerShown);
    R.ok('the live check reads the answer alone', read.includes('Harbor slipped a week.') && !read.includes('You asked'));
    R.eq(await page.locator('#grid').isVisible(), true, 'the board is still there');
    const side = await page.evaluate(() => { const a = document.querySelector('[data-beside]:not([hidden])').getBoundingClientRect(), b = document.querySelector('[data-board-host]').getBoundingClientRect(); return a.left >= b.right - 1; });
    R.ok('to its right', side);
    R.eq(await page.locator('[data-beside] [data-about-moved]').count(), 0, 'nothing moved, nothing said of it');
    await shot(page, 'board-answer');

    R.test('3. a figure that moved is said, and sent as it is now', async () => {});
    await page.evaluate(() => { window.__LATE__ = [{ po_number: 'PO-1', vendor: 'North Mill', units: 25, unit_price: 3 }, { po_number: 'PO-2', vendor: 'Harbor', units: 12, unit_price: 4 }, { po_number: 'PO-3', vendor: 'Slate', units: 7, unit_price: 5 }]; });
    await ask(page, 'and now?'); await answered(page, 2);
    sent = (await calls(page))[1].canvas_about;
    R.eq(sent.rows[0].units, 25, 'read again before it is sent');
    R.has(await page.$eval('[data-about-moved]', (e) => e.textContent).catch(() => ''), 'units is now 25, was 20', 'the change is said');
    R.eq(await chip(page), '2 selected · 37 units', 'the chip is as it is now');
    R.eq(await page.locator('[data-beside] [data-about-of]').innerText(), '2 selected · 37 units', 'and so is the line over the answer');
    await until(page, () => /25/.test((document.querySelector('#grid tr.is-asked') || {}).innerText || ''));
    R.ok('and so is the tile, still picked', true);
    await page.evaluate(() => { window.__LATE__ = [{ po_number: 'PO-1', vendor: 'North Mill', units: 25, unit_price: 3 }]; });
    await ask(page, 'why?');
    await until(page, () => /no longer there, so the question was not sent/.test((document.querySelector('[data-beside]:not([hidden])') || {}).innerText || ''), null, 5000).catch(() => {});
    R.has(await beside(page), 'no longer there, so the question was not sent', 'a row that is gone is not asked about');
    R.eq((await calls(page)).length, 2, 'nothing was sent');
    R.eq(await chip(page), '', 'and it is let go');
    R.eq(await page.locator('[data-beside] button', { hasText: 'Ask again' }).count(), 0, 'asking again would not help');
    await page.evaluate(() => { window.__LATE__ = null; });

    R.test('1. a point pressed on a chart', async () => {});
    await page.click('[data-beside] .tc-beside-x');
    R.eq(await page.locator('[data-beside]:not([hidden])').count(), 0, '× closes the answer');
    await page.waitForTimeout(400);
    await pressBar(page, 1);
    await until(page, () => !document.querySelector('[data-about-chip]').hidden);
    const said = await chip(page);
    R.ok('the chip says which: ' + said, /^(North Mill · 20|Harbor · 12|Slate · 7) units$/.test(said));
    await ask(page, 'why so many?'); await answered(page, 3);
    sent = (await calls(page))[2].canvas_about;
    R.eq(JSON.stringify([sent.what, sent.field, sent.block.id]), JSON.stringify(['point', 'vendor', 'L1']));
    R.ok('the figure asked about is the one on the chart', said.startsWith(sent.value) && said.includes(String(sent.rows[0].units)) && sent.rows.length === 1, JSON.stringify(sent.rows));
    await page.click('[aria-label="Ask without this"]');
    R.eq(await chip(page), '', '× drops it');

    R.test('4. nothing picked: the whole board', async () => {});
    await ask(page, 'what stands out?'); await answered(page, 4);
    sent = (await calls(page))[3];
    R.eq(sent.canvas_about.what, 'whole'); R.eq(sent.canvas_about.blocks.length, 2, 'its tiles'); R.eq(sent.canvas_about.as_shown, true, 'as the screen shows them');
    R.ok('and nothing of Today', !/Today page/.test(JSON.stringify(sent)));
    R.test('3. a tile whose report was edited or taken away is not asked about', async () => {});
    for (const sql of ['select LATE, changed from purchase_orders_v', null]) {
      await tick(page, 'PO-1');
      await page.evaluate((q) => { const l = window.__FIXTURE_TABLES__.dashboard_widgets_v, i = l.findIndex((w) => w.id === 'T1'); l[i] = { ...l[i], query_sql: q }; }, sql);
      await ask(page, 'this one?');
      await until(page, () => /This tile changed/.test((document.querySelector('[data-beside]:not([hidden])') || {}).innerText || ''), null, 5000).catch(() => {});
      R.has(await beside(page), 'This tile changed since you opened the board'); R.eq((await calls(page)).length, 4, 'nothing was sent');
      await page.click('[data-beside] .tc-beside-x');
      await page.evaluate((q) => { const l = window.__FIXTURE_TABLES__.dashboard_widgets_v, i = l.findIndex((w) => w.id === 'T1'); l[i] = { ...l[i], query_sql: q }; }, LATE.query_sql);
    }
    R.test('3. a board no longer there is not asked about', async () => {});
    await page.evaluate(() => { window.__FIXTURE_TABLES__.dashboards_v.length = 0; });
    await ask(page, 'still there?');
    await until(page, () => /no longer there for you/.test((document.querySelector('[data-beside]:not([hidden])') || {}).innerText || ''), null, 5000).catch(() => {});
    R.has(await beside(page), 'no longer there for you'); R.eq((await calls(page)).length, 4, 'nothing was sent');
    R.eq(errors.length, 0, 'no page errors: ' + errors.join(' | '));
    await page.close();

    R.test('5. a build\'s rows', async () => {});
    const b = await suite.open(CANVAS, TABLES(), opts());
    await ask(b, 'open vendor emails tracker');
    await until(b, () => !!document.querySelector('[data-silo-build] input[data-ask-row]'));
    R.eq(await b.$eval('.tc-cmd input[name="q"]', (e) => e.placeholder), 'Ask about this');
    await tick(b, 'Invoice INV-20418');
    R.eq(await chip(b), '1 selected · 20 units', 'a price is never added up');
    // Another session sets its status meanwhile.
    await b.evaluate(() => { const row = window.__FIXTURE_TABLES__.silo_builds[0]; row.version = 4; row.rows = row.rows.map((r) => (r._key === 't1' ? { ...r, Status: 'Done' } : r)); });
    await ask(b, 'what do they need from me?'); await answered(b, 1);
    const asked = (await calls(b))[0], item = asked.canvas_about;
    R.eq(JSON.stringify([item.kind, item.id, item.version, item.rows.length]), JSON.stringify(['build', B1, 4, 1]), 'its own key and version');
    R.has(String(item.rows[0]._full), 'approve invoice INV-20418', 'the email goes with it');
    R.ok('beside the question, never in it', !/approve invoice|20418/.test(JSON.stringify(asked.history)));
    R.eq(item.rows[0].Status, 'Done', 'as saved now'); R.eq(item.as_saved, true, 'and said to be saved, not read from Gmail again');
    R.has(await page1(b), 'Status is now Done, was New');
    R.eq(await b.locator('[data-silo-build]').isVisible(), true, 'the build stays');
    R.eq(await b.$eval('tr.is-asked [aria-label="Status"]', (e) => e.value), 'Done', 'and shows what the question was about, still picked');
    await shot(b, 'build-answer');
    await b.click('[aria-label="Ask without this"]');
    await ask(b, 'how many are new?'); await answered(b, 2);
    const whole = (await calls(b))[1].canvas_about;
    R.ok('the turns before it say they are private', (await calls(b))[1].history.slice(0, 2).every((t) => t.private === true));
    const turns = await b.evaluate(() => (window.__QUERIES__ || []).filter((q) => q.table === 'beacon_chats' && q._op === 'insert').flatMap((q) => [].concat(q.rows)).flatMap((r) => r.turns));
    R.ok('and so does the chat that is kept', turns.length > 0 && turns.every((t) => t.private === true), JSON.stringify(turns));
    R.eq(whole.what + ' ' + whole.blocks[0].rows.length + ' ' + whole.blocks[0].total_rows, 'whole 2 2', '4. nothing picked: the whole build');
    R.ok('without every email in full', !/approve invoice/.test(JSON.stringify(whole)));
    await b.close();

    R.test('a build from before its blocks had ids; and figures made from its rows, which go once', async () => {});
    const old = TRACKER(); old.spec.sources.push({ id: 'R1', kind: 'sql', sql: LATE.query_sql }); old.spec.blocks.unshift({ type: 'bars', title: 'Units by vendor', source: 'R1', label: 'vendor', value: 'units' },
      { type: 'kpi', title: 'New units', view: { of: 'sum', column: 'Units', where: [{ column: 'Status', is: ['New'] }] } }, { type: 'cards', title: 'New ones', view: { where: [{ column: 'Status', is: ['New'] }] }, show: ['Units'] });
    const fig = await suite.open(CANVAS, { ...TABLES(), silo_builds: [old] }, opts());
    await ask(fig, 'open vendor emails tracker'); await until(fig, () => !!document.querySelector('[data-build-figures] canvas') && document.querySelectorAll('[data-build-figures] .dw').length === 2); await fig.waitForTimeout(400);
    const spot = await fig.evaluate(() => { const c = document.querySelector('[data-build-figures] canvas'), node = c.closest('[_echarts_instance_]'), chart = window.echarts.getInstanceByDom(node), flat = chart.getOption().yAxis[0].type === 'category', p = chart.convertToPixel('grid', flat ? [2, 1] : [1, 2]), r = node.getBoundingClientRect(); return { x: r.x + p[0], y: r.y + p[1] }; });
    await fig.mouse.click(spot.x, spot.y); await until(fig, () => !document.querySelector('[data-about-chip]').hidden);
    await ask(fig, 'why so many?'); await answered(fig, 1);
    const pressed = (await calls(fig))[0].canvas_about;
    R.eq([pressed.what, pressed.field, pressed.rows.length, /LATE/.test(pressed.sql)], ['point', 'vendor', 1, true], 'a chart of a SILO figure is asked about as before');
    await fig.click('[aria-label="Ask without this"]');
    await fig.click('[data-build-figures] .dw-kpi[role="button"]');
    R.eq([await chip(fig), await fig.locator('[data-build-filter]').count()], ['', 1], 'a figure of the rows narrows them instead');
    await ask(fig, 'what stands out?'); await answered(fig, 2);
    const all = (await calls(fig))[1].canvas_about.blocks, by = (t) => all.find((x) => x.title === t) || {};
    R.eq([by('New units').rows, by('New units').unread, by('New ones').rows.length, by('New ones').total_rows], [[{ Units: 32 }], false, 0, 2], 'the figure goes as worked out');
    R.eq((JSON.stringify(all).match(/Samples due/g) || []).length, 1, 'and each row once');
    await fig.close();

    R.test('a bill that moved: the answer, the line and the build beside it all say the new amount', async () => {});
    const BILLS = { ...TRACKER(), title: 'Open bills', spec: { kind: 'workspace', sources: [{ id: 'R1', kind: 'sql', sql: 'select BILLS from payment_requests' }],
      blocks: [{ type: 'bars', title: 'By vendor', source: 'R1', label: 'vendor', value: 'amount_due' }, { type: 'grid', title: 'Bills', source: 'R1', key: 'bill_id', columns: [{ name: 'Vendor', type: 'text', field: 'vendor' }, { name: 'Amount', type: 'money', field: 'amount_due' }] }] }, rows: [] };
    const billed = { ...RPC, chat_run_readonly_query: (args) => (/BILLS/.test(String(args && args.query)) ? (window.__BILLS_DOWN__ ? { __error: { message: 'canceling statement', code: '57014' } } : [{ bill_id: 'x1', vendor: 'Harbor', amount_due: 1250 }, { bill_id: 'x2', vendor: 'Slate', amount_due: window.__SLATE__ || 2310.7 }]) : []) };
    const bl = await suite.open(CANVAS, { ...TABLES(), silo_builds: [BILLS] }, { ...opts(), rpc: billed });
    await ask(bl, 'open open bills'); await until(bl, () => document.querySelectorAll('[data-silo-build] input[data-ask-row]').length === 2 && !!document.querySelector('[data-build-figures] canvas')); await bl.waitForTimeout(400);
    const total = () => bl.$eval('[data-build-figures]', (e) => e.innerText), slate = () => bl.$eval('[data-build-grid] tr:has(input[data-ask-row="x2"])', (e) => e.innerText + [...e.querySelectorAll('input')].map((i) => i.value).join(' '));
    R.has(await total(), '$3,561');
    await bl.evaluate(() => { window.__SLATE__ = 2519.3; });
    await ask(bl, 'what is the total?'); await answered(bl, 1); await bl.waitForTimeout(400);
    R.has(await total(), '$3,769', 'the figure beside a whole-build answer'); R.has(await slate(), '2,519', 'and its row');
    await tick(bl, 'Slate');
    await bl.evaluate(() => { window.__SLATE__ = 2600.5; });
    await ask(bl, 'and this one?'); await answered(bl, 2); await bl.waitForTimeout(400);
    R.has(await bl.$eval('[data-about-moved]', (e) => e.textContent), 'Amount is now $2,600.50, was $2,519.30');
    R.has(await total(), '$3,851'); R.eq(await bl.locator('tr.is-asked').count(), 1, 'still picked');
    await bl.click('[aria-label="Ask without this"]');
    await bl.evaluate(() => { window.__BILLS_DOWN__ = true; });
    await ask(bl, 'still?'); await bl.waitForTimeout(1500);
    R.has(await total(), '$3,851', 'a read that failed leaves what is there');
    R.has(await bl.$eval('#status', (e) => e.innerText), 'By vendor, Bills could not be read just now', 'the rows are said too');
    await bl.evaluate(() => { window.__BILLS_DOWN__ = false; window.__SLATE__ = 2700; const b = window.__FIXTURE_TABLES__.silo_builds[0]; b.version = 4; });
    await ask(bl, 'after it ran on its own?'); await until(bl, () => window.__EDGE_CALLS__.filter((c) => c.name === 'silo-chat').length >= 3 && !!document.querySelector('[data-beside]:not([hidden]) [data-ask="done"]')); await bl.waitForTimeout(500);
    R.has(await total(), '$3,950', 'saved again since, the figure is the answer\'s all the same'); R.has(await slate(), '2,700', 'and its row');
    await bl.close();

    R.test('a slow read for a question never undoes a note, nor a later figure; one failed source holds back only itself', async () => {});
    const NOTED = JSON.parse(JSON.stringify(BILLS)); NOTED.spec.blocks[1].columns.push({ name: 'Notes', type: 'text' });
    NOTED.spec.sources.push({ id: 'R2', kind: 'sql', sql: 'select ORDERS from sales' }); NOTED.spec.blocks.unshift({ type: 'kpi', title: 'Orders', source: 'R2', value: 'orders' });
    const slow = { ...RPC, chat_run_readonly_query: (args) => {
      const q = String(args && args.query);
      if (/ORDERS/.test(q) && window.__ORDERS_SLOW__) { const ms = window.__ORDERS_SLOW__; window.__ORDERS_SLOW__ = 0; return { __delay: ms, rows: [{ orders: 41 }] }; }
      if (/ORDERS/.test(q)) return window.__ORDERS_DOWN__ ? { __error: { message: 'canceling statement', code: '57014' } } : [{ orders: window.__ORDERS__ || 41 }];
      if (!/BILLS/.test(q)) return [];
      const rows = [{ bill_id: 'x1', vendor: 'Harbor', amount_due: 1250 }, { bill_id: 'x2', vendor: 'Slate', amount_due: window.__SLATE__ || 2310.7 }], ms = window.__SLOW__; window.__SLOW__ = 0;
      return ms ? { __delay: ms, rows } : rows;
    } };
    const nt = await suite.open(CANVAS, { ...TABLES(), silo_builds: [NOTED] }, { ...opts(), rpc: slow });
    await nt.evaluate(() => { window.__SAVES__ = []; window.__FIXTURE_UPDATE_ONE__ = (t, patch, filters) => {
      if (t !== 'silo_builds') return undefined;
      const rows = window.__FIXTURE_TABLES__.silo_builds, at = filters.find((f) => f.col === 'version'); if (at && at.val !== rows[0].version) return null;
      rows[0] = { ...rows[0], ...JSON.parse(JSON.stringify(patch)), version: rows[0].version + 1 }; window.__SAVES__.push(rows[0].rows); return rows[0];
    }; });
    await ask(nt, 'open open bills'); await until(nt, () => document.querySelectorAll('[data-silo-build] input[data-ask-row]').length === 2 && !!document.querySelector('[data-build-figures] canvas')); await nt.waitForTimeout(400);
    const figures = () => nt.evaluate(() => { const box = document.querySelector('[data-build-figures]'), chart = window.echarts.getInstanceByDom(box.querySelector('canvas').closest('[_echarts_instance_]'));
      return box.innerText + ' total $' + chart.getOption().series[0].data.reduce((n, d) => n + Number(d && typeof d === 'object' ? [].concat(d.value).filter((x) => !isNaN(Number(x))).at(-1) : d), 0).toLocaleString('en-US'); }), note = (id) => nt.locator(`[data-build-grid] tr:has(input[data-ask-row="${id}"]) [aria-label="Notes"]`).first();
    const saves = (n) => until(nt, (want) => window.__SAVES__.length >= want, n);
    await nt.evaluate(() => { window.__SLOW__ = 3500; window.__SLATE__ = 2519.3; });
    await ask(nt, 'what is the total?');
    await note('x2').fill('Call them'); await nt.focus('.tc-cmd input[name="q"]'); await saves(1); await nt.waitForTimeout(300);
    R.eq((await calls(nt)).length, 0, 'the read is still out when the note is saved');
    await answered(nt, 1); await nt.waitForTimeout(400);
    R.eq(await note('x2').inputValue(), 'Call them', 'the note stays on the page'); R.has(await figures(), '$3,769.3', 'and the figure is the answer\'s');
    await note('x1').fill('Paid by card'); await nt.focus('.tc-cmd input[name="q"]'); await saves(2);
    R.eq(await nt.evaluate(() => window.__SAVES__.at(-1).map((r) => r.Notes || '').sort()), ['Call them', 'Paid by card'], 'and the next save keeps both');
    await nt.evaluate(() => { window.__ORDERS_DOWN__ = true; window.__SLATE__ = 2600.5; });
    await ask(nt, 'and now?'); await answered(nt, 2); await nt.waitForTimeout(400);
    R.has(await figures(), '$3,850.5', 'the source that was read is drawn'); R.has(await figures(), '41', 'the one that was not keeps its figure');
    R.has(await nt.$eval('#status', (e) => e.innerText), 'Orders could not be read just now', 'and says so');
    await nt.evaluate(() => { window.__ORDERS_DOWN__ = false; window.__SLOW__ = 2500; window.__SLATE__ = 2700; });
    await ask(nt, 'slow one?'); await nt.waitForTimeout(300); await nt.evaluate(() => { window.__SLATE__ = 2800; });
    await ask(nt, 'quick one?'); await nt.waitForTimeout(3500);
    R.has(await figures(), '$4,050', 'the later question\'s figure stays');
    await nt.close();

    R.test('rows known only by their place stay as read when the build opened', async () => {});
    const PLACED = JSON.parse(JSON.stringify(BILLS)); delete PLACED.spec.blocks[1].key; PLACED.spec.blocks[1].columns.push({ name: 'Notes', type: 'text' });
    PLACED.rows = [{ _key: '#0', _source: 'R1', Vendor: 'Harbor', Amount: 1100, Notes: '' }, { _key: '#1', _source: 'R1', Vendor: 'Slate', Amount: 2000, Notes: '' }];
    const pl = await suite.open(CANVAS, { ...TABLES(), silo_builds: [PLACED] }, { ...opts(), rpc: billed });
    const cells = () => pl.$eval('[data-build-grid] tbody', (e) => e.innerText + [...e.querySelectorAll('input')].map((i) => i.value).join(' '));
    await ask(pl, 'open open bills'); await until(pl, () => /2,310/.test((document.querySelector('[data-build-grid] tbody') || {}).innerText || ''));
    await ask(pl, 'what is the total?'); await answered(pl, 1); await pl.waitForTimeout(500);
    R.has(await cells(), '2,310', 'not what was last saved'); R.eq(/2,000/.test(await cells()), false);
    await pl.close();

    R.test('a note stays on its row though the source changed its order; a version put back keeps its rows; a change half typed stays', async () => {});
    const flips = { ...RPC, chat_run_readonly_query: (args) => { const rows = [{ bill_id: 'x1', vendor: 'Harbor', amount_due: 1250 }, { bill_id: 'x2', vendor: 'Slate', amount_due: window.__SLATE__ || 2310.7 }]; return /BILLS/.test(String(args && args.query)) ? (window.__FLIP__ ? rows.reverse() : rows) : []; } };
    const NOTES = JSON.parse(JSON.stringify(PLACED)); NOTES.rows = [{ _key: '#0', _source: 'R1', Vendor: 'Harbor', Amount: 1250, Notes: 'Harbor note' }, { _key: '#1', _source: 'R1', Vendor: 'Slate', Amount: 2310.7, Notes: 'Slate note' }];
    const fl = await suite.open(CANVAS, { ...TABLES(), silo_builds: [NOTES] }, { ...opts(), rpc: flips });
    await ask(fl, 'open open bills'); await until(fl, () => /2,310/.test((document.querySelector('[data-build-grid] tbody') || {}).innerText || ''));
    await fl.evaluate(() => { window.__FLIP__ = true; }); await ask(fl, 'what is the total?'); await answered(fl, 1); await fl.waitForTimeout(500);
    R.eq(await fl.$$eval('[data-build-grid] tbody tr', (rows) => rows.map((r) => /Harbor|Slate/.exec(r.innerText)[0] + ': ' + r.querySelector('[aria-label="Notes"]').value)), ['Harbor: Harbor note', 'Slate: Slate note']);
    await fl.close();
    const KEYED = JSON.parse(JSON.stringify(BILLS)); KEYED.spec.blocks[1].columns.push({ name: 'Notes', type: 'text' });
    const back = await suite.open(CANVAS, { ...TABLES(), silo_builds: [KEYED], silo_build_versions: [{ build_id: B1, version: 2, title: 'Open bills', spec: KEYED.spec, created_at: '2026-12-28T10:00:00Z', rows: [{ _key: 'gone', _source: 'R1', Vendor: 'Gone Co', Amount: 77, Notes: 'Owes us a credit' }] }] }, { ...opts(), rpc: flips });
    await ask(back, 'open open bills'); await until(back, () => /2,310/.test((document.querySelector('[data-build-grid] tbody') || {}).innerText || '') && !!document.querySelector('[data-build-figures] canvas')); await back.waitForTimeout(300);
    await back.fill('.sb-revise input', 'Add a due date'); await back.evaluate(() => { window.__SLATE__ = 2519.3; });
    await ask(back, 'what is the total?'); await answered(back, 1); await until(back, () => /2,519/.test(document.querySelector('[data-build-grid] tbody').innerText));
    R.eq(await back.inputValue('.sb-revise input'), 'Add a due date');
    await back.click('[data-build-more]'); await back.click('[data-build-versions]'); await back.click('[data-version-restore="2"]'); await until(back, () => /Gone Co/.test((document.querySelector('[data-build-grid] tbody') || {}).innerText || '')); await back.waitForTimeout(400);
    await ask(back, 'and now?'); await answered(back, 2); await back.waitForTimeout(500);
    R.has(await back.$eval('[data-build-grid] tbody', (e) => e.innerText), 'Gone Co', 'the version put back keeps its rows');
    await back.close();

    R.test('a question neither ends a fill under way nor closes an email opened meanwhile', async () => {});
    const MAIL = TRACKER(); MAIL.spec.sources.push({ id: 'R2', kind: 'sql', sql: 'select ORDERS from sales' }); MAIL.spec.blocks.unshift({ type: 'kpi', title: 'Orders', source: 'R2', value: 'orders' });
    MAIL.spec.blocks[1].columns.push({ name: 'Action', type: 'text', fill: 'What they ask for' });
    const ml = await suite.open(CANVAS, { ...TABLES(), silo_builds: [MAIL] }, { ...opts(), rpc: slow });
    await ml.evaluate(() => {
      const real = window.fetch; window.__FILLS__ = 0;
      window.fetch = (url, init) => {
        const body = /silo-action-run/.test(String(url)) && JSON.parse(init.body), said = (x, ms) => new Promise((ok) => setTimeout(() => ok(new Response(JSON.stringify({ ok: true, ...x }), { status: 200 })), ms));
        if (body && body.mode === 'fill') { window.__FILLS__++; return said({ patches: { t3: { full: 'Send the list.', cells: { Action: 'Send the list' } } }, unread: 0, stopped: null }, 2500); }
        if (body && body.tool === 'search_threads') return said({ structured: { threads: [{ id: 't1', subject: 'Invoice INV-20418' }, { id: 't2', subject: 'Samples due' }, { id: 't3', subject: 'Size list' }] } }, 0);
        return real(url, init);
      };
    });
    await ask(ml, 'open vendor emails'); await until(ml, () => document.querySelectorAll('[data-silo-build] input[data-ask-row]').length === 2 && !!document.querySelector('[data-build-figures] .dw-kpi')); await ml.waitForTimeout(300);
    await ml.click('[data-build-run]'); await until(ml, () => window.__FILLS__ === 1);
    await ask(ml, 'anything new?'); await answered(ml, 1);
    await until(ml, () => !!document.querySelector('[data-build-filled]')).catch(() => {});
    R.eq(await ml.evaluate(() => [!!document.querySelector('[data-build-filling]'), (document.querySelector('[data-build-filled]') || {}).textContent]), [false, 'Filled on 1 of 1 row'], 'the fill ends as it would have');
    await ml.waitForTimeout(1500);
    await ml.evaluate(() => { window.__ORDERS_SLOW__ = 2500; });
    await ask(ml, 'and orders?'); await ml.waitForTimeout(300);
    await ml.click('[data-build-grid] tr[data-row="t1"] [data-row-open]'); await until(ml, () => /INV-20418 by Friday/.test((document.querySelector('[data-row-full]') || {}).textContent || ''));
    R.eq((await calls(ml)).length, 1, 'the read is still out when the email opens');
    await ml.focus('.tc-cmd input[name="q"]'); await answered(ml, 2); await ml.waitForTimeout(500);
    R.has(await ml.$eval('[data-row-side]', (e) => e.innerText), 'INV-20418 by Friday', 'the email stays open');
    await ml.close();

    R.test('names: which row is which', async () => {});
    const m = await suite.open(CANVAS, TABLES(), opts());
    const names = await m.evaluate(() => {
      const A = window.SiloAskAbout, find = (was, rows) => { const f = A.findAgain(A.nameOf(was), was, rows); return f.why || f.row.n; };
      return [find({ vendor: 'A', amount: 5, n: 1 }, [{ vendor: 'A', amount: 6, n: 1 }]), find({ vendor: 'A', amount: 5 }, [{ vendor: 'A', amount: 6, n: 1 }, { vendor: 'A', amount: 7, n: 2 }]),
        find({ sku: 'S', vendor: 'A' }, [{ sku: 'S', vendor: 'B', n: 3 }]), find({ sku: 'S' }, [{ sku: 'T' }]),
        A.totalOf([{ price: 3 }, { price: 4 }], ['price'], () => ''), A.totalOf([{ amount: 3 }, { amount: 'x' }], ['amount'], () => '')];
    });
    R.eq(JSON.stringify(names), JSON.stringify([1, 'unclear', 3, 'gone', '', '']));

    R.test('a build whose rows have no id: known by what is in them, not their place', async () => {});
    const NOID = TRACKER(); NOID.spec.blocks[0].sort = null; NOID.rows = [{ _key: '#0', _source: 'C1', Subject: 'North Mill', Units: 20, Status: 'New' }, { _key: '#1', _source: 'C1', Subject: 'Harbor', Units: 12, Status: 'New' }];
    const n = await suite.open(CANVAS, { ...TABLES(), silo_builds: [NOID] }, opts());
    await ask(n, 'open vendor emails tracker'); await until(n, () => !!document.querySelector('[data-silo-build] input[data-ask-row]'));
    await tick(n, 'North Mill');
    await n.evaluate(() => { const b = window.__FIXTURE_TABLES__.silo_builds[0]; b.version = 4; b.rows = [{ ...b.rows[1], _key: '#0' }, { ...b.rows[0], _key: '#1' }]; });
    await ask(n, 'why?'); await answered(n, 1);
    R.eq((await calls(n))[0].canvas_about.rows.map((x) => x.Subject).join(), 'North Mill', 'moved down the list, it is still the row picked');
    await n.evaluate(() => { const b = window.__FIXTURE_TABLES__.silo_builds[0]; b.version = 5; b.rows = [b.rows[0]]; });
    await ask(n, 'and now?');
    await until(n, () => /no longer there, so/.test((document.querySelector('[data-beside]:not([hidden])') || {}).innerText || ''), null, 5000).catch(() => {});
    R.has(await beside(n), 'no longer there, so the question was not sent'); R.eq((await calls(n)).length, 1);
    await n.close();

    R.test('a report with no id and a typed column: a typed value never goes with another row', async () => {});
    const TYPED = { ...TRACKER(), spec: { kind: 'tracker', sources: [{ id: 'R1', kind: 'sql', sql: 'select LATE from purchase_orders_v' }], blocks: [{ type: 'grid', title: 'Vendors', source: 'R1', columns: [{ name: 'Vendor', type: 'text', field: 'vendor' }, { name: 'Units', type: 'number', field: 'units' }, { name: 'Status', type: 'text' }] }] },
      // Saved in another order than the report gives now.
      rows: [{ _key: '#0', _source: 'R1', Vendor: 'Harbor', Units: 12, Status: 'Paid' }, { _key: '#1', _source: 'R1', Vendor: 'North Mill', Units: 20, Status: 'Open' }] };
    const ty = await suite.open(CANVAS, { ...TABLES(), silo_builds: [TYPED] }, opts());
    await ask(ty, 'open vendor emails tracker'); await until(ty, () => document.querySelectorAll('[data-silo-build] [data-build-grid] tbody tr').length > 1);
    R.eq(await ty.locator('input[data-ask-row]').count(), 0, 'no row can be ticked');
    await ask(ty, 'who is paid?'); await answered(ty, 1);
    const g = (await calls(ty))[0].canvas_about.blocks[0];
    R.eq(JSON.stringify([g.as_saved, g.rows.map((x) => x.Vendor + ' ' + x.Status)]), JSON.stringify([true, ['Harbor Paid', 'North Mill Open']]), 'the whole of it goes as saved, each value with its own row');
    await ty.close();

    R.test('a chat about a build, opened again elsewhere, is still private', async () => {});
    const RID = '55555555-5555-4555-8555-555555555551';
    const again = await suite.open(CANVAS, { ...TABLES(), beacon_chats: [{ id: '66666666-6666-4666-8666-666666666661', company_entity_id: CO.id, created_by: USER, title: 'What do they need', archived_at: null, updated_at: '2026-12-29T10:00:00Z', turns: [{ q: 'what do they need?', request_id: RID, at: '2026-12-29T10:00:00Z', private: true }] }],
      silo_chat_responses: [{ request_id: RID, http_status: 200, response: { answer: 'A signature.', queries_run: [] } }] }, opts());
    await until(again, () => !!document.querySelector('[data-chat]'));
    await again.evaluate(() => document.querySelector('[data-chat]').click());
    await until(again, () => /A signature/.test((document.querySelector('[data-ask="done"]') || {}).innerText || ''));
    await ask(again, 'which one?'); await until(again, () => (window.__EDGE_CALLS__ || []).some((c) => c.name === 'silo-chat'));
    R.ok('its turns say so', (await calls(again))[0].history.slice(0, 2).every((t) => t.private === true));
    await again.close();

    R.test('a split chart: the panel pressed, not every panel', async () => {});
    const splitT = TABLES();
    splitT.dashboard_widgets_v[0].query_sql = 'select SPLIT from purchase_orders_v';
    splitT.dashboard_widgets_v[0].visual_config = { x_field: 'month', y_field: 'units', split: 'channel', sort: 'none' };
    const sp = await suite.open(CANVAS + '&board=' + D1, splitT, opts());
    await until(sp, () => document.querySelectorAll('.dw[data-widget-id="L1"] [data-role="panel"] canvas').length === 2); await sp.waitForTimeout(400);
    const pressPanel = async (i) => {
      const at = await sp.evaluate((n) => { const node = document.querySelectorAll('.dw[data-widget-id="L1"] [data-role="panel"]')[n], chart = window.echarts.getInstanceByDom(node);
        const flat = chart.getOption().yAxis[0].type === 'category', p = chart.convertToPixel('grid', flat ? [1, 1] : [1, 1]), r = node.getBoundingClientRect(); return { x: r.x + p[0], y: r.y + p[1] }; }, i);
      await sp.mouse.click(at.x, at.y);
    };
    await pressPanel(0); await until(sp, () => !document.querySelector('[data-about-chip]').hidden);
    R.eq(await chip(sp), 'Dec, Online · 9 units');
    await pressPanel(1);
    R.eq(await chip(sp), 'Dec, Retail · 3 units', 'the same month in the other panel is another point');
    await ask(sp, 'why so few?'); await answered(sp, 1);
    const pt = (await calls(sp))[0].canvas_about;
    const codes = await sp.evaluate(() => { const A = window.SiloAskAbout, rows = [{ d: 'Dec', c: '01', n: 1 }, { d: 'Dec', c: '1', n: 2 }, { d: 'Dec', c: null, n: 3 }]; return ['01', '1', null].map((v) => A.at(rows, { field: 'd', value: 'Dec', panel: { field: 'c', value: v } }).map((r) => r.n).join()).join(' '); });
    R.eq(codes, '1 2 3', 'codes that look like one number are their own panels');
    R.eq(JSON.stringify([pt.panel, pt.rows]), JSON.stringify([{ field: 'channel', value: 'Retail' }, [{ month: 'Dec', channel: 'Retail', units: 3 }]]));
    await sp.close();

    R.test('6. switched off, it is as it was', async () => {});
    await m.close();
    const off = await suite.open(CANVAS + '&board=' + D1, TABLES({}), opts());
    await until(off, () => document.querySelectorAll('#grid .dw').length === 2 && !!document.querySelector('#grid tr[data-row]'));
    R.eq(await off.locator('.tc-askrow').count(), 0, 'no ticks');
    R.eq(await off.$eval('.tc-cmd input[name="q"]', (e) => e.placeholder), 'Ask SILO or tell it what to do');
    await ask(off, 'what stands out?');
    await until(off, () => !!document.querySelector('[data-head] [data-ask="done"]'));
    const plain = (await calls(off))[0];
    R.ok('no item is sent, and the board goes in words', plain.canvas_about === undefined && /The person has the dashboard/.test(plain.history.at(-1).content));
    await off.close();

    R.test('7. on a phone', async () => {});
    const phone = await suite.open(CANVAS + '&board=' + D1, TABLES(), opts({ viewport: { width: 390, height: 844 } }));
    await phone.setViewportSize({ width: 390, height: 844 });
    await boardOpen(phone);
    await tick(phone, 'PO-1'); await shot(phone, 'phone-picked');
    await ask(phone, 'why?'); await answered(phone, 1);
    const fits = await phone.evaluate(() => { const a = document.querySelector('[data-beside]:not([hidden])').getBoundingClientRect(), g = document.querySelector('[data-board-host]').getBoundingClientRect();
      return [document.documentElement.scrollWidth <= 390, a.bottom <= g.top + 1, a.width > 300 || a.width]; });
    await shot(phone, 'phone-answer');
    R.eq(JSON.stringify(fits), '[true,true,true]', 'no overflow, the answer over the board');
    R.eq((await calls(phone))[0].canvas_about.as_of, null);
    R.test('a report too slow to read at once is asked about as last worked out, and says when', async () => {});
    await phone.evaluate(() => { window.__SLOW__ = true; });
    await ask(phone, 'and now?'); await answered(phone, 2);
    R.eq((await calls(phone))[1].canvas_about.as_of, '2026-12-29T09:00:00Z');
    await phone.close();
  } catch (e) {
    R.ok('suite ran without throwing', false, String(e && e.stack || e));
  } finally {
    await suite.close();
  }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
async function page1(p) { return p.$eval('[data-about-moved]', (e) => e.textContent).catch(() => ''); }
