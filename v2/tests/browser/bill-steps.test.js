/* /v2/today.html?canvas=beacon — a vendor's invoice from its email to the edge
 * of bill pay (bill-steps.mjs). Plan: https://claude.ai/artifact/UiKX8RD1pWYF2fENMD7WZM
 *
 *   1. where a bill stands: approved is not sent, sent is not paid
 *   2. an email no bill matches: the bill is added from the file a person chooses,
 *      sent to AP by their press, and the row is about it from then on
 *   3. two it could be: nothing is added until they are neither
 *   4. it is approved where it always was, and the line follows
 *   5. the receipt shows the address and the file, and nothing is ever sent
 *   6. switched off nothing of it is there; it fits a phone
 */
'use strict';
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');
const R = createReporter('bill-steps');
const SHOTS = process.env.V2_SHOT_DIR, MUT = process.env.BILL_STEPS_MUTATION || '';
const S = 'bill-steps.mjs', L = 'record-links.mjs', T = 'today-canvas.js', P = 'payment-request2.js', W = 'board-work.mjs';
const MUTATIONS = {
  // Approved is taken for sent.
  approvedissent: [S, "done: state === 'sent' };", "done: w === 'approved' };"],
  // A bill that is not approved has a receipt.
  anyreceipt: [S, "=== 'approved' && bill.completed !== true", "!== 'paid' && bill.completed !== true"],
  // One already sent has one again.
  sentagain: [S, "&& bill.sent.state === 'no'", ''],
  // Only one provider's own mark counts as sent.
  onlymark: [S, "if (mine.length || text(bill.melio_forwarded_at) || (c && c.state === 'sent'))", 'if (text(bill.melio_forwarded_at))'],
  // A send nobody heard back from is taken for none.
  sendingisno: [S, "return c ? { state: 'unconfirmed', at: text(c.claimed_at) } : ", 'return '],
  // Whether it went could not be read, and it says it did not.
  unreadisno: [S, "if (admin.error || whose.error || log.error || claim.error) throw Error('Bill pay could not be read');", ''],
  // Nothing found is "not sent" also for one who may not see the log.
  blindisno: [S, "sees === true ? 'no' : 'unseen'", "'no'"],
  // Who raised a bill, or has it, sees nothing of it either.
  ownunseen: [S, "admin.data === true || own.has(b.id)", 'admin.data === true'],
  // The row is closed while its bill is on its way, and never has it.
  latelost: [L, "if (row && !(row._pick || {}).bill) p.pick('bill', id);", ''],
  // It says it was sent.
  saysent: [S, "'Not sent');", "'Sent');"],
  // The receipt is drawn from what the row said a while ago.
  oldreceipt: [S, 'if (!receiptFor(bill)) {', 'if (false) {'],
  // The bill above the receipt keeps what the row said a while ago.
  oldline: [S, 'seen(bill, () => { if (host._turn === mine) host.replaceChildren(card); });', 'host.replaceChildren(card);'],
  // The receipt shows before the bill above it says the same.
  earlycard: [S, 'seen(bill, () => {', 'host.replaceChildren(card); seen(bill, () => {'],
  // One closed while it waited opens by itself.
  reopens: [S, 'if (host._turn === mine) host.replaceChildren(card);', 'host.replaceChildren(card);'],
  // It is still said to agree on an amount that has changed.
  oldwhy: [L, 's.why.textContent = reason(x);', ';'],
  // One that agrees on nothing any more stays the email's bill.
  oldmatch: [L, 'if (!x.own && !x.by.length)', 'if (false)'],
  // What it was matched by is not worked out again.
  oldsigns: [L, 'if (by && !f.own) f.by = by;', ''],
  // One a person chose is found as well, and that one keeps the old amount.
  oldtwin: [L, 'for (const f of [x, ...p.found.linked, ...p.found.possible])', 'for (const f of [x])'],
  // A receipt that is gone, read before the change, writes over it.
  lateseen: [L, ' || s.steps !== node', ''],
  // The read that lands last counts, not the last one asked.
  lateread: [L, 'if (s.reading !== mine) return;', ''],
  // A receipt goes ahead of a read still on its way.
  aheadseen: [L, 'if (s.reading) s.held', 'if (false) s.held'],
  // Where that read fails, what the receipt says is lost.
  heldlost: [L, 'if (held) held(); ', ''],
  // Every email offers to add a bill.
  everyemail: [L, '!o.steps.fits(saidBy(row, p.columns()))', 'false'],
  // Two it could be do not stop it.
  nostop: [L, 'possible.length && !p.none', 'false'],
  // A row that has its bill offers another.
  second: [L, "(p.adding || !done.some((x) => typeOf(x.rec) === 'bill'))", '(true)'],
  // The new bill is not put on its row.
  unlinked: [L, '        pick(p, { id }, true);\n', ''],
  // A form being filled in goes when the row is drawn again.
  formlost: [L, '    if (p.adding) { box.append(p.adding.node); return; }\n', ''],
  // Its file did not follow, and the form that says so is taken away.
  filelost: [L, 'if (filesComplete) { p.adding', 'if (true) { p.adding'],
  // The line stays where it was when the bill moves on.
  staleline: [W, '    if (at.told) at.told();\n', ''],
  // Nobody hears that AP has it.
  unheard: [P, '      options.onSubmitted?.({ id: result.requestId, filesComplete: result.filesComplete });\n', ''],
  // A build with no money actions still files a bill.
  moneyadds: [L, "(!o.adds || o.adds()) && ", ''],
  // Allowed again, the open row goes on without it.
  moneyback: ['silo-builds.mjs', 'if (off !== !!st.moneyOff && records) records.left();', 'if (off && !st.moneyOff && records) records.left();'],
  // It is there for every company.
  everyone: [T, "S.on.invoices = S.on.links && on('invoice_workflow');", 'S.on.invoices = true;'],
};
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }
const V2 = path.join(__dirname, '../..');
for (const [name, [file, from]] of Object.entries(MUTATIONS)) if (!fs.readFileSync(path.join(V2, file), 'utf8').includes(from)) { console.error(`mutation ${name}: pattern missing in ${file}`); process.exit(3); }
const transform = (rel, source) => (MUT && rel.endsWith('/' + MUTATIONS[MUT][0]) ? source.split(MUTATIONS[MUT][1]).join(MUTATIONS[MUT][2]) : source);

