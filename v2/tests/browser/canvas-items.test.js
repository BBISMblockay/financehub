/* /v2/today.html?canvas=beacon — a tracker's findings and handing work over
 * (canvas-items.mjs). Plan and mockup:
 * https://claude.ai/artifact/UiKX8RD1pWYF2fENMD7WZM
 *
 *   1. what a tracker found is on the home, opens on its new rows, is read once
 *   2. its owner says when it tells them; nobody else is asked
 *   3. My items: for me, sent by me, the record itself, one press each
 *   4. a record is handed to someone who can open it, once, in the person's words
 *   5. a schedule says when it last ran, why it stopped and when it runs next
 *   6. a notice's address opens what it is about, and leaving forgets it
 *   7. switched off, nothing of it is there and nothing of it is read
 *   8. it fits a phone
 *
 * What may be done is proven on the database: scripts/tests/
 * tracker-findings-handoffs-database.test.mjs. V2_SHOT_DIR writes screenshots. */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');
const R = createReporter('canvas-items');
const SHOTS = process.env.V2_SHOT_DIR;
const MUT = process.env.CANVAS_ITEMS_MUTATION || '';
const I = '/canvas-items.mjs', T = '/today-canvas.js', W = '/board-work.mjs';
const MUTATIONS = {
  // Everyone has it.
  everyone: [I, "meta.tracker_notices === 'on', handoffs: !!meta && meta.handoffs === 'on'", "true, handoffs: true"],
  // An opened notice stays unread.
  staysunread: [I, 'void opened(t.id, t.source_id);', ''],
  // The new rows look like the old ones.
  unmarked: ['/silo-builds.mjs', 'if (fresh.has(tr.dataset.row) &&', 'if (false &&'],
  // Every row is called new.
  allnew: ['/silo-builds.mjs', 'if (fresh.has(tr.dataset.row) &&', 'if ('],
  // The rows of another notice are marked too.
  othernotice: [I, ".eq('notification_id', notice)", ''],
  // The person's choice is not what is shown.
  wrongrule: [I, 'cols.find((x) => notify && x.name === notify.column) || ', ''],
  // An answer is not what it tells about.
  replyrule: [I, ' || (g.replies && x.name === g.replies.words)', ''],
  // A save that changed nothing reads as saved.
  falsesaved: [I, 'if (r.error || !(r.data || []).length) { put();', 'if (false) { put();'],
  // Someone else's tracker asks when to tell them.
  notmine: ['/silo-builds.mjs', 'const told = mine() && ', 'const told = '],
  // A failed read says nothing is there.
  emptyunread: [I, 'unread = !!(n.error || l.error);', 'unread = false;'],
  // It is sent to someone who cannot open it.
  sendsanyway: [I, 'const ok = !r.error && r.data === true;', 'const ok = true;'],
  // The answer about the first person is used for the second.
  lateanswer: [I, 'if (mine !== asked) return;', ''],
  // A second press is a second task.
  newideach: [W, "p_id: id, p_to: s.value", "p_id: crypto.randomUUID(), p_to: s.value"],
  // The item is changed on what it was, not what was read.
  unreviewed: [I, 'p_rev: x.rev', 'p_rev: null'],
  // The sender finishes what somebody else has, from the record.
  senderdone: [W, 't.handoff_rev === undefined || t.assigned_to_user_id === o.userId', 'true'],
  // The record's own button goes round the check on what was read.
  rounddone: [W, 'if (t.handoff_rev !== undefined) {', 'if (false) {'],
  // Task Manager saves over a task that moved while its drawer was open.
  drawerstale: ['/tasks.html', ".eq('handoff_rev', rev)", ''],
  drawerlate: ['/tasks.html', 'saveTask(id, payload, drawerRev)', 'saveTask(id, payload, revOf(allTasks.find(t => t.id === id)))'],
  // A refusal reads as done.
  falsedone: [I, 'try { await ask(o.db.rpc(', 'try { await (o.db.rpc('],
  // Why it stopped is not said.
  nowhy: [T, 'pill: w.word, why: w.why,', 'pill: w.word,'],
  // A stopped schedule reads as completed.
  stuckok: [I, "if (trouble) return { word: 'Stuck', bad: true,", "if (trouble) return { word: 'Completed', bad: false,"],
  // A reload goes back to the notice after it was left.
  sticky: [T, 'if (!arrived && S.cameBy && S.cameBy !== mode) leaveAddress();', ''],
  // Every notice about the item is left standing.
  itemunread: [I, 'if (!r.error) await read((r.data || []).map((x) => x.id));', ''],
  // The stop is on the home twice.
  saidtwice: [T, 'if (S.items && S.items.telling(b.id)) return;', ''],
  // The bell keeps its old count.
  bellstale: ['/silo-chrome.js', "window.addEventListener('silo-notices-changed', () => refreshBellCounts(opts));", ''],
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

const USER = 'test-user', SAM = 'aaaaaaaa-0000-4000-8000-000000000002', LEE = 'aaaaaaaa-0000-4000-8000-000000000003';
const CO = { id: '11111111-1111-1111-1111-111111111111', title: 'Acme', entity_key: 'acme' };
const B1 = '44444444-4444-4444-8444-444444444441', B2 = '44444444-4444-4444-8444-444444444442', B3 = '44444444-4444-4444-8444-444444444443';
const N1 = '55555555-5555-4555-8555-555555555551', N2 = '55555555-5555-4555-8555-555555555552', N3 = '55555555-5555-4555-8555-555555555553';
const BILL = 'bbbbbbbb-0000-4000-8000-000000000001', T1 = '66666666-6666-4666-8666-666666666661', T2 = '66666666-6666-4666-8666-666666666662', T3 = '66666666-6666-4666-8666-666666666663';
const D1 = '22222222-2222-4222-8222-222222222221';
const iso = (days, h) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, 1, 0, 0); return d.toISOString(); };
const date = (days) => { const d = new Date(); d.setDate(d.getDate() + days); return d.toLocaleDateString('en-CA'); };
const build = (id, title, more) => ({ id, title, company_entity_id: CO.id, created_by: USER, version: 3, shared: false, updated_at: iso(-1, 9), schedule: { cadence: 'daily', time: '07:00' }, notify: null,
  next_run_at: iso(1, 7), last_run_at: new Date(Date.now() - 6e4).toISOString(), last_run_outcome: 'ok', last_run_added: 2, last_run_note: null, last_ok_at: new Date(Date.now() - 6e4).toISOString(), last_ok_added: 2,
  spec: { kind: 'tracker', sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', tool: 'search_threads', arguments: { query: 'newer_than:2d' } }],
    blocks: [{ type: 'grid', title, source: 'C1', key: 'id', columns: [{ name: 'Subject', type: 'text', field: 'subject' }, { name: 'Action Item', type: 'text', fill: 'What is asked' }, { name: 'Status', type: 'choice', options: ['New', 'Done'] }] }] },
  rows: [{ _key: 't1', _source: 'C1', Subject: 'Invoice INV-20418', 'Action Item': 'Approve INV-20418', Status: 'New' }, { _key: 't2', _source: 'C1', Subject: 'Samples due', 'Action Item': '', Status: 'New' }, { _key: 't3', _source: 'C1', Subject: 'Old news', 'Action Item': 'Read', Status: 'Done' }], ...more });
