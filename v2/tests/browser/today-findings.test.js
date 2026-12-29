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
  // A row with no picture leaves the room a wide one would take.
  widegap: ['/canvas-design.css', 'grid-template-columns: fit-content(216px) minmax(0, 1fr) auto 32px;', 'grid-template-columns: 216px minmax(0, 1fr) auto 32px;'],
  // Two bare amounts are drawn as two bars with no names.
  twobars: ['/canvas-pictures.js', 'paid.length > 2 && ', ''],
  // Every row without a picture shows a letter.
  letters: [F, 'var d = o.icon && o.icon(key),', "var d = '',"],
  // What opens under "Also noticed" is square.
  square: [F, "var hold = el('div', 'sf-card sf-rest');", "var hold = el('div');"],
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
  losework: [F, 'if (review) { next = d; waiting = true; return; }', ''],
  // Still reading says "nothing needs you".
  falseclear: [F, "reading ? 'SILO is checking your business…'", "false ? ''"],
  // A check that could not be read is not mentioned.
  hideunread: [F, "if (list(st.unread).length) n.append(el('p', 'sf-problem'", "if (false) n.append(el('p', 'sf-problem'"],
  // What was put off is gone from the page.
  asidegone: [F, "data.list.filter(function (f) { return f.status === 'snoozed'; })", '[]'],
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
  // Items past the first three are not counted: they are simply gone.
  silentrest: [F, "after.length + ' more'", "'Show all'"],
  // What is small or has no step leads the page.
  smallleads: [F, "return !f.place && f.clears !== false; })", 'return !f.place; })'],
  // The headline is a fact again, and not what to do.
  factfirst: [F, "return act && act !== f.headline ?", 'return false ?'],
  // A step picked in the details renames the item.
  renames: [F, 'var s = bestOf(f), fields', 'var s = stepOf(f), fields'],
  // One settled since it was read still leads.
  settledleads: [T, 'if (!failed) l = await stillSo(l);', ''],
  // One whose facts moved shows the old ones.
  oldfacts: [T, 'f.changing = !!changing[f.id];', ''],
  // A later read that failed, or skipped it, gives the old step back.
  forgets: [T, 'changing = S.changing = S.changing || {};', 'changing = {};'],
  // Its old step can still be pressed.
  oldstep: [F, 'if (f.changing) {\n        // Its step', 'if (false) {\n        // Its step'],
  // The ring tells someone what is wrong in an area that is closed to them.
  // A read that failed in a closed area is named beside the ring.
  closedtrouble: [T, ' && !areaClosed(c.area_key)', ''],
  closedtells: [T, "if (areaClosed(a.key)) { out.closed = true; out.lines = ['Outside your access']; return out; }", ''],
  // A check of the page's own does, on the home.
  closedstory: [T, ' && !areaClosed(areaOf(e))', ''],
  // Accepting a suggestion is kept as something they said.
  whosaid: [C, "h.prefer(s.area, s.stance, 'accepted')", 'h.prefer(s.area, s.stance)'],
  // A choice about an area turns up as a paused watch.
  prefasmute: [T, "m.check_key.indexOf('area.') !== 0 && ", ''],
  // The phone's home: a fourth line, a second one open, or a card with its presses showing.
  fourlines: [F, 'over = rows.splice(3)', 'over = rows.splice(4)'],
  // What the sheet holds is not all of the rest.
  lostrest: [F, ".concat(quietWork(small.filter(function (f) { return f !== extra; }).map(open).concat(also.map(plainRow))))", ''],
  // One picked in the sheet opens nowhere.
  pickedlost: [F, 'if (extra) rows.push(phoneRow(extra));', ''],
  // The sheet stays over the page its press works on.
  sheetstays: [F, "if (ev.target.closest('button, a')) { from = null; d.close(); }", ''],
  // A break is on no control a phone shows.
  breakgone: [C, 'breaks.forEach(function (b) { s.append(', 'breaks.slice(1).forEach(function (b) { s.append('],
  ringcount: [C, 'mark.hidden = !n;', 'mark.hidden = true;'],
  // Turning the phone drops the review they were writing in, or draws what arrived over it.
  turnlost: [F, 'if (f.clears === false) shown.also = true; else all = true; }\n      if (f && !review)', '}\n      if (f && !review)'],
  turnnew: [F, 'next = d; waiting = true; return;', 'data = d; waiting = true; return;'],
  // The phone's "…" is only the list of actions: no chats, no Library.
  nochats: [T, 'if (onPhone()) moreSheet(); else palOpen(true);', 'palOpen(true);'],
  // The phone's header is given to people who do not have findings.
  calmall: [T, "S.root.classList.toggle('tc-calm', on);", "S.root.classList.toggle('tc-calm', true);"],
  emptystrip: [T, "host.classList.toggle('tc-pulses--none', !areas", "host.classList.toggle('tc-pulses--none', false && !areas"],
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
// A fixture's own date, as the page writes it.
const monthDay = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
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

const AREAS = [['launches', 'Launches'], ['purchasing', 'Purchasing and orders'], ['stock', 'Stock and inventory'], ['seo', 'Search and SEO'], ['marketing', 'Marketing and ads'], ['affiliates', 'Affiliates'], ['sales', 'Sales and orders'],
  ['customers', 'Customers'], ['returns', 'Returns'], ['cash', 'Cash and banking'], ['ap', 'Bills'], ['cost', 'Product cost and margin'], ['close', 'Accounting close'], ['team', 'Team and tasks']];
/* What the database answers for one person: their own order, never the rest. */
const DESK = (dept = ['purchasing', 'stock', 'launches'], more = {}) => ({ used: 6, per_day: 15, minimum: 250, suggest: [],
  areas: AREAS.map(([k]) => ({ area: k, tier: dept.includes(k) ? 100 : 200, stance: null, origin: null, since: null, department: dept.includes(k), open: true })), ...more });

