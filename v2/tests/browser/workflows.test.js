/* /v2/today.html?canvas=beacon — workflows a person turns on for themselves
 * (workflows.mjs, drawn by today-control.js). Plan and mockup:
 * https://claude.ai/artifact/UiKX8RD1pWYF2fENMD7WZM
 *
 *   1. a person sees the ones for their own areas, and nothing is written
 *   2. the steps say which are SILO's and which are their press
 *   3. Turn on makes one tracker of their own, on a clock, exactly once
 *   4. Stop takes it off the clock and keeps it; Turn on brings back that one
 *   5. Not for me is kept, named and can be taken back
 *   6. without their own mailbox it asks for that and makes nothing
 *   7. switched off, or without what its steps stand on, it is not there
 *   8. on a phone the steps take the lists' place
 *
 * V2_SHOT_DIR writes screenshots. */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');
const R = createReporter('workflows');
const SHOTS = process.env.V2_SHOT_DIR;
const MUT = process.env.WORKFLOWS_MUTATION || '';
const W = '/v2/workflows.mjs', T = '/today-canvas.js', C = '/today-control.js';
const MUTATIONS = {
  // Everyone in every company has it.
  everyone: [T, "if (on('workflow_suggestions') && window.SiloWorkflows", 'if (window.SiloWorkflows'],
  // Everyone sees every role's.
  everyrole: [W, 'mine.has(w.area) && ', ''],
  // An area they put first is not theirs.
  deptonly: [W, "(a.department || a.stance === 'first')", 'a.department'],
  // One they asked to see less of, or cannot open, is offered anyway.
  fewer: [W, "a.stance !== 'fewer' && ", ''],
  closed: [W, 'a.open !== false && ', ''],
  // Offered where a step it names is not there.
  needs: [W, "w.needs.every((k) => o.meta && o.meta[k] === 'on')", 'true'],
  // Somebody else's mailbox, one signed out or one that cannot search will do.
  shared: [W, 'c.is_mine && ', ''],
  signedout: [W, '!c.needs_reauth && ', ''],
  tools: [W, 'tools.every((t) => (c.tool_allowlist || []).includes(t))', 'true'],
  // Turned on with no mailbox: a schedule that can only fail.
  nomail: [C, "s.mail ? button('Turn on'", "true ? button('Turn on'"],
  nomailcheck: [W, "if (!box) throw new Error('Connect your Gmail first.');", 'if (!box) return {};'],
  // A second press, tab or device makes a second one.
  newideach: [W, 'const id = await idOf(w), box', 'const id = crypto.randomUUID(), box'],
  sameforall: [W, "['silo-workflow', companyId, userId, key]", "['silo-workflow', companyId, key]"],
  anywhere: [W, "['silo-workflow', companyId, userId, key]", "['silo-workflow', userId, key]"],
  // The one made in another tab reads as a failure.
  twotabs: [W, "if (r.error.code === '23505')", 'if (false)'],
  // A stopped one is made again over what it holds.
  overwritten: [W, 'if (have.has(id)) {', 'if (false) {'],
  // Bound by name alone; and kept on one that is gone.
  byname: [W, 'connection: box.label, connection_id: box.id', 'connection: box.label'],
  oldbox: [W, 'return gone.length ? next : null;', 'return null;'],
  blindly: [W, "if (spec) q = q.eq('version', was.data.version);", ''],
  // A refused save reads as on, or as stopped.
  falseon: [W, "if (r.error || !(r.data || []).length) throw new Error('That was not turned on.'", "if (false) throw new Error('That was not turned on.'"],
  falseoff: [W, "if (r.error || !(r.data || []).length) throw new Error('That was not stopped.'", "if (false) throw new Error('That was not stopped.'"],
  // Offered while it runs.
  stilloffered: [W, '!running(w) && ', ''],
  // Turned down, the database refuses the key it is kept under.
  badkey: [W, ".replace(/-/g, '_')", ''],
  // Turned down, it comes back.
  comesback: [W, ' && !declined(noKey(w))', ''],
  // Which one was turned down is not said.
  unnamed: [T, "(S.flows && S.flows.named(m.check_key)) || ", ''],
  // Any tracker of theirs can be stopped from here, as if it were one of these.
  stopany: [T, 'S.flows && S.flows.of(b.id) ?', 'true ?'],
  // An open copy puts the clock back when it saves.
  putsback: [T, 'await S.flows.stop(b.id); heldSchedule(b.id, null, null);', 'await S.flows.stop(b.id);'],
  // A press reads as SILO's own step.
  whopresses: [C, "x[1] ? 'You press' : 'SILO'", "'SILO'"],
  // A list that could not be read reads as nothing to offer.
  quietfail: [T, "try { await S.flows.load(); return ''; } catch (e) { return e.message; }", "try { await S.flows.load(); return ''; } catch (e) { return ''; }"],
  // On a phone the steps are under everything else.
  below: ['/today-findings.css', '.tc-control-mine.has-flow > .tc-control-rest { display: none; }', ''],
  // It is offered on the home as well.
  onhome: [T, 'function suggestions() {\n    if (', 'function suggestions() {\n    if (S.flows && S.flows.offers(muteOf).length) return S.flows.offers(muteOf);\n    if ('],
};
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }
const transform = (rel, source) => {
  for (const [name, [file, from, to]] of Object.entries(MUTATIONS)) {
    if (!('/' + rel).endsWith(file)) continue;
    if (!source.includes(from)) { console.error(`mutation ${name}: pattern missing in ${rel}`); process.exit(3); }
    if (name === MUT) return source.split(from).join(to);
  }
  return source;
};