const USER = 'test-user', CO = { id: '11111111-1111-4111-8111-111111111111', title: 'Acme', entity_key: 'acme' };
const id = (n) => `bbbbbbbb-0000-4000-8000-00000000000${n}`, BUILD = '44444444-4444-4444-8444-444444444441';
const bill = (n, invoice_number, vendor_name, amount_due, more) => ({ id: id(n), company_entity_id: CO.id, invoice_number, vendor_name, amount_due, due_date: '2027-01-0' + n, workflow_status: 'new', completed: false, assigned_to: null, internal_po_number: null, melio_forwarded_at: null, ...more });
const COLS = [{ name: 'Subject', type: 'text', field: 'subject' }, { name: 'From', type: 'text', field: 'from' }];
const mail = (k, Subject, From, _full) => ({ _key: k, _source: 'C1', Subject, From, _full });
const ROWS = [mail('a', 'Invoice 7001', 'Harbor Mill <ap@harbormill.example>', 'Attached is invoice 7001 for $640.15.'), mail('b', 'Second notice: invoice 1042', 'Beam Packaging <billing@beam.example>', 'Invoice 1042 is due.'),
  mail('c', 'Lunch Tuesday?', 'Dana <dana@gmail.com>', 'Tacos at noon?'), mail('d', 'Invoice 55', 'Quiet Dye House <ap@quiet.example>', 'Invoice 55 for $50.00, thank you.')];
