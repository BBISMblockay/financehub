/* /v2/today.html?canvas=beacon — figures, charts and cards made from a
 * tracker's own rows (silo-build-views.mjs).
 *
 * Plan and mockup: https://claude.ai/artifact/DT98nCfc7UJqRXE4aitMSM
 *
 *   1. they are the tracker's rows: no read of their own, and a status changed
 *      in the table changes the figure at once
 *   2. pressing a figure, a bar or a line narrows the cards and the table to
 *      the rows behind it, and says so; again, or ×, shows them all
 *   3. a card opens its row
 *   4. a total says how many rows gave it one
 *   5. a column renamed or removed takes its blocks with it, and says so
 *   6. a block this page does not know is kept, through a save too
 *   7. somebody else's rows, not here: no figure is drawn as nothing
 *   8. a tracker without them is as it was
 *   9. it fits a phone
 *
 * V2_SHOT_DIR writes screenshots. Mutations: see MUTATIONS. */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('silo-build-views');
const SHOTS = process.env.V2_SHOT_DIR;
const MUT = process.env.SILO_BUILD_VIEWS_MUTATION || '';
const MUTATIONS = {
  // A status changed in the table leaves the figure as it was.
  stale: ['/silo-builds.mjs', '    if (figures) figures.tiles.rows(st.build);\n    freshCards();', '    freshCards();'],
  // ...or its card.
  stalecards: ['/silo-builds.mjs', '    freshCards(); freshBriefs();\n    flagHead();', '    flagHead();'],
  // A pressed figure narrows nothing.
  nofilter: ['/silo-builds.mjs', '.filter((i) => !filter || filter.keys.has(String(rows[i]._key)))', ''],
  // The cards go on showing every row.
  cardsall: ['/silo-builds.mjs', '&& (!only || only.has(String(r._key))))', ')'],
  // A second press keeps the filter.
  sticks: ['/silo-builds.mjs', "id === null || (st.pick && st.pick.id === id && st.pick.value === value) ? null : { id, value }", 'id === null ? null : { id, value }'],
  // What a total leaves out is not said.
  unsaid: ['/silo-boards.mjs', 'if (v.note) {', 'if (false) {'],
  // A newer block is dropped on opening.
  dropsnewer: ['/silo-builds.mjs', 'return newer(b);', 'return false;'],
  // Somebody else's figures are drawn from no rows.
  falsezero: ['/silo-builds.mjs', '(rowsHere() ? figure(shown(b), block) : null)', 'figure(b, block)'],
  // A renamed column loses the figures on it.
  losesrename: ['/silo-build-views.mjs', ' || cols.find((c) => c.from === name)', ''],
  // A block that went with its column goes unsaid.
  quietloss: ['/silo-builds.mjs', "if (lost.length) { say(", "if (false) { say("],
  // A row moved out of what is picked stays in the table, picked or typed.
  leftbehind: ['/silo-builds.mjs', 'typedNow(pick && (moved || ', 'typedNow(pick && ('],
  leftbehindtyped: ['/silo-builds.mjs', 'if (moved && !pick) refilter();', ''],
  // Filtering the rows again wipes what is being typed elsewhere.
  wipesdraft: ['/silo-builds.mjs', 'refilter(); return; }\n      drawRows();', 'refilter(); return; }\n      draw();'],
  // A change by SILO reads into a block this page does not know.
  opensnewer: ['/silo-builds.mjs', 'if (!y || newer(x)) continue;', 'if (!y) continue;'],
  // A column renamed takes out a block this page does not know.
  losesnewer: ['/silo-builds.mjs', 'if (!b.view || newer(b)) return [b];', 'if (!b.view) return [b];'],
  // What was found to be no issue still counts as open.
  stillopen: ['/silo-build-brief.mjs', '|not an issue', ''],
  // A keyboard cannot press a figure.
  nokeys: ['/silo-boards.mjs', "(e.key === 'Enter' || e.key === ' ')", 'false'],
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
const B1 = '44444444-4444-4444-8444-444444444441';
const VIEWS = [
  { type: 'kpi', id: 'b2', title: 'Open items', view: { of: 'count', open: true } },
  { type: 'kpi', id: 'b3', title: 'Amount stated', view: { of: 'sum', column: 'Amount', open: true, once: ['From', 'Amount'] } },
  { type: 'kpi', id: 'b4', title: 'Due this week', view: { of: 'count', open: true, where: [{ column: 'Due', due: 7 }] } },
  { type: 'bars', id: 'b5', title: 'By kind', view: { of: 'count', by: 'Kind', open: true } },
  { type: 'table', id: 'b6', title: 'By sender', view: { of: 'sum', column: 'Amount', by: 'From' } },
  { type: 'cards', id: 'b7', title: 'Needs a reply', view: { open: true, where: [{ column: 'Kind', is: ['Reply'] }] }, show: ['From', 'Due'] },
];
const GRID = { type: 'grid', id: 'b1', title: 'Messages', source: 'C1', key: 'id', columns: [
  { name: 'Subject', type: 'text', field: 'subject' }, { name: 'From', type: 'text', field: 'from' }, { name: 'Kind', type: 'choice', options: ['Reply', 'Bill', 'Info'] },
  { name: 'Amount', type: 'money' }, { name: 'Due', type: 'date' }, { name: 'Status', type: 'choice', options: ['New', 'In progress', 'Done', 'Not an issue'], default: 'New' }] };
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const row = (k, Subject, From, Kind, Amount, Due, Status = 'New') => ({ _key: k, _source: 'C1', Subject, From, Kind, Amount, Due, Status });
const ROWS = () => [
  row('m1', 'Sign the lease renewal', 'Harbor Realty', 'Reply', '', day(2)), row('m2', 'Invoice 2041', 'North Mill', 'Bill', 1200, day(-3)),
  row('m3', 'Fwd: Invoice 2041', 'North Mill', 'Bill', 1200, day(-3)), row('m4', 'Insurance quote', 'Slate Mutual', 'Reply', 850, day(5)),
  row('m5', 'Board deck draft', 'Priya', 'Reply', '', day(20)), row('m6', 'Weekly metrics', 'Priya', 'Info', '', ''), row('m7', 'Old invoice', 'North Mill', 'Bill', 300, day(-30), 'Done'),
];
const BUILD = (views = VIEWS, more = {}) => ({ id: B1, title: 'Executive watch', company_entity_id: CO.id, created_by: USER, version: 3, shared: false, updated_at: '2026-12-29T10:00:00Z', schedule: null,
  spec: { kind: 'tracker', sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', tool: 'search_threads', arguments: { query: 'newer_than:2d' } }], blocks: [...views, GRID] }, rows: ROWS(), ...more });
const TABLES = (build = BUILD()) => ({
  entities: [{ id: CO.id, title: 'Acme', entity_key: 'acme', meta: {} }],
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }],
  silo_today_checks: [], silo_board_areas: [], silo_today_record_sources: [], silo_today_watch_offers: [], silo_today_watch_mutes: [],
  company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  silo_today_kept: [], silo_chat_saved_reports: [], silo_chat_responses: [], report_email_schedules: [], supported_business_timezones: [],
  silo_build_versions: [], dashboard_filter_views: [], beacon_chats: [], dashboards_v: [], dashboard_widgets_v: [], silo_builds: [build],
});
const RPC = { chat_run_readonly_query: () => [], silo_business_timezone: () => 'America/Los_Angeles' };
const EDGE = { 'silo-action-run': { body: { ok: true, structured: {} } }, 'silo-chat': { body: { answer: 'Fine.', queries_run: [] } } };
const until = (page, fn, arg, ms) => page.waitForFunction(fn, arg, { timeout: ms || 8000 });
const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(700); await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }); } };
const kpi = (page, id) => page.$eval(`.dw[data-widget-id="${id}"] .dw-kpi-value`, (e) => e.textContent.trim());
const saidBy = (page, id, want) => until(page, ([i, w]) => ((document.querySelector(`.dw[data-widget-id="${i}"] .dw-kpi-value`) || {}).textContent || '').trim() === w, [id, want]).then(() => true, () => false);
const subjects = (page) => page.$$eval('[data-build-grid] tbody tr[data-row]', (l) => l.map((t) => t.dataset.row));
const cards = (page) => page.$$eval('[data-card-row]', (l) => l.map((t) => t.dataset.cardRow));
const filter = (page) => page.$eval('[data-build-filter]', (e) => e.textContent).catch(() => '');
const text = (page, sel) => page.$eval(sel, (e) => e.innerText).catch(() => '');