const TABLES = (over = {}) => ({
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }, { id: MARCUS, name: 'Marcus Lee', email: 'm@example.com', role: 'admin', is_active: true }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }, { user_id: MARCUS, entity_id: CO.id, role: 'member' }],
  silo_today_checks: [
    { check_key: 'money.bills_due', area_key: 'ap', title: 'Bills falling due', slot: 1, active: true, query: 'select BILLSTORY {{company}}' },
    { check_key: 'stock.runway', area_key: 'purchasing', title: 'Stock', slot: 2, active: true, query: 'select STOCKSTORY {{company}}' }],
  silo_board_areas: AREAS.map(([k, l], i) => ({ area_key: k, label: l, slot: i * 10, open_href: '/v2/tasks.html', active: true })),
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
  silo_findings: FOUND.map((f) => ({ ...f })), desk: [DESK()],
  found_state: [{ on: true, live: true, expires_at: new Date(Date.now() + 9 * 864e5).toISOString(), covers: ['stock.runway'], checked_at: ago(0.2), reading: 0, unread: [] }],
  ...over,
});

// Serialised into the page. The findings live in the page's own fixture
// tables, so a press changes what the next read answers.
const RPC = {
  silo_findings_state: () => window.__FIXTURE_TABLES__.found_state[0],
  // The order and the three places are the database's (its own suite holds the rule); this answers in the same shape.
  silo_findings_list: (a) => {
    const T = window.__FIXTURE_TABLES__, tier = (f) => { const x = T.desk[0].areas.find((y) => y.area === f.area_key); return x ? x.tier : 200; }, n = {};
    const list = JSON.parse(JSON.stringify(T.silo_findings)).filter((f) => !((a && a.p_settled) || []).includes(f.id)).sort((x, y) => tier(x) - tier(y));
    let place = 0;
    list.forEach((f) => { f.clears = f.clears !== false; f.place = null; if (f.status === 'open' && f.clears && tier(f) < 900 && place < 3 && (n[f.area_key] || 0) < 2) { n[f.area_key] = (n[f.area_key] || 0) + 1; f.place = ++place; } });
    return list;
  },
  silo_today_desk: () => { const d = JSON.parse(JSON.stringify(window.__FIXTURE_TABLES__.desk[0])); d.areas.sort((x, y) => x.tier - y.tier); return d; },
  silo_today_prefer: (a) => { if (window.__REFUSE__) return { __error: { message: 'No active workspace' } };
    const D = window.__FIXTURE_TABLES__.desk[0], x = D.areas.find((y) => y.area === a.p_area);
    D.areas.forEach((y) => { if (y.stance === 'first') y.tier += 1; });
    Object.assign(x, { stance: a.p_stance, origin: a.p_stance ? a.p_origin : null, since: a.p_stance ? new Date().toISOString() : null, tier: a.p_stance === 'first' ? 1 : a.p_stance === 'fewer' ? 900 : x.department ? 100 : 200 });
    if (a.p_origin === 'accepted') D.suggest = []; return null; },
  silo_findings_still: (a) => window.__STILL__ ? window.__STILL__.filter((x) => a.p_ids.includes(x.id)) : a.p_ids.map((id) => ({ id, still: true, same: true })),
  silo_findings_reread: () => null,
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
    if (s.includes('BROKENSTORY')) return { __error: { message: 'canceling statement' } };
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
  const open = (over, size, bills, answers) => suite.open('/v2/today.html?canvas=beacon', TABLES(over), { cachedCompany: CO, rpc: { ...RPC, ...answers, ...(bills ? { chat_run_readonly_query: String(RPC.chat_run_readonly_query).replace('window.__BILLS__ || []', JSON.stringify(bills)) } : {}) },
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
  // A folded row keeps its words: they are read whether or not it is unfolded.
  // Presses under a thumb's height, once the page has settled at its new width.
const small = async (p, sel) => {
  let left;
  for (let i = 0; i < 20; i++) {
    left = await p.locator(sel).evaluateAll((n) => n.map((b) => [b.className, b.textContent.trim().slice(0, 40), b.isConnected, b.getBoundingClientRect().height]).filter((b) => b[3] < 43.5));
    if (!left.length) break;
    await p.waitForTimeout(100);
  }
  return left;
};
const txt = (p, sel) => p.locator(sel).first().evaluate((n) => n.tagName === 'DETAILS' ? n.textContent : n.innerText);
  const rpcs = (p, name) => p.evaluate((n) => window.__QUERIES__.filter((q) => q.table === 'rpc:' + n).map((q) => q.args), name);
  const fits = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 && [...document.querySelectorAll('.sf *')].every((n) => n.getBoundingClientRect().right <= innerWidth + 1));
  const item = (id) => `[data-finding="${id}"]`;

  const part = async (name, fn) => { try { await fn(); } catch (e) { R.ok(name + ': nothing stopped it', false, String((e && e.message) || e).slice(0, 400)); } };

  const more = async (p, id) => { const m = p.locator(item(id) + ' [data-more]'); if (!await m.count()) await p.locator(item(id) + ' [data-open]').click(); await m.click(); };
  const unfold = (p, key) => p.locator(`details[data-section="${key}"]`).evaluate((d) => { d.open = true; }).catch(() => {});
  const order = (p) => p.locator('[data-section="need"] [data-finding]').evaluateAll((n) => n.map((x) => x.dataset.finding.slice(2)));

  await part('the home', async () => {
    const p = await open();
    await p.locator(item('f-tote')).waitFor();
    eq(await order(p), ['tote', 'books', 'ads'], 'their department first, then what is biggest');
    const lead = await txt(p, '.sf-lead');
    R.ok('the first one leads with what to do, what is at stake, then the fact and its days', new RegExp(/^Purchasing\s+New\s+Ask Harbor Mill to ship part of PO-1042 early\s+\$12,672\s+sales at risk, estimate\s+Canvas Tote sells out Jan 6, 12 days before PO-1042 lands\.\s+198 left, 9 days\s+12 days with none to sell\s+Today\s+/.source + `${monthDay(TOTE.source.picture.out_on)}\\s+PO-1042, ${monthDay(TOTE.source.picture.lands_on)}`).test(lead), lead);
    eq(await p.locator('.sf-lead .sf-acts > *').allInnerTexts(), ['Review email', 'Details', 'More'], 'one press, its details, and more');
    eq(await p.locator('.sf .bcn-btn--primary').count(), 1, 'one primary press on the page');
    const row = await txt(p, item('f-ads') + ' .sf-row');
    R.ok('the others are one line each: what to do, whose, what moved, how much', /Bring Meta Trail Cap back[^\n]*\n+Marketing · Worse since .* · Meta Trail Cap spent 22% more[\s\S]*\$880/.test(row), row);
    R.ok('a check the background covers is not listed a second time', !(await p.locator('.sf').evaluate((n) => n.textContent)).includes('THE SAME STOCK STORY'));
    R.ok('a total with nothing to press is counted under Also noticed, not raised', /^Also noticed\s+1/.test(await txt(p, '[data-section="also"]')) && !/bills fall due/.test(await txt(p, '[data-section="need"]')));
    eq(await p.locator('.sf-body').count(), 0, 'nothing is unfolded until they ask');
    eq((await rpcs(p, 'silo_finding_opened')).length, 0, 'and nothing is marked read by looking');
    await p.getByRole('button', { name: 'Details' }).click();
    eq(await p.locator(item('f-tote') + ' [data-fact]').evaluateAll((n) => n.map((x) => x.dataset.fact + ':' + (x.querySelector('.sf-tag')?.textContent.replace(/ .*/, '') || ''))),
      ['verified:', 'estimate:Estimate', 'stale:From', 'missing:Missing'], 'fact, estimate, old and missing are told apart');
    R.ok('the recommended step says so and the others give their tradeoff', /Recommended/.test(await txt(p, '.sf-opt >> nth=0')) && await p.locator('.sf-rec').count() === 1);
    await p.locator(item('f-tote') + ' .sf-opt input').nth(1).check();
    eq([await txt(p, '.sf-lead h3'), await txt(p, '.sf-lead [data-review]')], ['Ask Harbor Mill to ship part of PO-1042 early', 'Review new date'], 'another step changes the press, not what SILO recommends');
    eq(await p.locator(item('f-tote') + ' .sf-photo').getAttribute('src'), PNG, 'the product photo SILO has');
    R.ok('the ring stays top right', await p.evaluate(() => { const r = document.querySelector('[data-canvas-map] .tc-mini-ring').getBoundingClientRect(); return r.width > 0 && r.left > innerWidth / 2 && r.top < 90; }));
    eq((await rpcs(p, 'silo_finding_opened')).length, 1, 'only the opened one is marked read');
    await more(p, 'f-tote');
    for (const size of [{ width: 390, height: 844 }, { width: 1600, height: 1000 }]) { await p.setViewportSize(size); R.ok('nothing runs off the side at ' + size.width, await fits(p)); }
    await p.setViewportSize({ width: 390, height: 844 });
    eq(await small(p, '.sf button:visible, .sf a.bcn-btn:visible, .sf summary:visible'), [], 'a thumb can hit every press');
    await p.close();
  });

  await part('three, and the rest counted', async () => {
    const extra = [4, 5].map((n) => finding({ ...BOOKS, id: 'f-x' + n, issue_key: 'x' + n, headline: 'Entry ' + n, steps: [{ ...BOOKS.steps[0], label: 'Draft entry ' + n }] }));
    const small = finding({ id: 'f-small', issue_key: 's', area_key: 'sales', headline: 'Sales were a little lower', clears: false });
    const p = await open({ silo_findings: [TOTE, BOOKS, ...extra, ADS, small] });
    await p.locator(item('f-tote')).waitFor();
    eq(await order(p), ['tote', 'books', 'x4'], 'three, and no more than two from one area');
    eq(await txt(p, '.sf-all'), '2 more', 'the rest is counted');
    await p.locator('.sf-all').click();
    eq((await order(p)).sort(), ['ads', 'books', 'tote', 'x4', 'x5'], 'and all of it is there');
    R.ok('what is small is still counted', /^Also noticed\s+2/.test(await txt(p, '[data-section="also"]')));
    await p.close();
  });

  await part('read again as it opens', async () => {
    const old = (f) => ({ ...f, read_at: ago(1) });
    const p = await open({ silo_findings: FOUND.map(old) }, null, null, { silo_findings_still: (a) => window.__FAILED__ ? { __error: { message: 'timeout' } } : window.__REBUILT__ ? a.p_ids.map((id) => ({ id, still: true, same: true })) : a.p_ids.map((id) => ({ id, still: id !== 'f-tote', same: id !== 'f-books' })) });
    await p.locator(item('f-books')).waitFor();
    eq(await order(p), ['books', 'ads'], 'one that is over is not shown, and the next leads');
    const lead = p.locator('.sf-lead');
    R.ok('one that says something else now keeps its own words, and says so', (await lead.innerText()).includes(BOOKS.headline) && /Changed, SILO is reading it again/.test(await lead.innerText()), await lead.innerText());
    eq([await lead.locator('[data-review]').count(), await lead.getByRole('button', { name: 'Reading again…' }).isDisabled()], [0, true], 'and its old step cannot be pressed');
    eq((await rpcs(p, 'silo_findings_reread')).slice(0, 1), [{ p_ids: ['f-books', 'f-tote'] }], 'and the background reads both again now');
    // One of its checks was read again first: it looks newly read, and the next read back fails.
    const load = async (name) => { const n = (await rpcs(p, 'silo_findings_still')).length; await more(p, 'f-ads'); await p.getByRole('button', { name }).click(); await p.waitForFunction((k) => window.__QUERIES__.filter((q) => q.table === 'rpc:silo_findings_still').length > k, n); await p.waitForTimeout(250); };
    await p.evaluate(() => { window.__FIXTURE_TABLES__.silo_findings.forEach((f) => { f.read_at = new Date().toISOString(); }); });
    await load('Put marketing first');
    const held = p.locator(item('f-books')), shut = async () => { if (!await held.locator('.sf-acts').count()) await held.locator('[data-open]').click(); return [await held.locator('[data-review]').count(), await held.getByRole('button', { name: 'Reading again…' }).count()]; };
    eq(await shut(), [0, 1], 'a newer time on it does not give its old step back');
    await p.evaluate(() => { window.__FAILED__ = true; });
    await load('Show fewer marketing items');
    eq(await shut(), [0, 1], 'nor does a read that failed');
    await p.evaluate(() => { window.__FAILED__ = false; });
    // Rebuilt around another record under the same issue: words and step move together.
    await p.evaluate(() => { window.__REBUILT__ = true; const f = window.__FIXTURE_TABLES__.silo_findings.find((x) => x.id === 'f-books'); const s = f.steps[0];
      Object.assign(f, { headline: 'November has no Rent accrual entry', version: f.version + 1, read_at: new Date().toISOString(), steps: [{ ...s, label: 'Draft the November Rent accrual entry', record: { ...s.record, key: 'Rent accrual', label: 'Rent accrual' } }] }); });
    if (!await p.locator(item('f-ads')).count()) await p.locator('.sf-all').click();
    await load('Put marketing first');
    await p.waitForFunction(() => /Rent accrual/.test(document.querySelector('[data-finding="f-books"]').textContent), null, { timeout: 4000 }).catch(() => {});
    const books = p.locator(item('f-books')); if (!await books.locator('[data-review]').count()) await books.locator('[data-open]').click();
    R.ok('then its words and its step name the same record', /November has no Rent accrual entry/.test(await books.innerText()) && /Draft the November Rent accrual entry/.test(await books.innerText()) && await books.locator('[data-review]').isEnabled(), await books.innerText());
    await p.close();
  });

  await part('what comes first', async () => {
    const p = await open({ desk: [DESK(undefined, { suggest: [{ area: 'launches', stance: 'first', days: 3 }] })] });
    await p.locator(item('f-tote')).waitFor();
    await more(p, 'f-ads');
    eq(await p.locator('.sf-menu > *').allInnerTexts(), ['Put marketing first', 'Show fewer marketing items', 'Not now, back tomorrow', 'Not now, only if it gets worse'], 'said in place, about this');
    await p.getByRole('button', { name: 'Put marketing first' }).click();
    await p.waitForFunction(() => document.querySelector('.sf-lead')?.dataset.finding === 'f-ads', null, { timeout: 4000 }).catch(() => {});
    eq(await order(p), ['ads', 'tote', 'books'], 'and it is so at once');
    eq(await rpcs(p, 'silo_today_prefer'), [{ p_area: 'marketing', p_stance: 'first', p_origin: 'said' }], 'kept as something they said');
    await more(p, 'f-ads');
    eq((await p.locator('.sf-menu > *').allInnerTexts())[0], 'Show fewer marketing items', 'already first is not offered again');
    await more(p, 'f-tote'); await p.getByRole('button', { name: 'Show fewer purchasing items' }).click();
    await p.waitForFunction(() => document.querySelector('.sf-all'), null, { timeout: 4000 }).catch(() => {});
    eq([await order(p), await txt(p, '.sf-all').catch(() => '')], [['ads', 'books'], '1 more'], 'fewer leaves the three, and stays in the count');
    await p.getByRole('button', { name: 'What SILO watches and does' }).click();
    const dlg = p.locator('#tc-beacon-map');
    await dlg.getByRole('tab', { name: 'My responsibilities' }).click();
    const first = dlg.locator('[data-group="What comes first"]'); await first.waitFor();
    eq(await first.locator('.tc-control-row > div:first-child').allInnerTexts(), ['Marketing\nYou chose this today', 'Launches\nFrom your department', 'Stock\nFrom your department'], 'each says where it came from');
    R.ok('fewer has its own list', /Purchasing\s+You chose this today/.test(await dlg.locator('[data-group="Show fewer"]').innerText()));
    R.ok('the looks used today are said', /6 of 15 investigations used today/.test(await dlg.locator('[data-group="While you are away"]').innerText()));
    eq((await rpcs(p, 'silo_today_prefer')).length, 2, 'the suggestion changed nothing by being there');
    const sug = dlg.locator('[data-group="Suggested"] .tc-control-row', { hasText: 'Put launches first?' });
    R.ok('it says why', /You handled launches on 3 days/.test(await sug.innerText()));
    await sug.getByRole('button', { name: 'Put first' }).click();
    await p.waitForFunction(() => /You accepted this today/.test(document.querySelector('[data-group="What comes first"]').textContent), null, { timeout: 4000 }).catch(() => {});
    eq((await rpcs(p, 'silo_today_prefer'))[2], { p_area: 'launches', p_stance: 'first', p_origin: 'accepted' }, 'accepted is kept as accepted');
    R.ok('and gone from the suggestions', !/Put launches first/.test(await dlg.locator('.tc-control-mine').innerText()));
    await dlg.locator('[data-group="Show fewer"]').getByRole('button', { name: 'Remove' }).click();
    await p.waitForFunction(() => !document.querySelector('[data-group="Show fewer"]'), null, { timeout: 4000 }).catch(() => {});
    R.ok('removed, it is back to the department\'s', /Purchasing\s+From your department/.test(await first.innerText()));
    await first.locator('select').selectOption('returns');
    await p.waitForFunction(() => /Returns/.test(document.querySelector('[data-group="What comes first"] .tc-control-row').textContent), null, { timeout: 4000 }).catch(() => {});
    R.ok('any area can be added', /^Returns\s+You chose this today/.test(await first.locator('.tc-control-row').first().innerText()));
    await p.evaluate(() => { window.__REFUSE__ = true; });
    await first.getByRole('button', { name: 'Remove' }).first().click();
    await p.waitForFunction(() => /not saved/.test(document.getElementById('status').textContent), null, { timeout: 3000 }).catch(() => {});
    R.ok('a choice that was not saved says so, and stays as it was', /That was not saved/.test(await p.locator('#status').innerText()) && /Returns/.test(await first.innerText()));
    await p.close();
  });

  await part('someone else, and a closed area', async () => {
    // Marketing, without the books.
    const d = DESK(['marketing', 'launches', 'sales']); d.areas.forEach((a) => { if (['close', 'cost', 'cash', 'ap'].includes(a.area)) a.open = false; if (a.area === 'close') Object.assign(a, { stance: 'first', origin: 'said', since: ago(200), tier: 1 }); });
    const broke = (k, t) => ({ check_key: k + '.broke', area_key: k, title: t, slot: 9, active: true, query: 'select BROKENSTORY {{company}}' });
    const p = await open({ desk: [d], silo_findings: [TOTE, ADS], silo_today_checks: [...TABLES().silo_today_checks, broke('cash', 'Cash under the line'), broke('sales', 'Sales by hour')] });
    await p.locator(item('f-ads')).waitFor();
    eq(await order(p), ['ads', 'tote'], 'the same facts, in another order');
    R.ok('a story about a closed area is nowhere on the page', !(await p.locator('.sf').evaluate((n) => n.textContent)).includes('bills fall due'));
    await p.getByRole('button', { name: 'What SILO watches and does' }).click();
    const dlg = p.locator('#tc-beacon-map'), mid = dlg.locator('.tr-mid');
    eq(await dlg.locator('.tc-control-trouble').innerText(), 'Could not be checked: Sales by hour', 'a read that failed is named only where they may look');
    eq(await dlg.locator('.tr-nd').count(), 14, 'every area is on the ring');
    R.ok('it opens on what leads', /^Marketing\s+Meta Trail Cap spent 22% more/.test(await mid.innerText()), await mid.innerText());
    await dlg.locator('[data-area="ap"]').click();
    eq(await mid.innerText(), 'Bills\n\nOutside your access', 'a closed area says that and nothing else');
    R.ok('and its icon gives nothing away', !/tr-nd--/.test(await dlg.locator('[data-area="ap"]').getAttribute('class')) && await dlg.locator('[data-area="ap"]').getAttribute('aria-label') === 'Bills');
    await dlg.getByRole('tab', { name: 'My responsibilities' }).click();
    const first = dlg.locator('[data-group="What comes first"]'); await first.waitFor();
    R.ok('a choice about it stays, saying only that', /Accounting close\s+Outside your access · You chose this/.test(await first.innerText()), await first.innerText());
    R.ok('and it is not offered', !(await first.locator('option').allInnerTexts()).includes('Bills'));
    await p.close();
  });

  await part('the ring', async () => {
    const p = await open();
    await p.locator(item('f-tote')).waitFor();
    await p.getByRole('button', { name: 'What SILO watches and does' }).click();
    const dlg = p.locator('#tc-beacon-map');
    const box = await dlg.evaluate((d) => [d.offsetWidth, d.offsetHeight, d.scrollHeight <= d.clientHeight + 1]);
    R.ok('it is a small window, all of it in view', box[0] === 780 && box[1] <= 440 && box[2], JSON.stringify(box));
    eq(await dlg.locator('[role="tab"]').allInnerTexts(), ['Business', 'My responsibilities'], 'two parts');
    const apart = () => dlg.evaluate((d) => { const b = [...d.querySelectorAll('.tr-nd span')].filter((n) => n.offsetWidth).concat(d.querySelector('.tr-mid')).map((n) => n.getBoundingClientRect());
      const w = d.getBoundingClientRect(); return b.every((x) => x.left >= w.left && x.right <= w.right) && b.every((x, i) => b.every((y, j) => i === j || x.right <= y.left || y.right <= x.left || x.bottom <= y.top || y.bottom <= x.top)); });
    R.ok('no two names print over each other', await apart());
    await dlg.locator('[data-area="stock"]').click();
    R.ok('an area with nothing says so', /Not watched yet|Nothing needs you here/.test(await txt(p, '.tr-mid')));
    eq(await p.evaluate(() => document.activeElement.dataset.area), 'stock', 'the keyboard stays where it was');
    await p.setViewportSize({ width: 390, height: 844 }); await p.waitForTimeout(150);
    R.ok('on a phone it is the same ring', await dlg.locator('.tr-nd').count() === 14 && await apart() && await dlg.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
    await dlg.locator('[data-area="close"]').click();
    await dlg.locator('.tr-mid').getByRole('button', { name: 'Open' }).click();
    await p.locator(item('f-books') + '.sf-open').waitFor({ timeout: 4000 }).catch(() => {});
    R.ok('Open goes to the item, its evidence showing', !(await dlg.evaluate((d) => d.open)) && await p.locator(item('f-books') + ' .sf-body').count() === 1);
    await p.close();
  });

  await part('put off and back', async () => {
    const p = await open();
    await more(p, 'f-tote');
    await p.getByRole('button', { name: 'Not now, only if it gets worse' }).click();
    await p.locator('[data-section="aside"]').waitFor({ timeout: 4000 }).catch(() => {});
    eq(await p.locator('[data-section="aside"] .sf-quietrow').count(), 1, 'it moves to Not now');
    eq((await rpcs(p, 'silo_finding_set_aside'))[0], { p_id: 'f-tote', p_version: 1, p_until: null }, 'kept in the database, with no day');
    if (await p.locator('[data-section="aside"]').count()) {
      await unfold(p, 'aside');
      await p.locator('[data-section="aside"]').getByRole('button', { name: 'Bring back' }).click();
      await p.locator(item('f-tote') + ' .sf-body').waitFor();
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
    await p.getByRole('button', { name: 'Details' }).click();
    await p.locator(item('f-tote') + ' .sf-opt input').nth(1).check();
    await p.getByRole('button', { name: 'Review new date' }).click();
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
    await unfold(p, 'suggest');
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
      silo_today_watch_mutes: [{ id: 'm1', company_entity_id: CO.id, created_by: USER, check_key: 'money.bills_due', until: 'infinity' },
        { id: 'm2', company_entity_id: CO.id, created_by: USER, check_key: 'area.stock', until: 'infinity', stance: 'first', origin: 'said' }] });
    await p.locator(item('f-tote')).waitFor();
    R.ok('what ran on their schedule comes back to the home', /Vendor emails: 3 new/.test(await txt(p, '[data-section="done"]').catch(() => '')));
    R.ok('a question asked on three days is suggested, one asked on two is not', /How much cash/.test(await txt(p, '[data-section="suggest"]').catch(() => '')));
    await p.getByRole('button', { name: 'What SILO watches and does' }).click();
    const dlg = p.locator('#tc-beacon-map');
    R.ok('Business opens on the ring', await dlg.locator('.tr-nd').count() === 14 && await dlg.locator('svg.tr-ring').count() === 0);
    await dlg.getByRole('tab', { name: 'My responsibilities' }).click();
    await dlg.locator('[data-group="Recurring"] .tc-control-row').first().waitFor();
    const mine = await dlg.locator('.tc-control-mine').innerText();
    R.ok('it holds what is theirs: the clock, the schedule, the suggestion, the choice', /SILO is working/.test(mine) && /Vendor emails/.test(mine) && /How much cash/.test(mine) && !/Which orders are late/.test(mine) && /Bills falling due/.test(mine), mine);
    eq(await dlg.locator('[data-group="What you told SILO"] .tc-control-row').count(), 1, 'a choice about an area is not also listed as a paused watch');
    eq((await rpcs(p, 'silo_today_watch_start')).length, 0, 'nothing started by looking');
    await dlg.locator('[data-group="What you told SILO"]').getByRole('button', { name: 'Undo' }).click();
    await p.waitForTimeout(300);
    eq(await p.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'silo_today_watch_mutes' && q._op === 'delete').map((q) => q.filters)), [[{ op: 'eq', col: 'id', val: 'm1' }]], 'a choice can be taken back');
    await p.setViewportSize({ width: 390, height: 844 });
    R.ok('it fits a phone', await dlg.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
    await p.keyboard.press('Escape');
    await p.setViewportSize({ width: 1280, height: 900 });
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

  await part('a home with little on it', async () => {
    const bills = finding({ id: 'f-two', issue_key: 'two', area_key: 'ap', headline: '2 open bills have no invoice attached', stake_usd: 138, clears: false,
      source: { stake_label: 'without an invoice', stake_kind: 'fact', facts: [], picture: { kind: 'list', rows: [{ label: 'Vendor A', value: '$125' }, { label: 'Vendor B', value: '$13' }] } } });
    const p = await open({ silo_findings: [bills], silo_today_checks: [],
      silo_builds: [{ id: 'b1', company_entity_id: CO.id, created_by: USER, title: 'Vendor emails', spec: {}, schedule: { cadence: 'weekdays', at: '07:00', mode: 'append' }, next_run_at: new Date(Date.now() + 36e5).toISOString(), last_run_at: ago(2), last_run_outcome: 'failed', updated_at: ago(2) }] }, { width: 1440, height: 900 });
    await p.locator('.sf-rest .sf-row', { hasText: 'did not run' }).waitFor();
    if (await p.locator('details[data-section="also"]:not([open])').count()) await p.locator('details[data-section="also"] > summary').click();
    const rows = await p.evaluate(() => [...document.querySelectorAll('.sf-row')].filter((r) => r.checkVisibility()).map((r) => { const g = r.querySelector('.sf-glyph'), a = r.querySelector('.sf-pic').firstElementChild.getBoundingClientRect(), b = r.querySelector('.sf-head').getBoundingClientRect(), c = r.closest('.sf-rest'); return { icon: !!g && !!g.querySelector('svg path') && !g.textContent, gap: Math.round(b.left - a.right), round: !!c && parseFloat(getComputedStyle(c).borderRadius) > 0, bars: !!r.querySelector('.cp-cols') }; }));
    eq(rows.length, 2, 'both rows are there');
    R.ok('each has its icon, and no chart of two bare amounts', rows.every((r) => r.icon && !r.bars), JSON.stringify(rows));
    R.ok('the title stands beside it', rows.every((r) => r.gap >= 12 && r.gap <= 40), JSON.stringify(rows));
    R.ok('both cards are round', rows.every((r) => r.round), JSON.stringify(rows));
    await p.close();
  });

  await part('the phone', async () => {
    const PHONE = { width: 390, height: 844 };
    const LATE = finding({ ...TOTE, id: 'f-late', area_key: 'launches', headline: 'Spring drop has no ship date', stake_usd: 300, steps: [] });
    const p = await open({ silo_findings: [TOTE, BOOKS, ADS, LATE, finding({ ...TOTE, id: 'f-w', headline: 'PO-1050 was asked for a new date', status: 'waiting', acted: { receipt: 'Email sent 8:10 AM' }, waiting_on: 'Harbor Mill' })].map((f) => ({ ...f })),
      desk: [DESK(['purchasing'], { suggest: [{ area: 'launches', stance: 'first', days: 3 }] })],
      found_state: [{ on: true, live: true, expires_at: new Date(Date.now() + 9 * 864e5).toISOString(), covers: ['stock.runway'], checked_at: ago(0.2), reading: 0, unread: ['Unposted entries'] }],
      silo_builds: [{ id: 'b1', company_entity_id: CO.id, created_by: USER, title: 'Vendor emails', spec: {}, schedule: { cadence: 'weekdays', at: '07:00', mode: 'append' }, next_run_at: new Date(Date.now() + 36e5).toISOString(), last_run_at: ago(2), last_run_outcome: 'failed', updated_at: ago(2) }],
      silo_today_pulses: [{ area_key: 'sales', slot: 1, active: true, company_entity_id: null, query: 'select STOREFIGURES {{company}}' }],
      silo_area_handoffs: [{ from_area: 'purchasing', to_area: 'stock', company_entity_id: null, active: true, query: 'select HANDBREAK {{company}}' }] }, PHONE, null,
      { chat_run_readonly_query: String(RPC.chat_run_readonly_query).replace("if (s.includes('POCARD'))", `if (s.includes('HANDBREAK')) return [{ state: 'break', headline: 'Three orders landed and are not in stock' }];
        if (s.includes('STOREFIGURES')) return [{ label: 'Net sales today', value: window.__SOLD__ || null, format: 'usd' }, { label: 'Orders', value: 0 }];
        if (s.includes('POCARD'))`) });
    await p.locator(item('f-tote')).waitFor();
    await p.locator('.tc-ring-n:not([hidden])').waitFor();
    await p.locator('.tc-header-identity [data-canvas-greeting]').waitFor();
    // What is on the screen: three lines and one way to the rest.
    eq(await p.locator('.sf-item > .sf-row:visible').count(), 3, 'three lines, the older story and the fourth item are not among them');
    eq([await p.locator('.sf-lead').count(), await p.locator('.sf .bcn-btn').count(), await p.locator('.sf details').count()], [0, 2, 0], 'no fold until something is opened');
    eq(await p.locator(item('f-tote') + '.sf-first .sf-acts > *').allInnerTexts(), ['Review email', 'Details'], 'the first line carries its press and its details, the others carry none');
    eq(await p.locator('.sf-item > .sf-in').count(), 1, 'and only the first shows more than its line');
    R.ok('a line says what is needed and the amount', /^Ask Harbor Mill to ship part of PO-1042 early\s*\$12,672 sales at risk\s*›$/.test((await txt(p, item('f-tote') + ' > .sf-row')).trim()), await txt(p, item('f-tote')));
    R.ok('what could not be checked is said beside the title', /1 could not be checked/.test(await txt(p, '.sf-top')));
    const box = (sel) => p.locator(sel).first().boundingBox();
    const ring = await box('[data-canvas-map]'), bell = await box('[data-silo-action="bell"]'), hello = await box('[data-canvas-greeting]');
    R.ok('the ring is the last thing in the header, top right', ring.x + ring.width > 372 && ring.y < 20 && bell.x + bell.width <= ring.x + 1 && Math.abs(bell.y + bell.height / 2 - ring.y - ring.height / 2) < 6, JSON.stringify([ring, bell]));
    R.ok('one header line, not two', hello.y < 40 && (await box('.tc-cmd')).y < 90);
    eq(await p.locator('.tc-breaks:visible, .tc-donebtn:visible, .tc-chats-toggle:visible, .tc-workflows-open:visible, .silo-nav-toggle:visible, .silo-crumbs:visible').count(), 0, 'nothing else stands in it');
    eq([await txt(p, '.tc-ring-n'), await p.locator('[data-canvas-map]').getAttribute('aria-label')], ['1', 'What SILO watches and does, 1 break'], 'the ring carries the breaks');
    eq(await p.locator('.tc-pulses:visible').count(), 0, 'a store strip with nothing in it is left out');
    eq(await p.locator('.tc-pulses .tc-fig').count(), 2, 'though it was read');

    // One open at a time, then its numbers, then its own review in place.
    await p.locator(item('f-books') + ' > .sf-row').click();
    await p.locator(item('f-tote') + ' > .sf-row').click();
    eq(await p.locator('.sf-open').evaluateAll((n) => n.map((x) => x.dataset.finding)), ['f-tote'], 'one open at a time');
    R.ok('opened: why, how much, and that it is an estimate', /Canvas Tote sells out Jan 6.*\$12,672 in sales at risk, estimate/s.test(await txt(p, item('f-tote'))) && /Purchasing/.test(await txt(p, item('f-tote') + ' .sf-meta')));
    eq(await p.locator(item('f-tote') + ' [data-fact]').count(), 0, 'the numbers wait for Details');
    await p.locator(item('f-tote') + ' [data-details]').click();
    eq(await p.locator(item('f-tote') + ' [data-fact]').count(), 4, 'Details shows what SILO found');
    eq(await p.evaluate(() => document.activeElement.textContent), 'Hide details', 'the press that opened it keeps the keyboard');
    eq(await small(p, '.sf button:visible, .tc-bar-r > button:visible, .silo-bell > button'), [], 'a thumb can hit every press');
    R.ok('nothing runs off the side', await fits(p));
    await p.locator(item('f-tote') + ' [data-review]').click();
    await p.locator(item('f-tote') + ' .sf-review').waitFor();
    eq((await rpcs(p, 'silo_finding_acted')).length, 0, 'opening it does nothing');
    await p.locator(item('f-tote')).getByRole('button', { name: 'Back', exact: true }).click();
    await p.locator(item('f-tote') + ' > .sf-row').click();
    eq(await p.locator('.sf-open').count(), 0, 'and it shuts');

    // Everything else. What just came in stands over it until it is put away.
    for (const x of await p.locator('.tc-banner-x:visible').all()) await x.click();
    await p.waitForFunction(() => !document.querySelector('.tc-banner'));
    const rest = p.locator('.tc-phone-sheet[open]');
    await p.locator('.sf-else').click();
    eq(await rest.locator('h3').allInnerTexts(), ['Also needs you', 'SILO is following up', 'Also noticed', 'Suggested', 'Could not be checked'], 'all the rest, named');
    eq(await p.locator('.sf-else i').innerText(), String(await rest.locator('section > :not(h3)').count()), 'its count is what it holds');
    R.ok('a run that did not finish is with what also needs them', /Vendor emails did not run/.test(await rest.locator('section').first().innerText()));
    R.ok('it names what could not be checked', /Unposted entries/.test(await rest.innerText()));
    await p.keyboard.press('Escape');
    R.ok('Escape shuts it and goes back', await p.locator('.tc-phone-sheet[open]').count() === 0 && await p.evaluate(() => document.activeElement.classList.contains('sf-else')));
    await p.locator('.sf-else').click();
    await rest.getByRole('button', { name: /Spring drop/ }).click();
    R.ok('one chosen there opens on the home, with the three', await p.locator('.tc-phone-sheet[open]').count() === 0 && await p.locator(item('f-late') + '.sf-open').count() === 1 && await p.locator('.sf-item > .sf-row:visible').count() === 4);
    await p.locator(item('f-late') + ' > .sf-row').click();
    eq(await p.locator('.sf-item > .sf-row:visible').count(), 3, 'and goes back there');
    await p.locator('.sf-else').click();
    await rest.getByRole('button', { name: 'Bring back' }).click();
    R.ok('a press in it works on the page', (await rpcs(p, 'silo_finding_bring_back')).length === 1 && await p.locator(item('f-w') + '.sf-open').count() === 1);

    // Nothing the header held is out of reach.
    await p.locator('[data-canvas-map]').click();
    const dlg = p.locator('#tc-beacon-map');
    R.ok('the ring names the break and what was done', /1 break/.test(await dlg.innerText()) && /Three orders landed and are not in stock/.test(await dlg.innerText()) && await dlg.locator('summary', { hasText: 'Done this week' }).count() === 1);
    eq(await dlg.locator('.tr-nd').count(), 14, 'and is still the whole business');
    await dlg.locator('.tc-control-beside .sf-row').first().click();
    await p.waitForTimeout(200);
    R.ok('a break opens where it is worked', !await dlg.evaluate((d) => d.open) && /not in stock/.test(await txt(p, '[data-head]')));
    eq(await p.locator('.tc-header-title').innerText(), 'Today', 'away from the home the header says where Back goes');
    await p.keyboard.press('Escape'); await p.locator('.sf-else').waitFor();
    const more = async (name) => { await p.locator('[data-pal-open]').click(); await rest.getByRole('button', { name }).click(); };
    await more('Chats');
    R.ok('chats open from the bar', await p.locator('.tc-chats-new').isVisible());
    await p.locator('.tc-chats-shut').click(); await p.waitForTimeout(300);
    R.ok('and shut', !await p.locator('.tc-chats-new').isVisible());
    await more('Library');
    eq(await p.locator('#tc-workflows-dialog .tc-workflow-nav button').allInnerTexts(), ['Saved reports', 'Boards'], 'so does the Library');
    await p.keyboard.press('Escape');
    await p.waitForTimeout(100);
    R.ok('and gives the keyboard back to the bar', await p.evaluate(() => document.activeElement.hasAttribute('data-pal-open')));
    await more('All actions');
    R.ok('and every action', await p.locator('[data-pal] input').isVisible());
    await p.keyboard.press('Escape');
    await p.locator('[data-silo-action="bell"]').click();
    R.ok('notifications open inside the screen', await p.locator('.silo-bell-panel').evaluate((n) => { const r = n.getBoundingClientRect(); return r.width > 200 && r.left >= 0 && r.right <= innerWidth; }));
    await p.keyboard.press('Escape');
    await p.locator('[data-silo-action="nav-menu"]').click(); await p.waitForTimeout(300);
    const was = await p.evaluate(() => document.documentElement.dataset.theme);
    await p.getByRole('button', { name: 'Dark or light' }).click();
    R.ok('the menu holds the theme and signing out', await p.evaluate(() => document.documentElement.dataset.theme) !== was && await p.getByRole('button', { name: 'Sign out' }).last().isVisible());
    await p.locator('.silo-nav-backdrop, [data-silo-backdrop]').first().evaluate((n) => n.click()).catch(() => {});

    // A turned phone, or a desktop: the home as it was.
    await p.setViewportSize({ width: 1280, height: 900 }); await p.waitForTimeout(400);
    eq([await p.locator('.sf-lead').count(), await p.locator('.sf-else').count(), await p.locator('.tc-chats-toggle:visible').count(), await p.locator('.tc-ring-n:visible, .tc-menu-account:visible, .tc-chats-shut:visible').evaluateAll((n) => n.map((x) => x.className).join())], [1, 0, 1, ''], 'a wide screen keeps its cards and its header');
    R.ok('and its greeting over the bar', await p.locator('.tc-beacon-intro [data-canvas-greeting]').count() === 1);
    await p.close();

    // Turned in the middle of an email on an item that is not one of the three.
    const turn = await open({ silo_findings: [BOOKS, ADS, finding({ ...BOOKS, id: 'f-ap', area_key: 'ap' }), finding({ ...TOTE, id: 'f-4', area_key: 'launches', stake_usd: 300 })].map((f) => ({ ...f })), desk: [DESK(['close'])] }, PHONE);
    await mailServer(turn);
    await turn.locator('.sf-else').click();
    await turn.locator('.tc-phone-sheet[open]').getByRole('button', { name: /Ask Harbor Mill/ }).click();
    await turn.locator(item('f-4') + ' [data-review]').click();
    await turn.waitForFunction(() => { const n = document.querySelector('.sf-review textarea'); return n && !n.disabled; });
    await turn.locator('.sf-review textarea').fill('Half of it now, please.');
    const same = async (where) => {
      eq(await turn.locator(item('f-4') + ' .sf-review textarea').evaluateAll((n) => n.map((x) => [x.value, x === document.activeElement])), [['Half of it now, please.', true]], where + ': the same email, still being written');
      R.ok(where + ': and Back beside it', await turn.locator(item('f-4')).getByRole('button', { name: 'Back', exact: true }).isVisible());
    };
    await turn.setViewportSize({ width: 844, height: 390 }); await turn.waitForTimeout(400);
    await same('turned');
    eq(await turn.locator('.sf-lead').count(), 1, 'on the wide layout');
    await turn.evaluate(async () => {
      const reads = () => window.__QUERIES__.filter((q) => q.table === 'rpc:silo_findings_list').length, before = reads();
      window.__FIXTURE_TABLES__.silo_findings[3].status = 'resolved';
      while (reads() === before) { await window.SiloToday.refresh(); await new Promise((r) => setTimeout(r, 30)); }
      await new Promise((r) => setTimeout(r, 300));
    });
    await turn.setViewportSize(PHONE); await turn.waitForTimeout(400);
    await same('settled elsewhere and turned back');
    await turn.locator(item('f-4')).getByRole('button', { name: 'Back', exact: true }).click();
    await turn.locator(item('f-4')).waitFor({ state: 'detached' });
    R.ok('Back shows it as it is now', true);
    await turn.close();

    const off = await open({ found_state: [{ on: true, live: false, covers: [], checked_at: null, reading: 0, unread: [] }], silo_findings: [], silo_delegate_grants: [] }, PHONE);
    await off.locator('.sf-turn').waitFor();
    R.ok('not checking says so, with its press', /Not checking/.test(await txt(off, '.sf-top')));
    await off.getByRole('button', { name: 'Turn on' }).click();
    await off.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'rpc:silo_delegate_grant_start'));
    R.ok('and it turns on', true);
    await off.close();

    const none = await open({ found_state: [{ on: false }] }, PHONE);
    eq([await none.locator('.tc-calm').count(), await none.locator('.sf-else').count(), await none.locator('.tc-chats-toggle:visible').count(), await none.locator('.silo-nav-toggle:visible').count(), await none.locator('.tc-menu-account').count()], [0, 0, 1, 1, 0], 'where findings are off the phone is as it was');
    await none.close();
  });

  await suite.close();
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