const notice = (id, kind, title, detail, source_id, url) => ({ id, kind, title, detail, source_id, url, created_at: iso(0, 0), is_read: false, is_mine: true, severity: 'info', company_entity_id: CO.id });
const type = (record_type, label, target_table, more) => ({ record_type, company_entity_id: null, label, target_table, active: true, key_columns: [], alias_columns: [], alias_query: null, row_actions: ['create_silo_task'], card_query: `select CARD_${record_type} {{company}} any({{keys}})`, ...more });
const TABLES = (meta = { tracker_notices: 'on', handoffs: 'on' }, more = {}) => ({
  entities: [{ id: CO.id, title: 'Acme', entity_key: 'acme', meta }],
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }, { id: SAM, name: 'Sam Reyes', email: 'sam@example.com', role: 'member', is_active: true }, { id: LEE, name: 'Lee Park', email: 'lee@example.com', role: 'member', is_active: true }],
  entity_memberships: [USER, SAM, LEE].map((user_id) => ({ user_id, entity_id: CO.id, role: user_id === USER ? 'admin' : 'member' })),
  silo_today_checks: [], silo_board_areas: [{ area_key: 'cash', label: 'Cash', slot: 10, open_href: '/v2/cash.html', active: true }],
  silo_today_record_sources: [], silo_today_watch_offers: [], silo_today_watch_mutes: [], company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  silo_today_kept: [], silo_chat_saved_reports: [], silo_chat_responses: [], report_email_schedules: [], supported_business_timezones: [], silo_build_versions: [], dashboard_filter_views: [], beacon_chats: [], launch_tasks: [], payment_request_activity: [],
  beacon_review_schedules: [], report_email_schedules_v: [], silo_routines: [], silo_action_capabilities: [],
  silo_record_types: [type('bill', 'Bill', 'payment_requests', { key_columns: ['bill_id'], row_actions: ['assign_bill', 'create_silo_task'] })],
  payment_requests: [{ id: BILL, company_entity_id: CO.id, invoice_number: 'INV-1', vendor_name: 'Northline', amount_due: 125, due_date: '2027-01-05', workflow_status: 'new', completed: false, assigned_to: null }],
  silo_builds: [build(B1, 'Vendor emails'), build(B2, 'Mill replies', { last_run_outcome: 'failed', last_run_note: 'Gmail needs signing in again.', last_ok_at: iso(-3, 7), last_ok_added: 1 })],
  silo_notifications_v: [notice(N1, 'tracker.found', 'Vendor emails: 1 needs you', 'Approve INV-20418', B1, '#'), notice(N2, 'tracker.stuck', 'Mill replies did not finish', 'Gmail needs signing in again.', B2, '#'), notice(N3, 'task.assigned', 'Sam gave you: Check the total', 'INV-1', T1, '#')],
  silo_build_told: [{ build_id: B1, row_key: 't1', notification_id: N1 }, { build_id: B1, row_key: 't3', notification_id: N2 }],
  silo_my_items_seed: [
    { kind: 'task', id: T1, side: 'mine', what: 'Check the total', label: 'INV-1', who_id: SAM, who: 'Sam Reyes', due: date(2), state: 'open', record_type: 'bill', record_key: BILL, at: iso(0, 0), rev: 4 },
    { kind: 'task', id: T2, side: 'sent', what: 'Ask for the tracking number', label: null, who_id: LEE, who: 'Lee Park', due: null, state: 'open', record_type: null, record_key: null, at: iso(0, 0), rev: 7 },
    { kind: 'task', id: T3, side: 'sent', what: 'Send the samples', label: null, who_id: SAM, who: 'Sam Reyes', due: null, state: 'done', record_type: null, record_key: null, at: iso(-1, 0) }],
  dashboards_v: [{ id: D1, name: 'Bills', description: null, visibility: 'company', source: 'user', created_by: USER, created_by_name: 'Jenny', company_entity_id: CO.id, updated_at: iso(-1, 9), filter_state: {}, widget_count: 1 }],
  dashboard_widgets_v: [{ id: 'W1', dashboard_id: D1, title: 'Open bills', visual_type: 'table', visual_config: {}, layout: { x: 0, y: 0, w: 12, h: 6 }, sort_order: 0, report_id: 'R1', report_title: 'Open bills', query_sql: 'select BILLS', query_index: 0, report_query_count: 1, report_source: 'user', report_visibility: 'company', report_columns_metadata: null, report_parameters: null }],
  ...more,
});
const RPC = {
  chat_run_readonly_query: (args) => {
    const q = String((args && args.query) || ''), B = 'bbbbbbbb-0000-4000-8000-000000000001';
    if (q.includes('CARD_bill')) return window.__CLOSED__ ? [] : [{ key: B, name: 'INV-1', facts: [{ text: 'Northline' }, { text: '$125.00' }] }];
    if (q.includes('BILLS')) return [{ bill_id: B, vendor_name: 'Northline', amount_due: 125 }];
    return [];
  },
  silo_business_timezone: () => 'America/Los_Angeles',
  silo_operation_on_for_me: () => true,
  silo_operation_catalog: () => [],
  silo_findings_state: () => ({ on: !!window.__FIXTURE_TABLES__.entities[0].meta.silo_findings, live: false, covers: [], unread: [] }), silo_today_desk: () => ({ areas: [], suggest: [], used: 0, per_day: 3 }),
  silo_my_items: () => window.__ITEMS_BAD__ ? { __error: { message: 'timeout' } } : (window.__ITEMS__ = window.__ITEMS__ || window.__FIXTURE_TABLES__.silo_my_items_seed.map((x) => ({ ...x }))),
  silo_notifications_mark_read: (args) => { window.__FIXTURE_TABLES__.silo_notifications_v.forEach((n) => { if (args.p_ids.includes(n.id)) n.is_read = true; }); return args.p_ids.length; },
  silo_handoff_can_open: (args) => args.p_to.endsWith('3') ? { __delay: 600, rows: false } : true,
  silo_handoff_send: (args) => (window.__SEND_BAD__ ? (window.__SEND_BAD__ = false, { __error: { message: 'The connection was lost.' } }) : args.p_id),
  silo_handoff_change: (args) => { if (window.__REFUSE__) return { __error: { message: 'This moved since you opened it. Read it again.' } }; const x = window.__ITEMS__.find((y) => y.id === args.p_id) || {}; x.state = args.p_action === 'done' ? 'done' : args.p_action === 'back' ? 'back' : 'open'; if (args.p_action === 'give') { x.who_id = args.p_to; x.who = 'Lee Park'; } return true; },
};
const EDGE = { 'silo-chat': { body: { answer: 'ok', queries_run: [] } }, 'silo-action-run': { body: { ok: true, structured: {} } } };
const CANVAS = '/v2/today.html?canvas=beacon';
const until = (page, fn, arg, ms) => page.waitForFunction(fn, arg, { timeout: ms || 8000 });
const calls = (page, name) => page.evaluate((t) => window.__QUERIES__.filter((q) => q.table === t).map((q) => q.args || q.patch || q), name);
const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(700); await page.screenshot({ path: `${SHOTS}/${name}.png` }); } };
const home = (page) => page.$$eval('[data-canvas-items] li', (es) => es.map((e) => e.querySelector('b').textContent));
/** What sticks out of the panel beside the lists. */
const cut = (page) => page.evaluate(() => { const s = document.querySelector('.ci-side'), r = s.getBoundingClientRect().right; return [...s.querySelectorAll('*')].filter((e) => e.getClientRects().length && e.getBoundingClientRect().right > r + 1).map((e) => e.className || e.tagName).slice(0, 3).join(); });
const says = (page, words) => until(page, (w) => document.querySelector('#status').textContent.includes(w), words, 5000).then(() => true, () => false);

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 1000 }, transform, secureContext: true });
  const opts = (more) => ({ cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: RPC, edge: EDGE, ...more });
  const landed = (page) => until(page, () => document.querySelectorAll('[data-canvas-items] li').length > 0);
  try {
    const page = await suite.open(CANVAS, TABLES(), opts());
    const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
    await landed(page);

    R.test('1. what a tracker found', async () => {});
    R.eq(JSON.stringify(await home(page)), JSON.stringify(['Vendor emails: 1 needs you', 'Mill replies did not finish', 'Check the total']), 'the finding, the stop and what a teammate sent');
    R.has(await page.$eval('[data-canvas-items]', (e) => e.innerText), 'from Sam Reyes', 'who it is from');
    R.has(await page.$eval('[data-items-open]', (e) => e.textContent), 'For me 1 · Sent by me 2');
    await shot(page, 'home');
    await page.click(`[data-item="${N1}"] button`);
    await until(page, () => document.querySelector('[data-canvas-build] tr[data-row="t1"]'));
    await until(page, () => document.querySelector('.ci-new'), null, 4000).catch(() => {});
    R.eq(JSON.stringify(await page.$$eval('[data-canvas-build] tr[data-row]', (es) => es.filter((e) => e.querySelector('.ci-new')).map((e) => e.dataset.row))), '["t1"]', 'only the row it is about is marked');
    await page.selectOption('tr[data-row="t2"] select', 'Done'); await page.waitForTimeout(300);
    R.eq(JSON.stringify(await page.$$eval('.ci-new', (es) => es.map((e) => e.closest('tr').dataset.row))), '["t1"]', 'an answer changed on another row leaves it marked, once');
    R.eq(JSON.stringify((await calls(page, 'rpc:silo_notifications_mark_read')).map((a) => a.p_ids)), JSON.stringify([[N1]]), 'and that notice is read, once');

    R.test('2. when it tells its owner', async () => {});
    await until(page, () => !document.querySelector('[data-build-tell] select').disabled);
    const pick = '[data-build-tell] select';
    R.eq(await page.$eval(pick, (e) => e.selectedOptions[0].text), 'Action Item has a value', 'the column SILO fills, until they say');
    await shot(page, 'tracker');
    await page.selectOption(pick, { label: 'Status has a value' });
    R.ok('it says it is saved', await says(page, 'Saved. The next run tells you'));
    const saved = (await page.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'silo_builds' && q.patch && 'notify' in q.patch).map((q) => q.patch)));
    R.eq(JSON.stringify(saved), JSON.stringify([{ notify: { when: 'value', column: 'Status' } }]), 'one field, nothing else of the build');
    await until(page, () => !document.querySelector('[data-build-tell] select').disabled);
    R.eq(await page.$eval(pick, (e) => e.selectedOptions[0].text), 'Status has a value');
    await page.evaluate(() => { window.__FIXTURE_UPDATE_RETURNS__ = (t) => (t === 'silo_builds' ? [] : undefined); });
    await page.selectOption(pick, 'never');
    R.ok('a save that changed nothing says so', await says(page, 'That was not saved.'));
    R.eq(await page.$eval(pick, (e) => e.selectedOptions[0].text), 'Status has a value', 'and goes back to what is saved');
    await page.evaluate(() => { window.__FIXTURE_UPDATE_RETURNS__ = null; });

    R.test('3. My items', async () => {});
    await page.click('.tc-back:visible');
    await landed(page);
    R.eq((await home(page)).includes('Vendor emails: 1 needs you'), false, 'the opened notice is gone from the home');
    await page.click('[data-items-open]');
    await until(page, () => document.querySelector('[data-my-items] [data-group="sent"] li'));
    R.eq(JSON.stringify(await page.$$eval('[data-my-items] .bcn-pill', (es) => es.map((e) => e.textContent))), JSON.stringify(['Needs you', 'With Lee', 'Done by Sam']));
    await page.click(`[data-my-items] [data-item="${T1}"] button`);
    await until(page, () => /\$125/.test((document.querySelector('.ci-rec') || {}).innerText || ''));
    R.has(await page.$eval('.ci-side', (e) => e.innerText), 'From Sam Reyes', 'who, beside the record itself');
    R.eq(await cut(page), '', 'nothing of it is cut off');
    await shot(page, 'my-items');
    await page.evaluate(() => { window.__REFUSE__ = true; });
    await page.click('.ci-side button:has-text("Mark done")');
    R.ok('a refusal is said in the database\'s own words', await says(page, 'This moved since you opened it'));
    R.eq(await page.$eval(`[data-my-items] [data-item="${T1}"] .bcn-pill`, (e) => e.textContent), 'Needs you');
    await page.evaluate(() => { window.__REFUSE__ = false; });
    await page.click('.ci-side button:has-text("Mark done")');
    await until(page, (id) => document.querySelector(`[data-my-items] [data-item="${id}"] .bcn-pill`).textContent === 'Done', T1);
    R.eq(JSON.stringify((await calls(page, 'rpc:silo_handoff_change')).at(-1)), JSON.stringify({ p_id: T1, p_action: 'done', p_rev: 4, p_to: null }), 'one item, as it was read');
    R.ok('its sender is said to be told', await says(page, 'Sam is told'));
    await page.click(`[data-my-items] [data-item="${T2}"] button`);
    await page.click('[data-items-give]');
    await until(page, () => document.querySelector('.ci-side select'));
    R.eq(JSON.stringify(await page.$$eval('.ci-side select option', (es) => es.map((e) => e.text))), JSON.stringify(['Choose a teammate', 'Sam Reyes']), 'never the one who has it');
    await page.click('.ci-side button:has-text("Cancel")');
    await page.click('.ci-side button:has-text("Take it back")');
    R.ok('taken back', await says(page, 'Taken back from Lee'));
    R.eq((await calls(page, 'rpc:silo_handoff_change')).at(-1).p_rev, 7);
    await page.evaluate(() => { window.__ITEMS_BAD__ = true; });
    await page.click('.tc-back:visible');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await until(page, () => /could not be read/.test((document.querySelector('[data-canvas-items]') || {}).innerText || ''), null, 4000).catch(() => {});
    R.has(await page.$eval('[data-canvas-items]', (e) => e.innerText), 'could not be read', 'unread is not nothing');
    R.eq(errors.join('\n'), '', 'no page errors');
    await page.close();

    R.test('4. handing a record over', async () => {});
    const board = await suite.open(CANVAS + '&board=' + D1, TABLES(), opts());
    await until(board, () => document.querySelector('.dw[data-widget-id="W1"] .tc-row-open'));
    await board.click('.dw[data-widget-id="W1"] .tc-row-open');
    const give = board.locator('.tc-row-detail button', { hasText: 'Hand to a teammate…' }).first();
    await give.waitFor({ state: 'attached' });
    if (!(await give.isVisible())) await board.click('.tc-row-detail [data-more]');
    await give.click();
    const who = '.tc-row-review select', go = '.tc-row-review button:has-text("Send")';
    await until(board, () => document.querySelector('.tc-row-review select'));
    R.eq(await board.$eval(who, (e) => e.value), '', 'nobody is chosen for them');
    await board.fill('.tc-row-review input:not([type="date"])', 'Is this total right?');
    R.eq(await board.isDisabled(go), true);
    await board.selectOption(who, LEE); await board.selectOption(who, SAM);
    await board.waitForTimeout(900);
    R.eq(await board.isDisabled(go), false, 'a late answer about someone else changes nothing');
    await board.selectOption(who, LEE);
    await until(board, () => /cannot open/.test(document.querySelector('.tc-row-detail').innerText), null, 4000).catch(() => {});
    R.has(await board.$eval('.tc-row-detail', (e) => e.innerText), 'Lee Park cannot open INV-1. Sending it does not give access.');
    R.eq(await board.isDisabled(go), true, 'and it cannot be sent to them');
    await shot(board, 'cannot-open');
    await board.selectOption(who, SAM);
    await until(board, (g) => [...document.querySelectorAll('.tc-row-review button')].some((b) => b.textContent.trim() === g && !b.disabled), 'Send');
    await board.evaluate(() => { window.__SEND_BAD__ = true; });
    await board.click(go);
    await until(board, () => /connection was lost/.test(document.querySelector('.tc-row-detail').innerText));
    await board.click(go);
    await until(board, () => /Sent to Sam Reyes/.test(document.querySelector('.tc-row-detail').innerText));
    const sent = await calls(board, 'rpc:silo_handoff_send');
    R.eq(sent.length, 2); R.eq(sent[0].p_id, sent[1].p_id, 'pressed again after a lost answer, it is the same task');
    R.eq(JSON.stringify([sent[1].p_to, sent[1].p_ask, sent[1].p_due, sent[1].p_type, sent[1].p_key, sent[1].p_label]), JSON.stringify([SAM, 'Is this total right?', null, 'bill', BILL, 'INV-1']), 'who, their words, the record');
    await shot(board, 'sent');
    await board.close();

    R.test('4. what is handed over, seen from the record', async () => {});
    const task = (id, to, title) => ({ id, company_entity_id: CO.id, task_title: title, status: 'open', assigned_to_user_id: to, created_by: USER, record_type: 'bill', record_key: BILL, handoff_rev: 5, notes: null });
    const rec = await suite.open(CANVAS + '&board=' + D1, TABLES(undefined, { launch_tasks: [task(T2, SAM, 'With Sam'), task(T3, USER, 'With me')] }), opts());
    await until(rec, () => document.querySelector('.dw[data-widget-id="W1"] .tc-row-open'));
    await rec.click('.dw[data-widget-id="W1"] .tc-row-open');
    await until(rec, () => document.querySelectorAll('.tc-row-task').length === 2);
    R.eq(JSON.stringify(await rec.$$eval('.tc-row-task', (es) => es.map((e) => [/With (Sam|me)/.exec(e.textContent)[0], !!e.querySelector('button')]))), JSON.stringify([['With Sam', false], ['With me', true]]), 'only the person who has it can finish it');
    await rec.click('.tc-row-task button');
    await until(rec, () => /Task done: With me/.test(document.querySelector('.tc-row-detail').innerText), null, 4000).catch(() => {});
    R.eq(JSON.stringify(await calls(rec, 'rpc:silo_handoff_change')), JSON.stringify([{ p_id: T3, p_action: 'done', p_rev: 5, p_to: null }]), 'as it was read');
    await rec.close();

    R.test('4. the same task in Task Manager', async () => {});
    const handed = { ...task(T2, SAM, 'Check the total'), id: T2, task_type: null, priority: 'normal', due_date: null, estimated_minutes: null, assigned_to_name: 'Sam Reyes', launch_id: null, channel_item_id: null, is_private: true, sort_order: 1 };
    const tm = await suite.open('/v2/tasks.html', TABLES(undefined, { launch_tasks: [handed, { ...handed, id: T3, task_title: 'Plain one', record_type: null, record_key: null }], launch_calendar: [], launch_channel_items: [] }), { cachedCompany: CO, rpc: RPC, ready: () => { const b = document.getElementById('tasksTbody'); return b && !/Loading/.test(b.textContent); } });
    await tm.evaluate((id) => {
      window.__SAVES__ = []; window.__REV__ = 6;
      window.__FIXTURE_UPDATE_RETURNS__ = (table, patch, filters) => { const f = Object.fromEntries(filters.map((x) => [x.col, x.val])); if (f.id !== id) return undefined; const ok = f.handoff_rev === undefined || f.handoff_rev === window.__REV__; window.__SAVES__.push([f.handoff_rev, ok]); return ok ? [{ id, handoff_rev: window.__REV__ + 1 }] : []; };
    }, T2);
    await tm.evaluate(() => { document.querySelectorAll('.bcn-tabs button, [data-view]').forEach((b) => { if (/everyone|all/i.test(b.textContent)) b.click(); }); });
    await tm.locator(`[data-edit-task="${T2}"]`).first().click();
    // Given to Lee and back while the drawer is open; the list behind it knows.
    await tm.evaluate((id) => { window.__FIXTURE_TABLES__.launch_tasks.find((t) => t.id === id).handoff_rev = 6; }, T2);
    await tm.fill('#dDueDate', '2027-02-01');
    for (let i = 0; i < 2; i += 1) { await tm.click('#btnSave'); await tm.waitForTimeout(500); }
    R.eq(JSON.stringify(await tm.evaluate(() => window.__SAVES__)), JSON.stringify([[5, false], [5, false]]), 'saved against what the drawer was opened on, however often it is pressed');
    R.has(await tm.$eval('#status', (e) => e.textContent), 'This task changed since you opened it');
    R.eq(await tm.inputValue('#dDueDate'), '2027-02-01', 'and what was typed is still there');
    await tm.click('#btnCancel');
    await tm.locator(`[data-edit-task="${T2}"]`).first().click();
    await tm.click('#btnSave');
    await until(tm, () => /Task updated/.test(document.querySelector('#status').textContent), null, 4000).catch(() => {});
    R.eq(JSON.stringify((await tm.evaluate(() => window.__SAVES__)).at(-1)), JSON.stringify([6, true]), 'opened again, it saves');
    await tm.locator(`[data-edit-task="${T3}"]`).first().click(); await tm.click('#btnSave');
    await tm.waitForTimeout(500);
    R.eq(await tm.evaluate((id) => window.__QUERIES__.filter((q) => q.table === 'launch_tasks' && q._op === 'update' && q.filters.some((f) => f.val === id)).every((q) => !q.filters.some((f) => f.col === 'handoff_rev')), T3), true, 'a plain task saves as it always did');
    await tm.close();

    R.test('5. how a schedule stands', async () => {});
    const runs = await suite.open(CANVAS, TABLES({ tracker_notices: 'on', silo_findings: 'on' }), opts());
    await landed(runs);
    R.eq(await runs.evaluate(() => /did not run|2 new/.test(document.querySelector('.sf-home').innerText)), false, 'one line about a run, not two');
    const words = await runs.evaluate((b) => { const M = window.SiloItems, t = window.SiloBuilds.runTrouble; return b.map((x) => M.runWords(x, t(x))); }, TABLES().silo_builds);
    R.has(words[0].line, '2 rows added · next tomorrow'); R.eq(words[0].word, 'Completed');
    R.eq(words[1].word, 'Stuck'); R.has(words[1].line, 'Did not finish '); R.has(words[1].why, 'Gmail needs signing in again. Last good run: '); R.has(words[1].why, '1 row added.');
    R.eq(await runs.evaluate(() => { const g = (replies) => ({ blocks: [{ type: 'grid', source: 'R1', columns: [{ name: 'PO' }, { name: 'Reply' }], ...(replies ? { replies } : {}) }] }), M = window.SiloItems; return JSON.stringify([M.noticeRule(g({ words: 'Reply' }), null), M.noticeRule(g(), null)]); }),
      JSON.stringify([{ when: 'value', column: 'Reply' }, { when: 'any' }]), 'a tracker that looks for answers tells about those');
    await runs.getByRole('button', { name: 'What SILO watches and does' }).click();
    {
      await runs.click('.tc-control-tabs button:has-text("My responsibilities")');
      await until(runs, () => document.querySelector('[data-group="Recurring"] .tc-control-row'));
      const row = runs.locator('[data-group="Recurring"] .tc-control-row', { hasText: 'Mill replies' });
      R.has(await row.innerText(), 'Stuck');
      R.eq((await row.innerText()).includes('Last good run'), false, 'why waits for a press');
      await row.locator('button', { hasText: 'Why' }).click();
      R.has(await row.innerText(), 'Last good run', 'and is there');
      await shot(runs, 'recurring');
    }
    await runs.close();

    R.test('6. a notice\'s address', async () => {});
    let deep = await suite.open(CANVAS + '&build=' + B1 + '&notice=' + N1, TABLES(), opts());
    await until(deep, () => document.querySelector('[data-canvas-build] .ci-new'));
    R.ok('opens the tracker on its new row', true);
    await deep.waitForTimeout(500);
    await deep.click('.tc-back:visible');
    R.eq(await deep.evaluate(() => location.search), '?canvas=beacon', 'and is let go when it is left');
    await deep.close();
    deep = await suite.open(CANVAS + '&item=' + T1, TABLES(), opts());
    await until(deep, () => /\$125/.test((document.querySelector('.ci-rec') || {}).innerText || ''));
    await until(deep, () => window.__QUERIES__.some((q) => q.table === 'rpc:silo_notifications_mark_read'), null, 4000).catch(() => {});
    R.eq(JSON.stringify((await calls(deep, 'rpc:silo_notifications_mark_read')).map((a) => a.p_ids)), JSON.stringify([[N3]]), 'the item\'s own notice is read');
    const bells = () => deep.evaluate(() => window.__QUERIES__.filter((q) => /notification_counts/.test(q.table)).length);
    const was = await bells(); await deep.evaluate(() => window.dispatchEvent(new Event('silo-notices-changed'))); await deep.waitForTimeout(200);
    R.ok('and the bell counts again', (await bells()) > was);
    await deep.close();

    R.test('2. someone else\'s tracker', async () => {});
    const theirs = await suite.open(CANVAS + '&build=' + B3, TABLES(undefined, { silo_builds: [build(B3, 'Shared', { created_by: SAM, shared: true })] }), opts());
    await until(theirs, () => document.querySelector('[data-canvas-build] .sb-title, [data-canvas-build] h2'));
    await theirs.waitForTimeout(500);
    R.eq(await theirs.locator('[data-build-tell]').count(), 0, 'does not ask when to tell me');
    await theirs.close();

    R.test('7. switched off', async () => {});
    const off = await suite.open(CANVAS + '&board=' + D1, TABLES({ ask_about: 'on' }), opts());
    await until(off, () => document.querySelector('.dw[data-widget-id="W1"] .tc-row-open'));
    await off.click('.dw[data-widget-id="W1"] .tc-row-open');
    await off.waitForSelector('.tc-row-detail button:has-text("Create a task…")', { state: 'attached' });
    R.eq(await off.locator('button:has-text("Hand to a teammate")').count(), 0);
    R.eq(await off.locator('[data-canvas-items], [data-build-tell]').count(), 0);
    R.eq(await off.evaluate(() => window.__QUERIES__.filter((q) => /silo_my_items|silo_build_told|silo_handoff/.test(q.table)).length), 0, 'and nothing of it is read');
    await off.close();

    R.test('8. on a phone', async () => {});
    const phone = await suite.open(CANVAS + '&item=' + T1, TABLES(), opts({ viewport: { width: 390, height: 844 } }));
    await phone.setViewportSize({ width: 390, height: 844 });
    await until(phone, () => /\$125/.test((document.querySelector('.ci-rec') || {}).innerText || ''));
    R.eq(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'nothing runs off it');
    R.eq(await phone.evaluate(() => document.querySelector('.ci-side').getBoundingClientRect().top < document.querySelector('.ci-lists').getBoundingClientRect().top), true, 'what was opened comes first');
    R.eq(await cut(phone), '', 'nor cut off beside itself');
    await shot(phone, 'phone');
    await phone.close();
  } catch (e) {
    R.ok('suite ran without throwing', false, String(e && e.stack || e));
  } finally {
    await suite.close();
  }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