async function page0(suite) {
  const p = await suite.open('/v2/today.html?canvas=beacon', TABLES(), { cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: RPC, edge: EDGE });
  const got = await p.evaluate((b) => window.SiloBuilds.normalise(b).spec.blocks.map((x) => x.type), { ...BUILD([VIEWS[0], VIEWS[5], { type: 'notes', text: 'x' }]), spec: { ...BUILD([VIEWS[0], VIEWS[5], { type: 'notes', text: 'x' }]).spec, sources: [] } });
  await p.close(); return got;
}

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform, secureContext: true });
  const open = async (tables, more) => {
    const page = await suite.open('/v2/today.html?canvas=beacon', tables, { cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: RPC, edge: EDGE, ...more });
    page.errors = []; page.on('pageerror', (e) => page.errors.push(String(e)));
    await page.fill('.tc-cmd input[name="q"]', 'open executive watch tracker'); await page.press('.tc-cmd input[name="q"]', 'Enter');
    await until(page, () => !!document.querySelector('[data-silo-build] [data-build-grid]'));
    return page;
  };
  const drawn = (page, n) => until(page, (want) => document.querySelectorAll('[data-build-figures] .dw').length === want && !!document.querySelector('[data-build-figures] .dw-kpi-value') && !!document.querySelector('[data-build-figures] canvas'), n);
  try {
    const page = await open(TABLES());
    await drawn(page, 5); await page.waitForTimeout(300);
    R.test('1. they are the tracker\'s rows', async () => {});
    R.eq([await kpi(page, 'b2'), await kpi(page, 'b3'), await kpi(page, 'b4')], ['6', '$2,050', '2'], 'open items, amounts once each, due this week');
    R.eq(await page.evaluate(() => (window.__RPC_CALLS__ || []).filter((c) => /view:/.test(JSON.stringify(c))).length), 0, 'nothing is read for them');
    R.eq(await cards(page), ['m1', 'm4', 'm5'], 'the cards are the rows that need a reply');
    R.has(await text(page, '[data-card-row="m1"]'), 'Harbor Realty');
    R.eq(await page.locator('[data-build-figures] .dw').count(), 5, 'and no total is added that nobody asked for');
    await shot(page, 'views'); if (SHOTS) { await page.setViewportSize({ width: 1440, height: 1500 }); await shot(page, 'views-tall'); await page.setViewportSize({ width: 1440, height: 900 }); }
    R.test('4. a total says what gave it one', async () => {});
    R.eq(await text(page, '.dw[data-widget-id="b3"] .sv-note'), 'From 2 of 5 rows · 1 repeat left out');

    R.test('2. pressing a figure narrows what is below', async () => {});
    await page.click('.dw[data-widget-id="b4"] .dw-kpi');
    R.eq([(await subjects(page)).sort(), await cards(page), await filter(page)], [['m1', 'm4'], ['m1', 'm4'], 'Due this week ×']);
    R.has(await text(page, '[data-build-grid] .sb-grid-head'), '2 of 7 rows');
    R.eq(await kpi(page, 'b2'), '6', 'the other figures stay what they are');
    R.eq(await page.getAttribute('.dw[data-widget-id="b4"] .dw-kpi', 'aria-pressed'), 'true');
    await shot(page, 'views-pressed');
    await page.click('.dw[data-widget-id="b4"] .dw-kpi');
    R.eq([(await subjects(page)).length, await filter(page)], [7, ''], 'again shows them all');
    await page.focus('.dw[data-widget-id="b2"] .dw-kpi'); await page.keyboard.press('Enter');
    R.eq((await subjects(page)).length, 6, 'by keyboard too');
    await page.click('[data-build-filter]');
    R.eq((await subjects(page)).length, 7, '× shows them all');
    await page.locator('.dw[data-widget-id="b5"]').scrollIntoViewIfNeeded(); await page.evaluate(() => document.querySelector('.dw[data-widget-id="b5"]').scrollIntoView({ block: 'center' })); await page.waitForTimeout(300);
    const at = await page.evaluate(() => {
      const c = document.querySelector('.dw[data-widget-id="b5"] canvas'), node = c.closest('[_echarts_instance_]'), chart = window.echarts.getInstanceByDom(node), op = chart.getOption();
      const flat = op.yAxis[0].type === 'category', names = (flat ? op.yAxis : op.xAxis)[0].data, n = names.indexOf('Bill'), p = chart.convertToPixel('grid', flat ? [1, n] : [n, 1]), r = node.getBoundingClientRect();
      return { x: r.x + p[0], y: r.y + p[1] };
    });
    await page.mouse.click(at.x, at.y);
    await until(page, () => !!document.querySelector('[data-build-filter]'));
    R.eq([(await subjects(page)).sort(), await filter(page), await cards(page)], [['m2', 'm3'], 'By kind: Bill ×', []], 'a bar');
    await page.click('[data-build-filter]');
    await page.locator('.dw[data-widget-id="b6"] tbody tr', { hasText: 'Slate Mutual' }).click();
    R.eq([await subjects(page), await filter(page)], [['m4'], 'By sender: Slate Mutual ×'], 'a line');
    R.eq(await page.locator('.dw[data-widget-id="b6"] tbody tr.is-picked').count(), 1);
    await page.click('[data-build-filter]');

    R.test('2. a row changed so it is no longer among them leaves the table', async () => {});
    await page.locator('.dw[data-widget-id="b6"] tbody tr', { hasText: 'Priya' }).click();
    R.eq((await subjects(page)).sort(), ['m5', 'm6']);
    await page.click('[data-build-filter]');
    await page.click('[data-card-row="m1"]'); await page.click('[data-side-close]');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.click('.dw[data-widget-id="b4"] .dw-kpi');
    await page.fill('[data-row="m4"] [aria-label="Due"]', day(40)); await page.keyboard.press('Tab');
    R.eq((await subjects(page)).sort(), ['m1', 'm4'], 'not under the person still in it');
    await page.evaluate(() => document.activeElement.blur());
    await until(page, () => document.querySelectorAll('[data-build-grid] tbody tr[data-row]').length === 1).catch(() => {});
    R.eq([await subjects(page), (await text(page, '[data-build-grid] .sb-grid-head')).includes('1 of 7 rows')], [['m1'], true], 'once they leave');
    await page.click('[data-build-filter]'); await page.click('.dw[data-widget-id="b4"] .dw-kpi');
    await page.fill('[data-row="m1"] [aria-label="Due"]', day(40)); await page.click('[data-build-revise] input'); await page.keyboard.type('add an owner');
    await until(page, () => document.querySelectorAll('[data-build-grid] tbody tr[data-row]').length === 0).catch(() => {});
    R.eq([await subjects(page), await page.inputValue('[data-build-revise] input'), await page.evaluate(() => !!document.activeElement.closest('[data-build-revise]'))], [[], 'add an owner', true], 'and what is typed elsewhere meanwhile stays');
    await page.click('[data-build-filter]');
    R.eq(await page.inputValue('[data-build-revise] input'), 'add an owner', 'also when the filter is let go');
    await page.fill('[data-row="m1"] [aria-label="Due"]', day(2)); await page.keyboard.press('Tab');
    await page.fill('[data-row="m4"] [aria-label="Due"]', day(5)); await page.keyboard.press('Tab');
    await page.locator('.dw[data-widget-id="b5"]').evaluate((n) => n.scrollIntoView({ block: 'center' })); await page.waitForTimeout(300);
    const bar = await page.evaluate(() => { const node = document.querySelector('.dw[data-widget-id="b5"] canvas').closest('[_echarts_instance_]'), chart = window.echarts.getInstanceByDom(node), op = chart.getOption(), flat = op.yAxis[0].type === 'category', n = (flat ? op.yAxis : op.xAxis)[0].data.indexOf('Info'), p = chart.convertToPixel('grid', flat ? [0.5, n] : [n, 0.5]), r = node.getBoundingClientRect(); return { x: r.x + p[0], y: r.y + p[1] }; });
    await page.mouse.click(bar.x, bar.y); await until(page, () => !!document.querySelector('[data-build-filter]'));
    await page.selectOption('[data-row="m6"] [aria-label="Kind"]', 'Bill');
    R.eq([(await subjects(page)).length, await filter(page)], [7, ''], 'the last of its kind gone, every row is shown');
    await page.selectOption('[data-row="m6"] [aria-label="Kind"]', 'Info');

    R.test('3. a card opens its row', async () => {});
    await page.click('[data-card-row="m4"]');
    R.has(await text(page, '.sb-side'), 'Insurance quote'); R.has(await text(page, '.sb-side'), 'Slate Mutual');
    R.eq(await page.getAttribute('[data-card-row="m4"]', 'aria-expanded'), 'true');
    await page.click('[data-card-row="m4"]');
    R.eq(await page.locator('.sb-side').count(), 0);

    R.test('1. a status changed in the table moves the figure', async () => {});
    await page.selectOption('[data-row="m4"] [aria-label="Status"]', 'Done');
    R.ok('open items', await saidBy(page, 'b2', '5'), await kpi(page, 'b2'));
    R.ok('and the amount', await saidBy(page, 'b3', '$1,200'), await kpi(page, 'b3'));
    R.eq(await cards(page), ['m1', 'm5'], 'and its card goes');
    await page.selectOption('[data-row="m4"] [aria-label="Status"]', 'In progress'); await saidBy(page, 'b2', '6');
    await page.selectOption('[data-row="m4"] [aria-label="Status"]', 'Not an issue');
    R.ok('not an issue is over too', await saidBy(page, 'b2', '5') && await saidBy(page, 'b3', '$1,200'), [await kpi(page, 'b2'), await kpi(page, 'b3')]);

    await page.fill('[data-row="m1"] [aria-label="Amount"]', '100'); await page.keyboard.press('Tab');
    R.ok('as soon as it is typed', await saidBy(page, 'b3', '$1,300'), await kpi(page, 'b3'));
    await page.fill('[data-row="m1"] [aria-label="Amount"]', ''); await page.keyboard.press('Tab'); await saidBy(page, 'b3', '$1,200');

    await page.selectOption('[data-row="m6"] [aria-label="Kind"]', 'Reply');
    R.eq(await cards(page), ['m1', 'm5', 'm6'], 'and a card comes as soon as its row asks for one');
    await page.selectOption('[data-row="m6"] [aria-label="Kind"]', 'Info');

    R.test('5. a renamed column keeps its figures; a removed one takes them, and says so', async () => {});
    const menu = async (name) => { await page.locator('[data-build-grid] th', { hasText: name }).locator('.sb-col-more').click(); };
    await menu('Amount');
    await page.fill('.sb-col-menu input.bcn-field >> nth=0', 'Total stated');
    await page.locator('.sb-col-menu button', { hasText: /^(Apply|Done|Save)$/ }).first().click();
    R.ok('renamed', await saidBy(page, 'b3', '$1,200'), await text(page, '[data-build-figures]'));
    await menu('Total stated');
    await page.locator('.sb-col-menu button', { hasText: /Remove|Delete/ }).first().click();
    await until(page, () => !document.querySelector('.dw[data-widget-id="b3"]')).catch(() => {});
    R.eq(await page.$$eval('[data-build-figures] .dw', (l) => l.map((n) => n.dataset.widgetId).sort()), ['b2', 'b4', 'b5']);
    R.has(await text(page, '#status'), 'Amount stated and By sender stood on that column');
    R.eq(page.errors, [], 'no page errors');
    await page.close();

    R.test('6. a block this page does not know is kept', async () => {});
    const n = await open(TABLES(BUILD([VIEWS[0], VIEWS[3], { type: 'gauge', id: 'b9', title: 'Morning brief', text: 'x', links: ['m1'], view: { of: 'count', by: 'Kind' } }])));
    R.has(await text(n, '[data-build-newer]'), 'Morning brief');
    await n.selectOption('[data-row="m4"] [aria-label="Status"]', 'Done');
    await n.locator('[data-build-grid] th', { hasText: 'Amount' }).locator('.sb-col-more').click();
    await n.fill('.sb-col-menu input.bcn-field >> nth=0', 'Total');
    await n.locator('.sb-col-menu button', { hasText: /^(Apply|Done|Save)$/ }).first().click();
    R.eq(await n.locator('[data-build-newer]').count(), 1, 'through a column renamed');
    const through = await n.evaluate(([base]) => { const B = window.SiloBuilds, was = B.normalise(base), g = was.spec.blocks.find((b) => b.type === 'grid');
      const made = { title: was.title, spec: { ...was.spec, blocks: [{ ...g, columns: g.columns.map((c) => (c.name === 'Amount' ? { ...c, name: 'Total', from: 'Amount' } : c)) }] }, rows: [] };
      const out = B.applyRevision(was, made, 'revise'); return JSON.stringify(out.spec.blocks.find((b) => b.id === 'b9')); }, [BUILD([VIEWS[0], { type: 'gauge', id: 'b9', title: 'Brief', view: { where: { kind: 'expression', expr: 'Total > 0' } } }])]);
    R.eq(through, JSON.stringify({ type: 'gauge', id: 'b9', title: 'Brief', view: { where: { kind: 'expression', expr: 'Total > 0' } } }), 'and one renamed by SILO, whatever is in it');
    await n.click('[data-build-save]');
    await until(n, () => (window.__QUERIES__ || []).some((q) => q.table === 'silo_builds' && q._op === 'update'), null, 12000).catch(() => {});
    const saved = await n.evaluate(() => (window.__QUERIES__ || []).filter((q) => q.table === 'silo_builds' && q._op === 'update').map((q) => JSON.stringify(q)).pop() || '');
    R.ok('and saved as it was', saved.includes('"links":["m1"]') && saved.includes('"gauge"'), saved.slice(0, 400));
    await n.close();

    R.test('7. somebody else\'s rows, not here', async () => {});
    const other = await suite.open('/v2/today.html?canvas=beacon', TABLES(BUILD(VIEWS, { created_by: 'someone', shared: true, rows: [] })), { cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: RPC, edge: EDGE });
    await other.fill('.tc-cmd input[name="q"]', 'open executive watch tracker'); await other.press('.tc-cmd input[name="q"]', 'Enter');
    await until(other, () => !!document.querySelector('[data-build-unshown]')).catch(() => {});
    // The figures' own page parts load first, however long that takes. The grid
    // goes in once they have, with every tile it will hold, so from then on a
    // tile that is not there is not coming.
    R.ok('the grid the figures would stand in is there', await until(other, () => !!document.querySelector('[data-build-figures] .v3-tiles'), null, 20000).then(() => true, () => false));
    R.eq([await other.locator('[data-build-unshown]').count(), await other.locator('[data-build-figures] .dw').count(), await other.locator('[data-build-cards]').count()], [1, 0, 0]);
    await other.close();

    R.test('its table cannot be drawn: nothing is made from it, and the rest opens', async () => {});
    const bare = await page0(suite);
    R.eq(bare, ['notes'], 'only what stands');

    R.test('8. a tracker without them is as it was', async () => {});
    const plain = await open(TABLES(BUILD([])));
    R.eq([await plain.locator('[data-build-figures]').count(), await plain.locator('[data-build-cards]').count(), (await subjects(plain)).length], [0, 0, 7]);
    await plain.close();

    R.test('9. on a phone', async () => {});
    const phone = await open(TABLES(), { viewport: { width: 390, height: 844 } });
    await phone.setViewportSize({ width: 390, height: 844 });
    await drawn(phone, 5); await phone.waitForTimeout(400);
    await shot(phone, 'views-phone'); if (SHOTS) { await phone.setViewportSize({ width: 390, height: 2600 }); await shot(phone, 'views-phone-tall'); await phone.setViewportSize({ width: 390, height: 844 }); }
    R.eq(await phone.evaluate(() => [document.documentElement.scrollWidth <= 390, [...document.querySelectorAll('.sv-card')].every((c) => c.getBoundingClientRect().right <= 390 && c.getBoundingClientRect().height >= 44)]), [true, true]);
    await phone.close();
  } catch (e) {
    R.ok('suite ran without throwing', false, String(e && e.stack || e));
  } finally {
    await suite.close();
  }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
