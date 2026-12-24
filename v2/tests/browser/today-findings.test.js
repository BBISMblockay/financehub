/* What SILO found by itself, on the canvas home (today-findings.js), the ring
 * as its control center (today-control.js), and a bill named by an older Today
 * story reviewed where it is named.
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS. */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('today-findings');
// Counted, not thrown: one wrong line must not hide the ones after it.
const eq = (got, want, name) => R.ok(name, JSON.stringify(got) === JSON.stringify(want), 'got ' + JSON.stringify(got));
const MUT = process.env.TODAY_FINDINGS_MUTATION || '';
const F = '/today-findings.js', T = '/today-canvas.js', C = '/today-control.js', B = '/board-work.mjs';
const MUTATIONS = {
  // A refused permission is not said anywhere.
  quietrefusal: [C, 'error: h.refused(),', 'error: null,'],
  // An older permission reads as SILO checking the business.
  oldgrant: [C, 'var part = g && !h.checking();', 'var part = false;'],
  // An estimate, a missing number and an old one all read as fact.
  allfact: [F, "var tag = f.kind === 'missing' ? 'Missing'", "var tag = true ? '' : f.kind === 'missing' ? 'Missing'"],
  // The press does not ask whether the finding is still the one they read.
  stalepress: [F, "p_capability: step.capability }) !== true)", "p_capability: step.capability }) === 'no')"],
  // The press goes without asking, on every review that is not an email or an entry.
  noguard: [B, 'if (ctx.at.guard) await ctx.at.guard();', ''],
  // Opening an email's review also sends it.
  sendonopen: [F, "fill(first);\n      lock(false);", "fill(first);\n      lock(false); void press();"],
  // Done, but SILO could not note it: the next read offers it a second time.
  offeredagain: [F, "        data = d;\n        settle();\n", '        data = d;\n'],
  // Words changed in the email are not what goes.
  oldwords: [F, 'if (!same(ready)) {', 'if (false) {'],
  // An email someone already wrote for the order is written over.
  overwrites: [F, 'var ask = already ? {} :', 'var ask ='],
  // A send that may have gone out can be pressed again.
  sendtwice: [F, 'if (d.blocks) return void await acted(f, step, d.message);', ''],
  // New facts redraw the page under an open review.
  losework: [F, 'if (was) { waiting = true; return; }', ''],
  // Still reading says "nothing needs you".
  falseclear: [F, "reading ? 'SILO is checking your business…'", "false ? ''"],
  // A check that could not be read is not mentioned.
  hideunread: [F, "if (list(st.unread).length) n.append(el('p', 'sf-problem'", "if (false) n.append(el('p', 'sf-problem'"],
  // What was put off is gone from the page.
  asidegone: [F, "return f.status === 'snoozed'; })", "return false; })"],
  // The same thing twice: the found item and the page's own check for it.
  twice: [T, "covers.indexOf(e.check.check_key) < 0", 'true'],
  // The home shows it where it is not switched on.
  everywhere: [T, 'st.data.on !== true', 'false'],
  // A bill story's main press goes to the page although the bill can be opened here.
  oldprimary: [T, '} else if (recs.some(canReview)) {', '} else if (false) {'],
  // A record this person's own read did not answer for is offered anyway.
  unreadrecord: [T, "(t.row_actions || []).length && S.cards[rec.type + '|' + rec.key]", "(t.row_actions || []).length && (S.cards[rec.type + '|' + rec.key] = S.cards[rec.type + '|' + rec.key] || { name: rec.key })"],
  // What they turned down is suggested again.
  asksagain: [C, 'return !no[x.key];', 'return true;'],
  // Twice is a habit.
  eager: [C, 'return x.days >= 3 &&', 'return x.days >= 1 &&'],
  // A schedule list that could not be read says there is nothing.
  emptylie: [C, "got.failed.length ? '' : 'Nothing runs", "false ? '' : 'Nothing runs"],
};
if (MUT && !MUTATIONS[MUT]) { console.error('Unknown mutation ' + MUT); process.exit(3); }
const transform = (rel, source) => {
  for (const [name, m] of Object.entries(MUT ? { [MUT]: MUTATIONS[MUT] } : MUTATIONS)) {
    if (!rel.endsWith(m[0])) continue;
    if (source.split(m[1]).length !== 2) { console.error(`mutation ${name}: pattern missing in ${rel}, or not unique`); process.exit(3); }
    if (MUT) return source.replace(m[1], () => m[2]);
  }
  return source;
};

const USER = 'test-user', MARCUS = '00000000-0000-0000-0000-0000000000bb';
const CO = { id: '11111111-1111-1111-1111-111111111111', title: 'Acme', entity_key: 'acme' };
const PO = 'cccccccc-0000-4000-8000-000000000001', BILL = 'bbbbbbbb-0000-4000-8000-000000000001', JE = 'dddddddd-0000-4000-8000-000000000001';
const day = (n) => { const d = new Date(Date.now() + n * 864e5); return d.toISOString().slice(0, 10); };
const ago = (h) => new Date(Date.now() - h * 36e5).toISOString();
const PNG = 'https://cdn.example.com/tote.png';