const FACTS = 'select FACTS {{company}} {{record}}';
const tables = (meta = { email_links: 'on', invoice_workflow: 'on' }) => ({
  entities: [{ id: CO.id, title: 'Acme', entity_key: 'acme', meta }], profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }], company_settings: [{ company_entity_id: CO.id, logo_url: null, default_currency: 'USD' }],
  ...Object.fromEntries('silo_today_checks silo_board_areas silo_today_record_sources silo_today_watch_offers silo_today_watch_mutes silo_today_kept silo_chat_saved_reports silo_chat_responses report_email_schedules supported_business_timezones silo_build_versions dashboard_filter_views beacon_chats launch_tasks payment_request_activity payment_request_files payment_request_vendor_suggestions beacon_review_schedules silo_routines factories locations po_headers team_directory'.split(' ').map((t) => [t, []])),
  silo_action_capabilities: [{ capability: 'forward_bills', active: false, catalog_state: 'canvas', label: 'Send to bill pay', service_kind: 'edge', service_ref: 'payment_requests', inputs: { 'x-facts': FACTS } }],
  silo_record_types: [{ record_type: 'bill', company_entity_id: null, label: 'Bill', target_table: 'payment_requests', active: true, key_columns: [], alias_columns: [], alias_query: null, row_actions: ['approve_payment_request'], card_query: 'select CARD_bill {{company}} {{keys}}' }],
  payment_requests: [bill(2, '1042', 'Beam Packaging', 2310), bill(3, '1042', 'Beam Packaging', 1180), bill(5, '55', 'Quiet Dye House', 50)],
  silo_builds: [{ id: BUILD, title: 'Vendor emails', company_entity_id: CO.id, created_by: USER, version: 3, shared: false, updated_at: new Date().toISOString(), schedule: null, notify: null, rows: ROWS,
    spec: { kind: 'tracker', sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', tool: 'search_threads', arguments: { query: 'newer_than:2d' } }],
      blocks: [{ type: 'grid', title: 'Vendor emails', source: 'C1', key: 'id', detail: { tool: 'get_thread', argument: 'threadId', text: 'text' }, columns: COLS }] } }],
});
const RPC = { chat_run_readonly_query: (a) => { const q = String((a && a.query) || ''), key = (/[0-9a-f]{8}-[0-9a-f-]{27}'?(?:::uuid)?\s*\)?$/.exec(q.trim()) || [''])[0].slice(0, 36);
    if (q.includes('FACTS')) return [{ label: 'To', value: 'bills@acme.example', expected: {}, place: 1 }, { label: 'File', value: 'invoice-55.pdf', expected: {}, place: 2 }];
    if (!q.includes('CARD_bill')) return [];
    return window.__FIXTURE_TABLES__.payment_requests.filter((b) => q.includes(b.id)).map((b) => ({ key: b.id, name: b.invoice_number || key, facts: [{ text: 'the bill itself' }] })); },
  silo_business_timezone: () => 'America/Los_Angeles', is_admin_user: () => window.__ADMIN__ !== false, silo_operation_on_for_me: () => true, silo_operation_catalog: () => [], silo_findings_state: () => ({ on: false, live: false, covers: [], unread: [] }), silo_today_desk: () => ({ areas: [], suggest: [], used: 0, per_day: 3 }) };
const until = (page, fn, arg, ms) => page.waitForFunction(fn, arg, { timeout: ms || 8000 }).then(() => true, () => false);
const settled = (page) => until(page, () => { const e = document.querySelector('[data-row-links]'); return !!e && e.childNodes.length > 0 && !/Looking/.test(e.innerText); });
const openRow = async (page, k) => { await page.click(`tr[data-row="${k}"] [data-row-open]`); await settled(page); };
const side = (page) => page.$eval('[data-row-links]', (e) => e.innerText.replace(/\s+/g, ' ')).catch(() => '');
const steps = (page) => page.$$eval('[data-step]', (es) => es.map((e) => e.textContent + (e.className ? '+' : '-')).join('|'));
const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(500); await page.screenshot({ path: `${SHOTS}/${name}.png` }); } };
const PDF = { name: 'invoice-7001.csv', mimeType: 'text/csv', buffer: Buffer.from('Invoice 7001') };

