/* SILO follows up what was done from a board (v2/board-work.mjs, board-replies.mjs).
 *
 *   1. what is being waited on stands under what needs a person: approved and
 *      not paid, asked, emailed, given; what was finished since yesterday last
 *   2. something handed over leaves the person's list; one that sat too long,
 *      or that nobody answered, comes back to it; one that needs nobody is gone
 *   3. a vendor's answer is found in the person's own mailbox: from an address
 *      the email went to, after it was sent, naming that PO and no other; it
 *      opens the arrival date with the date it gave, and nothing is saved
 *      before the press; an unclear date is not filled in
 *   4. no mailbox, or one that fails: the wait stays as it was
 *   5. a PO is given to someone who can open it, and says who it is with
 *   6. after the work, the next ones: one review, one press, once; not offered
 *      to someone who may not start one, or when it is running
 *   7. "Ask again" prepares the email on SILO's own card
 *   8. a phone and dark
 *   9. a PO is named by its number in an ask; with no date to push from, its
 *      date is asked for on the board
 *
 *  10. a task says why it was handed over, and is finished from its record
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS. */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('board-follow');
const SHOTS = process.env.V2_SHOT_DIR;
const MUT = process.env.BOARD_FOLLOW_MUTATION || '';
const W = '/board-work.mjs', V = '/board-replies.mjs', Q = '/silo-reply-match.mjs';
const MUTATIONS = {
  // The button that leads is not what the record is waiting for.
  anyfirst: ['/board-work.mjs', 'main = next || can[0];', 'main = can[0];'],
  // A step only the catalog knows goes unnamed, or opens the row and nothing else.
  unnamed: ['/board-work.mjs', '.some((w) => w.action && !does(w.at.type, w.action))', '.some(() => false)'],
  nameonly: ['/board-work.mjs', 'if (want) go(want);', ''],
  // Handed over, and still on the person's own list.
  keepsgiven: [W, 'for (const n of about) found.splice(found.indexOf(n), 1);', ''],
  // Following something that needs nobody any more.
  followsdone: [W, 'if (!about.length) continue;', ''],
  // Nobody answered, and it never comes back.
  neverback: [W, 'else if (w.overdue && !about.length)', 'else if (false)'],
  // Anyone's email about it reads as the vendor's answer.
  anysender: [Q, '!from.has(address(sender)) || ', ''],
  // An email from before SILO asked is the answer.
  oldmail: [Q, '!(at > since) || ', ''],
  // PO-70's answer is taken for PO-7's.
  anypo: [Q, '!(w.names || []).some((n) => names(said, n))', 'false'],
  // Two orders in one email: the date is given to both.
  bothdates: [V, 'namesAnother(reply.words, w.names, known)) reply.date', 'false) reply.date'],
  // The seventh thing waited on cannot be reached.
  sixonly: [W, 'if (waits.length > 6)', 'if (false)'],
  // A mailbox that is not the person's own is searched.
  notmine: [V, 'c.is_mine && ', ''],
  // The search is not allowed, and is made.
  notallowed: [V, " && (c.tool_allowlist || []).includes('search_threads')", ''],
  // One read that fails takes what needs a person with it.
  hides: [W, 'catch (e) { missed = true;', 'catch (e) { return;'],
  // One read is refused, and the board says nothing.
  silent: [W, 'unread = missed;', ''],
  // The mailbox is searched on every refresh.
  searchesagain: [V, 'return !k || Date.now() - k.at > FRESH;', 'return true;'],
  // The date the vendor gave is left for the person to type.
  nodate: [W, '(hint && hint.date) || (pushed', '(pushed'],
  // The answer, and the same thing asked for under it.
  twice: [W, '(x.back || x.action === text(w.reply.action))', 'x.back'],
  // The review does not say what the vendor wrote.
  noquote: [W, "    if (quote && quote.words) {\n", '    if (false) {\n'],
  // The old date stands after the vendor's answer.
  anyone: [W, "(p) => fn !== 'beacon_assign_po' || p.admin || p.id === record.created_by", '() => true'],
  // Taking it back leaves it with whoever has it.
  staysgiven: [W, "w.kind === 'given' ? ME : ''", "''"],
  // The next ones are offered to someone who cannot start them.
  offerany: ['/today-canvas.js', 'var key = S.isAdmin && ', 'var key = '],
  // They are offered again while they run.
  offeragain: ['/today-canvas.js', "return o.offer_key === key && !started(o); })", 'return o.offer_key === key; })'],
  // The press before the review starts it.
  startsearly: [W, "b.addEventListener('click', () => review(ctx, { title: 'Get", "b.addEventListener('click', () => void o.startNext(offer)); b.addEventListener('click', () => review(ctx, { title: 'Get"],
  // "Ask again" leaves the person to find the email.
  noask: [W, ' if (b) b.click();', ''],
  // Part of a name that two POs share picks one of them.
  picksone: [W, "if (parts(name).includes(want[0])) hits", "if (!hits.size && parts(name).includes(want[0])) hits"],
  // "Jan 7" is taken for PO-7.
  datename: [W, 'const want = parts(rest);', 'const want = parts(t);'],
  // A PO with no date is pushed from today, unasked.
  // The form opens on the old date after a push.
  losespushed: [W, '(pushed && pushed.to) || ', ''],
  // Saved from the form, and the bar still offers to save it.
  staystried: [W, 'if (tried.delete(k)) retry(); ', ''],
  // The task does not say why it was handed over.
  vaguetask: [W, "why ? why.headline.replace(/\\.$/, '') : ", ''],
  // A task about another record is offered here.
  othertask: [W, ".in('notes', [about(at.type, name, bill)])", ''],
  // Finishing a task ignores the workspace's off switch.
  taskswitch: [W, "await allowed('field_task_complete');", ''],
  pushesblank: [W, 'if (!from && !tried.has(k) &&', 'if (false &&'],
  // What was set aside cannot be brought back.
  gone: [W, '    if (hid) {', '    if (false) {'],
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

const USER = 'test-user', MATE = 'aaaaaaaa-0000-4000-8000-000000000002', BOSS = 'aaaaaaaa-0000-4000-8000-000000000003';
const CO = { id: '11111111-1111-1111-1111-111111111111', title: 'Acme', entity_key: 'acme' };
const D1 = '22222222-2222-4222-8222-222222222221', BOX = '33333333-3333-4333-8333-333333333333';
const bill = (n) => 'bbbbbbbb-0000-4000-8000-00000000000' + n, poId = (n) => 'cccccccc-0000-4000-8000-00000000000' + n;
const widget = (id, title, sql, y, config) => ({ id, dashboard_id: D1, title, visual_type: 'table', visual_config: config || {}, layout: { x: 0, y, w: 12, h: 6 }, sort_order: y,
  report_id: 'R' + id, report_title: title, query_sql: sql, query_index: 0, report_query_count: 1, report_source: 'user', report_visibility: 'company', report_columns_metadata: null, report_parameters: null });
const type = (record_type, label, target_table, more) => ({ record_type, company_entity_id: null, label, target_table, active: true, key_columns: [], alias_columns: [], alias_query: null,
  card_query: `select CARD_${record_type} {{company}} any({{keys}})`, needs_query: `select NEEDS_${record_type} {{company}} any({{keys}})`, waiting_query: `select WAITS_${record_type} {{company}} any({{keys}})`, ...more });
const box = (more) => ({ id: BOX, company_entity_id: CO.id, label: 'Gmail', catalog_slug: 'gmail', is_mine: true, enabled: true, needs_reauth: false, is_actions_only: false, tool_allowlist: ['search_threads'], ...more });
const TABLES = (more) => ({
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id },
    { id: MATE, name: 'Sam Reyes', email: 'sam@example.com', role: 'member', is_active: true, active_company_id: CO.id },
    { id: BOSS, name: 'Bo Diaz', email: 'bo@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }, { user_id: MATE, entity_id: CO.id, role: 'member' }, { user_id: BOSS, entity_id: CO.id, role: 'owner_admin' }],
  silo_today_checks: [], silo_board_areas: [{ area_key: 'cash', label: 'Cash', slot: 10, open_href: '/v2/cash.html', active: true }],
  silo_today_watch_offers: [{ offer_key: 'ap.late', company_entity_id: null, area_key: 'cash', rule: 'Tell me when a bill goes past due without approval.', cadence: 'every day', check_title: 'Past due', check_query: 'select OFFER', backtest_query: 'select OFFER', active: true }],
  silo_today_record_sources: [], silo_today_watch_mutes: [], company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  silo_today_kept: [], silo_chat_saved_reports: [], silo_chat_responses: [], report_email_schedules: [], supported_business_timezones: [],
  silo_build_versions: [], silo_builds: [], dashboard_filter_views: [], launch_tasks: [], payment_request_activity: [],
  silo_mcp_connections_v: [box()],
  silo_record_types: [
    type('bill', 'Bill', 'payment_requests', { key_columns: ['bill_id'], next_offer: 'ap.late', row_actions: ['approve_payment_request', 'note_payment_request', 'assign_bill', 'create_silo_task'] }),
    type('po', 'Purchase order', 'po_headers', { key_columns: ['po_name'], next_offer: 'po.none', date_columns: ['expected_arrival_date'], date_action: 'set_po_arrival', row_actions: ['set_po_arrival', 'send_po_email', 'assign_po', 'create_silo_task'] })],
  silo_action_capabilities: [{ capability: 'send_po_email', noun: 'PO email', target_table: 'po_headers', record_write: null, active: true }],
  payment_requests: [1, 2, 3, 4, 5].map((n) => ({ id: bill(n), company_entity_id: CO.id, invoice_number: 'INV-' + n, vendor_name: 'Vendor ' + n, amount_due: 10 * n, due_date: null, workflow_status: n === 1 ? 'approved' : 'new', completed: false, assigned_to: n === 3 ? MATE : null })),
  po_headers: [['PO-7', '2027-01-05'], ['PO-70', '2027-02-01'], ['PO-8', null], ['PO-9', null]].map(([po_name, d], i) => ({ id: poId(i + 1), company_entity_id: CO.id, po_name, expected_arrival_date: d, assigned_to: null, created_by: null })),
  dashboards_v: [{ id: D1, name: 'Work this week', description: null, visibility: 'company', source: 'user', created_by: USER, created_by_name: 'Jenny', company_entity_id: CO.id, updated_at: '2026-12-21T10:00:00Z', filter_state: {}, widget_count: 2 }],
  dashboard_widgets_v: [widget('T1', 'Open bills', 'select BILLS', 0, { columns: ['vendor_name', 'amount_due'] }), widget('T2', 'On order', 'select POS', 6)],
  ...more,
});
const RPC = {
  chat_run_readonly_query: (args) => {
    const q = String((args && args.query) || ''), B = 'bbbbbbbb-0000-4000-8000-00000000000';
    const asked = (all) => all.filter((r) => q.includes("'" + r.key + "'"));
    const need = (n, headline) => ({ key: B + n, headline, detail: '$' + n + '0.00', action: 'approve_payment_request', rank: 1 });
    const wait = (key, kind, headline, detail, action, overdue, reply) => ({ key, kind, headline, detail, action, overdue: !!overdue, since: '2026-12-22T18:00:00+00:00', reply: reply || null });
    if (q.includes('BROKEN')) return { __error: { message: 'canceling statement due to statement timeout' } };
    if (q.includes('PAYS')) return asked([wait(B + 1, 'paid', 'Vendor 1 to be paid', 'You approved it', 'send_away')]);
    if (q.includes('MANY')) return asked([1, 2, 3, 4, 5].map((n) => wait(B + n, 'paid', 'Vendor ' + n + ' to be paid', 'You approved it', 'create_silo_task')));
    if (q.includes('silo_business_today')) return [{ day: '2026-12-23' }];
    if (q.includes('NEEDS_bill')) return asked([need(2, 'Vendor 2 is not approved.'), need(3, 'Vendor 3 is not approved.'), need(4, 'Vendor 4 is not approved.')]);
    if (q.includes('NEEDS_po')) return asked([{ key: 'PO-9', headline: 'PO-9 has no arrival date.', detail: '', action: 'set_po_arrival', rank: 2 }]);
    if (q.includes('WAITS_bill')) return asked([
      wait(B + 1, 'paid', 'Vendor 1: $10.00 to be paid', 'You approved it Dec 22', 'create_silo_task'),
      wait(B + 3, 'given', 'Sam Reyes has Vendor 3', 'You gave it Dec 22', 'assign_bill'),
      wait(B + 4, 'given', 'Sam Reyes has Vendor 4', 'You gave it Dec 18', 'assign_bill', true),
      wait(B + 5, 'given', 'Sam Reyes has Vendor 5', 'You gave it Dec 22', 'assign_bill')]);
    const mail = (names) => ({ from: ['mia@harbor.example'], subject: names[0], names, who: 'Harbor Mill', action: 'set_po_arrival' });
    if (q.includes('WAITS_po')) return asked([
      wait('PO-7', 'reply', 'Harbor Mill to answer about PO-7', 'You emailed Dec 22, nothing has moved since', 'send_po_email', false, mail(['PO-7'])),
      wait('PO-70', 'done', 'PO-70 is Shipped', 'Bo Diaz, Dec 22', ''),
      wait('PO-8', 'reply', 'Harbor Mill to answer about PO-8', 'You emailed Dec 17, no arrival date since', 'send_po_email', true, mail(['PO-8'])),
      wait('PO-9', 'reply', 'Harbor Mill to answer about PO-9', 'You emailed Dec 22, no arrival date since', 'send_po_email', false, mail(['PO-9']))]);
    if (q.includes('CARD_bill')) return asked([1, 2, 3, 4, 5].map((n) => ({ key: B + n, name: 'INV-' + n, facts: [{ text: 'Vendor ' + n }] })));
    if (q.includes('CARD_po')) return asked(['PO-7', 'PO-70', 'PO-8', 'PO-9'].map((key) => ({ key, name: key, facts: [{ text: 'Harbor Mill' }] })));
    if (q.includes('BILLS')) { window.__READS__ = (window.__READS__ || 0) + 1; return [1, 2, 3, 4, 5].map((n) => ({ bill_id: B + n, vendor_name: 'Vendor ' + n, amount_due: 10 * n })); }
    if (q.includes('POS')) return [['PO-7', '2027-01-05'], ['PO-70', '2027-02-01'], ['PO-8', null], ['PO-9', null]].map(([po_name, expected_arrival_date]) => ({ po_name, units: 400, expected_arrival_date }));
    return [];
  },
  silo_business_timezone: () => 'America/Los_Angeles',
  silo_operation_on_for_me: (args) => !(window.__OFF__ || []).includes(args.p_capability),
  po_builder_can_write: () => true,
  beacon_approve_payment_request: () => ({ ok: true }),
  beacon_assign_bill: () => ({ saved: true }),
  silo_operation_catalog: () => [{ capability: 'send_away', runnable: true }],
  beacon_assign_po: () => ({ saved: true }),
  beacon_save_po_arrival: (args) => ({ id: args.p_po, expected_arrival_date: args.p_to }),
  silo_today_watch_start: () => 'ap.late.w1',
};
const mail = (snippet, sender, date, subject) => ({ messages: [{ id: 'm' + date, subject: subject || 'Re: your order', snippet, sender, date, viewUrl: 'https://mail.google.com/mail/#all/1' }] });
const MIA = 'Mia Harbor <mia@harbor.example>';
const THREADS = [
  mail('Hi Jenny, PO-7 arrives Jan 19. Thanks, Mia', MIA, '2026-12-22T20:00:00Z'),
  mail('PO-7 arrives Feb 2.', 'Ann <ann@acme.example>', '2026-12-22T21:00:00Z'),
  mail('PO-70 arrives Mar 1.', MIA, '2026-12-22T22:00:00Z'),
  mail('PO-8 and PO-9 are cut. They arrive Feb 9.', MIA, '2026-12-22T19:00:00Z'),
  { messages: [{ id: 'old', subject: 'Re: PO-9', snippet: 'PO-9 arrives Jan 3.', sender: MIA, date: '2026-12-01T10:00:00Z' }] }];
const EDGE = (threads) => ({ 'silo-chat': { body: { answer: 'ok', queries_run: [] } }, 'silo-action-run': threads === null ? { status: 500, body: { ok: false, error: 'down' } } : { body: { ok: true, structured: { threads }, action: { id: 'dddddddd-0000-4000-8000-000000000001', title: 'Email PO-8 to Harbor Mill' } } } });
const ADDRESS = '/v2/today.html?canvas=beacon&board=' + D1;
const until = (page, fn, arg, ms) => page.waitForFunction(fn, arg, { timeout: ms || 8000 });
const group = (page, name) => page.$$eval(`[data-group="${name}"] li`, (es) => es.map((e) => e.querySelector('b').textContent + ' / ' + ['.tc-onyou-sum', '.tc-onyou-words span'].map((s) => e.querySelector(s)?.textContent).filter(Boolean).join(' · ') + ' [' + [...e.querySelectorAll('button')].map((b) => b.textContent) + ']'));
const calls = (page, table) => page.evaluate((t) => window.__QUERIES__.filter((q) => q.table === t).map((q) => q.args || q.rows || q.patch), table);
const act = async (page, name) => {
  const b = page.locator(`.tc-row-acts > button:has-text("${name}"), .tc-row-rest button:has-text("${name}")`).first();
  await b.waitFor({ state: 'attached' });
  if (!(await b.isVisible())) await page.click('.tc-row-acts [data-more]');
  await b.click();
};
const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(500); await page.screenshot({ path: `${SHOTS}/${name}.png` }); } };
const searches = (page) => page.evaluate(() => window.__EDGE_CALLS__.filter((c) => c.name === 'silo-action-run' && c.body.mode === 'call').map((c) => c.body));

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform, secureContext: true });
  const open = async (more, threads, rest) => {
    const page = await suite.open(ADDRESS, TABLES(more), { cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: RPC, edge: EDGE(threads), ...rest });
    await until(page, () => !!document.querySelector('[data-group="waits"] li'));
    return page;
  };
  try {
    const page = await open({}, THREADS);
    const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
    await until(page, () => /replied/.test((document.querySelector('[data-group="needs"]') || {}).innerText || ''));
    R.test('1, 2 and 3. what needs a person, what is waited on, what is finished', async () => {});
    await page.click('.tc-onyou-more');
    R.eq(JSON.stringify(await group(page, 'needs'), null, 1), JSON.stringify([
      'Harbor Mill replied about PO-9. / PO-8 and PO-9 are cut. They arrive Feb 9. [Set arrival date…,Give to…,Not now]',
      'Harbor Mill replied about PO-8. / PO-8 and PO-9 are cut. They arrive Feb 9. [Set arrival date…,Give to…,Not now]',
      'Harbor Mill replied. PO-7 arrives Jan 19, 2027. / Hi Jenny, PO-7 arrives Jan 19. Thanks, Mia [Update the date…,Give to…,Not now]',
      'Vendor 2 is not approved. / $20.00 [Approve…,Give to…,Not now]',
      'Vendor 4 is not approved. / $40.00 · Sam Reyes has Vendor 4 [Approve…,Give to…,Not now]'], null, 1), 'the answer stands for "no arrival date" too');
    R.eq(JSON.stringify(await group(page, 'waits'), null, 1), JSON.stringify([
      'Vendor 1: $10.00 to be paid / You approved it Dec 22 [Create a task…]',
      'Sam Reyes has Vendor 3 / Vendor 3 is not approved. You gave it Dec 22 [Take it back…]'], null, 1));
    R.eq(JSON.stringify(await group(page, 'done')), JSON.stringify(['PO-70 is Shipped / Bo Diaz, Dec 22 []']));
    await shot(page, 'follow');
    const asked = await searches(page);
    R.eq(asked.length, 3, 'one search a wait');
    const q = asked.find((b) => /PO-7"/.test(b.arguments.query));
    R.eq(JSON.stringify([q.connection_id, q.tool, q.arguments.query]), JSON.stringify([BOX, 'search_threads', 'from:(mia@harbor.example) "PO-7" after:1798048800'.replace('1798048800', String(Date.parse('2026-12-22T18:00:00Z') / 1000))]));
    const reads = await page.evaluate(() => window.__READS__);
    await page.click('#btnRefresh');
    await until(page, (n) => window.__READS__ > n, reads);
    await page.waitForTimeout(900);
    R.eq((await searches(page)).length, 3, 'read again, the mailbox is not searched again');
    R.has((await group(page, 'needs')).join(), 'Harbor Mill replied. PO-7', 'and the answer is still there');

    R.eq(await page.locator('.tc-onyou-unread').count(), 0, 'read: nothing to say about reading');

    R.test('3. the answer opens the date', async () => {});
    await page.click('[data-group="needs"] li:nth-child(3) button');
    await page.waitForSelector('.tc-review input[type=date]');
    R.eq(await page.$eval('.tc-review input[type=date]', (e) => e.value), '2027-01-19');
    const review = await page.$eval('.tc-review', (e) => e.innerText);
    R.ok('what was, what the vendor wrote, and the email', review.includes('2027-01-05') && review.includes('PO-7 arrives Jan 19') && review.includes('Open the email'), review);
    R.eq((await calls(page, 'rpc:beacon_save_po_arrival')).length, 0, 'nothing saved before the press');
    await shot(page, 'follow-reply');
    await page.click('[data-group="needs"] li:nth-child(2) button');
    await until(page, () => /PO-8/.test((document.querySelector('.tc-row-detail .tc-rec') || {}).innerText || '') && !!document.querySelector('.tc-review input[type=date]'));
    R.eq(await page.$eval('.tc-review input[type=date]', (e) => e.value), '', 'two orders in one email: the date is the person\'s to give');

    R.test('2. set aside, and brought back', async () => {});
    const all = (await group(page, 'needs')).length;
    await page.click('[data-group="needs"] li:nth-child(3) button:has-text("Not now")');
    R.eq((await group(page, 'needs')).length, all - 1);
    await page.click('.tc-onyou button:has-text("Show 1 set aside")');
    R.eq((await group(page, 'needs')).length, all);

    R.test('5. who is on it', async () => {});
    await page.click('[data-group="waits"] li:nth-child(2) button');
    await page.waitForSelector('.tc-review select');
    R.eq(await page.$eval('.tc-review select', (e) => e.selectedOptions[0].text), 'Jenny Okafor (you)', 'taking it back');
    R.has(await page.$eval('.tc-row-with', (e) => e.innerText), 'With Sam Reyes');
    await page.click('.dw[data-widget-id="T2"] .tc-row-open[data-record-key="PO-7"]');
    await until(page, () => /PO-7/.test((document.querySelector('.tc-row-detail .tc-rec') || {}).innerText || '') && !!document.querySelector('.tc-row-acts [data-more]'));
    await act(page, 'Give to…');
    await page.waitForSelector('.tc-review select');
    R.eq(await page.$$eval('.tc-review option', (e) => e.map((x) => x.text).join('|')), 'Nobody|Bo Diaz|Jenny Okafor (you)', 'only people who can open the PO');
    await page.selectOption('.tc-review select', { label: 'Bo Diaz' });
    await page.click('.tc-review .bcn-btn--primary');
    await until(page, () => /With Bo Diaz/.test((document.querySelector('.tc-row-detail') || {}).innerText || ''));
    R.eq(JSON.stringify(await calls(page, 'rpc:beacon_assign_po')), JSON.stringify([{ p_id: poId(1), p_reviewed_to: null, p_to: BOSS }]));

    R.test('6. the next ones', async () => {});
    await page.click('[data-group="needs"] button:has-text("Approve…")');
    await page.waitForSelector('.tc-review:has-text("Approve Vendor 2")');
    await page.click('.tc-review .bcn-btn--primary');
    await page.click('.tc-review-outcome button:has-text("Get the next ones ready for me")');
    await page.waitForSelector('.tc-review button:has-text("Start")');
    R.has(await page.$eval('.tc-review', (e) => e.innerText), 'Tell me when a bill goes past due without approval.');
    R.eq((await calls(page, 'rpc:silo_today_watch_start')).length, 0, 'nothing starts before the press');
    await shot(page, 'follow-next');
    await page.click('.tc-review button:has-text("Start")');
    await until(page, () => /watching for the next ones/.test((document.querySelector('.tc-row-detail') || {}).innerText || ''));
    R.eq(JSON.stringify(await calls(page, 'rpc:silo_today_watch_start')), JSON.stringify([{ p_offer: 'ap.late' }]));
    R.eq(errors.length, 0, 'no page errors: ' + errors.join(' | '));
    await page.close();

    const approve = async (p) => {
      await p.click('[data-group="needs"] button:has-text("Approve…")');
      await p.waitForSelector('.tc-review:has-text("Approve Vendor 2")');
      await p.click('.tc-review .bcn-btn--primary');
      await until(p, () => /is approved for payment/.test((document.querySelector('.tc-row-detail') || {}).innerText || ''));
      return p.locator('button:has-text("Get the next ones")').count();
    };
    R.test('4, 6 and 7. no mailbox; it already runs; ask again', async () => {});
    const none = await open({ silo_mcp_connections_v: [box({ is_mine: false }), box({ tool_allowlist: ['send_message'] })],
      silo_today_checks: [{ check_key: 'ap.late.w1', area_key: 'cash', title: 'Past due', slot: 1, active: true, query: 'select NOTHING' }] }, THREADS);
    await none.waitForTimeout(900);
    R.eq((await searches(none)).length, 0, 'only the person\'s own mailbox, and only where searching is allowed');
    R.has((await group(none, 'waits')).join(), 'Harbor Mill to answer about PO-7');
    R.has((await group(none, 'needs')).join() + (await none.click('.tc-onyou-more').then(() => group(none, 'needs'))).join(), 'Harbor Mill to answer about PO-8 / You emailed Dec 17, no arrival date since [Ask again…', 'nobody answered for days: it is back');
    R.eq(await approve(none), 0, 'the next ones are not offered twice');
    await none.click('[data-group="needs"] li:has-text("PO-8") button:has-text("Ask again…")');
    await until(none, () => window.__EDGE_CALLS__.some((c) => c.name === 'silo-action-run'));
    await until(none, () => /Email PO-8 to Harbor Mill/.test((document.querySelector('.tc-row-acts') || {}).innerText || ''));
    R.eq(await none.evaluate(() => window.__EDGE_CALLS__.filter((c) => c.name === 'silo-action-run').map((c) => c.body.mode).join()), 'draft', 'prepared on SILO\'s card, not sent');
    await none.close();

    const down = await open({ entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'member' }] }, null);
    await down.waitForTimeout(900);
    R.eq((await searches(down)).length, 3);
    R.has((await group(down, 'waits')).join(), 'Harbor Mill to answer about PO-7', 'a mailbox that fails says nothing');
    R.eq(await approve(down), 0, 'nor offered to someone who may not start one');
    await down.close();

    const old = await open({}, THREADS.slice(-1));
    await old.waitForTimeout(900);
    R.ok('what they wrote before SILO asked is not the answer', !(await group(old, 'needs')).join().includes('replied'));
    await old.close();

    const T = TABLES(); T.silo_record_types[0].waiting_query = 'select BROKEN {{company}} any({{keys}})';
    const part = await open({ silo_record_types: T.silo_record_types }, []);
    R.has((await group(part, 'needs')).join(), 'Vendor 2 is not approved.', 'a read that failed hides nothing else');
    R.has((await group(part, 'waits')).join(), 'PO-7');
    R.eq(await part.$eval('.tc-onyou-unread', (e) => e.innerText), 'Some of what SILO is following up could not be read.', 'and says it was not read');
    await part.close();

    const other = await open({ po_headers: [...TABLES().po_headers, { id: poId(9), company_entity_id: CO.id, po_name: 'Fall Tees', expected_arrival_date: null }] },
      [mail('Fall Tees arrives Jan 19.', MIA, '2026-12-22T20:00:00Z', 'Re: PO-7')]);
    await until(other, () => /replied/.test((document.querySelector('[data-group="needs"]') || {}).innerText || ''));
    R.has((await group(other, 'needs'))[0], 'Harbor Mill replied about PO-7. / Fall Tees arrives Jan 19. [Set arrival date…', 'an order that is not on this board: no date is offered for PO-7');
    await other.close();

    T.silo_record_types[0].waiting_query = 'select MANY {{company}} any({{keys}})';
    const many = await open({ silo_record_types: T.silo_record_types }, []);
    R.eq(await many.$eval('[data-group="waits"]', (e) => e.previousElementSibling.innerText.replace(/\s+/g, ' ').trim()), 'SILO is following up 7', 'all of them are counted');
    R.eq((await group(many, 'waits')).length, 6);
    await many.click('.tc-onyou button:has-text("1 more")');
    R.eq((await group(many, 'waits')).length, 7, 'and reachable');
    await many.close();

    R.test('9. named by its number', async () => {});
    const rows = TABLES().po_headers;
    const ask = await open({ po_headers: rows }, []);
    const tell = async (t) => { await ask.fill('.tc-cmd input', t); await ask.press('.tc-cmd input', 'Enter'); await ask.waitForTimeout(350); };
    const trying = () => ask.$eval('[data-what-if]', (e) => e.innerText).catch(() => '');
    await tell('Push 7 po a week more');
    R.has(await trying(), 'PO-7 Jan 5, 2027 → Jan 12, 2027');
    await tell('push 7 a week');
    R.has(await trying(), 'Jan 19, 2027', 'and again from where it is now');
    await tell('push po 70 to Jan 7');
    R.has(await trying(), 'PO-70 Feb 1, 2027 → Jan 7, 2027');
    await ask.click('[data-what-if] button:has-text("Save 2 dates")');
    await until(ask, () => /2 dates saved/.test((document.querySelector('[data-what-if]') || {}).innerText || ''));
    const saves = JSON.stringify(await ask.evaluate(() => window.__QUERIES__.filter((q) => /po_arrival/.test(q.table) || (q.table === 'po_headers' && q._op === 'update'))));
    R.ok('both reach the PO', saves.includes('2027-01-19') && saves.includes('2027-01-07'), saves);
    R.eq(await ask.locator('[data-what-if] .tc-review-foot:not([hidden])').count(), 0, 'one press: the bar already said what it saves');
    await ask.click('[data-what-if] button:has-text("Close")');
    await tell('push 70 to Feb 20');
    await ask.click('.dw[data-widget-id="T2"] .tc-row-open[data-record-key="PO-70"]');
    await until(ask, () => /PO-70/.test((document.querySelector('.tc-row-detail .tc-rec') || {}).innerText || '') && !!document.querySelector('.tc-row-acts [data-more]'));
    await act(ask, 'Arrival date…');
    R.eq(await ask.$eval('.tc-review input[type=date]', (e) => e.value), '2027-02-20', 'the form opens on the date that was pushed');
    await ask.click('.tc-row-review .bcn-btn--primary');
    await until(ask, () => /arrives Feb 20, 2027/.test((document.querySelector('.tc-row-detail') || {}).innerText || ''));
    R.eq(await ask.locator('[data-what-if]').count(), 0, 'and once saved there is nothing left to save');
    await tell('push 9 a week');
    await ask.waitForSelector('.tc-review input[type=date]');
    R.has(await ask.$eval('.tc-row-detail .tc-rec', (e) => e.innerText), 'PO-9');
    R.has(await ask.$eval('#status', (e) => e.innerText), 'PO-9 has no date yet');
    R.eq(await ask.$eval('.tc-review input[type=date]', (e) => e.value), '');
    R.eq(await ask.evaluate(() => window.__EDGE_CALLS__.filter((c) => c.name === 'silo-chat').length), 0, 'none of it asked the model');
    await ask.close();
    R.test('10. a task and its reason', async () => {});
    const tasks = await open({ launch_tasks: [['t1', 'PO-9 has no arrival date', 'PO-9'], ['t2', 'Another one', 'PO-8']].map(([id, task_title, po]) => ({ id, company_entity_id: CO.id, task_title, notes: 'Purchase order: ' + po, status: 'open', assigned_to_user_id: MATE })) }, []);
    await tasks.click('.dw[data-widget-id="T2"] .tc-row-open[data-record-key="PO-9"]');
    await tasks.waitForSelector('.tc-row-task');
    R.eq(JSON.stringify(await tasks.$$eval('.tc-row-task', (e) => e.map((x) => x.innerText.replace(/\s+/g, ' ').trim()))), JSON.stringify(['Open task: PO-9 has no arrival date · Sam Reyes Mark it done']));
    await act(tasks, 'Create a task…');
    await tasks.waitForSelector('.tc-review select');
    R.eq(await tasks.$eval('.tc-review input:not([type=date])', (e) => e.value), 'PO-9 has no arrival date', 'it says why');
    await shot(tasks, 'follow-task');
    const finished = () => tasks.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'launch_tasks' && q._op === 'update'));
    await tasks.evaluate(() => { window.__OFF__ = ['field_task_complete']; });
    await tasks.click('.tc-row-task button');
    await until(tasks, () => /turned off/.test(document.querySelector('#status').innerText));
    R.eq((await finished()).length, 0);
    await tasks.evaluate(() => { window.__OFF__ = []; });
    await tasks.click('.tc-row-task button');
    await until(tasks, () => /Task done: PO-9/.test(document.querySelector('.tc-row-task').innerText));
    R.ok('done, and by whom', /"status":"done"/.test(JSON.stringify(await finished())) && JSON.stringify(await finished()).includes(USER), JSON.stringify(await finished()));
    await tasks.close();
    const twins = await open({ po_headers: rows }, [], { rpc: { ...RPC, chat_run_readonly_query: new Function('args', 'return (' + RPC.chat_run_readonly_query.toString().split("'PO-70'").join("'B-7'") + ')(args)') } });
    await twins.fill('.tc-cmd input', 'push 7 a week'); await twins.press('.tc-cmd input', 'Enter');
    await until(twins, () => window.__EDGE_CALLS__.some((c) => c.name === 'silo-chat'));
    R.eq(await twins.locator('[data-what-if]').count(), 0, 'two with that number: nothing is guessed');
    await twins.close();

    R.test('11. a wait names a step from the catalog, and opens it on its record', async () => {});
    const pays = TABLES().silo_record_types.map((t) => (t.record_type === 'bill' ? { ...t, waiting_query: 'select PAYS {{company}} any({{keys}})' } : t));
    const pay = await open({ silo_record_types: pays, silo_action_capabilities: [{ capability: 'send_away', label: 'Send it away', catalog_state: 'canvas', active: false, service_kind: 'edge', service_ref: 'send-away', page_href: null,
      inputs: { type: 'object', 'x-silo-edge': true, required: ['r'], properties: { r: { type: 'string', title: 'Bill', 'x-record': { table: 'payment_requests', column: 'r', find_by: 'invoice_number' } } } } }] }, THREADS);
    R.eq((await group(pay, 'waits'))[0], 'Vendor 1 to be paid / You approved it [Send it away]');
    await pay.click('[data-group="waits"] li button');
    await until(pay, () => { const b = document.querySelector('.tc-row-review .tc-review .bcn-btn--primary'); return b && !b.disabled && b.textContent === 'Send it away'; });
    R.has(await pay.$eval('.tc-row-review .tc-review', (e) => e.innerText), 'INV-1', 'nothing is sent, its review is open');
    R.eq(await pay.$eval('.tc-row-acts > button', (e) => e.textContent), 'Send it away', 'what it is waiting for leads the row');
    await pay.close();

    R.test('8. a phone and dark', async () => {});
    for (const [name, viewport, dark] of [['phone', { width: 390, height: 844 }, false], ['dark', { width: 1440, height: 900 }, true]]) {
      const p = await open({}, THREADS);
      await p.setViewportSize(viewport);
      if (dark) await p.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
      await until(p, () => /replied/.test(document.querySelector('.tc-onyou').innerText));
      R.eq(await p.evaluate(() => { const s = document.querySelector('.tc-onyou'); return s.scrollWidth <= s.clientWidth + 1; }), true, name + ' fits');
      await shot(p, 'follow-' + name);
      await p.close();
    }
  } catch (error) { R.ok('no error stopped the suite', false, String((error && error.stack) || error)); }
  finally { await suite.close(); }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
