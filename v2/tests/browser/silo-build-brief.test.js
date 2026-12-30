/* /v2/today.html?canvas=beacon — a build's filters, brief, buttons, "no money
 * actions" and the checks before a payment.
 *
 *   1. a filter narrows the figures, the cards and the table together, and is
 *      no change to the build
 *   2. each line of a brief opens the rows it stands on; rows that changed
 *      since are said; it is written again only on a press, and saved
 *   3. a line that stands on no row, or an answer with none, is not taken
 *   4. with no money actions, those buttons are gone and refused, also where
 *      the catalog could not be read
 *   5. a row about a payment shows three checks; ticking saves the tick alone
 *   6. off, nothing can be written or set, and what is there is still drawn
 *
 * V2_SHOT_DIR writes screenshots. Mutations: see MUTATIONS. */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('silo-build-brief');
const SHOTS = process.env.V2_SHOT_DIR;
const MUT = process.env.SILO_BUILD_BRIEF_BROWSER_MUTATION || '';
const MUTATIONS = {
  // The figures stay those of every row.
  figuresall: ['/silo-builds.mjs', 'figure(shown(b), block)', 'figure(b, block)'],
  // The table does.
  tableall: ['/silo-builds.mjs', "return now === st.build ? null : { label: ''", "return true ? null : { label: ''"],
  // A brief takes a line whatever it stands on.
  anyline: ['/silo-builds.mjs', 'B.briefLines(got && got.lines, new Set(rows.map((r) => String(r._key))))', '(got && got.lines || [])'],
  // A row changed under a brief goes unsaid.
  stalebrief: ['/silo-builds.mjs', "if (state === 'old') {", 'if (false) {'],
  // A cell edit leaves the brief looking current.
  editunsaid: ['/silo-builds.mjs', 'freshCards(); freshBriefs();', 'freshCards();'],
  // The brief is marked as of now, not of what it read.
  marklate: ['/silo-builds.mjs', 'now.lines = lines; now.of = of;', 'now.lines = lines; now.of = B.briefMark(B.briefRows(now, st.build.rows, cols, { over: (r) => settled(r, cols) }), cols);'],
  // A money button is there, and opens.
  moneyshown: ['/silo-builds.mjs', 'const items = b.items.filter((a) => !ctl.refuses(a.skill));', 'const items = b.items;'],
  moneyopens: ['/silo-builds.mjs', "if (refuses(a.skill)) {", 'if (false) {'],
  // A catalog that could not be read lets everything through.
  blindok: ['/silo-builds.mjs', 'if (!catalog) { void learn(); return true; }', 'if (!catalog) { void learn(); return false; }'],
  // The open row goes on saying Verified.
  stalepanel: ['/silo-builds.mjs', 'if (box) sayChecks(box, row, g, ctl.unread(row), mine());', ''],
  // A brief whose rows are all done still reads as true.
  donebrief: ['/silo-builds.mjs', "(state === 'none' ? [] : b.lines || [])", '(b.lines || [])'],
  // The filters leave the brief alone.
  briefwhole: ['/silo-builds.mjs', '(seen || build).rows.map', 'build.rows.map'],
  // Arranging over a brief being written throws it away.
  arrangewrites: ['/silo-builds.mjs', 'if (st.reading || st.saving || st.writing) {', 'if (st.reading || st.saving) {'],
  // A task from a build has no way back.
  taskalone: ['/silo-builds.mjs', "'/v2/today.html?canvas=beacon&build=' + st.build.id", "'/v2/today.html'"],
  // Everybody sees it.
  taskopen: ['/silo-builds.mjs', 'created_by: o.userId, is_private: true })', 'created_by: o.userId })'],
  // The checks are not asked for.
  nochecks: ['/silo-builds.mjs', 'if (!B.checksOf(row, grid.pay, grid.columns)) return null;', 'return null;'],
  // A tick is not kept by another tab's save.
  lostticks: ['/silo-builds.mjs', 'if (hereT[k]) ticks[k] = hereT[k]; else delete ticks[k];', ''],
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

const USER = 'test-user', CO = { id: '11111111-1111-1111-1111-111111111111', title: 'Acme', entity_key: 'acme' }, B1 = '44444444-4444-4444-8444-444444444441';
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const row = (k, Subject, From, Kind, Amount, Due, Status = 'New', Changed = false) => ({ _key: k, _source: 'C1', _full: 'Words of ' + Subject, Subject, From, Kind, Amount, Due, 'Bank changed': Changed, Status });
const ROWS = () => [row('m1', 'Sign the lease', 'Harbor', 'Reply', '', day(2)), row('m2', 'Invoice 2041', 'North Mill', 'Bill', 1200, day(-3)), row('m4', 'Insurance quote', 'Slate', 'Reply', 850, day(5)),
  row('m5', 'New account number', 'North Mill', 'Info', '', '', 'New', true), row('m7', 'Old invoice', 'North Mill', 'Bill', 300, day(-30), 'Done')];
const GRID = { type: 'grid', id: 'b1', title: 'Messages', source: 'C1', key: 'id', pay: { column: 'Kind', is: ['Bill'], changed: 'Bank changed' }, detail: { tool: 'get_thread', argument: 'threadId', text: 'body' }, columns: [
  { name: 'Subject', type: 'text', field: 'subject' }, { name: 'From', type: 'text', field: 'from' }, { name: 'Kind', type: 'choice', options: ['Reply', 'Bill', 'Info'] }, { name: 'Amount', type: 'money' }, { name: 'Due', type: 'date' },
  { name: 'Bank changed', type: 'checkbox' }, { name: 'Status', type: 'choice', options: ['New', 'Done'], default: 'New' }] };
const BLOCKS = [{ type: 'filters', id: 'b2', columns: ['Kind', 'Due'] }, { type: 'brief', id: 'b3', title: 'Today', view: { open: true } }, { type: 'kpi', id: 'b4', title: 'Open items', view: { of: 'count', open: true } },
  { type: 'cards', id: 'b5', title: 'Open', view: { open: true }, show: ['From'] }, { type: 'actions', id: 'b6', title: 'Do', items: [{ skill: 'create_silo_task', label: 'Create a task' }, { skill: 'approve_payment_request', label: 'Approve a bill' }, { skill: 'file_invoice_as_payment_request', label: 'File it' }] }, GRID];
const BUILD = (more = {}) => ({ id: B1, title: 'Executive watch', company_entity_id: CO.id, created_by: USER, version: 3, shared: false, updated_at: '2026-12-29T10:00:00Z', schedule: null,
  spec: { kind: 'tracker', sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', tool: 'search_threads', arguments: { query: 'newer_than:2d' } }], blocks: JSON.parse(JSON.stringify(BLOCKS)), ...more }, rows: ROWS() });
const CATALOG = [{ capability: 'create_silo_task', money: false }, { capability: 'approve_payment_request', money: true }, { capability: 'file_invoice_as_payment_request', money: false }];
const TABLES = (build = BUILD(), meta = { build_briefs: 'on' }) => ({ entities: [{ id: CO.id, title: 'Acme', entity_key: 'acme', meta }],
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }], entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }],
  silo_today_checks: [], silo_board_areas: [], silo_today_record_sources: [], silo_today_watch_offers: [], silo_today_watch_mutes: [], company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  silo_today_kept: [], silo_chat_saved_reports: [], silo_chat_responses: [], report_email_schedules: [], supported_business_timezones: [], silo_action_capabilities: CATALOG,
  silo_build_versions: [], dashboard_filter_views: [], beacon_chats: [], dashboards_v: [], dashboard_widgets_v: [], silo_builds: [build] });