const po = { type: 'po', key: 'PO-1042', id: PO };
const finding = (x) => ({ status: 'open', version: 1, moved: 'new', moved_at: ago(1), found_at: ago(1), read_at: ago(1), records: [], steps: [], evidence: [], also: [], ...x });
const TOTE = finding({ id: 'f-tote', issue_key: 'stock|Canvas Tote', area_key: 'purchasing', headline: 'Canvas Tote sells out Jan 6, 12 days before PO-1042 lands',
  why: 'About $12,672 of sales over 12 days with nothing to sell.', stake_usd: 12672, records: [{ type: 'product', key: 'Canvas Tote' }, po],
  evidence: [{ label: 'Purchase orders', count: 3 }, { label: 'Sales', count: 28 }],
  source: { stake_label: 'in sales at risk', stake_kind: 'estimate', open_href: '/v2/po-report.html',
    facts: [{ label: 'On hand', value: '198 units', kind: 'verified', as_of: ago(2) }, { label: 'Selling', value: '~22 a day', kind: 'estimate', note: 'last 7 days' },
      { label: 'Vendor stock', value: '40 units', kind: 'verified', as_of: ago(24 * 9) }, { label: 'New date', value: 'No date on the order', kind: 'missing' }],
    picture: { kind: 'runway', today: day(0), out_on: day(9), lands_on: day(21), on_hand: 198, lands_label: 'PO-1042' } },
  steps: [{ capability: 'send_po_email', record: po, label: 'Ask Harbor Mill to ship part of PO-1042 early', tradeoff: 'Split shipments can cost more freight', recommended: true, waiting_on: 'Harbor Mill', check_days: 2,
    fields: { subject: 'PO-1042: can part of it ship early?', body: 'Hello,\n\nCan any of it ship sooner?\n\nThank you' } },
  { capability: 'set_po_arrival', record: po, label: 'Enter a new date for PO-1042', fields: { now: day(21) } },
  { capability: 'create_silo_task', record: po, label: 'Assign someone to chase PO-1042', fields: { title: 'Chase PO-1042', due_date: day(1) } }] });
const BOOKS = finding({ id: 'f-books', issue_key: 'close.missing|insurance|2026-12', area_key: 'close', headline: 'December has no Prepaid insurance entry in SILO', why: 'It was there in each of the last 3 months, always for $2,400.', stake_usd: 2400,
  source: { stake_label: 'missing from December', stake_kind: 'estimate', facts: [{ label: 'Last 3 months', value: 'There every month', kind: 'verified' }, { label: 'Entered by hand in QuickBooks', value: 'Not checked', kind: 'missing' }],
    picture: { kind: 'bars', rows: [{ label: 'Oct', value: 2400, text: '$2,400' }, { label: 'Nov', value: 2400, text: '$2,400' }, { label: 'Dec', value: 0, text: 'None', tone: 'neg' }] } },
  steps: [{ capability: 'draft_journal', record: { type: 'journal', key: 'Prepaid insurance' }, label: 'Draft it from the November entry', recommended: true,
    fields: { entry_date: '2026-12-31', memo: 'Prepaid insurance December 2026', source: 'prepaid', source_ref: 'prepaid:2026-12',
      lines: [{ accountId: '60', postingType: 'Debit', amount: 2400 }, { accountId: '14', postingType: 'Credit', amount: 2400 }] } }] });
const ADS = finding({ id: 'f-ads', issue_key: 'ads|meta|1', area_key: 'marketing', headline: 'Meta Trail Cap spent 22% more and returned 28% less per dollar', stake_usd: 880, first_opened_at: ago(30), moved: 'worse', moved_from: ago(50),
  source: { stake_label: 'spent for no extra sales', stake_kind: 'estimate', facts: [], picture: { kind: 'bars', title: 'Sales per $1 of ads', rows: [{ label: 'Week before', value: 3.1, text: '$3.10' }, { label: 'This week', value: 2.2, text: '$2.20', tone: 'neg' }] } },
  steps: [{ capability: 'create_silo_task', record: { type: 'campaign', key: '1', label: 'Meta Trail Cap' }, label: 'Ask for the budget to come back down', recommended: true, fields: { title: 'Bring Meta Trail Cap back to about $570 a day', due_date: day(0) } }] });
const FOUND = [TOTE, BOOKS, ADS];