const USER = 'test-user';
// silo_today_watch_mutes_key, as migration 20261224060000 leaves it.
const KEY = /^[a-z][a-z0-9_.]{2,60}$/;
const CO = { id: '11111111-1111-1111-1111-111111111111', title: 'Acme', entity_key: 'acme' };
const OTHER = '44444444-4444-4444-8444-444444444441';
const AREAS = [['purchasing', 'Purchasing and orders'], ['ap', 'Bills'], ['marketing', 'Marketing and ads']];
const desk = (areas) => ({ used: 0, per_day: 15, minimum: 250, suggest: [], areas: AREAS.map(([area]) => ({ area, tier: 200, stance: null, origin: null, since: null, department: false, open: true, ...(areas[area] || {}) })) });
const ON = { silo_findings: 'on', tracker_notices: 'on', ask_silo_actions: 'on', email_links: 'on', invoice_workflow: 'on', bill_approved_notice: 'on', workflow_suggestions: 'on' };
const GMAIL = { id: 'c1c1c1c1-0000-4000-8000-000000000001', label: 'My Gmail', catalog_slug: 'gmail', is_mine: true, enabled: true, needs_reauth: false, has_token: true, is_actions_only: false, tool_allowlist: ['search_threads', 'get_thread'], company_entity_id: CO.id };
const TABLES = (over = {}) => ({
  entities: [{ id: CO.id, title: 'Acme', entity_key: 'acme', meta: ON }],
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }],
  silo_today_checks: [], silo_board_areas: AREAS.map(([area_key, label], i) => ({ area_key, label, slot: i * 10, open_href: '/v2/tasks.html', active: true })),
  silo_today_record_sources: [], silo_today_watch_offers: [], silo_today_watch_mutes: [], company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  silo_today_kept: [], silo_chat_saved_reports: [], silo_chat_responses: [], silo_chat_audit_log: [], silo_build_versions: [], beacon_chats: [], launch_tasks: [], dashboards_v: [],
  beacon_review_schedules: [], report_email_schedules_v: [], silo_routines: [], silo_action_capabilities: [], silo_record_types: [], silo_notifications_v: [], silo_delegate_grants: [], silo_findings: [],
  silo_mcp_connections_v: [GMAIL],
  // Another tracker of theirs, on a clock, which is none of these.
  silo_builds: [{ id: OTHER, title: 'Vendor emails', company_entity_id: CO.id, created_by: USER, version: 1, schedule: { cadence: 'daily', at: '07:00' }, next_run_at: new Date(Date.now() + 864e5).toISOString(), last_run_at: null, spec: { blocks: [] }, rows: [] }],
  desk: [desk({ ap: { department: true } })], ...over,
});
const RPC = {
  silo_findings_state: () => ({ on: true, live: false, covers: [], unread: [] }), silo_findings_list: () => [],
  silo_today_desk: () => JSON.parse(JSON.stringify(window.__FIXTURE_TABLES__.desk[0])),
  silo_business_timezone: () => 'America/Los_Angeles', silo_operation_on_for_me: () => true, silo_operation_catalog: () => [], silo_my_items: () => [],
  chat_run_readonly_query: () => [],
};
const CANVAS = '/v2/today.html?canvas=beacon', MINE = '.tc-control-mine';

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 1000 }, transform, secureContext: true });
  /** The page, over a database that keeps what is written to it. */
  const open = async (over, size) => {
    const p = await suite.open(CANVAS, TABLES(over), { cachedCompany: CO, rpc: RPC, ready: () => !!document.querySelector('.tc-cmd input') });
    p.setDefaultTimeout(6000);
    if (size) await p.setViewportSize(size);
    await p.evaluate((user) => {
      const Q = window.__QUERIES__, push = Q.push, F = window.__FIXTURE_TABLES__, next = () => new Date(Date.now() + 864e5).toISOString();
      Q.push = function (q) {
        const r = Array.isArray(q.rows) ? q.rows[0] : q.rows, fails = (window.__FAIL_WRITES__ || []).some((x) => x.table === q.table && x.times);
        if (q._op === 'insert' && r && !fails) {
          if (q.table === 'silo_builds') { Object.assign(r, { next_run_at: next() }); F.silo_builds.push({ created_by: user, version: 1, last_run_at: null, ...r }); setTimeout(() => { delete r.next_run_at; }, 0); }
          if (q.table === 'silo_today_watch_mutes') { r.id = 'm' + F.silo_today_watch_mutes.length; F.silo_today_watch_mutes.push(r); }
        }
        return push.call(this, q);
      };
      window.__FIXTURE_UPDATE_RETURNS__ = (t, patch, filters) => {
        if (t !== 'silo_builds') return undefined;
        if (window.__REFUSE__) return [];
        const id = filters.find((f) => f.col === 'id').val, b = F.silo_builds.find((x) => x.id === id);
        if (!b) return [];
        Object.assign(b, patch, { next_run_at: patch.schedule ? next() : null });
        return [{ ...b }];
      };
    }, USER);
    await p.waitForSelector('[data-canvas-map], .tc-ring-btn, .tc-map-dialog', { state: 'attached' });
    return p;
  };
  const show = async (p) => {
    if (!(await p.evaluate(() => document.querySelector('.tc-control') && document.querySelector('.tc-control').open))) {
      await p.waitForFunction(() => document.querySelector('.tc-control'));
      await p.locator('button[aria-label^="What SILO watches"]:visible').first().click();
    }
    await p.click('#tc-control-mine-tab');
    await p.waitForSelector(MINE + ' [data-group="Recurring"]');
    await p.waitForTimeout(80);
  };
  const group = (p, name) => p.$$eval(`${MINE} [data-group="${name}"] .tc-control-row`, (es) => es.map((e) => e.firstChild.firstChild.textContent)).catch(() => []);
  const writes = (p, t = 'silo_builds') => p.evaluate((x) => window.__QUERIES__.filter((q) => q.table === x && ['insert', 'update', 'delete', 'upsert'].includes(q._op)).map((q) => ({ op: q._op, row: q.rows || q.patch || null, filters: (q.filters || []).map((f) => [f.col, f.val]) })), t);
  const row = (p, name) => p.locator(`${MINE} .tc-control-row`, { hasText: name });
  const press = async (p, name, words) => { await row(p, name).getByRole('button', { name: words }).click(); await p.waitForTimeout(150); };
  const status = (p) => p.$eval('#status', (e) => (e.hidden ? '' : e.textContent));
  const shot = async (p, name) => { if (SHOTS) { await p.waitForTimeout(400); await p.screenshot({ path: `${SHOTS}/${name}.png` }); } };
  const same = (a, b, name) => R.eq(JSON.stringify(a), JSON.stringify(b), name);
  try {
    const page = await open();
    const errors = []; page.on('pageerror', (e) => errors.push(String(e)));

    R.test('1. for their own areas', () => {});
    R.eq(await page.evaluate(() => /Vendor invoices/.test(document.querySelector('#tc-root').innerText)), false, 'nothing of it on the home');
    await show(page);
    same(await group(page, 'Suggested'), ['Vendor invoices'], 'finance sees finance\'s, and not purchasing\'s');
    R.has(await row(page, 'Vendor invoices').innerText(), 'Finance · Finds invoices in Gmail');
    same(await writes(page), [], 'nothing is made by looking');
    await shot(page, 'suggested');

    R.test('2. its steps', () => {});
    await press(page, 'Vendor invoices', 'See steps');
    const flow = MINE + ' .tc-control-flow';
    same(await page.$$eval(flow + ' li', (es) => es.map((e) => [e.firstChild.textContent, e.lastChild.textContent])),
      [['Reads new vendor emails', 'SILO'], ['Checks SILO for the same bill', 'SILO'], ['Prepares the payment request', 'SILO'], ['Submit', 'You press'], ['Approve', 'You press'], ['Tells whoever asked', 'SILO'], ['Shows the bill pay receipt, not sent', 'SILO']], 'in order, with whose each one is');
    R.has(await page.$eval(flow, (e) => e.innerText), 'Every day 7:00 AM', 'and when it runs');
    R.eq(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Close steps', 'the keyboard is in them');
    const sides = await page.evaluate(() => ['.tc-control-rest', '.tc-control-flow'].map((q) => document.querySelector(q).getBoundingClientRect()).map((r) => [r.left, r.right, r.top]));
    R.ok('beside the lists', sides[0][1] <= sides[1][0] && Math.abs(sides[0][2] - sides[1][2]) < 4, JSON.stringify(sides));
    R.eq(await page.$eval('.tc-control', (e) => e.scrollWidth <= e.clientWidth), true, 'nothing runs off');
    await shot(page, 'steps');
    await page.click(flow + ' [aria-label="Close steps"]'); await page.waitForTimeout(150);
    R.eq(await page.locator(flow).count(), 0, 'and they close');
    R.eq(await page.evaluate(() => document.activeElement.textContent), 'See steps', 'back on what opened them');
    same(await writes(page), [], 'still nothing made');

    R.test('3. Turn on', () => {});
    await press(page, 'Vendor invoices', 'See steps');
    await page.locator(flow).getByRole('button', { name: 'Turn on' }).dblclick(); await page.waitForTimeout(400);
    const made = await writes(page), one = made[0] && made[0].row;
    R.eq(made.length, 1, 'two quick presses make one');
    R.ok('of this company', one && one.company_entity_id === CO.id, JSON.stringify(one));
    same(one && one.schedule, { cadence: 'daily', at: '07:00', mode: 'append' }, 'every day at 7, adding what is new');
    same(one && one.spec.sources.map((s) => [s.connection, s.connection_id, s.tool, s.pages]), [['My Gmail', GMAIL.id, 'search_threads', 4]], 'reading their own mailbox, that one exactly');
    R.eq(!!one && 'created_by' in one, false, 'whose it is, is the database\'s to say');
    same(one && one.rows, [], 'and holds nothing yet');
    R.has(await status(page), 'Turned on. First run');
    same(await group(page, 'Suggested'), [], 'no longer suggested');
    R.ok('it is in Recurring', (await group(page, 'Recurring')).includes('Vendor invoices'));
    R.has(await row(page, 'Vendor invoices').innerText(), 'Has not run yet', 'and has not run');
    R.eq(await row(page, 'Vendor emails').getByRole('button', { name: 'Stop' }).count(), 0, 'a tracker of their own making is not one of these');
    await shot(page, 'on');

    R.test('4. Stop, and on again', () => {});
    await press(page, 'Vendor invoices', 'Edit');
    await page.waitForSelector('[data-canvas-build] .sb-title, [data-canvas-build] h2');
    await page.waitForTimeout(300);
    await show(page);
    await page.evaluate(() => { window.__REFUSE__ = true; });
    await press(page, 'Vendor invoices', 'Stop');
    R.has(await status(page), 'That was not stopped.', 'a stop that changed nothing says so');
    R.ok('and it is still on', (await group(page, 'Recurring')).includes('Vendor invoices'));
    await page.evaluate(() => { window.__REFUSE__ = false; });
    await press(page, 'Vendor invoices', 'Stop');
    R.has(await status(page), 'Stopped. What it found is kept.');
    same((await writes(page)).slice(-1)[0], { op: 'update', row: { schedule: null }, filters: [['id', one.id], ['created_by', USER]] }, 'only its clock is taken');
    R.eq((await group(page, 'Recurring')).includes('Vendor invoices'), false);
    same(await group(page, 'Suggested'), ['Vendor invoices'], 'it can be turned on again');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    // Typing in the copy still open saves the whole of it.
    const typed = await page.evaluate(() => { const t = document.querySelector('[data-canvas-build] .sb-title'); return t ? t.tagName + (t.isContentEditable ? '+' : '') : ''; });
    R.ok('the open copy knows', !/Every day/.test(await page.$eval('[data-canvas-build]', (e) => e.innerText)), typed);
    await show(page);
    await press(page, 'Vendor invoices', 'See steps');
    await page.evaluate(() => { window.__REFUSE__ = true; });
    await page.locator(flow).getByRole('button', { name: 'Turn on' }).click(); await page.waitForTimeout(300);
    R.has(await status(page), 'That was not turned on.', 'a refusal does not read as on');
    await page.evaluate(() => { window.__REFUSE__ = false; });
    await page.locator(flow).getByRole('button', { name: 'Turn on' }).click(); await page.waitForTimeout(300);
    const after = await writes(page);
    R.eq(after.filter((x) => x.op === 'insert').length, 1, 'the same one, not another');
    same(after.slice(-1)[0], { op: 'update', row: { schedule: { cadence: 'daily', at: '07:00', mode: 'append' } }, filters: [['id', one.id], ['created_by', USER]] }, 'only its clock is put back');
    // Its mailbox was replaced while it was stopped.
    await show(page); await press(page, 'Vendor invoices', 'Stop');
    await page.evaluate(() => { const F = window.__FIXTURE_TABLES__; F.silo_mcp_connections_v = [{ ...F.silo_mcp_connections_v[0], is_mine: false }, { ...F.silo_mcp_connections_v[0], id: 'c1c1c1c1-0000-4000-8000-000000000002', label: 'New Gmail' }]; });
    await press(page, 'Vendor invoices', 'See steps');
    await page.locator(flow).getByRole('button', { name: 'Turn on' }).click(); await page.waitForTimeout(300);
    const moved = (await writes(page)).slice(-1)[0];
    same(moved.row.spec && moved.row.spec.sources.map((s) => [s.connection, s.connection_id, s.pages]), [['New Gmail', 'c1c1c1c1-0000-4000-8000-000000000002', 4]], 'on again, it reads the mailbox they have now');
    same(moved.filters.slice(-1), [['version', 1]], 'over the version that was read');
    same(errors, [], 'no error on the page');
    await page.close();

    R.test('3. one person\'s, one company\'s', () => {});
    const ids = await (async () => { const p = await open(); const got = await p.evaluate(async () => { const m = await import('/v2/workflows.mjs'); return Promise.all([['c', 'u', 'k'], ['c', 'u', 'k'], ['c', 'v', 'k'], ['d', 'u', 'k'], ['c', 'u', 'l']].map((a) => m.idFor(...a))); }); await p.close(); return got; })();
    R.ok('the same every time, and nobody else\'s', ids[0] === ids[1] && new Set(ids).size === 4 && ids.every((x) => /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x)), JSON.stringify(ids));

    R.test('3. another tab was first', () => {});
    const tab = await open();
    await show(tab); await press(tab, 'Vendor invoices', 'See steps');
    await tab.evaluate(async ([co, user]) => {
      const id = await (await import('/v2/workflows.mjs')).idFor(co, user, 'vendor-invoices');
      window.__FAIL_WRITES__ = [{ table: 'silo_builds', code: '23505', times: 1 }];
      // The other tab's lands between this one's look and its write.
      const Q = window.__QUERIES__, push = Q.push;
      Q.push = function (q) { if (q.table === 'silo_builds' && q._op === 'insert') window.__FIXTURE_TABLES__.silo_builds.push({ id, title: 'Vendor invoices', created_by: user, company_entity_id: co, schedule: { cadence: 'daily', at: '07:00', mode: 'append' }, next_run_at: null, last_run_at: null, spec: { blocks: [] } }); return push.call(this, q); };
    }, [CO.id, USER]);
    await tab.locator(flow).getByRole('button', { name: 'Turn on' }).click(); await tab.waitForTimeout(400);
    R.has(await status(tab), 'Turned on', 'it is on, and says so');
    R.ok('once', (await group(tab, 'Recurring')).filter((x) => x === 'Vendor invoices').length === 1);
    await tab.close();

    R.test('5. Not for me', () => {});
    const no = await open({ desk: [desk({ ap: { department: true }, purchasing: { stance: 'first', origin: 'said', since: new Date().toISOString() } })] });
    await show(no);
    same(await group(no, 'Suggested'), ['Vendor invoices', 'Late orders and vendor replies'], 'an area they put first is theirs too');
    await press(no, 'Vendor invoices', 'Not for me');
    same(await group(no, 'Suggested'), ['Late orders and vendor replies']);
    same((await writes(no, 'silo_today_watch_mutes')).map((x) => [x.row.check_key, x.row.until]), [['suggest.workflow.vendor_invoices', 'infinity']]);
    R.ok('under a key the database takes', (await writes(no, 'silo_today_watch_mutes')).every((x) => KEY.test(x.row.check_key)));
    R.ok('kept under its name', (await group(no, 'What you told SILO')).includes('Vendor invoices'));
    await press(no, 'Late orders', 'See steps');
    await no.locator(flow).getByRole('button', { name: 'Turn on' }).click(); await no.waitForTimeout(400);
    const late = ((await writes(no)).find((x) => x.op === 'insert') || {}).row;
    same(late && late.schedule, { cadence: 'daily', at: '07:00', mode: 'refresh' });
    const grid = late && late.spec.blocks.find((b) => b.type === 'grid');
    same(grid && [grid.key, grid.replies && grid.replies.connection, grid.replies && grid.replies.connection_id, grid.replies && grid.replies.words, grid.columns.length, late.spec.blocks.length], ['po_name', 'My Gmail', GMAIL.id, 'What they said', 11, 3], 'whole, as the page keeps a tracker');
    await no.close();

    R.test('5. said to matter less, or not theirs to open', () => {});
    const less = await open({ desk: [desk({ ap: { department: true, stance: 'fewer' }, purchasing: { department: true, open: false } })] });
    await show(less);
    same(await group(less, 'Suggested'), []);
    await less.close();

    R.test('6. no mailbox of their own', () => {});
    for (const [name, c] of [['someone else\'s', { is_mine: false }], ['one signed out', { needs_reauth: true }], ['one that cannot open an email', { tool_allowlist: ['search_threads'] }]]) {
      const p = await open({ silo_mcp_connections_v: [{ ...GMAIL, ...c }] });
      await show(p); await press(p, 'Vendor invoices', 'See steps');
      same(await p.$$eval(flow + ' > button', (es) => es.map((e) => e.textContent)), ['Connect Gmail'], name + ' will not do');
      if (c.needs_reauth) {
        await shot(p, 'connect');
        R.eq(await p.evaluate(() => { const m = window.SiloWorkflows; return m.create({ db: window.supabase.createClient(), companyId: 'x', userId: 'y', meta: { ask_silo_actions: 'on' }, builds: window.SiloBuilds, desk: () => null }).turnOn('late-orders').then(() => 'made', (e) => e.message); }), 'Connect your Gmail first.', 'nor by any other way in');
        await p.locator(flow).getByRole('button', { name: 'Connect Gmail' }).click();
        await p.waitForSelector('.tc-beacon-tools[open]');
        R.ok('it opens where that is done', true);
      }
      same(await writes(p), [], 'nothing made');
      await p.close();
    }

    R.test('7. switched off', () => {});
    for (const [name, meta] of [['the switch', { ...ON, workflow_suggestions: undefined }], ['a step it stands on', { ...ON, invoice_workflow: undefined }]]) {
      const p = await open({ entities: [{ id: CO.id, title: 'Acme', entity_key: 'acme', meta }] });
      await show(p);
      same(await group(p, 'Suggested'), [], name);
      await p.close();
    }
    const bad = await open();
    await bad.evaluate(() => { window.__FIXTURE_BROKEN__ = ['silo_mcp_connections_v']; });
    await show(bad);
    R.has(await bad.$eval(MINE, (e) => e.innerText), 'Workflows could not be read.', 'not read is not "none"');
    await bad.close();

    R.test('8. on a phone', () => {});
    const phone = await open({}, { width: 390, height: 844 });
    await show(phone);
    await shot(phone, 'phone-suggested');
    await press(phone, 'Vendor invoices', 'See steps');
    R.eq(await phone.$eval('.tc-control-rest', (e) => e.getClientRects().length), 0, 'the steps take the lists\' place');
    R.eq(await phone.$eval('.tc-control', (e) => e.scrollWidth <= e.clientWidth), true, 'and fit');
    same(await phone.$$eval(flow + ' button', (es) => es.filter((e) => e.getBoundingClientRect().height < 43.5).map((e) => e.textContent)), [], 'a thumb can press them');
    await shot(phone, 'phone-steps');
    await phone.close();
  } catch (e) {
    R.ok('suite ran without throwing', false, String(e && e.stack || e));
  } finally {
    await suite.close();
  }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