(async () => {
  R.test('1. where a bill stands', () => {});
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bill-steps-'));
  for (const f of [S, L, 'silo-build-core.mjs']) fs.writeFileSync(path.join(dir, f), transform('/' + f, fs.readFileSync(path.join(V2, f), 'utf8')));
  const M = await import(pathToFileURL(path.join(dir, S)).href), gone = (b, log, claim) => M.sentBy({ id: 1, ...b }, (log || []).map((a) => ({ payment_request_id: 1, ...a })), (claim || []).map((c) => ({ payment_request_id: 1, ...c })), true), stands = (b, log, claim) => M.standing({ ...b, sent: gone(b, log, claim) }).map((s) => s.words + (s.done ? '+' : '-')).join('|');
  R.eq(stands({ workflow_status: 'new' }), 'Submitted+|Waiting for approval-|Not sent to bill pay-');
  R.eq(stands({ workflow_status: 'needs_info' }), 'Submitted+|Needs information-|Not sent to bill pay-');
  R.eq(stands({ workflow_status: 'approved' }), 'Submitted+|Approved+|Not sent to bill pay-', 'approved is not sent');
  R.eq(stands({ workflow_status: 'approved', melio_forwarded_at: '2026-12-24T19:00:00Z' }), 'Submitted+|Approved+|Sent to bill pay Dec 24, 2026+', 'sent is not paid');
  R.eq(stands({ workflow_status: 'paid' }), 'Submitted+|Approved+|Not sent to bill pay-|Marked paid+', 'paid some other way is not sent');
  R.eq(stands({ workflow_status: 'rejected', completed: true }), 'Submitted+|Rejected+');
  const was = { workflow_status: 'approved' }, noon = '2026-12-24T19:00:00Z';
  for (const [log, claim] of [[[{ activity_type: 'forwarded_to_bill_pay', created_at: noon }]], [[{ activity_type: 'forwarded_to_melio', created_at: noon }]], [[], [{ state: 'sent', sent_at: noon }]]]) R.eq(stands(was, log, claim), 'Submitted+|Approved+|Sent to bill pay Dec 24, 2026+', 'whichever way that was kept');
  R.eq(stands(was, [], [{ state: 'sending', claimed_at: noon }]), 'Submitted+|Approved+|Bill pay not confirmed Dec 24, 2026-', 'neither sent nor not');
  R.eq(stands(was, [{ activity_type: 'comment', created_at: noon }, { activity_type: 'forwarded_to_bill_pay', created_at: noon, payment_request_id: 2 }]), 'Submitted+|Approved+|Not sent to bill pay-', 'another bill, or another entry, says nothing');
  const may = (b, claim) => { const x = { workflow_status: 'approved', completed: false, ...b }; return M.receiptFor({ ...x, sent: gone(x, [], claim) }); };
  R.eq([may({}, [{ state: 'sending' }]), may({}, [{ state: 'sent' }])].join(), 'false,false');
  R.eq([may({}), may({ workflow_status: 'new' }), may({ workflow_status: 'paid' }), may({ completed: true }), may({ melio_forwarded_at: 'x' })].join(), 'true,false,false,false,false', 'a receipt only for one approved and not gone');
  R.eq(['Invoice attached', 'Your bill', '#7001', 'Lunch', 'Order 7001'].map((words) => M.aboutInvoice({ words })).join(), 'true,true,true,false,false');

  const suite = await startSuite({ viewport: { width: 1440, height: 1000 }, transform, secureContext: true });
  const opts = { cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: RPC, edge: {} };
  const open = async (t) => {
    const p = await suite.open('/v2/today.html?canvas=beacon&build=' + BUILD, t, opts); await until(p, () => document.querySelector('[data-canvas-build] tr[data-row="a"]'));
    // What is inserted is there to be read, as in the database.
    await p.evaluate(() => { const q = window.__QUERIES__, push = q.push.bind(q); q.push = (x) => {
      if (x._op === 'insert' && x.table === 'payment_requests' && !(window.__FAIL_WRITES__ || []).some((f) => f.table === x.table && f.times > 0)) window.__FIXTURE_TABLES__.payment_requests = [...window.__FIXTURE_TABLES__.payment_requests, { completed: false, melio_forwarded_at: null, ...x.rows }];
      return push(x); }; });
    return p;
  };
  const inserted = (page, t) => page.evaluate((x) => window.__QUERIES__.filter((q) => q._op === 'insert' && q.table === x).map((q) => q.rows), t);
  const sends = (page) => page.evaluate(() => [...(window.__EDGE_CALLS__ || []), ...(window.__INVOKES__ || [])].filter((c) => /forward/.test(JSON.stringify(c))).length);
  const fillIn = async (page, v) => {
    const f = page.locator('[data-bill-add]'); await f.locator('input[type=file]').waitFor({ state: 'attached' });
    await f.locator('[id$=dropzone]').waitFor({ state: 'visible' }); await f.locator('input[type=file]').setInputFiles(PDF);
    for (const [k, x] of Object.entries(v)) await f.locator(`input[name=${k}]`).fill(x);
    await f.locator('select[name=request_type]').selectOption('invoice_vendor_payment');
    return f;
  };
  try {
    const page = await open(tables()), errors = []; page.on('pageerror', (e) => errors.push(String(e)));
    R.test('2. added from the file a person chooses', () => {});
    await openRow(page, 'a');
    R.ok('no bill matches, and it can be added', /No bill or PO matches/.test(await side(page)) && await page.locator('[data-bill-add-open]').count() === 1, await side(page));
    await shot(page, 'none');
    await page.click('[data-bill-add-open]');
    const f = await fillIn(page, { vendor_name: 'Harbor Mill', amount_due: '640.15', invoice_number: '7001', due_date: '2027-01-15' });
    await shot(page, 'adding');
    // Drawn again under the person's hands: a finder opened, the row read again.
    await page.evaluate(() => { window.__FIXTURE_TABLES__.silo_builds[0].rows[0]._full += ' Thanks.'; });
    R.eq((await inserted(page, 'payment_requests')).length, 0, 'nothing is with AP yet');
    await f.locator('input[id$=reviewed]').check(); await f.getByRole('button', { name: 'Submit to AP' }).click();
    R.ok('it is the row\'s bill', await until(page, () => /Chosen by you/.test((document.querySelector('[data-row-links]') || {}).innerText || '')), await side(page));
    const [made] = await inserted(page, 'payment_requests');
    R.eq([made && made.vendor_name, made && made.amount_due, made && made.workflow_status, made && made.created_by, (await inserted(page, 'payment_requests')).length, (await inserted(page, 'payment_request_files')).length].join(), `Harbor Mill,640.15,new,${USER},1,1`, 'one bill, theirs, with its file');
    R.eq(await steps(page), 'Submitted+|Waiting for approval-|Not sent to bill pay-');
    R.eq(await page.locator('[data-bill-add], [data-bill-add-open], [data-bill-receipt-open]').count(), 0, 'the form is done, and no receipt before it is approved');
    R.ok('and stays so', await until(page, (b) => window.__QUERIES__.some((q) => q.table === 'silo_builds' && q._op === 'update' && JSON.stringify(q.patch || q.rows || q).includes(b)), made && made.id));
    await shot(page, 'submitted');

    R.test('3. two it could be', () => {});
    await page.click('[data-side-close]'); await openRow(page, 'b');
    R.eq([await page.locator('[data-bill-add-open]').count(), await page.locator('[data-bill-none]').count()].join(), '0,1', 'it stops there');
    await shot(page, 'stopped');
    await page.click('[data-bill-none]'); R.eq(await page.locator('[data-bill-add-open]').count(), 1, 'until they are neither');
    await page.click('[data-side-close]'); await openRow(page, 'c');
    R.eq(await page.locator('[data-bill-add-open], [data-bill-none]').count(), 0, 'nothing on an email about no invoice');

    R.test('4. approved where it always was', () => {});
    await page.click('[data-side-close]'); await openRow(page, 'd');
    R.eq([await steps(page), await page.locator('[data-bill-add-open]').count()].join(), 'Submitted+|Waiting for approval-|Not sent to bill pay-,0', 'the one it has is enough');
    await page.click('[data-link-open]'); await until(page, () => !!document.querySelector('.rl-open .tc-bill'));
    await page.locator('.rl-open').getByRole('button', { name: /^Approve/ }).first().click();
    await shot(page, 'approving');
    await page.evaluate((b) => { window.__APPROVES__ = b; }, id(5));
    R.ok('the line follows', await (async () => {
      const press = page.locator('.rl-open').getByRole('button', { name: /^Approve/ }).last();
      await page.evaluate((b) => { window.__FIXTURE_TABLES__.payment_requests = window.__FIXTURE_TABLES__.payment_requests.map((x) => (x.id === b ? { ...x, workflow_status: 'approved' } : x)); }, id(5));
      if (await press.count()) await press.click().catch(() => {});
      return until(page, () => /Approved/.test(document.querySelector('[data-step="approval"]')?.textContent || ''));
    })(), await steps(page));
    R.ok('with the bill still open under it', await page.locator('.rl-open .tc-row-detail').count() === 1);

    R.test('5. the receipt', () => {});
    await page.click('[data-bill-receipt-open]'); await until(page, () => !!document.querySelector('[data-bill-receipt]'));
    const said = (await page.$eval('[data-bill-receipt]', (e) => e.innerText)).replace(/\s+/g, ' ');
    R.eq(said, 'Bill pay receipt Not sent To bills@acme.example File invoice-55.pdf Vendor Quiet Dye House Invoice 55 Amount $50.00 Due Jan 5, 2027', 'the address, the file and the bill, not sent');
    await shot(page, 'receipt');
    await page.click('[data-bill-receipt-open]'); R.eq(await page.locator('[data-bill-receipt]').count(), 0, 'closed again');
    // AP changes it after the row was read: the receipt and the bill above it say the same.
    const now = (more) => page.evaluate(([b, m]) => { const f = window.__FIXTURE_TABLES__; f.payment_requests = f.payment_requests.map((x) => (x.id === b ? { ...x, ...m } : x)); }, [id(5), more]);
    const above = () => page.evaluate(() => { const t = (q) => [...document.querySelectorAll('[data-row-links] ' + q)].map((e) => e.innerText.replace(/\s+/g, ' ')).join('/'); return [t('[data-link-why]'), t('.rl-facts'), t('[data-bill-receipt] dd').split('/')[4] || ''].join(' | '); });
    const marks = () => page.$$eval('[data-canvas-build] mark', (es) => es.map((e) => e.textContent).join());
    R.eq([await above(), await marks()].join(' | '), 'Number, vendor and amount verified | $50.00 · due Jan 5, 2027 |  | 55,$50.00', 'before');
    await now({ amount_due: 75 }); await page.click('[data-bill-receipt-open]'); await until(page, () => !!document.querySelector('[data-bill-receipt]'));
    R.eq([await above(), await marks()].join(' | '), 'Number and vendor verified | $75.00 · due Jan 5, 2027 | $75.00 | 55', 'the bill above has the amount just read, and is no longer matched by the old one');
    await shot(page, 'receipt-changed');
    await page.click('[data-bill-receipt-open]'); await now({ vendor_name: 'Someone Else' }); await page.click('[data-bill-receipt-open]');
    R.ok('a bill the email no longer agrees with is not its bill', await until(page, () => /1 possible bill, none chosen/.test(document.querySelector('[data-row-links]')?.innerText || '')) && await page.locator('[data-bill-receipt], [data-bill-receipt-open]').count() === 0, await side(page));
    await now({ vendor_name: 'Quiet Dye House', amount_due: 50 }); await page.click('[data-side-close]'); await openRow(page, 'd');
    await page.evaluate((b) => { window.__FIXTURE_TABLES__.payment_requests = window.__FIXTURE_TABLES__.payment_requests.map((x) => (x.id === b ? { ...x, melio_forwarded_at: '2026-12-29T19:00:00Z' } : x)); }, id(5));
    await page.click('[data-bill-receipt-open]');
    R.ok('one sent since has none, and says so', await until(page, () => /Sent to bill pay Dec 29, 2026/.test(document.querySelector('[data-bill-steps]')?.innerText || '')) && await page.locator('[data-bill-receipt], [data-bill-receipt-open]').count() === 0, await side(page));
    const claimed = async (table, rows) => { await page.evaluate(([t, r, b]) => { const f = window.__FIXTURE_TABLES__; f.payment_requests = f.payment_requests.map((x) => (x.id === b ? { ...x, melio_forwarded_at: null } : x)); f.payment_request_activity = []; f.payment_request_forward_claims = []; f[t] = r; }, [table, rows, id(5)]); await page.click('[data-side-close]'); await openRow(page, 'd'); };
    const of5 = { payment_request_id: id(5), company_entity_id: CO.id };
    await claimed('payment_request_activity', [{ id: 'x1', ...of5, activity_type: 'forwarded_to_bill_pay', created_at: '2026-12-28T19:00:00Z' }]);
    R.eq([await steps(page), await page.locator('[data-bill-receipt-open]').count()].join(), 'Submitted+|Approved+|Sent to bill pay Dec 28, 2026+,0', 'sent to another provider');
    await claimed('payment_request_forward_claims', [{ ...of5, state: 'sending', claimed_at: '2026-12-28T19:00:00Z', sent_at: null }]);
    R.eq([await steps(page), await page.locator('[data-bill-receipt-open]').count()].join(), 'Submitted+|Approved+|Bill pay not confirmed Dec 28, 2026-,0', 'one not confirmed has no receipt either');
    // A finance member who is no admin: the log of another's bill reads as empty.
    const seenAs = async (more) => { await page.evaluate(([b, m]) => { window.__ADMIN__ = false; const f = window.__FIXTURE_TABLES__; f.payment_requests = f.payment_requests.map((x) => (x.id === b ? { ...x, created_by: 'someone', assigned_to: null, ...m } : x)); }, [id(5), more]); await claimed('payment_request_activity', []); return [await steps(page), await page.locator('[data-bill-receipt-open]').count()].join(); };
    R.eq(await seenAs({}), 'Submitted+|Approved+|Bill pay not visible to you-,0', 'what one may not see is not called not sent');
    R.eq(await seenAs({ created_by: USER }), 'Submitted+|Approved+|Not sent to bill pay-,1', 'who raised it sees it');
    R.eq(await seenAs({ assigned_to: USER }), 'Submitted+|Approved+|Not sent to bill pay-,1', 'and who has it');
    await page.evaluate(() => { window.__FIXTURE_BROKEN__ = ['payment_request_forward_claims']; });
    await page.click('[data-side-close]'); await openRow(page, 'd');
    R.ok('one that cannot be read is not called not sent', /could not be read/.test(await side(page)) && !/Not sent/.test(await side(page)), await side(page));
    R.eq(await sends(page), 0, 'nothing was sent anywhere');
    R.eq(errors.join(), '', 'no error on the page');

    R.test('5a. one a person chose that is found as well, and reads that cross', () => {});
    // The panel itself, over a database whose reads the test lets go one by one.
    const crossed = await page.evaluate(async ([U, C, b]) => {
      const L = await import('/v2/record-links.mjs?v=5'), row = { _key: 'z', Subject: 'Invoice 55', From: 'Quiet Dye House <ap@quiet.example>', _full: 'Invoice 55 for $50.00.', _pick: { bill: b } };
      let rec = { id: b, invoice_number: '55', vendor_name: 'Quiet Dye House', amount_due: 50, due_date: '2027-01-05', workflow_status: 'approved', completed: false, melio_forwarded_at: null }, holds = null, changed, seen;
      const q = () => { const d = JSON.stringify([rec]); const p = holds ? new Promise((go, no) => holds.push((bad) => (bad ? no(Error('no')) : go({ data: JSON.parse(d) })))) : Promise.resolve({ data: JSON.parse(d) }); const t = new Proxy({}, { get: (_, k) => (k === 'then' ? p.then.bind(p) : () => t) }); return t; };
      const nodes = [], box = document.createElement('div'); document.body.append(box);
      const rl = L.create({ db: { from: q }, companyId: C, close() {}, record: async (h, r, c) => { changed = c; return true; }, steps: { withSent: async (x) => x, fits: () => false, line: (r, c, s) => { seen = (b) => s(b, () => {}); const n = document.createElement('i'); nodes.push(n); return n; } } });
      const words = document.createElement('p'); words.textContent = 'Invoice 55 for $50.00.';
      box.append(words, rl.panel('z', 'w', { row: () => row, columns: () => [{ name: 'Subject', field: 'subject' }, { name: 'From', field: 'from' }], text: words, edit: true, pick() {} }));
      const tick = () => new Promise((d) => setTimeout(d, 30)), says = () => [box.querySelector('[data-link-why]')?.textContent, box.querySelector('.rl-facts')?.textContent, [...box.querySelectorAll('mark')].map((m) => m.textContent).join()].join(' | ');
      const out = {}; await tick(); out.before = says(); box.querySelector('[data-link-open]').click(); await tick();
      const old = { ...rec, amount_due: 75 }; seen(old); out.chosen = says();
      // A receipt read from before the bill was changed, let go after it.
      const stale = seen; rec = { ...rec, amount_due: 80 }; changed(); await tick(); out.changed = says(); stale(old); out.late = says();
      // Two reads after two changes, the first let go last.
      holds = []; rec = { ...rec, amount_due: 81 }; changed(); rec = { ...rec, amount_due: 82 }; changed(); holds[1](); await tick(); holds[0](); await tick(); out.last = says();
      // A receipt lands while a read is on its way: that read decides, or the receipt where it fails.
      holds = []; rec = { ...rec, amount_due: 83 }; changed(); seen(old); out.waits = says(); holds[0](); await tick(); out.decides = says();
      holds = []; changed(); seen({ ...rec, amount_due: 84 }); holds[0](true); await tick(); out.fails = says();
      rl.left(); box.remove(); return out;
    }, [USER, CO.id, id(5)]);
    const due = ' · due Jan 5, 2027 | ', own = 'Chosen by you | $';
    R.eq(crossed.before, own + '50.00' + due + '55,$50.00', 'chosen, and found');
    R.eq(crossed.chosen, own + '75.00' + due + '55', 'the old amount is not marked in the email either');
    R.eq([crossed.changed, crossed.late].join(), [own + '80.00' + due + '55', own + '80.00' + due + '55'].join(), 'a receipt drawn over since changes nothing');
    R.eq(crossed.last, own + '82.00' + due + '55', 'the last read counts, whichever lands last');
    R.eq([crossed.waits, crossed.decides, crossed.fails].join(), ['82', '83', '84'].map((n) => own + n + '.00' + due + '55').join(), 'and a receipt does not go ahead of one on its way');

    // The same with the real receipt under it, while the bill's own read is held.
    const pair = await page.evaluate(async ([U, C, b]) => {
      const L = await import('/v2/record-links.mjs?v=5'), B = await import('/v2/bill-steps.mjs?v=3'), tick = () => new Promise((d) => setTimeout(d, 40));
      let rec = { id: b, invoice_number: '55', vendor_name: 'Quiet Dye House', amount_due: 50, due_date: '2027-01-05', workflow_status: 'approved', completed: false, melio_forwarded_at: null, created_by: U }, holds = null, changed;
      const from = (t) => { let cols = '', one = false; const q = new Proxy({}, { get: (_, k) => {
        if (k !== 'then') return (a) => { if (k === 'select') cols = a; if (k === 'maybeSingle') one = true; return q; };
        const d = t === 'payment_requests' ? { ...rec } : t === 'silo_action_capabilities' ? { inputs: { 'x-facts': 'select 1' } } : null, data = one ? d : d ? [d] : [];
        const p = holds && cols.includes('internal_po_number') ? new Promise((go, no) => holds.push((bad) => (bad ? no(Error('no')) : go({ data })))) : Promise.resolve({ data }); return p.then.bind(p); } }); return q; };
      const db = { from, rpc: async (n) => ({ data: n === 'is_admin_user' ? true : [{ label: 'To', value: 'x' }] }) }, o = { db, companyId: C, userId: U }, box = document.createElement('div'); document.body.append(box);
      const rl = L.create({ ...o, steps: B.create(o), close() {}, record: async (h, r, c) => { changed = c; return true; } });
      box.append(rl.panel('z', 'w', { row: () => ({ _key: 'z', Subject: 'Invoice 55', From: 'Quiet Dye House <ap@quiet.example>' }), columns: () => [{ name: 'Subject', field: 'subject' }, { name: 'From', field: 'from' }], edit: true, pick() {} }));
      const says = () => [box.querySelector('.rl-facts')?.textContent.split(' ')[0], box.querySelectorAll('[data-bill-receipt] dd')[3]?.textContent || 'none'].join('/'), press = () => box.querySelector('[data-bill-receipt-open]').click(), out = [];
      const round = async (amount, then) => { holds = []; rec = { ...rec, amount_due: amount }; changed(); press(); await tick(); out.push(says()); await then(); await tick(); out.push(says()); holds = null; };
      await tick(); box.querySelector('[data-link-open]').click(); await tick();
      await round(75, () => holds[0]());
      await round(80, () => holds[0](true));
      press(); await tick(); await round(85, () => { press(); holds[0](true); });
      rl.left(); box.remove(); return out.join();
    }, [USER, CO.id, id(5)]);
    R.eq(pair, '$50.00/none,$75.00/none,$75.00/none,$80.00/$80.00,$80.00/none,$85.00/none', 'the receipt and the bill above never differ: both wait, and one closed stays closed');

    R.test('5b. when it does not go through', () => {});
    const broke = await open(tables()); await openRow(broke, 'a'); await broke.click('[data-bill-add-open]');
    const g = await fillIn(broke, { vendor_name: 'Harbor Mill', amount_due: '640.15', invoice_number: '7001', due_date: '2027-01-15' });
    await broke.evaluate(() => { window.__FAIL_WRITES__ = [{ table: 'payment_requests', code: '42501', times: 1 }]; });
    await g.locator('input[id$=reviewed]').check(); await g.getByRole('button', { name: 'Submit to AP' }).click();
    R.ok('it says so, and what was typed stays', await until(broke, () => /not created/i.test(document.querySelector('[data-bill-add]')?.innerText || '')) && await g.locator('input[name=vendor_name]').inputValue() === 'Harbor Mill' && !/Chosen by you/.test(await side(broke)));

    R.test('5c. its file did not follow, and AP moved on', () => {});
    await broke.evaluate(() => { window.__FAIL_WRITES__ = [{ table: 'payment_request_files', code: '42501', times: 1 }]; });
    await g.getByRole('button', { name: /Submit to AP|Retry this request/ }).click();
    R.ok('AP has it, without its file', await until(broke, () => /could not be linked/.test(document.querySelector('[data-bill-add]')?.innerText || '')));
    await broke.evaluate(() => { window.__FIXTURE_TABLES__.payment_requests = window.__FIXTURE_TABLES__.payment_requests.map((x) => (x.invoice_number === '7001' ? { ...x, workflow_status: 'approved' } : x)); });
    await g.getByRole('button', { name: 'Retry this request' }).click();
    R.ok('it is the row\'s bill, and the form still says what is missing', await until(broke, () => /Chosen by you/.test(document.querySelector('[data-row-links]')?.innerText || '') && /Contact AP about any remaining documents/.test(document.querySelector('[data-bill-add]')?.innerText || '')), await side(broke));

    R.test('5d. the row is closed while its bill is on its way', () => {});
    const late = await open(tables());
    await openRow(late, 'a'); await late.click('[data-bill-add-open]');
    // Its reference is not in the email, so only the submission can link it.
    const h = await fillIn(late, { vendor_name: 'Harbor Mill', amount_due: '640.15', invoice_number: 'ZX-9', due_date: '2027-01-15' });
    await late.evaluate(() => { const was = navigator.locks.request.bind(navigator.locks); window.__HELD__ = new Promise((go) => { window.__GO__ = go; }); navigator.locks.request = (n, o, f) => (String(n).startsWith('silo-pr2:') ? was(n, o, async (l) => { window.__WAITS__ = true; await window.__HELD__; return f(l); }) : was(n, o, f)); });
    await h.locator('input[id$=reviewed]').check(); await h.getByRole('button', { name: 'Submit to AP' }).click();
    R.ok('it is on its way', await until(late, () => window.__WAITS__ === true));
    await late.click('[data-side-close]'); await openRow(late, 'd');
    await late.evaluate(() => window.__GO__());
    R.ok('it is saved on the row it was added from', await until(late, () => window.__QUERIES__.some((q) => { const rows = q.table === 'silo_builds' && q._op === 'update' && (q.patch || q.rows || {}).rows; const b = window.__FIXTURE_TABLES__.payment_requests.find((x) => x.invoice_number === 'ZX-9'); return !!rows && !!b && (rows.find((r) => r._key === 'a')._pick || {}).bill === b.id && !rows.find((r) => r._key === 'd')._pick; })));
    R.ok('and the row that is open stays as it is', /Quiet Dye House/.test(await side(late)) && !/ZX-9/.test(await side(late)), await side(late));
    await late.click('[data-side-close]'); await openRow(late, 'a');
    R.ok('it has its bill, and offers no other', /ZX-9/.test(await side(late)) && await late.locator('[data-bill-add-open]').count() === 0, await side(late));

    R.test('5e. no money actions', () => {});
    const none = await open(tables({ email_links: 'on', invoice_workflow: 'on', build_briefs: 'on' })), money = async () => { await none.click('[data-build-more]'); await none.click('[data-build-money]'); await none.waitForTimeout(500); await settled(none); };
    await openRow(none, 'a'); await none.click('[data-bill-add-open]'); await until(none, () => !!document.querySelector('[data-bill-add]')); await money();
    R.eq(await none.locator('[data-bill-add], [data-bill-add-open], [data-bill-none]').count(), 0, 'the open form goes, and none is offered');
    await money(); R.eq(await none.locator('[data-bill-add-open]').count(), 1, 'allowed again, it is there again'); await none.close();

    R.test('6. off, and on a phone', () => {});
    const off = await open(tables({ email_links: 'on' })); await openRow(off, 'a');
    R.eq(await off.locator('[data-bill-add-open], [data-bill-steps], [data-bill-none]').count(), 0, 'nothing of it is there');
    await off.click('[data-side-close]'); await openRow(off, 'd'); R.eq(await off.locator('[data-bill-steps]').count(), 0);
    const phone = await open(tables()); await phone.setViewportSize({ width: 390, height: 844 }); await openRow(phone, 'a'); await phone.click('[data-bill-add-open]');
    await fillIn(phone, { vendor_name: 'Harbor Mill' }); await shot(phone, 'phone');
    R.eq(await phone.evaluate(() => { const b = document.querySelector('[data-bill-add]').getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth; }), true, 'it fits');
  } finally { await suite.close(); }
  process.exit(R.summary().fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