const TABLES = (over = {}) => ({
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }, { id: MARCUS, name: 'Marcus Lee', email: 'm@example.com', role: 'admin', is_active: true }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }, { user_id: MARCUS, entity_id: CO.id, role: 'member' }],
  silo_today_checks: [
    { check_key: 'money.bills_due', area_key: 'ap', title: 'Bills falling due', slot: 1, active: true, query: 'select BILLSTORY {{company}}' },
    { check_key: 'stock.runway', area_key: 'purchasing', title: 'Stock', slot: 2, active: true, query: 'select STOCKSTORY {{company}}' }],
  silo_board_areas: [['purchasing', 'Purchasing', 10], ['ap', 'Bills', 20], ['close', 'Close', 30], ['marketing', 'Marketing', 40]].map(([k, l, s]) => ({ area_key: k, label: l, slot: s, open_href: '/v2/tasks.html', active: true })),
  silo_record_types: [
    { record_type: 'bill', label: 'Bill', card_query: 'select BILLCARD {{keys}} {{company}}', target_table: 'payment_requests', active: true, row_actions: ['approve_payment_request', 'set_bill_due_date', 'note_payment_request', 'create_silo_task'], next_offer: 'ap.past_due_unapproved' },
    { record_type: 'po', label: 'PO', card_query: 'select POCARD {{keys}} {{company}}', target_table: 'po_headers', active: true, row_actions: ['set_po_arrival', 'create_silo_task'], next_offer: 'purchasing.no_arrival' },
    { record_type: 'product', label: 'Product', card_query: 'select PRODUCTCARD {{keys}} {{company}}', active: true, row_actions: [] }],
  silo_action_capabilities: [], silo_today_record_sources: [], silo_today_watch_mutes: [],
  silo_today_watch_offers: [{ offer_key: 'purchasing.no_arrival', area_key: 'purchasing', rule: 'Tell me when an open PO is a week from shipping with no arrival date.', cadence: 'every day', active: true, backtest_query: 'select 1' }],
  company_settings: [{ company_entity_id: CO.id, logo_url: null }], silo_today_kept: [], silo_chat_saved_reports: [], silo_chat_responses: [], dashboards_v: [],
  silo_builds: [], beacon_review_schedules: [], report_email_schedules_v: [], silo_routines: [], silo_chat_audit_log: [], launch_tasks: [], po_vendor_emails: [],
  payment_requests: [{ id: BILL, company_entity_id: CO.id, invoice_number: 'INV-77', vendor_name: 'Beam Packaging', amount_due: 1250, due_date: day(3), workflow_status: 'new', completed: false }],
  po_headers: [{ id: PO, company_entity_id: CO.id, po_name: 'PO-1042', expected_arrival_date: day(21), status: 'Draft' }],
  quickbooks_accounts: [{ qbo_account_id: '60', name: 'Insurance expense', account_type: 'Expense', connection_id: 'q', is_active: true }, { qbo_account_id: '14', name: 'Prepaid insurance', account_type: 'Other Current Asset', connection_id: 'q', is_active: true }],
  quickbooks_locations: [], quickbooks_customers: [], quickbooks_vendors: [], journal_adjustments: [], journal_adjustment_lines: [],
  silo_delegate_grants: [{ id: 'g1', expires_at: new Date(Date.now() + 9 * 864e5).toISOString(), revoked_at: null, created_at: ago(1) }], silo_bg_sources: [], silo_bg_work: [],
  silo_findings: FOUND.map((f) => ({ ...f })),
  found_state: [{ on: true, live: true, expires_at: new Date(Date.now() + 9 * 864e5).toISOString(), covers: ['stock.runway'], checked_at: ago(0.2), reading: 0, unread: [] }],
  ...over,
});

// Serialised into the page. The findings live in the page's own fixture
// tables, so a press changes what the next read answers.
const RPC = {
  silo_findings_state: () => window.__FIXTURE_TABLES__.found_state[0],
  silo_findings_list: () => JSON.parse(JSON.stringify(window.__FIXTURE_TABLES__.silo_findings)),
  silo_finding_opened: () => null,
  silo_delegate_grant_start: () => { if (window.__REFUSE__) return { __error: { message: 'No active workspace' } }; window.__FIXTURE_TABLES__.found_state[0].live = true; return { id: 'g2' }; },
  silo_finding_ready: (a) => window.__FIXTURE_TABLES__.silo_findings.some((f) => f.id === a.p_id && f.version === a.p_version && f.status === 'open'),
  silo_finding_set_aside: (a) => { const f = window.__FIXTURE_TABLES__.silo_findings.find((x) => x.id === a.p_id); f.status = 'snoozed'; f.snooze_until = a.p_until; return a.p_until; },
  silo_finding_bring_back: (a) => { window.__FIXTURE_TABLES__.silo_findings.find((x) => x.id === a.p_id).status = 'open'; return null; },
  silo_finding_acted: (a) => { if (window.__NO_NOTE__) return { __error: { message: 'The connection was lost.' } }; const f = window.__FIXTURE_TABLES__.silo_findings.find((x) => x.id === a.p_id);
    Object.assign(f, { status: 'waiting', acted: { capability: a.p_capability, receipt: a.p_receipt }, acted_at: new Date().toISOString(), waiting_on: a.p_waiting_on, check_at: a.p_check_at, read_back: null }); return null; },
  silo_operation_on_for_me: () => true, silo_operation_catalog: () => [], po_builder_can_write: () => true,
  beacon_save_po_arrival: (a) => { const p = window.__FIXTURE_TABLES__.po_headers[0]; p.expected_arrival_date = a.p_to; return { id: p.id, expected_arrival_date: a.p_to }; },
  silo_today_watch_start: () => null,
  chat_run_readonly_query: (args) => {
    const s = String(args && args.query);
    if (s.includes('BILLSTORY')) return [{ headline: '$1,250 of bills fall due in the next two weeks.', watch: '1', stake_usd: null, stake_label: '$1,250 in 14 days', records: window.__BILLS__ || [], open_href: '/v2/request_manager.html', as_of: new Date().toISOString(), day: '2026-12-26', amount: 1250 }];
    if (s.includes('STOCKSTORY')) return [{ headline: 'THE SAME STOCK STORY', watch: '1', stake_usd: 9, records: [], label: 'a', value: 1 }];
    if (s.includes('BILLCARD')) return s.includes('bbbbbbbb-0000') ? [{ key: 'bbbbbbbb-0000-4000-8000-000000000001', name: 'Beam Packaging', facts: [{ text: '$1,250' }] }] : [];
    if (s.includes('POCARD')) return [{ key: 'PO-1042', name: 'PO-1042', facts: [{ text: 'Harbor Mill' }] }];
    if (s.includes('PRODUCTCARD')) return [{ key: 'Canvas Tote', name: 'Canvas Tote', image_url: 'https://cdn.example.com/tote.png' }];
    return [];
  },
};