const RPC = { silo_operation_on_for_me: () => true, chat_run_readonly_query: () => [], silo_business_timezone: () => 'America/Los_Angeles' };
const until = (page, fn, arg, ms) => page.waitForFunction(fn, arg, { timeout: ms || 8000 });
const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(700); await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }); } };
const kpi = (page, want) => until(page, (w) => ((document.querySelector('.dw[data-widget-id="b4"] .dw-kpi-value') || {}).textContent || '').trim() === w, want).then(() => true, () => false);
const subjects = (page) => page.$$eval('[data-build-grid] tbody tr[data-row]', (l) => l.map((t) => t.dataset.row).sort().join(' '));
const cards = (page) => page.$$eval('[data-card-row]', (l) => l.map((t) => t.dataset.cardRow).sort().join(' '));
const text = (page, sel) => page.$eval(sel, (e) => e.innerText).catch(() => '');
const brief = (page) => page.evaluate(() => window.__FIXTURE_TABLES__.silo_builds[0].spec.blocks.find((b) => b.type === 'brief'));

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 1100 }, transform, secureContext: true });
  const open = async (tables, answer) => {
    const page = await suite.open('/v2/today.html?canvas=beacon', tables, { cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: RPC,
      edge: { 'silo-action-run': answer || { body: { ok: true, lines: [{ t: 'North Mill sent invoice 2041 for $1,200, three days past due; check it before anything is paid.', rows: ['m2', 'zz'] }, { t: 'Four need a look.', rows: ['m1', 'm2', 'm4', 'm5'] }, { t: 'All is fine.', rows: ['zz'] }], stopped: null } }, 'silo-chat': { body: { answer: 'Fine.', queries_run: [] } } } });
    page.errors = []; page.on('pageerror', (e) => page.errors.push(String(e)));
    await page.evaluate(() => { window.__SAVES__ = 0; window.__FIXTURE_UPDATE_ONE__ = (t, patch, filters) => {
      if (t !== 'silo_builds') return undefined;
      const rows = window.__FIXTURE_TABLES__.silo_builds, at = filters.find((f) => f.col === 'version'); if (at && at.val !== rows[0].version) return null;
      rows[0] = { ...rows[0], ...JSON.parse(JSON.stringify(patch)), version: rows[0].version + 1 }; window.__SAVES__++; return rows[0];
    }; });
    await page.fill('.tc-cmd input[name="q"]', 'open executive watch tracker'); await page.press('.tc-cmd input[name="q"]', 'Enter');
    await until(page, () => !!document.querySelector('[data-silo-build] [data-build-grid]')); await page.waitForTimeout(900);
    return page;
  };
  const saves = (page) => page.evaluate(() => window.__SAVES__);
  try {
    R.test('1. one filter bar over everything', async () => {});
    const p = await open(TABLES()); await shot(p, 'brief-1-first');
    R.eq([await kpi(p, '4'), await cards(p), await subjects(p)], [true, 'm1 m2 m4 m5', 'm1 m2 m4 m5 m7']);
    R.eq(await p.$$eval('[data-filter="Kind"] option', (l) => l.map((o) => o.textContent)), ['All', 'Reply (2)', 'Bill (2)', 'Info (1)']);
    await p.selectOption('[data-filter="Kind"]', '=Bill');
    R.eq([await kpi(p, '1'), await cards(p), await subjects(p)], [true, 'm2', 'm2 m7'], 'the figure, the cards and the table together'); R.has(await text(p, '[data-build-grid]'), '2 of 5');
    R.eq(await p.evaluate(() => document.activeElement.dataset.filter), 'Kind', 'and the filter keeps its place');
    await p.selectOption('[data-filter="Due"]', '=past'); R.eq([await cards(p), await subjects(p)], ['m2', 'm2'], 'a finished one is not past due');
    await p.click('[data-filter-clear]'); R.eq([await kpi(p, '4'), await subjects(p)], [true, 'm1 m2 m4 m5 m7']);
    await p.waitForTimeout(1200); R.eq([await saves(p), await p.locator('[data-build-unsaved]:visible').count()], [0, 0], 'and it is no change to the build');

    R.test('2. a brief stands on its rows', async () => {});
    R.has(await text(p, '[data-build-brief]'), 'Not written yet');
    await p.click('[data-brief-write]'); await p.waitForTimeout(500); await until(p, () => document.querySelectorAll('.sb-brief-line').length > 0).catch(async (e) => { throw new Error(e.message + ' ' + await text(p, '#status')); });
    R.eq(await p.$$eval('.sb-brief-line p', (l) => l.map((x) => x.textContent.slice(0, 16))), ['North Mill sent ', 'Four need a look'], 'a line that stands on no row is not kept');
    const asked = await p.evaluate(() => (window.__EDGE_CALLS__ || []).filter((c) => c.name === 'silo-action-run').map((c) => (typeof c.body === 'string' ? JSON.parse(c.body) : c.body)).filter((b) => b.mode === 'brief'));
    R.eq([asked.length, asked[0].rows.map((r) => r._key).sort(), asked[0].build_id], [1, ['m1', 'm2', 'm4', 'm5'], B1], 'only open rows are sent');
    await until(p, () => window.__SAVES__ === 1); R.eq((await brief(p)).lines.map((l) => l.rows), [['m2'], ['m1', 'm2', 'm4', 'm5']], 'and it is saved'); await shot(p, 'brief-2-written');
    R.eq(await p.locator('[data-brief-write]').count(), 0, 'nothing to update while its rows are the same');
    await p.click('[data-brief-row="m2"]'); await until(p, () => (document.querySelector('[data-row-side]') || { dataset: {} }).dataset.rowSide === 'm2');

    R.test('5. three checks before it is paid', async () => {});
    R.has(await text(p, '[data-row-checks]'), 'Verify before paying'); R.eq(await p.$$eval('[data-check]', (l) => l.map((x) => x.checked)), [false, false, false]); await shot(p, 'brief-3-checks');
    const was = await p.evaluate(() => JSON.stringify({ ...window.__FIXTURE_TABLES__.silo_builds[0].rows.find((r) => r._key === 'm2') }));
    // Another tab saves an edit of its own meanwhile.
    await p.evaluate(() => { const t = window.__FIXTURE_TABLES__.silo_builds, n = JSON.parse(JSON.stringify(t[0])); n.rows.find((r) => r._key === 'm1').Amount = 5; n.version += 1; t[0] = n; });
    for (const k of ['bill', 'sender', 'number']) { await p.check(`[data-check="${k}"]`); }
    R.eq(await p.evaluate(() => document.activeElement.dataset.check), 'number', 'focus stays on the check'); await until(p, () => window.__SAVES__ >= 2); await p.waitForTimeout(1200);
    const held = await p.evaluate(() => window.__FIXTURE_TABLES__.silo_builds[0].rows.filter((r) => ['m1', 'm2'].includes(r._key)));
    const { _checks, ...rest } = held.find((r) => r._key === 'm2') || {}; R.eq([Object.keys(_checks || {}).sort(), JSON.stringify(rest) === was, held.find((r) => r._key === 'm1').Amount], [['bill', 'number', 'sender'], true, 5], 'the ticks are saved and nothing else on the row, beside the other tab\'s edit');
    R.eq([(_checks.bill || {}).by, await p.$eval('[data-row-checks]', (e) => e.dataset.rowChecks)], [USER, 'verified']);
    await p.uncheck('[data-check="number"]'); R.eq(await p.$eval('[data-row-checks]', (e) => e.dataset.rowChecks), 'open', 'two of three is not verified');
    await p.click('[data-card-row="m1"]'); R.eq(await p.locator('[data-row-checks]').count(), 0, 'a row about no payment asks for none');
    await p.click('[data-card-row="m5"]'); R.has(await text(p, '[data-row-checks]'), 'Bank details changed'); R.eq(await p.locator('[data-row-changed]').count(), 1);

    R.test('2b. rows that changed since are said', async () => {});
    R.eq(await p.locator('[data-brief-old]').count(), 1, 'the other tab\'s amount changed a row under it');
    await p.click('[data-brief-write]'); await until(p, () => !document.querySelector('[data-brief-old]'));
    await p.locator('[data-build-grid] tr[data-row="m4"] [aria-label="Amount"]').fill('900'); await p.locator('[data-build-grid] tr[data-row="m4"] [aria-label="Amount"]').press('Tab'); await until(p, () => !!document.querySelector('[data-brief-old]'));
    await p.click('[data-brief-all="1"]'); R.eq(await subjects(p), 'm1 m2 m4 m5', 'all of a line\'s rows at once'); R.has(await text(p, '[data-build-filter]'), 'Today');

    R.test('7. a task that leads back to the build', async () => {});
    await p.click('[data-build-action="create_silo_task"]'); await shot(p, 'brief-6-task'); await p.fill('[data-build-task] [aria-label="Task"]', 'Ask the mill about 2041'); await p.click('[data-task-create]'); await until(p, () => !!document.querySelector('[data-task-open]'));
    const t = await p.evaluate(() => window.__QUERIES__.filter((q) => q._op === 'insert' && q.table === 'launch_tasks').map((q) => q.rows)[0]);
    R.eq([t.task_title, t.is_private, t.assigned_to_user_id, t.company_entity_id, t.notes.split('\n')[0]], ['Ask the mill about 2041', true, USER, CO.id, 'Build: Executive watch']); R.has(t.notes, '/v2/today.html?canvas=beacon&build=' + B1);
    R.eq(await p.evaluate(() => window.__QUERIES__.filter((q) => q._op === 'insert' && q.table === 'launch_tasks').length), 1); await p.click('[data-build-task] button:has-text("Close")'); R.eq(await p.locator('[data-build-task]').count(), 0);

    R.test('4. no money actions', async () => {});
    R.eq(await p.$$eval('[data-build-action]', (l) => l.map((x) => x.dataset.buildAction)), ['create_silo_task', 'approve_payment_request', 'file_invoice_as_payment_request']);
    await p.click('[data-build-more]'); await p.click('[data-build-money]'); await until(p, () => document.querySelectorAll('[data-build-action]').length === 1);
    R.eq(await p.$$eval('[data-build-action]', (l) => l.map((x) => x.dataset.buildAction)), ['create_silo_task'], 'the marked one, and the one the catalog does not mark'); await p.waitForTimeout(1200);
    R.eq(await p.evaluate(() => window.__FIXTURE_TABLES__.silo_builds[0].spec.money), 'off'); await shot(p, 'brief-4-nomoney'); R.eq(p.errors, []); await p.close();
    // A press that got through anyway is refused too, and so is anything while the catalog is not known.
    const g = GRID.columns, act = { ...BUILD({ money: 'off' }) }; act.spec.blocks.find((b) => b.type === 'grid').actions = [{ skill: 'create_silo_task', label: 'Task', name_column: 'Subject' }, { skill: 'approve_payment_request', label: 'Approve', name_column: 'Subject' }]; void g;
    const m = await open(TABLES(act)); await until(m, () => !!document.querySelector('[data-build-action]'));
    R.eq(await m.$$eval('tr[data-row="m2"] [data-row-action]', (l) => l.map((x) => x.dataset.rowAction)), ['create_silo_task'], 'on a row too');
    const tried = await m.evaluate(async (b) => { const host = document.createElement('div'); document.body.append(host); const opened = [], db = { from: () => ({ select: () => ({ limit: async () => ({ data: null, error: { message: 'down' } }) }) }) };
      const c = window.SiloBuilds.mount(host, b, { db, companyId: 'x', userId: 'test-user', openReview: (s) => opened.push(s), setStatus() {} }); await new Promise((r) => setTimeout(r, 200));
      const n = host.querySelectorAll('[data-build-action]').length, refused = [c.refuses('create_silo_task'), c.refuses('approve_payment_request')]; host.remove(); return [n, refused, opened]; }, act);
    R.eq(tried, [0, [true, true], []], 'where the catalog cannot be read, nothing is offered');
    const late = await m.evaluate(async (b) => { const host = document.createElement('div'); document.body.append(host); const opened = [], said = [], db = { from: () => ({ select: () => ({ limit: async () => ({ data: [{ capability: 'approve_payment_request', money: true }, { capability: 'create_silo_task', money: false }], error: null }) }) }) };
      const free = JSON.parse(JSON.stringify(b)); delete free.spec.money; const c = window.SiloBuilds.mount(host, free, { db, companyId: 'x', userId: 'test-user', briefs: () => true, openReview: (s) => opened.push(s), setStatus: (t) => said.push(t) });
      const old = host.querySelector('[data-build-action="approve_payment_request"]'); host.querySelector('[data-build-money]').click(); await new Promise((r) => setTimeout(r, 200)); old.click(); void c; host.remove(); return [opened, said.at(-1)]; }, act);
    R.eq(late, [[], 'This build has no money actions.'], 'a button drawn before is refused'); R.eq(m.errors, []); await m.close();

    R.test('8. added and placed without asking SILO', async () => {});
    const bare = BUILD(); bare.spec.blocks = bare.spec.blocks.filter((b) => !['filters', 'brief', 'actions'].includes(b.type));
    const ar = await open(TABLES(bare, { build_briefs: 'on', build_arrange: 'on' })); await ar.click('[data-build-arrange]'); await until(ar, () => !!document.querySelector('[data-arrange-add]'));
    for (const l of ['Filters', 'Brief', 'Create a task']) { await ar.selectOption('[data-arrange-add]', { label: l }); await ar.waitForTimeout(300); }
    R.eq(await ar.$$eval('[data-arrange-add] option', (o) => o.map((x) => x.textContent).filter((x) => ['Filters', 'Brief', 'Create a task'].includes(x))), [], 'one of each');
    await shot(ar, 'brief-7-arranging'); await ar.click('[data-arrange-done]'); await until(ar, () => window.__SAVES__ === 1);
    const placed = await ar.evaluate(() => window.__FIXTURE_TABLES__.silo_builds[0].spec.blocks.filter((b) => ['filters', 'brief', 'actions'].includes(b.type)).map((b) => [b.type, !!b.at, b.columns || b.view || b.items[0].skill]));
    R.eq(placed, [['filters', true, ['Kind', 'Due', 'Bank changed', 'Status'].slice(0, placed[0][2].length)], ['brief', true, { open: true }], ['actions', true, 'create_silo_task']]);
    await ar.click('[data-brief-write]'); await until(ar, () => document.querySelectorAll('.sb-brief-line').length === 2); await ar.selectOption('[data-filter="Kind"]', '=Bill'); R.eq(await cards(ar), 'm2');
    await ar.waitForTimeout(500); await shot(ar, 'brief-8-arranged');
    R.eq(await ar.$$eval('[data-build-brief], [data-build-filters], [data-build-actions]', (l) => l.filter((x) => x.scrollWidth > x.clientWidth + 1).length), 0, 'nothing is cut off at the side'); R.eq(ar.errors, []); await ar.close();

    // Checked, then the row says something else: the open row says so at once.
    const v = await open(TABLES()), panel = () => v.$eval('[data-row-checks]', (e) => [e.dataset.rowChecks, e.querySelector('legend').textContent, ...[...e.querySelectorAll('input')].map((x) => x.checked)]);
    const all = async () => { for (const k of ['bill', 'sender', 'number']) await v.check(`[data-check="${k}"]`); }, cell = (n) => v.locator(`[data-build-grid] tr[data-row="m2"] [aria-label="${n}"]`);
    await v.click('[data-card-row="m2"]'); await v.waitForSelector('[data-row-checks]'); await all(); R.eq(await panel(), ['verified', 'Verified', true, true, true]);
    await cell('Amount').fill('9999'); await cell('Amount').press('Tab'); await v.waitForTimeout(300); R.eq(await panel(), ['open', 'Verify before paying', false, false, false], 'another amount');
    // Straight from a cell to a box: the press is not lost.
    await cell('Amount').fill('8888'); const box = await v.locator('[data-check="bill"]').boundingBox(); await v.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { delay: 60 }); await v.waitForTimeout(300); R.eq((await panel()).slice(2), [true, false, false]);
    await all(); R.eq((await panel())[0], 'verified'); await cell('Bank changed').click(); await v.waitForTimeout(300); R.eq(await panel(), ['open', 'Bank details changed. Verify before paying', false, false, false], 'other bank details');
    await cell('Bank changed').click(); await v.waitForTimeout(300); R.eq((await panel())[0], 'open', 'and back again is not checked'); R.eq(v.errors, []); await v.close();
    // Written, then narrowed, then every row finished.
    const w = await open(TABLES(BUILD(), { build_briefs: 'on', build_arrange: 'on' }), { delay: 1200, body: { ok: true, lines: [{ t: 'The lease waits.', rows: ['m1'] }, { t: 'A bill is late.', rows: ['m2'] }], stopped: null } });
    await w.evaluate(() => { const f = window.fetch; window.fetch = async (...a) => { const r = await f(...a); if (String(a[1] && a[1].body || '').includes('"mode":"brief"')) await new Promise((k) => setTimeout(k, 900)); return r; }; });
    await w.click('[data-brief-write]'); await w.click('[data-build-arrange]'); await w.waitForTimeout(300); R.eq(await w.locator('[data-arrange-done]').count(), 0, 'no arranging while it is written');
    await until(w, () => document.querySelectorAll('.sb-brief-line').length === 2); const lines = () => w.$$eval('.sb-brief-line p', (l) => l.map((x) => x.textContent));
    await w.selectOption('[data-filter="Kind"]', '=Bill'); R.eq(await lines(), ['A bill is late.'], 'the brief is narrowed with the rest'); await w.click('[data-filter-clear]'); R.eq((await lines()).length, 2);
    for (const k of ['m1', 'm2', 'm4', 'm5']) await w.locator(`[data-build-grid] tr[data-row="${k}"] [aria-label="Status"]`).selectOption('Done');
    await w.waitForTimeout(400); R.eq([await lines(), /No rows/.test(await text(w, '[data-build-brief]'))], [[], true], 'finished rows leave no sentence standing'); R.eq(w.errors, []); await w.close();

    R.test('3 and 6. nothing to take, and off', async () => {});
    const e = await open(TABLES(), { body: { ok: true, lines: [{ t: 'Trust me.', rows: ['zz'] }], stopped: null } }); await e.click('[data-brief-write]'); await until(e, () => /Not written/.test((document.querySelector('#status') || {}).innerText || ''));
    R.eq([(await brief(e)).lines, await saves(e)], [undefined, 0]); await e.close();
    // A row changed while it was being written.
    const s = await open(TABLES()); await s.evaluate(() => { const f = window.fetch; window.fetch = async (...a) => { const r = await f(...a); if (String(a[1] && a[1].body || '').includes('"mode":"brief"')) await new Promise((k) => setTimeout(k, 900)); return r; }; });
    await s.click('[data-brief-write]'); await s.locator('[data-build-grid] tr[data-row="m4"] [aria-label="Amount"]').fill('901'); await s.locator('[data-build-grid] tr[data-row="m4"] [aria-label="Amount"]').press('Tab'); await until(s, () => document.querySelectorAll('.sb-brief-line').length > 0); await s.waitForTimeout(300);
    R.eq(await s.locator('[data-brief-old]').count(), 1, 'one written from a row as it was says so'); await s.close();
    const off = BUILD(); Object.assign(off.spec.blocks.find((b) => b.type === 'brief'), { lines: [{ t: 'Kept words.', rows: ['m1'] }], of: 'x' });
    const o = await open(TABLES(off, {})); R.has(await text(o, '[data-build-brief]'), 'Kept words.'); R.eq([await o.locator('[data-brief-write]').count(), await o.locator('[data-build-money]').count()], [0, 0]); await o.close();
    const ph = await suite.open('/v2/today.html?canvas=beacon', TABLES(off), { cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: RPC, edge: {}, viewport: { width: 390, height: 844 } });
    await ph.setViewportSize({ width: 390, height: 844 }); await ph.fill('.tc-cmd input[name="q"]', 'open executive watch tracker'); await ph.press('.tc-cmd input[name="q"]', 'Enter'); await until(ph, () => !!document.querySelector('[data-build-brief]')); await ph.waitForTimeout(700);
    R.ok('nothing runs off the side of a phone', await ph.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)); await shot(ph, 'brief-5-phone'); await ph.close();
  } catch (e) {
    R.ok('suite ran without throwing', false, String((e && e.stack) || e));
  }
  await suite.close();
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
