/* /v2/today.html?canvas=beacon — a build whose blocks a person placed.
 *
 * Plan and mockup: https://claude.ai/artifact/DT98nCfc7UJqRXE4aitMSM
 *
 *   1. Arrange is there only where the workspace's switch is on, and on a wide screen
 *   2. every block is moved and sized, by mouse and by keyboard, and Done saves
 *      it once; opened again it stands the same
 *   3. what is typed, filtered and opened works in a placed block as before
 *   4. add, copy, remove and put back; the tracker itself cannot go
 *   5. Reset hands the places back to SILO, Cancel changes nothing
 *   6. a run that adds rows, and a change by SILO, leave every block in place;
 *      a new block goes below
 *   7. on a phone the blocks follow each other in the order they were placed
 *   8. a build nobody placed is as it was
 *   9. a total drawn over a chart stays one
 *  10. nothing is saved half placed; another tab's text, a cell being typed
 *      in and a second press all come through it
 *
 * V2_SHOT_DIR writes screenshots. Mutations: see MUTATIONS. */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('silo-build-arrange');
const SHOTS = process.env.V2_SHOT_DIR;
const MUT = process.env.SILO_BUILD_ARRANGE_MUTATION || '';
const MUTATIONS = {
  // Arrange is there for everyone.
  everyone: ['/silo-builds.mjs', 'if (o.arrange && o.arrange() && ', 'if ('],
  // What was moved is not what is saved.
  unsaved: ['/silo-builds.mjs', '{ b.at = V.cleanAt(now) || b.at; st.moved', '{ st.moved'],
  // Done writes a version though nothing was moved.
  savesnothing: ['/silo-builds.mjs', 'const moved = keepIt && st.moved;', 'const moved = keepIt;'],
  // Cancel keeps what was moved.
  cancelkeeps: ['/silo-builds.mjs', 'if (!moved) st.build.spec.blocks = st.before;', 'if (!moved) {}'],
  // Reset fixes SILO's places as if they were the person's.
  resetsticks: ['/silo-builds.mjs', 'else if (st.auto) st.build', 'else if (false) st.build'],
  // A change by SILO puts a block somewhere else.
  silomoves: ['/silo-builds.mjs', "    delete b.at;\n    const old = base", '    const old = base'],
  silodrops: ['/silo-builds.mjs', 'if (old && old.at) b.at = { ...old.at };', ''],
  // The tracker, and every row with it, can be removed.
  losestracker: ['/silo-boards.mjs', '...(o.fixed(w.id) ? [] : ', '...(false ? [] : '],
  // The rows can be typed in while the block is dragged.
  typedwhile: ['/silo-builds.mjs', 'slot.inert = !!st.arranging;', ''],
  // A total becomes the first line of what it adds up.
  firstonly: ['/today-tiles.js', "tile.sum ? 'sum' : 'first'", "'first'"],
  // Widening leaves a hole beside it.
  leaveshole: ['/silo-boards.mjs', 'const beside = to.w > n.w', 'const beside = false && to.w > n.w'],
  // Any number of blocks.
  toomany: ['/silo-builds.mjs', "if (all.length >= BLOCKS_MOST) {", 'if (false) {'],
  // What is saved while blocks are being placed is the half-placed build.
  halfsaved: ['/silo-builds.mjs', '|| st.saving || st.arranging) return', '|| st.saving) return'],
  // Another tab's change throws the places away.
  theirsonly: ['/silo-builds.mjs', '    out.spec.blocks = placesOver(base, mine, out, lost);', ''],
  // A second press takes the placed blocks for how it was before.
  twopresses: ['/silo-builds.mjs', "    if (st.arranging) return;\n    if (st.reading", '    if (st.reading'],
  // A figure read again takes the cell from under somebody typing.
  typedover: ['/silo-builds.mjs', 'const at = !fresh && !st.arranging && arranged() && typing();', 'const at = null;'],
  // Leaving loses the places without a word.
  silentleave: ['/today-canvas.js', '(s.buildCtl.dirty || s.buildCtl.placing)', 's.buildCtl.dirty'],
  // Tiles stay those of the build before another tab's change was taken in.
  oldtiles: ['/silo-builds.mjs', 'if (redrawn) showFigures();', ''],
  // Leaving while rows wait loses them and the places.
  leavefilled: ['/silo-builds.mjs', '&& !loose() && !st.arranging; }', '&& !loose(); }'],
  // Where the cell typed in is gone, the figures wait for ever.
  waitforever: ['/silo-builds.mjs', 'if (st.figuresLater && !typing()) setTimeout', 'if (false) setTimeout'],
  // Every place here goes over the ones set elsewhere.
  allmine: ['/silo-builds.mjs', '|| (!whole && at(m) === at(was.get(b.id)))', ''],
  // Two tabs that each took a block away leave nothing.
  nothingleft: ['/silo-builds.mjs', 'return out.length ? out : now.spec.blocks;', 'return out;'],
  // A row that comes in after the build was left, with nothing placed, is lost.
  lateloss: ['/silo-builds.mjs', '&& st.dirty && !root.isConnected) void placedNow(false);', '&& false) void 0;'],
  // A place off the grid is taken as given.
  offgrid: ['/silo-builds.mjs', "if (at) b.at = at; else delete b.at; }", '}'],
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
  spec: { kind: 'tracker', sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', tool: 'search_threads', arguments: { query: 'newer_than:2d' } }], blocks: [...views, { ...GRID, ...(more.grid ? { at: { x: more.grid[0], y: more.grid[1], w: more.grid[2], h: more.grid[3] } } : {}) }] }, rows: ROWS(), ...more, grid: undefined });
const TABLES = (build = BUILD(), meta = { build_arrange: 'on' }) => ({
  entities: [{ id: CO.id, title: 'Acme', entity_key: 'acme', meta }],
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


// The figures are drawn once their library has loaded, however long that takes.
const drawn = (page) => until(page, () => { const l = [...document.querySelectorAll('[data-build-figures] .grid-stack-item')]; return l.length > 0 && l.every((e) => e.gridstackNode); }).catch(() => {});
const places = (page) => drawn(page).then(() => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-build-figures] .grid-stack-item')].map((e) => [e.getAttribute('gs-id'), ['x', 'y', 'w', 'h'].map((k) => e.gridstackNode[k])]).sort())));
const stored = (page) => page.evaluate(() => Object.fromEntries(window.__FIXTURE_TABLES__.silo_builds[0].spec.blocks.map((b) => [b.id, b.at ? [b.at.x, b.at.y, b.at.w, b.at.h] : null]).sort()));
const act = (id, what) => `.dw[data-widget-id="${id}"] [data-tile-do="${what}"]`;

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 1000 }, transform, secureContext: true });
  const open = async (tables, more, seed) => {
    const page = await suite.open('/v2/today.html?canvas=beacon', tables, { cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: RPC, edge: EDGE, ...more });
    page.errors = []; page.on('pageerror', (e) => page.errors.push(String(e)));
    await page.evaluate(() => { window.__SAVES__ = 0; window.__FIXTURE_UPDATE_ONE__ = (t, patch, filters) => {
      if (t !== 'silo_builds') return undefined;
      const rows = window.__FIXTURE_TABLES__.silo_builds, at = filters.find((f) => f.col === 'version'); if (at && at.val !== rows[0].version) return null;
      rows[0] = { ...rows[0], ...JSON.parse(JSON.stringify(patch)), version: rows[0].version + 1 }; window.__SAVES__++; return rows[0];
    }; });
    if (seed) await page.evaluate(seed);
    await reopen(page);
    return page;
  };
  const reopen = async (page) => {
    await page.fill('.tc-cmd input[name="q"]', 'open executive watch tracker'); await page.press('.tc-cmd input[name="q"]', 'Enter');
    await until(page, () => !!document.querySelector('[data-silo-build] [data-build-grid]')); await page.waitForTimeout(900);
  };
  const arranging = async (page, n) => { await page.click('[data-build-arrange]'); await until(page, (want) => document.querySelectorAll('[data-tile-do="move"]').length === want, n); await page.waitForTimeout(300); };
  const done = async (page) => { const was = await page.evaluate(() => window.__SAVES__); await page.click('[data-arrange-done]'); await until(page, (n) => window.__SAVES__ > n, was); await page.waitForTimeout(600); };
  try {
    R.test('1. only where it is switched on, and not on a phone', async () => {});
    const off = await open(TABLES(BUILD(), {}));
    R.eq(await off.locator('[data-build-arrange]').count(), 0); await off.close();

    const page = await open(TABLES());
    R.test('8. nothing moves until somebody moves it', async () => {});
    R.eq(await page.locator('.sb-arranged').count(), 0);
    R.eq(await page.$$eval('.sb-body > [data-build-grid], .sb-body > [data-build-cards]', (l) => l.length), 2, 'the tracker and its cards stand under the figures as before');
    await shot(page, '1-before');
    await arranging(page, 7); await page.click('[data-arrange-done]'); await page.waitForTimeout(600);
    R.eq([await page.evaluate(() => window.__SAVES__), Object.values(await stored(page)).filter(Boolean).length, await page.locator('.sb-arranged').count()], [0, 0, 0], 'Done with nothing moved saves nothing');

    R.test('2. moved and sized by keyboard and by mouse, saved once, the same when opened again', async () => {});
    await arranging(page, 7); await shot(page, '2-arranging');
    R.eq((await places(page)).b1, [0, 11, 12, 7], 'the tracker starts under the rest');
    R.eq(await page.evaluate(() => document.querySelector('[data-build-grid]').closest('[inert]') !== null), true, 'nothing inside is typed in meanwhile');
    await page.focus(act('b1', 'move')); await page.keyboard.press('ArrowUp'); await page.waitForTimeout(250);
    let at = await places(page); R.ok('the tracker went over the cards', at.b1[1] < at.b7[1], JSON.stringify(at));
    R.has(await text(page, '.sb-voice'), 'Messages: column 1, row 7, 12 wide');
    await page.keyboard.press('Shift+ArrowDown'); await page.waitForTimeout(250); R.eq((await places(page)).b1[3], 8, 'and is a row taller');
    await page.keyboard.press('ArrowDown'); await page.waitForTimeout(250); at = await places(page); R.ok('and back under them', at.b1[1] > at.b7[1], JSON.stringify(at));
    await page.keyboard.press('ArrowUp');
    await page.click(act('b5', 'wide')); await page.waitForTimeout(250);
    at = await places(page); R.eq([at.b5, at.b6], [[0, 2, 7, 4], [7, 2, 5, 4]], 'wider takes the room beside it');
    const head = await page.locator('.dw[data-widget-id="b2"] .dw-title').boundingBox();
    await page.mouse.move(head.x + 10, head.y + 5); await page.mouse.down(); await page.mouse.move(head.x + 200, head.y + 20, { steps: 8 }); await page.mouse.move(head.x + 420, head.y + 10, { steps: 12 }); await page.waitForTimeout(200); await page.mouse.up(); await page.waitForTimeout(400);
    at = await places(page); R.ok('dragged by its title', at.b2[0] >= 3, JSON.stringify(at));
    await page.locator('.grid-stack-item[gs-id="b6"]').hover({ position: { x: 100, y: 60 } });
    const corner = await page.locator('.grid-stack-item[gs-id="b6"] .ui-resizable-se').boundingBox();
    await page.mouse.move(corner.x + 14, corner.y + 14); await page.mouse.down(); await page.mouse.move(corner.x - 90, corner.y + 14, { steps: 12 }); await page.waitForTimeout(200); await page.mouse.up(); await page.waitForTimeout(400);
    at = await places(page); R.eq(at.b6, [7, 2, 4, 4], 'sized from its corner');
    await done(page);
    R.eq([await page.evaluate(() => window.__SAVES__), await text(page, '#status')], [1, 'Arrangement saved']);
    R.eq(await stored(page), at, 'what is saved is what was placed'); R.eq(await places(page), at, 'and what is shown');
    await shot(page, '3-done');
    const again = await open(TABLES(BUILD([...VIEWS].map((v) => ({ ...v, at: (([x, y, w, h]) => ({ x, y, w, h }))(at[v.id]) })), { grid: at.b1 })));
    R.eq(await places(again), at, 'opened again, the same'); await page.close();

    R.test('3. a placed tracker works as it did', async () => {});
    await again.locator('[data-build-grid] tr[data-row="m1"] [aria-label="Amount"]').fill('75'); await again.locator('[data-build-grid] tr[data-row="m1"] [aria-label="Amount"]').press('Tab');
    R.ok('a figure follows what is typed', await saidBy(again, 'b3', '$2,125'));
    await until(again, () => window.__SAVES__ === 1);
    await again.click('.dw[data-widget-id="b4"] .dw-kpi'); await again.waitForTimeout(200); R.eq((await subjects(again)).sort(), ['m1', 'm4'], 'pressing a figure narrows it');
    await again.click('[data-build-filter]');
    await again.click('[data-card-row="m5"]'); await until(again, () => !!document.querySelector('.dw--own [data-build-grid] tr.is-open'));
    await again.selectOption('[data-build-grid] tr[data-row="m5"] [aria-label="Status"]', 'Done'); R.ok('a status moves the figure', await saidBy(again, 'b2', '5'));
    await until(again, () => window.__SAVES__ >= 2); R.eq(await stored(again), at, 'and typing never moves a block');
    R.eq(again.errors, []);

    R.test('4. add, copy, remove, put back', async () => {});
    await arranging(again, 7);
    R.eq(await again.locator(act('b1', 'remove')).count(), 0, 'the tracker holds the rows, so it stays');
    await again.click(act('b6', 'remove')); await until(again, () => document.querySelectorAll('[data-tile-do="move"]').length === 6);
    await again.click(act('b5', 'copy')); await until(again, () => document.querySelectorAll('[data-tile-do="move"]').length === 7 && !!document.querySelector('.dw[data-widget-id="b8"]'));
    await again.waitForTimeout(400); at = await places(again); R.ok('a copy goes below', at.b8[1] >= Math.max(...Object.entries(at).filter(([k]) => k !== 'b8').map(([, v]) => v[1])), JSON.stringify(at));
    R.eq(await again.evaluate(() => document.activeElement.dataset.tileDo), 'move', 'and is ready to be moved');
    const names = await again.$$eval('[data-arrange-add] option', (l) => l.map((x) => x.textContent)); R.has(names.join('|'), 'Put back By sender'); R.has(names.join('|'), 'By Status');
    await again.selectOption('[data-arrange-add]', { label: 'Put back By sender' }); await until(again, () => !!document.querySelector('.dw[data-widget-id="b6"]'));
    await again.selectOption('[data-arrange-add]', { label: 'Notes' }); await until(again, () => !!document.querySelector('.dw[data-widget-id="b9"]')); await again.waitForTimeout(300);
    await again.selectOption('[data-arrange-add]', { label: 'By Status' }); await until(again, () => !!document.querySelector('.dw[data-widget-id="b10"]')); await again.waitForTimeout(300);
    await again.selectOption('[data-arrange-add]', { label: 'Checklist' }); R.has(await text(again, '#status'), 'A build holds 10 blocks');
    await done(again); R.eq(Object.keys(await stored(again)).length, 10); await shot(again, '4-more');
    await again.fill('[data-build-notes] textarea', 'Call Harbor'); await again.press('[data-build-notes] textarea', 'Tab');
    await until(again, () => window.__FIXTURE_TABLES__.silo_builds[0].spec.blocks.some((b) => b.text === 'Call Harbor'));

    R.test('5. Cancel changes nothing; Reset hands the places back', async () => {});
    const before = await stored(again), saves = await again.evaluate(() => window.__SAVES__);
    await arranging(again, 10); await again.click(act('b8', 'remove')); await again.waitForTimeout(300); await again.click('[data-arrange-cancel]'); await again.waitForTimeout(700);
    R.eq([await stored(again), await again.evaluate(() => window.__SAVES__), (await again.locator('[data-build-figures] .dw').count())], [before, saves, 10]);
    await arranging(again, 10); await again.click('[data-arrange-reset]'); await again.waitForTimeout(500); await done(again);
    R.eq([Object.values(await stored(again)).filter(Boolean).length, await again.locator('.sb-arranged').count()], [0, 0], 'SILO places it again'); R.eq(again.errors, []);

    R.test('7. on a phone, one after another in the order they were placed', async () => {});
    await arranging(again, 10); await again.focus(act('b1', 'move')); for (let i = 0; i < 3; i++) await again.keyboard.press('ArrowUp'); await done(again);
    const order = Object.entries(await stored(again)).sort((a, b) => a[1][1] - b[1][1] || a[1][0] - b[1][0]).map(([k]) => k);
    await arranging(again, 10); await again.click('[data-arrange-phone]'); await again.waitForTimeout(800); await shot(again, '5-phone-preview');
    R.eq([await again.locator('[data-tile-do]').count(), await again.$eval('[data-build-figures]', (e) => e.clientWidth)], [0, 390], 'Phone shows how it stacks');
    await again.click('[data-arrange-phone]'); await until(again, () => document.querySelectorAll('[data-tile-do="move"]').length === 10); await again.click('[data-arrange-cancel]'); await again.waitForTimeout(500);
    R.eq(Object.entries(await stored(again)).sort((a, b) => a[1][1] - b[1][1] || a[1][0] - b[1][0]).map(([k]) => k), order, 'and moves nothing');
    const phoneRow = await again.evaluate(() => JSON.parse(JSON.stringify(window.__FIXTURE_TABLES__.silo_builds[0]))); await again.close();
    const ph = await suite.open('/v2/today.html?canvas=beacon', TABLES(phoneRow), { cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: RPC, edge: EDGE, viewport: { width: 390, height: 844 } });
    await ph.setViewportSize({ width: 390, height: 844 }); await reopen(ph); await ph.waitForTimeout(500); if (SHOTS) { await ph.setViewportSize({ width: 390, height: 4200 }); await shot(ph, '6-phone'); await ph.setViewportSize({ width: 390, height: 844 }); }
    R.eq(await ph.evaluate(() => [...document.querySelectorAll('[data-build-figures] .grid-stack-item')].map((e) => [e.getAttribute('gs-id'), e.getBoundingClientRect().top]).sort((a, b) => a[1] - b[1]).map(([k]) => k)), order);
    R.eq(await ph.evaluate(() => { const l = [...document.querySelectorAll('[data-build-figures] .grid-stack-item')].map((e) => e.getBoundingClientRect()).sort((a, b) => a.top - b.top); return [l.every((r, i) => !i || r.top >= l[i - 1].bottom - 1), document.documentElement.scrollWidth <= 390, document.querySelector('[data-build-arrange]').offsetParent === null]; }), [true, true, true], 'none over another, nothing off the side, no Arrange');
    await ph.setViewportSize({ width: 1440, height: 1000 }); await ph.waitForTimeout(1200); R.eq(await places(ph), await stored(ph), 'turned to a wide screen, every block is where it was placed');
    await ph.close();

    R.test('6. a change by SILO and new rows leave every block in place', async () => {});
    const pl = [...VIEWS].map((v, i) => ({ ...v, at: { x: (i % 2) * 6, y: Math.floor(i / 2) * 4, w: 6, h: 4 } }));
    const RUN = { ...EDGE, 'silo-action-run': { body: { ok: true, structured: { threads: [{ id: 'm1', subject: 'Sign the lease renewal', from: 'Harbor Realty' }, { id: 'm9', subject: 'New one', from: 'Oak Freight' }] } } } };
    const run = await open(TABLES(BUILD(pl, { grid: [0, 12, 12, 7] })), { edge: RUN }); const stood = await places(run);
    await run.click('[data-build-run]'); await until(run, () => !!document.querySelector('tr[data-row="m9"]')); await run.waitForTimeout(600);
    R.eq(await places(run), stood);
    const change = await run.evaluate(() => {
      const base = window.__FIXTURE_TABLES__.silo_builds[0], got = JSON.parse(JSON.stringify(base)); got.revision = 'revise'; delete got.rows;
      got.spec.blocks = got.spec.blocks.filter((b) => b.id !== 'b6').map(({ at, ...b }) => (b.id === 'b2' ? { ...b, title: 'Still open', at: { x: 9, y: 9, w: 1, h: 1 } } : b)); got.spec.blocks.push({ type: 'notes', title: 'Brief', text: 'x', at: { x: 0, y: 0, w: 12, h: 2 } });
      const B = window.SiloBuilds, out = B.applyRevision(B.normalise(base), B.normalise(got), 'revise');
      return out.spec.blocks.map((b) => [b.title, b.at || null]);
    });
    R.eq(change.find(([t]) => t === 'Still open')[1], { x: 0, y: 0, w: 6, h: 4 }, 'renamed, it stays where it was'); R.eq(change.find(([t]) => t === 'Brief')[1], null, 'a new one is given no place of its own');
    R.eq(change.find(([t]) => t === 'Messages')[1], { x: 0, y: 12, w: 12, h: 7 });
    R.eq(await run.evaluate(() => { const B = window.SiloBoards, b = JSON.parse(JSON.stringify(window.__FIXTURE_TABLES__.silo_builds[0])); b.spec.blocks.push({ id: 'b20', type: 'notes', title: 'Brief', text: 'x' }); const w = B.widgetsOf(b, {}, () => ({ value: 'v', label: 'l' })); return w.find((x) => x.id === 'b20').layout; }), { x: 0, y: 19, w: 6, h: 3 }, 'and goes below the rest');
    R.eq(await run.evaluate(() => window.SiloBuilds.normalise({ ...window.__FIXTURE_TABLES__.silo_builds[0], spec: { ...window.__FIXTURE_TABLES__.silo_builds[0].spec, blocks: [{ type: 'notes', id: 'b1', text: 'x', at: { x: 9, y: 0, w: 9, h: 2 } }] } }).spec.blocks[0].at), undefined, 'a place off the grid is none');
    await run.close();

    R.test('9. a total SILO drew over a chart stays a total once placed', async () => {});
    const SALES = { ...BUILD([]), title: 'Executive watch', spec: { kind: 'dashboard', sources: [{ id: 'R1', kind: 'sql', sql: 'select SALES from orders' }], blocks: [{ type: 'bars', id: 'b1', title: 'Sales by store', source: 'R1', label: 'store', value: 'net_sales' }, { type: 'notes', id: 'b2', title: 'Notes', text: 'Check the outlet' }] }, rows: [] };
    const sales = await suite.open('/v2/today.html?canvas=beacon', TABLES(SALES), { cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: { ...RPC, chat_run_readonly_query: (a) => (/SALES/.test(a.query) ? [{ store: 'Outlet', net_sales: 1200 }, { store: 'Flagship', net_sales: 3400 }, { store: 'Online', net_sales: 5400 }] : []) }, edge: EDGE });
    await sales.evaluate(() => { window.__SAVES__ = 0; window.__FIXTURE_UPDATE_ONE__ = (t, patch) => { if (t !== 'silo_builds') return undefined; const rows = window.__FIXTURE_TABLES__.silo_builds; rows[0] = { ...rows[0], ...JSON.parse(JSON.stringify(patch)), version: rows[0].version + 1 }; window.__SAVES__++; return rows[0]; }; });
    await sales.fill('.tc-cmd input[name="q"]', 'open executive watch tracker'); await sales.press('.tc-cmd input[name="q"]', 'Enter'); await until(sales, () => !!document.querySelector('[data-build-figures] canvas')); await sales.waitForTimeout(700); await shot(sales, '7-sales');
    await sales.click('[data-build-arrange]'); await until(sales, () => document.querySelectorAll('[data-tile-do="move"]').length === 3); await sales.waitForTimeout(400);
    R.has(await text(sales, '[data-build-figures]'), '$10,000', 'the total is there to be placed'); await sales.focus(act('b2', 'move')); await sales.keyboard.press('Shift+ArrowUp'); await sales.keyboard.press('ArrowUp'); await sales.click('[data-arrange-done]'); await until(sales, () => window.__SAVES__ === 1); await sales.waitForTimeout(600);
    R.has(await text(sales, '[data-build-figures]'), '$10,000', 'and is still the sum'); await shot(sales, '8-sales-placed'); await sales.close();

    R.test('10. what else happens while blocks are placed', async () => {});
    const theirs = (fn) => `(() => { const r = window.__FIXTURE_TABLES__.silo_builds; const n = JSON.parse(JSON.stringify(r[0])); (${fn})(n); n.version += 1; r[0] = n; })()`;
    const NOTED = () => BUILD([{ type: 'notes', id: 'b2', title: 'Brief', text: 'orig' }, VIEWS[3], VIEWS[4]]);
    const fill = await open(TABLES(NOTED()));
    // Rows typed or read while placing are held, and saved once it is over.
    await fill.evaluate(() => { const b = document.querySelector('[data-build-arrange]'); b.click(); b.click(); }); await until(fill, () => document.querySelectorAll('[data-tile-do="move"]').length === 4); await fill.waitForTimeout(400);
    await fill.focus(act('b5', 'move')); await fill.keyboard.press('Shift+ArrowDown'); await fill.waitForTimeout(200);
    const leaving = (p) => p.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
    R.eq(await leaving(fill), true, 'the browser asks before places are lost');
    await fill.evaluate(theirs("(n) => { n.spec.blocks.find((b) => b.id === 'b2').text = 'OTHER TAB TEXT'; }"));
    // An answer for a row lands while the block is held.
    await fill.$eval('[data-build-grid] tr[data-row="m1"] [aria-label="Amount"]', (e) => { e.value = '75'; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); });
    await fill.waitForTimeout(2500); R.eq([await fill.evaluate(() => window.__SAVES__), Object.values(await stored(fill)).filter(Boolean).length], [0, 0], 'nothing half placed is saved');
    await fill.click('[data-arrange-cancel]'); await fill.waitForTimeout(500); R.eq(await fill.locator('.sb-arranged').count(), 0, 'pressed twice, Cancel still puts it back');
    await until(fill, () => window.__SAVES__ === 1);
    const noted = (p) => p.evaluate(() => window.__FIXTURE_TABLES__.silo_builds[0].spec.blocks.filter((b) => b.type === 'notes').map((b) => b.text));
    R.eq([await noted(fill), Object.values(await stored(fill)).filter(Boolean).length, await fill.evaluate(() => String(window.__FIXTURE_TABLES__.silo_builds[0].rows.find((r) => r._key === 'm1').Amount))], [['OTHER TAB TEXT'], 0, '75'], 'then the row is saved, beside what the other tab wrote');
    await arranging(fill, 4); await fill.click(act('b5', 'copy')); await until(fill, () => document.querySelectorAll('[data-tile-do="move"]').length === 5); await fill.click(act('b6', 'remove')); await until(fill, () => document.querySelectorAll('[data-tile-do="move"]').length === 4); await fill.waitForTimeout(300);
    at = await places(fill); await fill.evaluate(theirs("(n) => { n.spec.blocks.find((b) => b.id === 'b2').text = 'AGAIN'; n.spec.blocks.push({ type: 'notes', id: 'b7', title: 'Theirs', text: 'new' }); }")); await done(fill); await fill.waitForTimeout(500);
    const now = await stored(fill); R.eq([await noted(fill), now.b1, now.b2, now.b5, now.b6], [['AGAIN', 'new'], at.b1, at.b2, at.b5, undefined], 'saved over by another tab, both the text and the places are kept');
    R.eq(Object.keys(now).length, 5, 'with the copy made here and the block made there'); R.has(await text(fill, '#status'), 'Arrangement saved');
    const shown = await fill.evaluate(() => [[...document.querySelectorAll('[data-build-figures] .dw[data-widget-id]')].map((e) => e.dataset.widgetId).sort(), document.querySelectorAll('[data-build-figures] [data-build-grid] tbody tr[data-row]').length > 0, !!document.querySelector('[data-build-figures] > .sb-error')]);
    R.eq(shown, [Object.keys(now), true, false], 'and every block, with the tracker, is on the page');
    // Left while blocks are placed and a row waits: both are held, and are there again.
    await arranging(fill, 5); await fill.focus(act('b5', 'move')); await fill.keyboard.press('Shift+ArrowDown'); await fill.waitForTimeout(200); const held = await places(fill);
    await fill.$eval('[data-build-grid] tr[data-row="m2"] [aria-label="Amount"]', (e) => { e.value = '88'; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); });
    await fill.evaluate(() => { const b = [...document.querySelectorAll('button, a')].find((x) => /← Today/.test(x.textContent)); b.click(); }); await fill.waitForTimeout(500);
    R.has(await text(fill, '#status'), 'is not saved'); R.eq(await leaving(fill), true); await reopen(fill); await until(fill, () => !!document.querySelector('[data-arrange-done]'));
    R.eq([(await places(fill)).b5, await fill.$eval('[data-build-grid] tr[data-row="m2"] [aria-label="Amount"]', (e) => e.value.replace(/[^0-9.]/g, ''))], [held.b5, '88'], 'come back to, it is as it was left'); await done(fill); await fill.waitForTimeout(500);
    R.eq([(await stored(fill)).b5, await fill.evaluate(() => String(window.__FIXTURE_TABLES__.silo_builds[0].rows.find((r) => r._key === 'm2').Amount))], [held.b5, '88']); R.eq(fill.errors, []);
    const had = await fill.evaluate(() => window.__SAVES__); await arranging(fill, 5);
    await fill.evaluate(() => { window.__CELL__ = document.querySelector('[data-build-grid] tr[data-row="m4"] [aria-label="Amount"]'); const b = [...document.querySelectorAll('button, a')].find((x) => /← Today/.test(x.textContent)); b.click(); }); await until(fill, () => !window.__CELL__.isConnected);
    await fill.evaluate(() => { const e = window.__CELL__; e.value = '91'; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }); await until(fill, (n) => window.__SAVES__ > n, had);
    R.eq([(await stored(fill)).b5, await fill.evaluate(() => String(window.__FIXTURE_TABLES__.silo_builds[0].rows.find((r) => r._key === 'm4').Amount))], [held.b5, '91'], 'a row that comes in after leaving, with nothing placed, is saved'); await reopen(fill);
    const merged = await fill.evaluate(async () => {
      const { laidOver } = window.SiloBuilds, P = (x) => ({ x, y: 0, w: 4, h: 3 }), N = (id, x, more) => ({ type: 'notes', id, title: id, text: '', ...(x == null ? {} : { at: P(x) }), ...more });
      const run = (a, b, c) => { const lost = [], S = (blocks) => ({ title: 't', rows: [], spec: { kind: 'report', sources: [], blocks } }), out = laidOver(S(a), S(b), S(c), lost); return [out.spec.blocks.map((x) => x.id + ':' + (x.at ? x.at.x : '-')).join(' '), lost]; };
      const ten = Array.from({ length: 9 }, (_, i) => N('b' + (i + 1), 0));
      return [run([N('b1', 0), N('b2', 4)], [N('b1', 0)], [N('b2', 4)]), run([N('b1', 0), N('b2', 4)], [N('b1', 8), N('b2', 4)], [N('b1', 0), N('b2', 6)]),
        run([N('b1', 0)], [N('b1')], [N('b1', 0), N('b2', 4)]), run([N('b1')], [N('b1', 0), N('b2', 4, { title: 'Total' })], [N('b1', 0), N('b3', 4, { title: 'Total' })]),
        run(ten, [...ten, N('b10', 4, { title: 'Mine' })], [...ten, N('b10', 8, { title: 'Theirs' })])[1]];
    });
    R.eq(merged, [['b2:4', []], ['b1:8 b2:6', []], ['b1:- b2:-', []], ['b1:0 b3:4', []], ['Mine']], 'two tabs: never empty, each keeps its moves, Reset holds, one total, and what did not fit is named'); await fill.close();

    const SLOW = { ...SALES, spec: { ...SALES.spec, blocks: [{ ...SALES.spec.blocks[0], at: { x: 0, y: 0, w: 12, h: 4 } }, { type: 'notes', id: 'b3', title: 'Notes', text: '', at: { x: 0, y: 4, w: 12, h: 3 } }] } };
    const cell = '[data-build-notes] textarea';
    const live = await suite.open('/v2/today.html?canvas=beacon', { ...TABLES(SLOW, { build_arrange: 'on', ask_about: 'on' }) }, { cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: { ...RPC, chat_run_readonly_query: (a) => (/SALES/.test(a.query) ? [{ store: 'Outlet', net_sales: window.__NET__ || 6000 }, { store: 'Web', net_sales: 4000 }] : []) }, edge: EDGE });
    await live.evaluate(() => { const B = window.SiloBuilds, was = B.mount; window.SiloBuilds = { ...B, mount: (...a) => (window.__CTL__ = was(...a)) }; });
    await live.fill('.tc-cmd input[name="q"]', 'open executive watch tracker'); await live.press('.tc-cmd input[name="q"]', 'Enter'); await until(live, (c) => !!document.querySelector(c), cell); await live.waitForTimeout(700);
    await live.evaluate(() => { window.__NET__ = 9000; }); await live.click(cell); await live.keyboard.type('abcde'); const reading = live.evaluate(() => window.__CTL__.again().then(() => 1)); await live.waitForTimeout(400); await reading; await live.keyboard.type('fghij');
    R.eq(await live.$eval(cell, (e) => [e.value, document.activeElement === e]), ['abcdefghij', true], 'a figure read again leaves the cell being typed in');
    // The cell goes with a redraw, and the browser never says it lost it.
    const net = () => live.evaluate(() => JSON.stringify((window.__CTL__.tile('b1') || {}).rows || ''));
    await live.evaluate(() => { window.__NET__ = 12345; window.addEventListener('blur', (e) => e.stopImmediatePropagation(), true); }); await live.focus(cell); await live.evaluate(() => window.__CTL__.again().then(() => 1)); R.eq((await net()).includes('12345'), false);
    await live.evaluate(() => { const b = [...document.querySelectorAll('[data-silo-build] button')].find((x) => x.textContent.trim() === 'Versions'); if (b) b.click(); }); await live.waitForTimeout(1200); R.has(await net(), '12345', 'and is drawn once that cell is gone');
    await live.waitForTimeout(200); R.eq(await live.$eval(cell, (e) => e.value), 'abcdefghij'); await live.close();
  } catch (e) {
    R.ok('suite ran without throwing', false, String(e && e.stack || e));
  } finally {
    await suite.close();
  }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