(async () => {
  const suite = await startSuite({ viewport: { width: 1600, height: 1000 }, transform, secureContext: true });
  await suite.context.route('https://cdn.example.com/**', (r) => r.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="#8aa"/></svg>' }));
  const open = (over, size, bills) => suite.open('/v2/today.html?canvas=beacon', TABLES(over), { cachedCompany: CO, rpc: { ...RPC, ...(bills ? { chat_run_readonly_query: String(RPC.chat_run_readonly_query).replace('window.__BILLS__ || []', JSON.stringify(bills)) } : {}) },
    ready: () => !!document.querySelector('.tc-cmd input') }).then(async (p) => {
    p.setDefaultTimeout(6000);
    if (size) await p.setViewportSize(size);
    await p.waitForFunction(() => document.querySelector('.tc-beacon-landing') && !/Reading the business/.test(document.querySelector('[data-now]').textContent), null, { timeout: 15000 });
    return p;
  });
  /* The email's own server, in the page: it drafts what it is given and says what it sent. */
  const mailServer = (p, end) => p.evaluate((how) => {
    const real = window.fetch; window.__RUNS__ = [];
    window.fetch = async (url, init) => {
      if (!String(url).includes('silo-action-run')) return real(url, init);
      const b = JSON.parse(init.body); window.__RUNS__.push(b);
      const id = 'aaaaaaaa-0000-4000-8000-00000000000' + window.__RUNS__.length;
      const c = (b.inputs && b.inputs.changes) || {};
      const out = b.mode === 'draft' ? { ok: true, action: { id, kind: 'po_email', to: c.to || 'orders@harbormill.example', subject: c.subject || 'Their own subject', body: c.body || 'Their own words', via: 'Gmail', po_name: 'PO-1042' } }
        : how === 'lost' ? { ok: false } : { ok: true, action_id: b.action_id, status: 'done', message: 'Sent.' };
      return new Response(JSON.stringify(out), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
  }, end || 'sent');
  const txt = (p, sel) => p.locator(sel).first().innerText();
  const rpcs = (p, name) => p.evaluate((n) => window.__QUERIES__.filter((q) => q.table === 'rpc:' + n).map((q) => q.args), name);
  const fits = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 && [...document.querySelectorAll('.sf *')].every((n) => n.getBoundingClientRect().right <= innerWidth + 1));
  const item = (id) => `[data-finding="${id}"]`;

  const part = async (name, fn) => { try { await fn(); } catch (e) { R.ok(name + ': nothing stopped it', false, String((e && e.message) || e).slice(0, 400)); } };

  await part('the home', async () => {
    const p = await open();
    await p.locator(item('f-tote')).waitFor();
    eq(await p.locator('.sf-sec h2').evaluateAll((n) => n.map((x) => x.firstChild.textContent)), ['Needs you'], 'one section when nothing else is happening');
    eq(await p.locator('.sf-item').count(), 4, 'three findings and the one check nothing covers');
    R.ok('a check the background covers is not listed a second time', !(await txt(p, '.sf')).includes('THE SAME STOCK STORY'));
    const row = await txt(p, item('f-tote') + ' .sf-row');
    R.ok('a closed row says what, why and how much', /sells out Jan 6/.test(row) && /About \$12,672 of sales/.test(row) && /\$12,672/.test(row) && /estimate/.test(row), row);
    R.ok('a worse one says since when', /Worse since/.test(await txt(p, item('f-ads') + ' .sf-row')));
    eq(await p.locator('.sf-open').count(), 1, 'the first one is open, the rest wait');
    eq(await p.locator('.sf .bcn-btn--primary').count(), 1, 'one primary press on the page');
    eq(await p.locator(item('f-tote') + ' [data-fact]').evaluateAll((n) => n.map((x) => x.dataset.fact + ':' + (x.querySelector('.sf-tag')?.textContent.replace(/ .*/, '') || ''))),
      ['verified:', 'estimate:Estimate', 'stale:From', 'missing:Missing'], 'fact, estimate, old and missing are told apart');
    R.ok('the recommended step says so and the others give their tradeoff', /Recommended/.test(await txt(p, '.sf-opt >> nth=0')) && await p.locator('.sf-rec').count() === 1);
    eq(await p.locator(item('f-tote') + ' .sf-photo').getAttribute('src'), PNG, 'the product photo SILO has');
    R.ok('the ring stays top right', await p.evaluate(() => { const r = document.querySelector('[data-canvas-map] .tc-mini-ring').getBoundingClientRect(); return r.width > 0 && r.left > innerWidth / 2 && r.top < 90; }));
    eq((await rpcs(p, 'silo_finding_opened')).length, 1, 'only the opened one is marked read');
    for (const size of [{ width: 390, height: 844 }, { width: 1600, height: 1000 }]) { await p.setViewportSize(size); R.ok('nothing runs off the side at ' + size.width, await fits(p)); }
    await p.setViewportSize({ width: 390, height: 844 });
    R.ok('a thumb can hit every press', await p.locator('.sf button, .sf a.bcn-btn').evaluateAll((n) => n.every((b) => b.getBoundingClientRect().height >= 43.5)));
    await p.close();
  });

  await part('put off and back', async () => {
    const p = await open();
    await p.locator(item('f-tote') + ' [data-not-now]').click();
    await p.getByRole('button', { name: 'Only if it gets worse' }).click();
    await p.locator('[data-section="aside"]').waitFor({ timeout: 4000 }).catch(() => {});
    eq(await p.locator('[data-section="aside"] .sf-quietrow').count(), 1, 'it moves to Not now');
    eq((await rpcs(p, 'silo_finding_set_aside'))[0], { p_id: 'f-tote', p_version: 1, p_until: null }, 'kept in the database, with no day');
    if (await p.locator('[data-section="aside"]').count()) {
      await p.locator('[data-section="aside"]').getByRole('button', { name: 'Bring back' }).click();
      await p.locator(item('f-tote') + '.sf-open').waitFor();
    }
    eq(await p.locator('[data-section="aside"]').count(), 0, 'and back again');
    await p.close();
  });

  await part('email sent', async () => {
    const p = await open(); await mailServer(p);
    await p.locator(item('f-tote') + ' [data-review]').click();
    await p.locator('.sf-review textarea').waitFor();
    await p.waitForFunction(() => !document.querySelector('.sf-review textarea').disabled);
    eq(await p.evaluate(() => window.__RUNS__.map((r) => r.mode || 'send')), ['draft'], 'opening the review sends nothing');
    eq(await p.locator('.sf-review input').first().inputValue(), 'orders@harbormill.example', 'who it goes to is on it');
    R.ok('it opened inside its own row', await p.locator(item('f-tote') + ' .sf-review').count() === 1);
    await p.locator('.sf-review textarea').fill('Hello,\n\nPlease ship half now.');
    // New facts arrive while they type.
    await p.evaluate(async () => {
      const reads = () => window.__QUERIES__.filter((q) => q.table === 'rpc:silo_findings_list').length, before = reads();
      window.__FIXTURE_TABLES__.silo_findings[1].headline = 'December insurance MOVED'; window.__FIXTURE_TABLES__.silo_findings[0].status = 'resolved';
      while (reads() === before) { await window.SiloToday.refresh(); await new Promise((r) => setTimeout(r, 30)); }
      await new Promise((r) => setTimeout(r, 300));
    });
    R.ok('a background read leaves the open review alone', await p.locator('.sf-review textarea').inputValue().catch(() => '') === 'Hello,\n\nPlease ship half now.');
    await p.evaluate(() => { window.__FIXTURE_TABLES__.silo_findings[0].status = 'open'; });
    if (await p.locator('.sf-review').count()) await p.locator('.sf-review').getByRole('button', { name: 'Send email' }).click();
    await p.locator('[data-section="follow"]').waitFor({ timeout: 5000 }).catch(() => {});
    const runs = await p.evaluate(() => window.__RUNS__);
    eq(runs.map((r) => r.mode || 'send'), ['draft', 'draft', 'send'], 'their words are saved first, then that one is sent');
    eq(runs[1]?.inputs?.changes?.body, 'Hello,\n\nPlease ship half now.', 'their words are the ones that go');
    R.ok('it is followed up, with its receipt and whose turn it is', /Email sent .*Waiting on Harbor Mill/s.test(await txt(p, '[data-section="follow"]').catch(() => '')));
    await p.evaluate(async () => {
      const f = window.__FIXTURE_TABLES__.silo_findings[0];
      f.read_back = { at: new Date().toISOString(), changed: [{ label: 'Expected', now: 'Jan 8', was: 'Jan 18' }] }; await window.SiloToday.refresh();
    });
    R.ok('what SILO read afterwards is shown on it', /Now Expected Jan 8, was Jan 18/.test(await txt(p, '[data-section="follow"]').catch(() => '')));
    await p.close();
  });
  await part('email lost', async () => {
    const p = await open({ po_vendor_emails: [{ id: 'e1', company_entity_id: CO.id, po_header_id: PO, status: 'queued' }] }); await mailServer(p, 'lost');
    await p.locator(item('f-tote') + ' [data-review]').click();
    await p.waitForFunction(() => { const t = document.querySelector('.sf-review textarea'); return t && !t.disabled; });
    eq(await p.locator('.sf-review textarea').inputValue(), 'Their own words', 'an email already waiting on the order keeps its words');
    await p.locator('.sf-review').getByRole('button', { name: 'Send email' }).click();
    await p.locator('[data-section="follow"]').waitFor({ timeout: 5000 }).catch(() => {});
    R.ok('a send nobody can confirm is not offered again', /could not confirm/.test(await txt(p, '[data-section="follow"]').catch(() => '')) && await p.locator(item('f-tote')).count() === 0);
    await p.close();
  });

  await part('old email', async () => {
    const p = await open(); await mailServer(p);
    await p.locator(item('f-tote') + ' [data-review]').click();
    await p.waitForFunction(() => { const t = document.querySelector('.sf-review textarea'); return t && !t.disabled; });
    await p.evaluate(() => { window.__FIXTURE_TABLES__.silo_findings[0].version = 2; });
    await p.locator('.sf-review').getByRole('button', { name: 'Send email' }).click();
    await p.locator('.tc-review-outcome--problem').waitFor({ timeout: 3000 }).catch(() => {});
    R.ok('the old email does not go, and says why', /changed while it was open/.test(await txt(p, '.sf-review').catch(() => '')) && await p.evaluate(() => window.__RUNS__.every((r) => r.mode === 'draft')));
    await p.close();
  });
  await part('old date', async () => {
    const p = await open();
    await p.locator(item('f-tote') + ' .sf-opt input').nth(1).check();
    await p.getByRole('button', { name: 'Review new date…' }).click();
    const date = p.locator('.sf-review input[type="date"]'); await date.waitFor();
    await date.fill(day(11));
    await p.evaluate(() => { window.__FIXTURE_TABLES__.silo_findings[0].version = 2; });
    await p.locator('.sf-review').getByRole('button', { name: 'Set arrival date' }).click();
    await p.waitForTimeout(400);
    eq((await rpcs(p, 'beacon_save_po_arrival')).length, 0, 'an old date is not saved');
    await p.evaluate(() => { window.__FIXTURE_TABLES__.silo_findings[0].version = 1; });
    const go = p.locator('.sf-review').getByRole('button', { name: 'Set arrival date' });
    if (await go.count()) await go.click();
    await p.locator('[data-section="follow"]').waitFor({ timeout: 4000 }).catch(() => {});
    eq((await rpcs(p, 'beacon_save_po_arrival')).slice(-1)[0]?.p_to, day(11), 'today\'s is, through the order\'s own save');
    R.ok('suggested from what they just did, and only once they press', /Tell me when an open PO/.test(await txt(p, '[data-section="suggest"]').catch(() => '')) && (await rpcs(p, 'silo_today_watch_start')).length === 0);
    await p.locator('[data-section="suggest"]').getByRole('button', { name: 'Not for me' }).click();
    await p.waitForFunction(() => !document.querySelector('[data-section="suggest"]'), null, { timeout: 3000 }).catch(() => {});
    eq(await p.locator('[data-section="suggest"]').count(), 0, 'turned down, it does not come back');
    await p.close();
  });

  await part('a task', async () => {
    const p = await open();
    await p.locator(item('f-ads') + ' .sf-row').click();
    await p.locator(item('f-ads') + ' [data-review]').click();
    await p.locator('.sf-review select').selectOption(MARCUS);
    eq(await p.locator('.sf-review input').first().inputValue(), 'Bring Meta Trail Cap back to about $570 a day', 'filled in from what was found');
    await p.locator('.sf-review').getByRole('button', { name: 'Create task' }).click();
    await p.locator('[data-section="follow"]').waitFor();
    R.ok('it waits on that person', /Task created for Marcus Lee.*Waiting on Marcus Lee/s.test(await txt(p, '[data-section="follow"]')));
    await p.close();
  });

  await part('done but not noted', async () => {
    const p = await open(); await mailServer(p);
    await p.evaluate(() => { window.__NO_NOTE__ = true; });
    await p.locator(item('f-tote') + ' [data-review]').click();
    await p.waitForFunction(() => { const t = document.querySelector('.sf-review textarea'); return t && !t.disabled; });
    await p.locator('.sf-review').getByRole('button', { name: 'Send email' }).click();
    await p.locator('[data-section="follow"]').waitFor({ timeout: 4000 }).catch(() => {});
    await p.evaluate(async () => {
      const reads = () => window.__QUERIES__.filter((q) => q.table === 'rpc:silo_findings_list').length, before = reads();
      window.__FIXTURE_TABLES__.silo_findings[1].headline = 'MOVED';
      while (reads() < before + 2) { await window.SiloToday.refresh(); await new Promise((r) => setTimeout(r, 30)); }
      await new Promise((r) => setTimeout(r, 200));
    });
    R.ok('an email that went is not offered again because SILO lost its note', await p.locator(item('f-tote')).count() === 0 && /Email sent/.test(await txt(p, '[data-section="follow"]').catch(() => '')));
    await p.close();
  });

  await part('the books', async () => {
    const p = await open();
    await p.locator(item('f-books') + ' .sf-row').click();
    await p.locator(item('f-books') + ' [data-review]').click();
    await p.locator('.sf-review .je-modal #jeSaveDraft').waitFor();
    await p.waitForFunction(() => /Ready to review/.test(document.querySelector('#jeMsg').textContent));
    R.ok('the composer is in the page, not over it', await p.locator('.je-scrim').count() === 0);
    eq(await p.locator('.sf-review .je-foot .bcn-btn--primary:visible').innerText(), 'Save draft', 'saving the draft is the main press');
    eq(await p.locator('#jePost').isVisible(), false, 'posting is not on the first screen');
    await p.locator('#jeSaveDraft').click();
    await p.locator('[data-section="follow"]').waitFor({ timeout: 5000 });
    R.ok('the draft waits for approval', /Draft saved .*Waiting on approval/s.test(await txt(p, '[data-section="follow"]')));
    eq(await p.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'journal_adjustments' && q._op === 'insert').length), 1, 'one draft');
    await p.close();
  });

  await part('honest', async () => {
    const p = await open({ silo_findings: [], silo_today_checks: [], found_state: [{ on: true, live: true, covers: [], reading: 3, unread: ['Spend up, return down'], checked_at: null, expires_at: new Date(Date.now() + 9 * 864e5).toISOString() }] });
    R.ok('still checking is not "nothing needs you"', /checking your business/.test(await txt(p, '.sf')) && !/Nothing needs you/.test(await txt(p, '.sf')));
    R.ok('what could not be checked is named', /Could not be checked: Spend up, return down/.test(await txt(p, '.sf')));
    await p.getByRole('button', { name: 'What SILO watches and does' }).click();
    R.ok('and named beside the ring', /Could not be checked: Spend up, return down/.test(await txt(p, '#tc-control-business')));
    await p.close();
    const off = await open({ found_state: [{ on: true, live: false, covers: [], reading: 0, unread: [] }] });
    R.ok('a lapsed permission says so and shows nothing kept', /not checking while you are away/.test(await txt(off, '.sf')) && await off.locator('[data-finding]').count() === 0);
    // The older permission is still live: the ring must not say the business is being checked.
    await off.getByRole('button', { name: 'What SILO watches and does' }).click();
    const old = off.locator('#tc-beacon-map');
    await old.getByRole('tab', { name: 'My responsibilities' }).click();
    const away = old.locator('[data-group="While you are away"]');
    await away.waitFor();
    R.ok('an older permission says what it covers, and offers the rest beside stopping', /not checking the business/.test(await away.innerText()) && /Orders and tasks only/.test(await away.innerText())
      && await away.getByRole('button', { name: /^Stop/ }).count() === 1, await away.innerText());
    const turnOn = away.getByRole('button', { name: 'Turn on', exact: true });
    await off.evaluate(() => { window.__REFUSE__ = true; });
    await turnOn.click({ timeout: 3000 }).catch(() => {});
    await off.waitForTimeout(400);
    R.ok('a refused press says so in the row, and can be pressed again', /Could not turn it on: No active workspace/.test(await away.innerText()) && /not checking the business/.test(await away.innerText())
      && await turnOn.isEnabled().catch(() => false), await away.innerText());
    await off.evaluate(() => { window.__REFUSE__ = false; });
    await turnOn.click({ timeout: 3000 }).catch(() => {});
    await off.waitForTimeout(400);
    eq((await rpcs(off, 'silo_delegate_grant_start')).length, 2, 'each press asks once for the new permission');
    R.ok('and the row then says it is working, the refusal gone', /SILO is working/.test(await away.innerText()) && !/Could not/.test(await away.innerText()), await away.innerText());
    await off.close();
    const none = await open({ found_state: [{ on: false }] });
    R.ok('where it is off, the home is the list it was', await none.locator('.sf').count() === 0 && await none.locator('.tc-beacon-queue-row').count() === 2);
    R.ok('and so are the ring and Workflows', await none.getByRole('button', { name: 'Workflows', exact: true }).count() === 1 && await none.locator('.tc-control').count() === 0);
    await none.close();
  });

  await part('an older story', async () => {
    const p = await open({ found_state: [{ on: false }] }, null, [{ type: 'bill', key: BILL }]);
    await p.locator('[data-beacon-queue-check="money.bills_due"]').click();
    const main = p.locator('[data-head] [data-primary]');
    await main.waitFor();
    eq(await main.innerText(), 'Review Beam Packaging bill', 'the bill is the main press');
    eq(await p.locator('[data-head] a[href="/v2/request_manager.html"]').count(), 1, 'the page is beside it');
    if (/Review/.test(await main.innerText())) await main.click();
    await p.locator('[data-story-record] .tc-row-acts .bcn-btn--primary').waitFor({ timeout: 4000 }).catch(() => {});
    eq(await p.locator('[data-story-record] .tc-row-acts .bcn-btn--primary').innerText().catch(() => ''), 'Approve…', 'the exact bill, with what it can take');
    eq((await rpcs(p, 'beacon_approve_payment_request')).length, 0, 'opening it approves nothing');
    await p.close();
    const gone = await open({ found_state: [{ on: false }] }, null, [{ type: 'bill', key: 'bbbbbbbb-9999-4000-8000-000000000001' }]);
    await gone.locator('[data-beacon-queue-check="money.bills_due"]').click();
    R.ok('a bill this person cannot read is not offered; the page is', /^Open in/.test(await gone.locator('[data-head] [data-primary]').innerText()));
    await gone.close();
  });

  await part('control center', async () => {
    const asked = [0, 26, 52].map((h) => ({ question: 'How much cash do we have?', created_at: ago(h + 1), company_entity_id: CO.id, created_by: USER }))
      .concat([1, 30].map((h) => ({ question: 'Which orders are late today?', created_at: ago(h), company_entity_id: CO.id, created_by: USER })));
    const p = await open({ silo_chat_audit_log: asked,
      silo_builds: [{ id: 'b1', company_entity_id: CO.id, created_by: USER, title: 'Vendor emails', spec: {}, schedule: { cadence: 'weekdays', at: '07:00', mode: 'append' }, next_run_at: new Date(Date.now() + 36e5).toISOString(), last_run_at: ago(2), last_run_outcome: 'ok', last_run_added: 3, updated_at: ago(2) }],
      silo_today_watch_mutes: [{ id: 'm1', company_entity_id: CO.id, created_by: USER, check_key: 'money.bills_due', until: 'infinity' }] });
    await p.locator(item('f-tote')).waitFor();
    R.ok('what ran on their schedule comes back to the home', /Vendor emails: 3 new/.test(await txt(p, '[data-section="done"]').catch(() => '')));
    R.ok('a question asked on three days is suggested, one asked on two is not', /How much cash/.test(await txt(p, '[data-section="suggest"]').catch(() => '')));
    await p.getByRole('button', { name: 'What SILO watches and does' }).click();
    const dlg = p.locator('#tc-beacon-map');
    R.ok('Business opens on the ring', await dlg.locator('svg.tr-ring').isVisible());
    await dlg.getByRole('tab', { name: 'My responsibilities' }).click();
    await dlg.locator('[data-group="Recurring"] .tc-control-row').first().waitFor();
    const mine = await dlg.locator('.tc-control-mine').innerText();
    R.ok('it holds what is theirs: the clock, the schedule, the suggestion, the choice', /SILO is working/.test(mine) && /Vendor emails/.test(mine) && /How much cash/.test(mine) && !/Which orders are late/.test(mine) && /Bills falling due/.test(mine), mine);
    eq((await rpcs(p, 'silo_today_watch_start')).length, 0, 'nothing started by looking');
    await dlg.locator('[data-group="What you told SILO"]').getByRole('button', { name: 'Undo' }).click();
    await p.waitForTimeout(300);
    eq(await p.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'silo_today_watch_mutes' && q._op === 'delete').map((q) => q.filters)), [[{ op: 'eq', col: 'id', val: 'm1' }]], 'a choice can be taken back');
    await p.setViewportSize({ width: 390, height: 844 });
    R.ok('it fits a phone', await dlg.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
    await p.keyboard.press('Escape');
    await p.getByRole('button', { name: 'Library', exact: true }).click();
    eq(await p.locator('#tc-workflows-dialog .tc-workflow-nav button').allInnerTexts(), ['Saved reports', 'Boards'], 'saved work is its own place');
    await p.close();
    const bad = await suite.open('/v2/today.html?canvas=beacon', TABLES(), { cachedCompany: CO, rpc: RPC, broken: ['silo_routines'], ready: () => !!document.querySelector('.sf-item') });
    await bad.getByRole('button', { name: 'What SILO watches and does' }).click();
    await bad.getByRole('tab', { name: 'My responsibilities' }).click();
    await bad.locator('[data-group="Recurring"]').waitFor();
    const r = await txt(bad, '[data-group="Recurring"]');
    R.ok('a list that could not be read is named, not called empty', /Could not be read: routines/.test(r) && !/Nothing runs/.test(r), r);
    await bad.close();
  });

  await suite.close();
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
