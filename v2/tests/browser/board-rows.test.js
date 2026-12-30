/* A board's rows, opened and worked on in place (v2/board-work.mjs).
 *
 *   1. a value is a record only when the type's card answers for it as this
 *      person: an id the tile hides, a PO number, a vendor; a name nobody
 *      holds stays plain text, and so does an invoice number two bills share
 *   2. the row opens under itself, on the board, with the record as it is NOW,
 *      and says what the tile has wrong
 *   3. nothing is written until the press; each press sends what was reviewed
 *   4. a refusal is shown and nothing reads as done
 *   5. after a press the board is read again and the row is still open
 *   6. a PO's step goes through SILO's own approval card
 *   7. sorting keeps the open row; Escape closes it and gives focus back
 *   8. a phone and dark; nothing opens while the board is being edited
 *   9. a build's table rows work the same
 *  10. SILO speaks first: what needs a person among the records on this board,
 *      each opening its own review in its own row; "Not now" is remembered
 *  11. a date is tried before it is saved: dragged, by keyboard or from its
 *      review; tiles over the same rows follow, one that did its own totals
 *      says it does not; nothing is written until Save, which reads the record
 *      again; Drop it puts everything back; a saved date can be undone
 *  12. a small ask changes the board: sort, columns, search, a tried date, a
 *      review opened for the person named; an ask it does not know exactly, or
 *      that names two records, goes to SILO
 *  13. a tile whose last row went: nothing on it "needs you", the receipt stays
 *  14. the CSV has the columns on screen, and a build's refresh keeps the what-if
 *  15. "More" is the catalog: what this person may do to this kind of record,
 *      on the open record, and the row is read again after it; where it goes
 *      and with what is on screen before it can be pressed
 *  16. the rows of a list SILO made for someone open the same way
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS. */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('board-rows');
const SHOTS = process.env.V2_SHOT_DIR;
const MUT = process.env.BOARD_ROWS_MUTATION || '';
const W = '/board-work.mjs';
const PAPER = '/bill-paper.mjs';
const MUTATIONS = {
  // A tile read again says nothing.
  silenttile: ['/dashboard-page.js', "else if (came === 'loaded') setStatus(", "else if (came === 'never') setStatus("],
  // An approval left open waits for the catalog before it closes.
  moneywaits: ['/silo-builds.mjs', 'o.onMoney(false); void learn()', 'void learn()'],
  // A press on it is not asked about again.
  moneypress: [W, '        stillMay(doing);\n', ''],
  // A paid bill still counts the days past its date.
  paidlate: [PAPER, 'const near = settled || ', 'const near = '],
  // An order due on a day still ahead is drawn as late.
  aheadlate: [PAPER, "node('em', late ? 'is-neg' : ''", "node('em', 'is-neg'"],
  // The receipt's button runs out of its panel.
  cutoff: ['/canvas-design.css', '{ flex-wrap: wrap; align-items: flex-start; gap: 10px; padding: 12px; color', '{ gap: 10px; padding: 12px; color'],
  // No invoice still takes a whole panel.
  tallempty: ['/canvas-design.css', '> * { min-height: 0; }\n.tc-bill > .tc-bill-paper:not', '> * { min-height: 272px; }\n.tc-bill > .tc-bill-paper:not'],
  // The proof of payment is shown as the invoice.
  proofshown: [PAPER, " && !text(f.file_path).includes('/confirmation/')", ''],
  // The invoice stays as first read when the bill is read again.
  oldpaper: [W, '    if (at.paper) at.paper.dispose();\n    at.paper = billFile(o, bill);', '    at.paper ||= billFile(o, bill);'],
  // A file is taken for what it is called.
  trustsname: [PAPER, "  return null;\n}\n\nconst dayAt", "  return 'image/png';\n}\n\nconst dayAt"],
  // An order still on the water reads as here.
  seemshere: [PAPER, 'waiting: !!step && step.is_open === true && step.needs_receipt !== true', 'waiting: false'],
  // The blue ground stays under a form that approves nothing.
  alwaysblue: ['/canvas-design.css', '.tc-bill--open > .tc-bill-ask:not(:has(.tc-review:not(.tc-review--approve))),', '.tc-bill--open > .tc-bill-ask,'],
  // An approved bill still says "You approve".
  asksagainst: [W, "box.classList.toggle('tc-bill--open', approvable(bill));", "box.classList.add('tc-bill--open');"],
  // "More" goes with the review it sat in.
  losesmore: [W, 'if (work.contains(flip)) acts.append(flip); ', ''],
  // The line keeps saying it is open below.
  staleline: [W, 'open = null; here(); if (paper) paper.dispose();', 'open = null; if (paper) paper.dispose();'],
  // Any value in a named column is offered as a record.
  unproven: [W, "if (!key || !cards.get(m.type + '|' + key) || !body.contains(tr)) continue;", 'if (!key || !body.contains(tr)) continue;'],
  // The record is drawn as the tile had it.
  stalecard: [W, "    cards.delete(at.type + '|' + at.key);\n", ''],
  // The tile being out of date goes unsaid.
  quietchange: [W, 'if (moved.length) {', 'if (false) {'],
  // A refusal reads as saved.
  falsedone: [W, "if (r.error) throw Error(r.error.message || 'That was not saved.');", ''],
  // The board keeps showing the old figures.
  norefresh: [W, '    at.focus = true;\n    o.board().refresh();\n', ''],
  // The open row is lost when the tile is read again.
  losesrow: [W, '    if (open && open.widget === widget.id) place(body);\n    held', '    held'],
  // The due date is sent as it is typed over, not as it was reviewed.
  noreview: [W, 'p_reviewed_due: r.due_date', 'p_reviewed_due: to'],
  // A row opens in the middle of an edit.
  opensediting: [W, "if (document.body.classList.contains('is-editing-dashboard')) return;", ''],
  // A press on a record's name also filters the board.
  bubbles: [W, 'e.stopPropagation(); toggle(', 'toggle('],
  // The task ignores the workspace's off switch.
  taskunswitched: [W, "await allowed('create_silo_task');", ''],
  // Sorting shuffles which record a line is.
  wrongrow: ['/chart-adapter.js', 'data-row="${at.get(r)}"', 'data-row="${shown.indexOf(r)}"'],
  // A press before what it will send is on screen.
  pressblind: ['/beacon-work-review.mjs', 'busy || done || unread ||', 'busy || done ||'],
  // What could not be read counts as read.
  unreadsends: ['/beacon-work-review.mjs', '    if (!list) {', '    if (!list) { unread = false; refresh();'],
  // The function is not told what was on screen.
  unbound: ['/beacon-work-review.mjs', 'body: FACTS ? { ...ask.data.body, expected } : ask.data.body', 'body: ask.data.body'],
  // What it will send is never shown.
  nofacts: ['/beacon-work-review.mjs', '    await showFacts(on.id);\n', ''],
  // SILO speaks about records that are not on this board.
  needsall: [W, 'if (at) take(', 'take('],
  // Its button opens the record and leaves the person to find the review.
  needsopen: [W, 'if (want) go(want);', ''],
  // The record's own actions wait for the catalog to be read.
  holdsback: [W, '    const mine = (type.row_actions || []).filter(may);', '    await catalog(); const mine = (type.row_actions || []).filter(may);'],
  // What Today found about a record here goes unsaid.
  nostories: [W, 'for (const s of o.stories()) {', 'for (const s of []) {'],
  // "Not now" is forgotten.
  forgets: [W, 'const put = aside(),', 'const put = [],'],
  // Searching a table hides what needs a person.
  searchhides: [W, 'new Set([...rows.slice(0, MOST), ...named', 'new Set([...named'],
  // A tile that totals in SQL looks as if it followed.
  silenttotals: [W, 'if (out && !pill)', 'if (false)'],
  // A window total is redrawn as if it had been worked out again.
  windowtotals: [W, "if (!/\\bover\\s*\\(/i.test(widget.query_sql || '')) for", 'for'],
  // Dropping a date saves it.
  dropsaves: [W, 'if (day !== l.day) stage(mark.type,', 'if (day !== l.day) void DATES.set_bill_due_date.save({ id: dot.dataset.key, due_date: l.day }, day); if (day !== l.day) stage(mark.type,'],
  // What is saved is compared with the tile, not with the record as it is.
  staletry: [W, 'l.now = l.D && await l.D.read(l.t.key);', 'l.now = { ...(await l.D.read(l.t.key)), due_date: l.t.from };'],
  // A record that moved since is saved over, unseen.
  savesmoved: [W, 'if (same) {', 'if (true) {'],
  // Drop it leaves the board drawn with the tried dates.
  dropkeeps: [W, 'tried.clear(); retry(); }', 'tried.clear(); paintTried(); }'],
  // Undo writes the same date again.
  undosame: [W, 'await D.save({ ...record, [D.col]: input.value || null }, from); return say(from)', 'await D.save(record, input.value || null); return say(from)'],
  // Every ask over a board is swallowed by it.
  swallows: [W, '    return false;\n  }\n\n  return {', '    return true;\n  }\n\n  return {'],
  // An ask naming two records picks one of them.
  guesses: [W, "|| (T.row_actions || []).includes(a))); if (who.length !== 1) return false;", "|| (T.row_actions || []).includes(a))); if (!who.length) return false;"],
  // "Two weeks" is always counted from today.
  fromtoday: [W, '|| !base || base < now ? now : base', '|| true ? now : base'],
  // Approve in words approves.
  wordsapprove: [W, '  function openOn(at, action, person, hint) {', "  function openOn(at, action, person, hint) {\n    if (action === 'approve_payment_request') void rpc('beacon_approve_payment_request', {});"],
  // A tile opened full screen cannot open its rows.
  fullscreen: [W, 'seen.get(id)?.[2];', "o.root.querySelector('.dw[data-widget-id=\"' + CSS.escape(id) + '\"] [data-role=\"body\"]');"],
  // Full screen, the tile is never read again.
  fsstale: ['/dashboard-renderer.js', ' || lifted.get(el);', ';'],
  // "No money actions" stops at the build's own buttons.
  moneyrows: [W, "const may = (a) => !a || !(o.refuses && o.refuses(a));", 'const may = () => true;'],
  moneyundo: [W, 'if (bar.isConnected) retry(); },', '},'],
  moneydates: [W, "if (!may(o.types()[type].date_action)) {", 'if (false) {'],
  // A build's rows are words only.
  buildplain: ['/silo-builds.mjs', 'setStatus: say, onTable: o.rowWork && onRows, onPoint: o.onPoint, look: o.look,', 'setStatus: say, onPoint: o.onPoint, look: o.look,'],
  // The rows of a list SILO made are words only.
  listplain: ['/silo-builds.mjs', "if (g && g.source && node) void onRows({ id: 'grid', title: g.title || '' }, gridRows(g), node, null);", ''],
  // The list is not read again after a change.
  liststale: ['/silo-builds.mjs', '{ ...f, refresh: () => void run() }', 'f'],
  // The id that says which record a row is stays behind.
  listunkeyed: ['/silo-builds.mjs', "...(g.key && !r._manual ? { [g.key]: r._key } : {})", ''],
  // The last row went, and SILO still speaks about it.
  emptyspeaks: ['/dashboard-renderer.js', "if (onTable && widget.visual_type === 'table') onTable(widget, rows, body, metadataOf(widget), {});", ''],
  // The receipt goes with the last row.
  emptyreceipt: [W, 'if (!body.contains(open.node)) body.prepend(open.node); return;', 'return;'],
  // A hidden column is still in the file.
  csvhidden: ['/dashboard-renderer.js', 'tableCsv(rows, shownAs(w, w.visual_config || {})', 'tableCsv(rows, (w.visual_config || {})'],
  // A build read again draws the old dates under a bar that says otherwise.
  buildforgets: ['/silo-boards.mjs', 'if (trying) runtime.setOverlay(trying);', ''],
  // A build read again throws away what stands beside its tiles.
  buildclears: ['/silo-builds.mjs', "if (!n.matches('[data-board-needs], .tc-tried')) n.remove();", 'n.remove();'],
  // A labelled record is also a link, so one press does two things.
  linksinside: ['/dashboard-renderer.js', '(!options.onTable || ', '(true || '],
  // An action this person may not run is offered.
  // Every button is on screen at once.
  allout: [W, '    menu(false);\n', '    menu(true);\n'],
  // A line keeps a second copy of what its own "More" holds, or loses what it does not.
  twice: [W, 'void tidy(named);', ''],
  stripsall: [W, 'if (offers(type, b.dataset.rowAction)) b.remove();', 'b.remove();'],
  offersall: [W, 'filter((r) => can.has(r.capability))', 'filter(() => true)'],
  // An action about some other kind of record is offered.
  offersany: [W, '&& takesRecord(c, T.target_table)', ''],
  // The record is not handed over, and is asked for again.
  asksagain: [W, 'row && { table:', 'false && { table:'],
  // The row is not read again after it.
  moresilent: [W, 'if (card) { watch.disconnect(); void ctx.done(card); }', ''],
  // A step carried out from a row leaves the board as it was.
  stepquiet: ['/today-canvas.js', "if (d.state === 'done') row.done();", ''],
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

const USER = 'test-user', MATE = 'aaaaaaaa-0000-4000-8000-000000000002';
const CO = { id: '11111111-1111-1111-1111-111111111111', title: 'Acme', entity_key: 'acme' };
const D1 = '22222222-2222-4222-8222-222222222221';
const B1 = 'bbbbbbbb-0000-4000-8000-000000000001', B2 = 'bbbbbbbb-0000-4000-8000-000000000002', B3 = 'bbbbbbbb-0000-4000-8000-000000000003';
const widget = (id, title, sql, y, config) => ({ id, dashboard_id: D1, title, visual_type: 'table', visual_config: config || {}, layout: { x: 0, y, w: 12, h: 6 }, sort_order: y,
  report_id: 'R' + id, report_title: title, query_sql: sql, query_index: 0, report_query_count: 1, report_source: 'user', report_visibility: 'company', report_columns_metadata: null, report_parameters: null });
const type = (record_type, label, target_table, more) => ({ record_type, company_entity_id: null, label, target_table, active: true, key_columns: [], alias_columns: [], alias_query: null, row_actions: ['create_silo_task'],
  card_query: `select CARD_${record_type} {{company}} any({{keys}})`, ...more });
const TABLES = (more) => ({
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id },
    { id: MATE, name: 'Sam Reyes', email: 'sam@example.com', role: 'member', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }, { user_id: MATE, entity_id: CO.id, role: 'member' }],
  silo_today_checks: [{ check_key: 'ap.vendor', area_key: 'cash', title: 'Vendor', slot: 1, active: true, query: 'select STORY {{company}}' }, { check_key: 'ap.other', area_key: 'cash', title: 'Other', slot: 2, active: true, query: 'select ELSEWHERE {{company}}' }], silo_board_areas: [{ area_key: 'cash', label: 'Cash', slot: 10, open_href: '/v2/cash.html', active: true }],
  silo_today_record_sources: [], silo_today_watch_offers: [], silo_today_watch_mutes: [],
  company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  silo_today_kept: [], silo_chat_saved_reports: [], silo_chat_responses: [], report_email_schedules: [], supported_business_timezones: [],
  silo_build_versions: [], dashboard_filter_views: [], launch_tasks: [], payment_request_activity: [],
  silo_record_types: [
    type('bill', 'Bill', 'payment_requests', { key_columns: ['bill_id'], alias_columns: ['invoice_number'], alias_query: 'select ALIAS_bill {{company}} any({{keys}})', needs_query: 'select NEEDS_bill {{company}} any({{keys}})', date_columns: ['due_date'], date_action: 'set_bill_due_date',
      row_actions: ['approve_payment_request', 'set_bill_due_date', 'note_payment_request', 'assign_bill', 'create_silo_task'] }),
    type('po', 'Purchase order', 'po_headers', { key_columns: ['po_name'], row_actions: ['set_po_arrival', 'send_po_email', 'create_silo_task'] }),
    type('vendor', 'Vendor', null, { key_columns: ['vendor_name'] })],
  silo_action_capabilities: [{ capability: 'send_po_email', noun: 'PO email', target_table: 'po_headers', record_write: null, active: true },
    ...[['send_away', 'Send it away', 'payment_requests'], ['not_mine', 'Not for me', 'payment_requests'], ['other_kind', 'Something on a launch', 'launch_calendar']].map(([capability, label, table]) => ({
      capability, label, catalog_state: 'canvas', active: false, service_kind: 'edge', service_ref: 'send-away', page_href: '/v2/request_manager.html',
      inputs: { type: 'object', 'x-silo-edge': true, 'x-facts': 'select SENDS {{company}} {{record}}', required: ['the_record'], properties: { the_record: { type: 'string', title: 'Payment request', 'x-record': { table, column: 'the_record', find_by: 'invoice_number' } } } } }))],
  payment_requests: [
    { id: B1, company_entity_id: CO.id, invoice_number: 'INV-1', vendor_name: 'Northline', amount_due: 125, due_date: '2027-01-05', workflow_status: 'new', completed: false, assigned_to: null },
    { id: B2, company_entity_id: CO.id, invoice_number: 'INV-2', vendor_name: 'Beam', amount_due: 80, due_date: null, workflow_status: 'approved', completed: false, assigned_to: null }],
  po_headers: [{ id: 'cccccccc-0000-4000-8000-000000000001', company_entity_id: CO.id, po_name: 'PO-7', expected_arrival_date: '2027-02-01' }],
  silo_builds: [{ id: 'b-1', title: 'Bills build', company_entity_id: CO.id, created_by: USER, version: 1, shared: false, updated_at: '2026-12-20T10:00:00Z',
    spec: { sources: [{ id: 'S1', kind: 'sql', sql: 'select BILLS' }], blocks: [{ type: 'table', title: 'Open bills', source: 'S1' }] }, rows: [], schedule: null }],
  dashboards_v: [{ id: D1, name: 'Cash this week', description: null, visibility: 'company', source: 'user', created_by: USER, created_by_name: 'Jenny', company_entity_id: CO.id, updated_at: '2026-12-21T10:00:00Z', filter_state: {}, widget_count: 3 }],
  dashboard_widgets_v: [
    widget('T1', 'Open bills', 'select BILLS', 0, { columns: ['vendor_name', 'amount_due', 'due_date'] }),
    widget('T2', 'Invoices', 'select INVOICES', 6),
    { ...widget('T3', 'On order', 'select POS', 12), report_columns_metadata: { po_name: { record: 'po' } } }],
  ...more,
});
const RPC = {
  chat_run_readonly_query: (args) => {
    const q = String((args && args.query) || '');
    const story = (headline, key) => [{ headline, watch: '1', stake_usd: 10, stake_label: '$10', records: [{ type: 'vendor', key }], label: 'a', value: 1 }];
    if (q.includes('SENDS')) return (window.__SENDS__ = (window.__SENDS__ || 0) + 1) === 1 ? { __error: { message: 'canceling statement due to statement timeout' } } : { __delay: 700, rows: [{ label: 'To', value: 'intake@pay.example', expected: { to: 'intake@pay.example' } }, { label: 'File', expected: { files: ['f1'] }, value: q.includes("'bbbbbbbb-0000-4000-8000-000000000001'::uuid") && q.includes("'11111111-1111-1111-1111-111111111111'::uuid") ? 'one.pdf' : 'wrong bill' }] };
    if (q.includes('STORY')) return story('Northline raised its prices.', 'Northline');
    if (q.includes('ELSEWHERE')) return story('Zed is late.', 'Zed');
    const w = window.__WORLD__ ||= { due: '2027-01-05', reads: 0 };
    const B = 'bbbbbbbb-0000-4000-8000-00000000000';
    const asked = (all) => all.filter((r) => q.includes("'" + (r.key || r.label) + "'"));
    if (q.includes('NEEDS_bill')) return [
      { key: B + '2', headline: 'Beam has no due date.', detail: '$80.00', action: 'set_bill_due_date', rank: 2 },
      ...(w.due < '2027-01-10' ? [{ key: B + '1', headline: 'Northline is not approved.', detail: '$125.00', action: 'approve_payment_request', rank: 1 }] : []),
      { key: B + '7', headline: 'Someone else is past due.', detail: '', action: 'approve_payment_request', rank: 1 }];
    if (q.includes('TWINS')) return ['4', '5'].map((n) => ({ bill_id: B + n, who: 'Twin', total: 5 }));
    if (q.includes('CARD_bill')) return asked([...['4', '5'].map((n) => ({ key: B + n, name: 'Twin', facts: [] })), { key: B + '1', name: 'INV-1', facts: [{ text: 'Northline' }, { text: 'Due ' + w.due }] }, { key: B + '2', name: 'INV-2', facts: [{ text: 'Beam' }] }]);
    if (q.includes('CARD_po')) return asked([{ key: 'PO-7', name: 'PO-7', facts: [{ text: 'Harbor Mill' }, { text: window.__LANDS__ || 'Lands Feb 1' }] }]);
    if (q.includes('CARD_vendor')) return asked([{ key: 'Northline', name: 'Northline', facts: [] }]);
    // One bill holds INV-2; INV-9 is on two, so nothing answers for it.
    if (q.includes('silo_business_today')) return [{ day: '2026-12-23' }];
    if (q.includes('RUNNING')) return [{ bill_id: B + '1', due_date: '2026-12-20', running_total: 125 }];
    if (q.includes('TOTALS')) return [{ due_total: 214 }];
    if (q.includes('ALIAS_bill')) return q.includes("'INV-2'") ? [{ label: 'INV-2', key: B + '2' }] : [];
    if (q.includes('BILLS')) { w.reads += 1; if (window.__EMPTY__) return []; return [
      { bill_id: B + '1', vendor_name: 'Northline', amount_due: 125, due_date: '2026-12-20' },
      { bill_id: B + '3', vendor_name: 'Ghost Co', amount_due: 9, due_date: null },
      { bill_id: B + '2', vendor_name: 'Beam', amount_due: 80, due_date: null }]; }
    if (q.includes('INVOICES')) return [{ invoice_number: 'INV-2', vendor_name: 'Northline', total: 80 }, { invoice_number: 'INV-9', vendor_name: 'Nobody', total: 5 }];
    if (q.includes('POS')) return [{ po_name: 'PO-7', units: 400 }, { po_name: 'Misc', units: 3 }];
    return [];
  },
  silo_business_timezone: () => 'America/Los_Angeles',
  silo_operation_on_for_me: (args) => !(window.__OFF__ || []).includes(args.p_capability),
  po_builder_can_write: () => true,
  beacon_set_bill_due_date: (args) => { window.__WORLD__.due = args.p_due; if (window.__KEEPS__) window.__FIXTURE_TABLES__.payment_requests.find((r) => r.id === args.p_id).due_date = args.p_due; return { id: args.p_id, due_date: args.p_due, saved: true }; },
  beacon_assign_bill: () => ({ saved: true }),
  silo_operation_catalog: () => window.__LATE__ ? { __delay: 6e4, rows: [] } : ['send_away', 'other_kind'].map((capability) => ({ capability, runnable: true })).concat([{ capability: 'not_mine', runnable: false }]),
  beacon_edge_request: (args) => ({ function: 'send-away', body: { ...args.p_args, once: true } }),
  beacon_approve_payment_request: () => ({ __error: { message: 'Not approved: the bill changed since you reviewed it, or it is not yours to approve.' } }),
};
const EDGE = { 'silo-chat': { body: { answer: 'ok', queries_run: [] } } };
const CANVAS = '/v2/today.html?canvas=beacon';
const until = (page, fn, arg, ms) => page.waitForFunction(fn, arg, { timeout: ms || 8000 });
const opens = (page, tile) => page.$$eval(`.dw[data-widget-id="${tile}"] .tc-row-open`, (es) => es.map((e) => e.innerText.trim() + '=' + e.dataset.recordType));
const calls = (page, table) => page.evaluate((t) => window.__QUERIES__.filter((q) => q.table === t).map((q) => q.args || q.rows || q.patch), table);
const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(500); await page.screenshot({ path: `${SHOTS}/${name}.png` }); } };
const press = '.tc-row-acts > button:has-text("$"), .tc-row-rest button:has-text("$")';
/** One button and "More": whatever is not the first thing is in the list. */
const act = async (page, name) => {
  const b = page.locator(press.split('$').join(name)).first();
  await b.waitFor({ state: 'attached' });
  if (!(await b.isVisible())) await page.click('.tc-row-detail [data-more]');
  await b.click();
};
const offered = (page) => page.$$eval('.tc-row-acts > button, .tc-row-rest button', (es) => es.map((e) => (e.closest('.tc-row-rest') ? '· ' : '') + e.textContent));

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform, secureContext: true });
  const opts = (more) => ({ cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: RPC, edge: EDGE, ...more });
  const ready = (page) => until(page, () => ['T1', 'T2', 'T3'].every((t) => document.querySelector(`.dw[data-widget-id="${t}"] .tc-row-open`)));
  try {
    const page = await suite.open(CANVAS + '&board=' + D1, TABLES(), opts());
    const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
    await ready(page);

    R.test('1. only what answers is a record', async () => {});
    R.eq(JSON.stringify(await opens(page, 'T1')), JSON.stringify(['Northline=bill', 'Beam=bill']), 'a hidden bill id opens from the row\'s first words; an id nobody holds does not');
    R.eq(JSON.stringify(await opens(page, 'T2')), JSON.stringify(['INV-2=bill', 'Northline=vendor']), 'an invoice number on two bills stays text');
    R.eq(JSON.stringify(await opens(page, 'T3')), JSON.stringify(['PO-7=po']));
    R.eq(await page.$$eval('.dw a.dw-record', (es) => es.length), 0, 'a labelled record opens under its row here, not on another page');

    R.test('10. SILO speaks first', async () => {});
    await until(page, () => document.querySelectorAll('[data-board-needs] li').length === 3);
    const says = () => page.$$eval('[data-board-needs] li b', (es) => es.map((e) => e.textContent));
    R.eq(JSON.stringify(await says()), JSON.stringify(['Northline is not approved.', 'Beam has no due date.', 'Northline raised its prices.']), 'the pressing one first, then what Today found; nothing about records elsewhere');
    await shot(page, 'needs');
    await page.fill('.dw[data-widget-id="T1"] [data-role="table-search"]', 'ghost');
    await page.waitForTimeout(700);
    R.eq((await says()).length, 3, 'a search hides rows, not what needs a person');
    await page.fill('.dw[data-widget-id="T1"] [data-role="table-search"]', '');
    await page.click('[data-board-needs] li:nth-child(2) button:has-text("Set due date…")');
    await page.waitForSelector('.tc-review input[type=date]');
    R.has(await page.$eval('.tc-row-work', (e) => e.previousElementSibling.innerText), 'Beam', 'its review, in its own row');
    await page.click('[data-board-needs] li:nth-child(1) button:has-text("Give to…")');
    await page.waitForSelector('.tc-review select');
    R.eq(await page.locator('.tc-row-work').count(), 1, 'one row open at a time');
    R.has(await page.$eval('.tc-row-work', (e) => e.previousElementSibling.innerText), 'Northline');
    await page.focus('.tc-row-acts button'); await page.keyboard.press('Escape');
    await page.click('[data-board-needs] li:nth-child(3) button:has-text("Not now")');
    R.eq((await says()).length, 2);
    await page.click('#btnRefresh');
    await page.waitForTimeout(900);
    R.eq((await says()).length, 2, 'and it stays away when the board is read again');

    R.test('2. the row opens under itself', async () => {});
    await page.click('.dw[data-widget-id="T1"] .tc-row-open');
    await until(page, () => !!document.querySelector('.tc-row-acts button'));
    R.eq(await page.$eval('.tc-row-work', (e) => e.previousElementSibling.innerText.includes('Northline') && e.closest('.dw').dataset.widgetId), 'T1', 'right under its line, on the board');
    R.has(await page.$eval('.tc-row-detail', (e) => e.innerText), 'due date is now Jan 5, 2027', 'the tile said Dec 20');
    await page.waitForSelector('.tc-row-rest button:has-text("Send it away")', { state: 'attached' });
    R.eq(JSON.stringify(await offered(page)), JSON.stringify(['Approve…', 'More', '· Due date…', '· Add a note…', '· Give to…', '· Create a task…', '· Send it away']), 'the next step for it, then everything else this person may do to this kind of record');
    R.eq(await page.$$eval('.tc-row-acts button, .tc-row-rest button', (es) => es.filter((e) => e.offsetParent).length), 2, 'two buttons are on screen');
    await shot(page, 'row-open');

    R.test('4. a refusal is shown', async () => {});
    await act(page, 'Approve…');
    R.has(await page.$eval('.tc-review', (e) => e.innerText), '$125.00');
    R.eq((await calls(page, 'rpc:beacon_approve_payment_request')).length, 0, 'nothing runs before the press');
    await shot(page, 'row-approve');
    await page.click('.tc-review .bcn-btn--primary');
    await until(page, () => !!document.querySelector('.tc-review-outcome:not([hidden])'));
    R.eq(await page.$eval('.tc-review', (e) => e.dataset.reviewState), 'problem', 'refused is not done');
    R.has(await page.$eval('.tc-review-outcome', (e) => e.innerText), 'changed since you reviewed it');
    R.eq(JSON.stringify((await calls(page, 'rpc:beacon_approve_payment_request'))[0]), JSON.stringify({ p_id: B1, p_vendor: 'Northline', p_amount: 125, p_due: '2027-01-05', p_status: 'new' }), 'it sent the record as reviewed');

    R.test('3 and 5. the due date is set, and the board read again', async () => {});
    await act(page, 'Due date…');
    R.eq(await page.$eval('.tc-review .bcn-btn--primary', (b) => b.disabled), true, 'an unchanged date is nothing to save');
    await page.fill('.tc-review input[type=date]', '2027-01-20'); await page.evaluate(() => { window.__KEEPS__ = true; });
    await shot(page, 'row-due');
    const before = await page.evaluate(() => window.__WORLD__.reads);
    await page.click('.tc-review .bcn-btn--primary');
    await until(page, (n) => window.__WORLD__.reads > n, before);
    await until(page, () => { const r = document.querySelector('.tc-row-work'); return r && /INV-1 is due Jan 20, 2027/.test(r.innerText) && r.previousElementSibling; });
    R.eq(JSON.stringify((await calls(page, 'rpc:beacon_set_bill_due_date'))[0]), JSON.stringify({ p_id: B1, p_reviewed_due: '2027-01-05', p_due: '2027-01-20' }));
    await until(page, () => document.querySelectorAll('[data-board-needs] li').length === 1);
    R.eq(JSON.stringify(await says()), JSON.stringify(['Beam has no due date.']), 'and what was dealt with is gone');
    R.has(await page.$eval('.tc-row-detail .tc-bill-facts', (e) => e.innerText), 'Jan 20, 2027', 'the record shows its new date');
    await page.evaluate(() => { window.__KEEPS__ = false; window.__FIXTURE_TABLES__.payment_requests[0].due_date = '2027-01-05'; });
    R.has(await page.$eval('.tc-row-work', (e) => e.previousElementSibling.innerText), 'Northline', 'still under its own line');
    await shot(page, 'row-done');

    R.test('3. a teammate gets it', async () => {});
    await act(page, 'Give to…');
    await page.waitForSelector('.tc-review select');
    await page.selectOption('.tc-review select', { label: 'Sam Reyes' });
    await page.click('.tc-review .bcn-btn--primary');
    await until(page, () => window.__QUERIES__.some((q) => q.table === 'rpc:beacon_assign_bill'));
    R.eq(JSON.stringify((await calls(page, 'rpc:beacon_assign_bill'))[0]), JSON.stringify({ p_id: B1, p_reviewed_to: null, p_to: MATE }));

    await until(page, () => /With Sam Reyes/.test((document.querySelector('.tc-row-detail') || {}).innerText || ''));
    R.test('15. everything else SILO can do to it comes from the catalog', async () => {});
    await page.waitForSelector('.tc-row-detail [data-more]');
    await page.click('.tc-row-detail [data-more]');
    await shot(page, 'row-menu');
    await act(page, 'Send it away');
    await page.waitForSelector('.tc-row-review .tc-review .bcn-btn--primary');
    const shut = () => page.$eval('.tc-row-review .tc-review .bcn-btn--primary', (b) => b.disabled);
    await until(page, () => /Could not be read/.test((document.querySelector('.tc-review-facts') || {}).innerText || ''));
    R.eq(await shut(), true, 'not when what it sends could not be read');
    await page.click('.tc-review-facts button');
    await page.waitForTimeout(150);
    R.eq(await shut(), true, 'nor while it is being read');
    R.eq(await page.$eval('.tc-row-rest', (e) => e.hidden), true, 'the list closes behind it');
    await until(page, () => { const b = document.querySelector('.tc-row-review .tc-review .bcn-btn--primary'); return b && !b.disabled; });
    R.has(await page.$eval('.tc-row-review .tc-review', (e) => e.innerText), 'INV-1', 'about the open record');
    R.eq(await page.$$eval('.tc-row-review .tc-review select, .tc-row-review .tc-review input', (es) => es.filter((e) => e.offsetParent).length), 0, 'which is not asked for again');
    R.eq(await page.$$eval('.tc-row-review .tc-review-facts:not([hidden]) > *', (es) => es.map((e) => e.textContent).join(' | ')), 'To | intake@pay.example | File | one.pdf', 'where it goes and with what');
    R.eq((await calls(page, 'rpc:beacon_edge_request')).length, 0, 'nothing runs before the press');
    await shot(page, 'row-more');
    const readsThen = await page.evaluate(() => window.__WORLD__.reads);
    await page.click('.tc-row-review .tc-review .bcn-btn--primary');
    await until(page, (n) => window.__WORLD__.reads > n, readsThen);
    R.eq(JSON.stringify((await calls(page, 'rpc:beacon_edge_request'))[0].p_args), JSON.stringify({ the_record: B1 }));
    R.eq(JSON.stringify(await page.evaluate(() => window.__INVOKES__.filter((i) => i.name === 'send-away').map((i) => i.body))), JSON.stringify([{ the_record: B1, once: true, expected: { to: 'intake@pay.example', files: ['f1'] } }]), 'sent once, with what was on screen');
    await until(page, () => /Done/.test((document.querySelector('.tc-row-review') || {}).innerText || ''));

    R.test('7. sorting keeps it open; Escape closes it', async () => {});
    await until(page, () => !!document.querySelector('.dw[data-widget-id="T1"] [data-sort-col="amount_due"]'));
    await page.click('.dw[data-widget-id="T1"] [data-sort-col="amount_due"]');
    await page.click('.dw[data-widget-id="T1"] [data-sort-col="amount_due"]');
    await until(page, () => { const t = document.querySelector('.dw[data-widget-id="T1"] tbody tr'); return /Ghost/.test(t.innerText) && t.parentNode.querySelectorAll('.tc-row-open').length === 2; });
    R.has(await page.$eval('.tc-row-work', (e) => e.previousElementSibling.innerText), 'Northline', 'it moved with its line');
    await page.focus('.tc-row-acts button'); await page.keyboard.press('Escape');
    R.eq(await page.locator('.tc-row-work').count(), 0);
    R.eq(await page.evaluate(() => document.activeElement.innerText), 'Northline', 'focus is back on the line');
    R.eq(await page.locator('.tc-board-on').count(), 1, 'and the board is still open');

    R.test('a task for a teammate, and the off switch', async () => {});
    await page.click('.dw[data-widget-id="T3"] .tc-row-open');
    await page.waitForSelector('.tc-row-detail [data-more]');
    await page.evaluate(() => { window.__OFF__ = ['create_silo_task']; });
    await act(page, 'Create a task…');
    await page.waitForSelector('.tc-review select');
    await page.selectOption('.tc-review select', { label: 'Sam Reyes' });
    await page.click('.tc-review .bcn-btn--primary');
    await until(page, () => /turned off/.test(document.querySelector('.tc-review').innerText));
    R.eq((await page.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'launch_tasks' && q._op === 'insert').length)), 0, 'nothing written while it is off');
    await page.evaluate(() => { window.__OFF__ = []; });
    await page.click('.tc-review .bcn-btn--primary');
    await until(page, () => window.__QUERIES__.some((q) => q.table === 'launch_tasks' && q._op === 'insert'));
    const task = await page.evaluate(() => JSON.stringify(window.__QUERIES__.find((q) => q.table === 'launch_tasks' && q._op === 'insert')));
    R.ok('it names the PO and the person', /Look into PO-7/.test(task) && /Purchase order: PO-7/.test(task) && task.includes(MATE), task);

    // Read again after a save, not drawn from what the board had.
    await until(page, () => /Task created/.test((document.querySelector('.tc-row-detail') || {}).innerText || ''));
    await page.evaluate(() => { window.__LANDS__ = 'Lands Feb 9'; });
    await page.click('.dw[data-widget-id="T3"] .tc-row-open'); await until(page, () => !document.querySelector('.tc-row-detail'));
    await page.click('.dw[data-widget-id="T3"] .tc-row-open'); await page.waitForSelector('.tc-row-detail .tc-rec');
    R.has(await page.$eval('.tc-row-detail .tc-rec', (e) => e.innerText), 'Lands Feb 9', 'the record is as it is now');
    await page.evaluate(() => { window.__LANDS__ = ''; });

    R.test('6. a PO email goes through SILO\'s card', async () => {});
    await page.evaluate(() => {
      const real = window.fetch;
      window.fetch = async (u, i) => {
        if (!/silo-action-run/.test(String(u))) return real(u, i);
        const b = JSON.parse(i.body); (window.__RUNS__ ||= []).push(b);
        const out = b.action_id ? { ok: true, action_id: b.action_id, status: 'done', outcome: 'ok', message: 'Sent' } : { ok: true, action: { id: 'dddddddd-0000-4000-8000-000000000001', title: 'Email PO-7 to Harbor Mill' } };
        return new Response(JSON.stringify(out), { status: 200, headers: { 'Content-Type': 'application/json' } });
      };
    });
    await act(page, 'Send the PO email…');
    await until(page, () => /Email PO-7 to Harbor Mill/.test(document.querySelector('.tc-row-acts').innerText));
    R.eq(JSON.stringify(await page.evaluate(() => window.__RUNS__.map((r) => r.mode || 'run'))), '["draft"]', 'prepared, not sent');
    await shot(page, 'row-step');
    const polls = await page.evaluate(() => window.__WORLD__.reads);
    await page.click('.tc-row-acts .ts-acts button:has-text("Approve")');
    await until(page, () => window.__RUNS__.length === 2);
    await until(page, (n) => window.__WORLD__.reads > n, polls);
    R.ok('approved, then the board is read again', true);

    R.test('2. full screen too', async () => {});
    if (await page.locator('.tc-row-work').count()) { await page.focus('.tc-row-acts button'); await page.keyboard.press('Escape'); }
    await page.click('.dw[data-widget-id="T1"] [data-act="fullscreen"]');
    await page.waitForSelector('.v3-fs .tc-row-open');
    await page.click('.v3-fs .tc-row-open');
    await page.waitForSelector('.v3-fs .tc-row-acts button');
    await shot(page, 'row-fullscreen');
    await act(page, 'Due date…');
    await page.fill('.v3-fs .tc-review input[type=date]', '2027-03-03');
    const drawnAgain = await page.evaluate(() => { document.querySelector('.v3-fs tbody tr').dataset.old = '1'; return window.__WORLD__.reads; });
    await page.click('.v3-fs .tc-review .bcn-btn--primary');
    await until(page, (n) => window.__WORLD__.reads > n && !document.querySelector('.v3-fs [data-old]') && document.querySelectorAll('.v3-fs .tc-row-open').length === 2 && /is due Mar 3, 2027/.test(document.querySelector('.v3-fs').innerText), drawnAgain);
    R.ok('saved and read again there', true);
    await page.focus('.v3-fs .tc-row-acts button'); await page.keyboard.press('Escape');
    R.eq(await page.locator('.v3-fs .tc-row-open').count() > 0, true, 'Escape closes the row, not the tile');
    await page.click('#btnCloseFs');

    R.test('8. not while editing', async () => {});
    await until(page, () => !!document.querySelector('.dw[data-widget-id="T1"] .tc-row-open'));
    if (await page.locator('.tc-row-work').count()) { await page.focus('.tc-row-acts button'); await page.keyboard.press('Escape'); }
    await page.click('#btnEdit');
    await page.click('.dw[data-widget-id="T1"] .tc-row-open');
    await page.waitForTimeout(200);
    R.eq(await page.locator('.tc-row-work').count(), 0);
    R.eq(errors.length, 0, 'no page errors: ' + errors.join(' | '));
    await page.close();

    R.test('a name press never filters the board', async () => {});
    const T = TABLES();
    T.dashboard_widgets_v[0].visual_config = { columns: ['vendor_name', 'amount_due', 'due_date'], cross_filter: 'vendor' };
    const filtered = await suite.open(CANVAS + '&board=' + D1, T, opts());
    await ready(filtered);
    await filtered.click('.dw[data-widget-id="T1"] .tc-row-open');
    await filtered.waitForSelector('.tc-row-acts button');
    R.eq(await filtered.$eval('#status', (e) => (e.hidden ? '' : e.textContent)), '');
    await filtered.close();

    R.test('11. a date is tried before it is saved', async () => {});
    const X = TABLES();
    X.dashboard_widgets_v = [X.dashboard_widgets_v[0],
      { ...widget('C1', 'Due by day', 'select BILLS', 6, { x_field: 'due_date', y_field: 'amount_due' }), visual_type: 'bar' },
      { ...widget('K1', 'Total due', 'select TOTALS', 12, { y_field: 'due_total' }), visual_type: 'kpi' },
      widget('W1', 'Running', 'select sum(x) over (order by y) RUNNING', 18)];
    const tryer = await suite.open(CANVAS + '&board=' + D1, X, opts());
    tryer.on('pageerror', (e) => errors.push(String(e)));
    await until(tryer, () => !!document.querySelector('.dw[data-widget-id="T1"] [data-timeline]') && !!document.querySelector('.dw[data-widget-id="C1"] canvas'));
    const days = () => tryer.evaluate(() => { const o = window.echarts.getInstanceByDom(document.querySelector('.dw[data-widget-id="C1"] canvas').closest('[_echarts_instance_]')).getOption(); return JSON.stringify([o.xAxis, o.dataset, o.series.map((x) => x.data)]); });
    R.has(await days(), '2026-12-20');
    await tryer.click('.dw[data-widget-id="T1"] [data-timeline]');
    await tryer.waitForSelector('.tc-dot');
    R.eq(await tryer.$$eval('.tc-dot', (d) => d.map((x) => x.getAttribute('aria-valuetext')).join('|')), 'Dec 20, 2026|No date');
    await shot(tryer, 'timeline');
    const dot = await tryer.locator('.tc-dot').nth(1).boundingBox(), track = await tryer.locator('.tc-lined tbody .tc-track').nth(2).boundingBox();
    await tryer.mouse.move(dot.x + 13, dot.y + 13); await tryer.mouse.down();
    await tryer.mouse.move(track.x + track.width * 0.6, dot.y + 13, { steps: 5 });
    await shot(tryer, 'timeline-drag');
    await tryer.mouse.up();
    await until(tryer, () => !!document.querySelector('[data-what-if]'));
    const barText = await tryer.$eval('[data-what-if]', (e) => e.innerText);
    R.ok('the bar says what is being tried', /Beam no date → Jan \d+, 2027/.test(barText), barText);
    R.has(await days(), '2027-01', 'the chart over the same rows follows');
    R.eq(JSON.stringify(await tryer.$$eval('.dw', (ts) => ts.filter((t) => t.querySelector('.tc-notin')).map((t) => t.dataset.widgetId))), '["K1","W1"]', 'and a tile that did its own totals says it does not');
    await shot(tryer, 'what-if');
    R.eq((await calls(tryer, 'rpc:beacon_set_bill_due_date')).length, 0, 'nothing is saved by a drag');
    await tryer.focus('.tc-dot'); await tryer.keyboard.press('ArrowRight');
    await until(tryer, () => /Save 2 dates/.test(document.querySelector('[data-what-if]').innerText));
    R.eq(await tryer.evaluate(() => document.activeElement.className.includes('tc-dot')), true, 'the keyboard keeps its place');
    await tryer.click('[data-what-if] button:has-text("Save 2 dates")');
    await until(tryer, () => /Northline: Jan 5, 2027 → Dec 23, 2026/.test(document.querySelector('[data-what-if]').innerText));
    R.ok('Save shows each record as it is now, not as the tile had it', true);
    await tryer.click('[data-what-if] button:has-text("Cancel")');
    await tryer.click('[data-what-if] button:has-text("Drop it")');
    R.eq(await tryer.locator('[data-what-if]').count(), 0);
    R.eq(await tryer.locator('.tc-notin').count(), 0);
    R.has(await days(), '2026-12-20', 'dropped: the board is as it was read');
    R.ok('and nothing tried is left', !(await days()).includes('2027-01'));

    await tryer.click('.dw[data-widget-id="T1"] .tc-row-open');
    await act(tryer, 'Due date…');
    await tryer.fill('.tc-review input[type=date]', '2027-01-20');
    await tryer.click('.tc-review button:has-text("Try it first")');
    await until(tryer, () => /INV-1/.test((document.querySelector('[data-what-if]') || {}).innerText || ''));
    R.has(await tryer.$eval('[data-what-if]', (e) => e.innerText), 'Jan 5, 2027 → Jan 20, 2027');
    R.eq((await calls(tryer, 'rpc:beacon_set_bill_due_date')).length, 0);
    await shot(tryer, 'what-if-save');
    await tryer.click('[data-what-if] button:has-text("Save this date")');
    await until(tryer, () => /1 date saved/.test(document.querySelector('[data-what-if]').innerText));
    R.eq(JSON.stringify(await calls(tryer, 'rpc:beacon_set_bill_due_date')), JSON.stringify([{ p_id: B1, p_reviewed_due: '2027-01-05', p_due: '2027-01-20' }]), 'against the record as it is now, not as the tile had it');
    await tryer.click('[data-what-if] .tc-review-outcome button:has-text("Undo")');
    await until(tryer, () => /Put back/.test(document.querySelector('[data-what-if]').innerText));
    R.eq(JSON.stringify((await calls(tryer, 'rpc:beacon_set_bill_due_date'))[1]), JSON.stringify({ p_id: B1, p_reviewed_due: '2027-01-20', p_due: '2027-01-05' }), 'and Undo puts it back');
    await tryer.click('[data-what-if] button:has-text("Close")');

    await until(tryer, () => !!document.querySelector('.dw[data-widget-id="T1"] .tc-row-open'));
    await tryer.click('.dw[data-widget-id="T1"] .tc-row-open');
    await act(tryer, 'Due date…');
    await tryer.fill('.tc-review input[type=date]', '2027-02-02');
    await tryer.click('.tc-review .bcn-btn--primary');
    await tryer.click('.tc-review-outcome button:has-text("Undo")');
    await until(tryer, () => window.__QUERIES__.filter((q) => q.table === 'rpc:beacon_set_bill_due_date').length === 4);
    R.eq(JSON.stringify((await calls(tryer, 'rpc:beacon_set_bill_due_date'))[3]), JSON.stringify({ p_id: B1, p_reviewed_due: '2027-02-02', p_due: '2027-01-05' }), 'Undo puts the old date back');
    R.eq(errors.length, 0, 'no page errors: ' + errors.join(' | '));
    await tryer.close();

    R.test('12. a small ask changes the board', async () => {});
    const Y = TABLES();
    Y.dashboard_widgets_v[1] = widget('T2', 'Invoices', 'select TWINS', 6);
    const say = await suite.open(CANVAS + '&board=' + D1, Y, opts());
    say.on('pageerror', (e) => errors.push(String(e)));
    await until(say, () => ['T1', 'T2'].every((t) => document.querySelector(`.dw[data-widget-id="${t}"] .tc-row-open`)));
    const tell = async (t) => { await say.fill('.tc-cmd input', t); await say.press('.tc-cmd input', 'Enter'); await say.waitForTimeout(350); };
    const names = () => say.$$eval('.dw[data-widget-id="T1"] tbody tr[data-row]', (es) => es.map((e) => e.children[0].innerText).join('|'));
    const heads = () => say.$$eval('.dw[data-widget-id="T1"] th', (e) => e.length);
    await tell('sort by amount due, smallest first');
    R.eq(await names(), 'Ghost Co|Beam|Northline');
    await tell('hide the due date column');
    R.eq(await heads(), 2);
    const [file] = await Promise.all([say.waitForEvent('download'), say.click('.dw[data-widget-id="T1"] [data-act="export-csv"]')]);
    const csv = require('fs').readFileSync(await file.path(), 'utf8');
    R.ok('14. the file has the columns on screen', /Northline/.test(csv) && !/due date/i.test(csv) && !csv.includes('2026-12-20'), csv);
    await tell('add the due date column');
    R.eq(await heads(), 3);
    await tell('show only beam');
    R.eq(await names(), 'Beam');
    await tell('show everything');
    R.eq(await names(), 'Ghost Co|Beam|Northline');
    await tell('give Beam to Sam');
    await say.waitForSelector('.tc-review select');
    R.eq(await say.$eval('.tc-review select', (e) => e.selectedOptions[0].text), 'Sam Reyes', 'the review, for the person named');
    await tell('approve Northline');
    await say.waitForSelector('.tc-review:has-text("Approve Northline")');
    R.eq((await calls(say, 'rpc:beacon_approve_payment_request')).length, 0, 'asking opens the review; the press is still the person\'s');
    const trying = () => say.$eval('[data-what-if]', (e) => e.innerText);
    await tell('what if Northline slips 2 weeks');
    R.has(await trying(), 'Jan 6, 2027', 'a past date slips from today');
    await tell('push Northline a week');
    R.has(await trying(), 'Jan 13, 2027', 'and again from where it is now');
    await tell('push Northline to Feb 3');
    R.has(await trying(), 'Feb 3, 2027');
    await tell('drop it');
    R.eq(await say.locator('[data-what-if]').count(), 0);
    const chats = (p) => p.evaluate(() => window.__EDGE_CALLS__.filter((c) => c.name === 'silo-chat').length);
    R.eq(await chats(say), 0, 'none of it asked the model');
    await shot(say, 'ask-board');
    await tell('approve Twin');
    await until(say, () => window.__EDGE_CALLS__.some((c) => c.name === 'silo-chat'));
    R.ok('two bills by that name: SILO is asked, nothing is guessed', true);
    await say.close();
    const why = await suite.open(CANVAS + '&board=' + D1, TABLES(), opts());
    await ready(why);
    await why.fill('.tc-cmd input', 'why is Northline so late?'); await why.press('.tc-cmd input', 'Enter');
    await until(why, () => window.__EDGE_CALLS__.some((c) => c.name === 'silo-chat'));
    R.ok('a question is still a question', true);
    await why.close();
    R.eq(errors.length, 0, 'no page errors: ' + errors.join(' | '));

    R.test('9. a build\'s rows open the same way', async () => {});
    const build = await suite.open(CANVAS, TABLES(), opts());
    await build.getByRole('button', { name: 'Workflows', exact: true }).click();
    await build.getByRole('button', { name: 'Boards', exact: true }).click();
    await build.getByRole('button', { name: 'Bills build', exact: true }).click();
    await until(build, () => document.querySelectorAll('[data-build-figures] .tc-row-open').length === 2);
    R.eq(await build.$eval('[data-build-figures] thead', (e) => /bill/i.test(e.innerText)), false, 'an id column is not shown');
    await build.click('[data-build-figures] .tc-row-open');
    await build.waitForSelector('[data-build-figures] .tc-row-acts [data-more]');
    await shot(build, 'row-build');
    await act(build, 'Due date…');
    await build.fill('.tc-review input[type=date]', '2027-04-04');
    await build.click('.tc-review button:has-text("Try it first")');
    await until(build, () => /2027-04-04/.test(document.querySelector('[data-build-figures]').innerText));
    await build.evaluate(() => { document.querySelector('[data-build-figures] tbody tr').dataset.old = '1'; });
    await build.getByRole('button', { name: 'Refresh', exact: true }).click();
    await until(build, () => !!document.querySelector('[data-build-figures] tbody tr') && !document.querySelector('[data-build-figures] [data-old]'));
    R.eq(await build.evaluate(() => [/2027-04-04/.test(document.querySelector('[data-build-figures]').innerText), !!document.querySelector('[data-what-if]')].join()), 'true,true', '14. a refresh keeps the date being tried');
    await build.close();
    // Set to "no money actions", its records offer none either.
    const N = TABLES(); N.silo_builds[0].spec.money = 'off'; N.silo_action_capabilities = [...(N.silo_action_capabilities || []), { capability: 'create_silo_task', money: false, active: true, service_kind: 'runner', inputs: { type: 'object' } }];
    const poor = await suite.open(CANVAS, N, opts());
    await poor.getByRole('button', { name: 'Workflows', exact: true }).click(); await poor.getByRole('button', { name: 'Boards', exact: true }).click(); await poor.getByRole('button', { name: 'Bills build', exact: true }).click();
    await until(poor, () => document.querySelectorAll('[data-build-figures] .tc-row-open').length === 2);
    await poor.click('[data-build-figures] .tc-row-open'); await poor.waitForSelector('[data-build-figures] .tc-row-acts button'); await poor.waitForTimeout(400);
    R.eq(await poor.$$eval('[data-build-figures] .tc-row-acts button, [data-build-figures] .tc-row-rest button', (l) => l.map((x) => x.textContent).filter((t) => t !== 'More')), ['Create a task…'], 'no money actions on its records');
    await shot(poor, 'row-nomoney');
    await poor.fill('.tc-cmd input[name="q"]', 'push INV-1 to Feb 3'); await poor.press('.tc-cmd input[name="q"]', 'Enter'); await until(poor, () => /no money actions/.test((document.querySelector('#status') || {}).innerText || ''));
    R.eq(await poor.locator('.tc-tried, [data-what-if]').count(), 0, 'nor is a date tried on one'); await poor.close();
    // Saved before it was set: the way to put it back goes too.
    const M = TABLES(); M.entities = [{ id: CO.id, title: 'Acme', entity_key: 'acme', meta: { ...((M.entities || [])[0] || {}).meta, build_briefs: 'on' } }];
    const kept2 = await suite.open(CANVAS, M, opts());
    await kept2.getByRole('button', { name: 'Workflows', exact: true }).click(); await kept2.getByRole('button', { name: 'Boards', exact: true }).click(); await kept2.getByRole('button', { name: 'Bills build', exact: true }).click();
    await until(kept2, () => document.querySelectorAll('[data-build-figures] .tc-row-open').length === 2);
    await kept2.fill('.tc-cmd input[name="q"]', 'push INV-1 to Feb 3'); await kept2.press('.tc-cmd input[name="q"]', 'Enter'); await kept2.click('.tc-tried button:has-text("Save this date")');
    await kept2.waitForTimeout(500); if (await kept2.locator('.tc-tried button:has-text("Save 1 date")').count()) await kept2.click('.tc-tried button:has-text("Save 1 date")');
    await kept2.waitForSelector('.tc-tried button:has-text("Undo")'); await kept2.click('[data-build-more]'); await kept2.click('[data-build-money]'); await kept2.waitForTimeout(600);
    R.eq(await kept2.locator('.tc-tried').count(), 0, 'nothing of it stays to press'); await kept2.close();
    // An approval left open, and what is money not known yet.
    const slow = await suite.open(CANVAS, M, opts());
    await slow.getByRole('button', { name: 'Workflows', exact: true }).click(); await slow.getByRole('button', { name: 'Boards', exact: true }).click(); await slow.getByRole('button', { name: 'Bills build', exact: true }).click();
    await until(slow, () => document.querySelectorAll('[data-build-figures] .tc-row-open').length === 2);
    await slow.click('[data-build-figures] .tc-row-open'); await act(slow, 'Approve…'); await slow.waitForSelector('.tc-review .bcn-btn--primary');
    await slow.evaluate(() => { window.__PRESS__ = document.querySelector('.tc-review .bcn-btn--primary'); window.__HOLD_READ__ = (q) => (q.table === 'silo_action_capabilities' ? new Promise((ok) => { window.__LET_GO__ = ok; }) : null); });
    await slow.click('[data-build-more]'); await slow.click('[data-build-money]'); await slow.waitForTimeout(500);
    R.eq(await slow.evaluate(() => [!!window.__LET_GO__, document.querySelectorAll('.tc-review').length].join()), 'true,0', 'it closes at once');
    await slow.evaluate(() => window.__PRESS__.click()); await slow.waitForTimeout(300);
    R.eq((await calls(slow, 'rpc:beacon_approve_payment_request')).length, 0, 'and a press that was on its way approves nothing');
    await slow.evaluate(() => window.__LET_GO__()); await slow.close();

    R.test('16. so do the rows of a list SILO made, with no tiles beside it', async () => {});
    const G = TABLES();
    G.silo_builds = [{ ...G.silo_builds[0], id: 'b-2', title: 'Bills list', spec: { sources: [{ id: 'S1', kind: 'sql', sql: 'select BILLS' }], blocks: [{ type: 'grid', title: 'Open bills', source: 'S1', key: 'bill_id',
      actions: [{ label: 'Send', skill: 'send_away', name_column: 'Vendor' }, { label: 'Other', skill: 'not_mine', name_column: 'Vendor' }],
      columns: [{ name: 'Vendor', type: 'text', field: 'vendor_name' }, { name: 'Amount', type: 'money', field: 'amount_due' }, { name: 'My note', type: 'text' }] }] } }];
    const listed = await suite.open(CANVAS, G, opts());
    listed.on('pageerror', (e) => errors.push(String(e)));
    await listed.getByRole('button', { name: 'Workflows', exact: true }).click();
    await listed.getByRole('button', { name: 'Boards', exact: true }).click();
    await listed.getByRole('button', { name: 'Bills list', exact: true }).click();
    await until(listed, () => document.querySelectorAll('[data-build-grid] .tc-row-open').length === 2);
    R.eq(JSON.stringify(await listed.$$eval('[data-build-grid] .tc-row-open', (es) => es.map((e) => e.innerText + '=' + e.getAttribute('aria-expanded')))), '["Northline=false","Beam=false"]');
    await until(listed, () => document.querySelectorAll('[data-board-needs] li').length >= 2);
    await until(listed, () => document.querySelectorAll('[data-row-action="send_away"]').length === 1);
    R.eq(JSON.stringify(await listed.$$eval('[data-build-grid] tr[data-row]', (es) => es.map((e) => [...e.querySelectorAll('[data-row-action]')].map((b) => b.textContent).join()))), '["Other","Send,Other","Other"]', 'what a row\'s "More" holds is not repeated on its line; what it does not hold stays');
    await listed.click('[data-build-grid] .tc-row-open');
    await act(listed, 'Approve…');
    R.eq(await listed.$eval('[data-build-grid] .tc-row-work', (e) => e.previousElementSibling.innerText.includes('Northline')), true);
    R.eq(await listed.$eval('[data-build-grid] .tc-row-open', (e) => e.getAttribute('aria-expanded')), 'true');
    await shot(listed, 'row-list');
    await act(listed, 'Due date…');
    await listed.fill('.tc-review input[type=date]', '2027-04-04');
    const listReads = await listed.evaluate(() => window.__WORLD__.reads);
    await listed.click('.tc-review .bcn-btn--primary');
    await until(listed, (n) => window.__WORLD__.reads > n && /is due Apr 4, 2027/.test((document.querySelector('[data-build-grid] .tc-row-work') || {}).innerText || ''), listReads);
    await listed.fill('[data-build-grid] input[aria-label="My note"]', 'call them');
    R.eq(await listed.$eval('[data-build-grid] input[aria-label="My note"]', (e) => e.value), 'call them', 'and the person\'s own column is still theirs');
    R.eq(await listed.locator('[data-board-needs]').count(), 1);
    await listed.close();

    R.test('17. a bill is its invoice, what it is for, and one blue press', async () => {});
    const PO1 = 'cccccccc-0000-4000-8000-000000000001', held = (n, bill, file_path, more) => ({ id: 'F' + n, company_entity_id: CO.id, payment_request_id: bill, file_name: 'f' + n + '.png', file_path, file_size: 70, sort_order: n, created_at: '2026-12-01', ...more });
    const paper = TABLES({ payment_request_files: [held(1, B1, B1 + '/confirmation/paid.png'), held(2, B1, B1 + '/inv.png'), held(3, B2, B2 + '/page.png')],
      po_headers: [{ id: PO1, company_entity_id: CO.id, po_name: 'PO-7', status: 'ordered', expected_arrival_date: '2027-02-01' }],
      po_status_options: [{ company_entity_id: CO.id, name: 'Ordered', is_open: true, needs_receipt: false }, { company_entity_id: CO.id, name: 'Received', is_open: true, needs_receipt: true }],
      po_lines: [['Tote', 1200], ['Tote', 640], ['Cap', 10]].map(([title_snapshot, qty]) => ({ company_entity_id: CO.id, po_header_id: PO1, title_snapshot, qty, product_master_id: 'pm-' + title_snapshot })),
      products_master: [{ id: 'pm-Tote', company_entity_id: CO.id, image_url: 'https://img.test/tote.png' }] });
    paper.payment_requests = paper.payment_requests.map((r) => (r.id === B1 ? { ...r, internal_po_number: 'PO-7' } : r));
    const billed = await suite.open(CANVAS + '&board=' + D1, paper, opts()); await ready(billed);
    billed.on('pageerror', (e) => errors.push(String(e)));
    await billed.route('https://img.test/**', (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>' }));
    // A real picture, and a web page that says it is one.
    await billed.evaluate(([a, b]) => { window.__FILES__ = { [a]: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', [b]: btoa('<html><script>alert(1)</script></html>') }; }, [B1 + '/inv.png', B2 + '/page.png']);
    await billed.waitForSelector('[data-board-needs] li');
    R.eq(await billed.$$eval('[data-board-needs] li', (es) => es.map((e) => e.querySelector('.cp-square').textContent + ' ' + (e.querySelector('.tc-onyou-sum') || {}).textContent).join('|')), '20 $125.00|? $80.00', 'its day and its amount, on its line');
    await billed.click('[data-board-needs] li:nth-child(1) .bcn-btn--primary');
    await billed.waitForSelector('.tc-bill-page img');
    R.eq(JSON.stringify(await billed.evaluate(() => window.__DOWNLOADS__)), JSON.stringify([{ bucket: 'payment-request-files', path: B1 + '/inv.png' }]), 'the invoice, not the proof of payment');
    await until(billed, () => !!document.querySelector('.tc-bill-order'));
    R.eq((await billed.$eval('.tc-bill-order', (e) => e.innerText)).replace(/\s+/g, ' '), 'Tote and 1 more, 1,850 units PO-7 lands Feb 1, not received yet');
    R.eq(await billed.$eval('.tc-bill-order img', (e) => e.src), 'https://img.test/tote.png');
    R.eq((await billed.$eval('.tc-bill-dl', (e) => e.innerText)).replace(/\s+/g, ' '), 'Invoice INV-1 Due Jan 5, 2027, in 13 days');
    const look = () => billed.evaluate(() => { const a = document.querySelector('.tc-bill-ask'), p = document.createElement('i'); p.style.color = 'var(--bcn-accent)'; a.append(p);
      const out = { blue: getComputedStyle(a).backgroundColor === getComputedStyle(p).color, says: a.innerText.replace(/\s+/g, ' ').trim() }; p.remove(); return out; });
    await billed.waitForSelector('.tc-review-actions [data-more]');
    R.eq(JSON.stringify(await look()), JSON.stringify({ blue: true, says: 'You approve $125.00 Approve Northline $125.00 INV-1 Due Jan 5, 2027 Nothing is paid yet. An approval cannot be undone here. Approve $125.00 More' }));
    R.ok('what the panel already says is there for a screen reader only', await billed.$eval('.tc-bill-ask .tc-review-head', (e) => e.getBoundingClientRect().height <= 1));
    R.eq(JSON.stringify(await billed.$$eval('[data-board-needs] li .bcn-btn--primary', (es) => es.map((e) => e.textContent))), '["Reviewing below","Set due date…"]');
    R.eq((await calls(billed, 'rpc:beacon_approve_payment_request')).length, 0, 'opening it approves nothing');
    await act(billed, 'Due date…');
    R.eq((await look()).blue, false, 'any other form on it is plain');
    R.eq(await billed.locator('.tc-row-detail [data-more]').isVisible(), true, 'and the rest is still one press away');
    await billed.focus('.tc-review input'); await billed.keyboard.press('Escape');
    R.eq(JSON.stringify(await billed.$$eval('[data-board-needs] li .bcn-btn--primary', (es) => es.map((e) => e.textContent))), '["Approve…","Set due date…"]');
    // The vendor's invoice is replaced, then removed, while the bill is open here.
    const files = (list) => billed.evaluate((l) => { window.__FIXTURE_TABLES__.payment_request_files = l; }, list);
    const save = async (day) => { await act(billed, 'Due date…'); await billed.fill('.tc-review input[type=date]', day); await billed.click('.tc-review .bcn-btn--primary'); };
    await billed.evaluate((p) => { window.__KEEPS__ = true; window.__FILES__[p + '/inv-2.png'] = window.__FILES__[p + '/inv.png']; }, B1);
    await billed.click('[data-board-needs] li:nth-child(1) .bcn-btn--primary'); await billed.waitForSelector('.tc-bill-page img');
    const first = await billed.$eval('.tc-bill-page img', (e) => e.src);
    await files([held(4, B1, B1 + '/inv-2.png')]); await save('2027-01-20');
    await until(billed, (was) => { const i = document.querySelector('.tc-bill-page img'); return !!i && i.src !== was; }, first);
    R.eq((await billed.evaluate(() => window.__DOWNLOADS__)).pop().path, B1 + '/inv-2.png', 'the bill read again reads its invoice again');
    await files([]); await save('2027-01-21');
    await until(billed, () => /No invoice attached/.test((document.querySelector('.tc-bill-paper') || {}).innerText || ''));
    R.eq(await billed.locator('.tc-bill-page').count(), 0, 'and one that was removed is gone');
    await files([held(3, B2, B2 + '/page.png')]);
    await billed.click('.dw[data-widget-id="T1"] .tc-row-open[data-record-key="' + B2 + '"]');
    await until(billed, () => /cannot be shown/.test((document.querySelector('.tc-bill-paper') || {}).innerText || ''));
    R.eq(await billed.locator('.tc-bill-page').count(), 0, 'a file is what its bytes say, not what it is called');
    R.eq(JSON.stringify(await look()), JSON.stringify({ blue: false, says: (await look()).says }), 'an approved bill asks for nothing');
    R.has((await look()).says, 'Approved $80.00');
    await billed.close();

    R.test('18. what is over reads as over, and its receipt fits', async () => {});
    const done = { ...paper, payment_request_files: [], payment_requests: paper.payment_requests.map((r) => (r.id === B2 ? { ...r, due_date: '2026-12-10', workflow_status: 'paid', completed: true, internal_po_number: 'PO-7' } : r)) };
    const paid = await suite.open(CANVAS + '&board=' + D1, done, opts({ rpc: { ...RPC, beacon_approve_payment_request: () => ({ saved: true }) } })); await ready(paid);
    paid.on('pageerror', (e) => errors.push(String(e)));
    await paid.click('.dw[data-widget-id="T1"] .tc-row-open[data-record-key="' + B2 + '"]');
    await until(paid, () => !!document.querySelector('.tc-bill-order') && /No invoice/.test(document.querySelector('.tc-bill-paper').innerText));
    R.eq(JSON.stringify(await paid.evaluate(() => [document.querySelector('.tc-bill-dl > div:nth-child(2) dd').innerText, document.querySelectorAll('.tc-bill .is-neg').length, document.querySelector('.tc-bill-ask > p').innerText])), '["Dec 10",0,"Paid"]', 'a paid bill is not late, nor is an order whose day is ahead');
    R.ok('no invoice is a line, not a panel', await paid.$eval('.tc-bill', (e) => e.getBoundingClientRect().height) < 260, await paid.$eval('.tc-bill', (e) => e.getBoundingClientRect().height));
    await paid.click('[data-board-needs] li:nth-child(1) .bcn-btn--primary');
    await paid.locator('.tc-review-actions .bcn-btn--primary').click();
    await paid.waitForSelector('[data-review-state="done"]');
    const fit = await paid.evaluate(() => { const o = document.querySelector('.tc-bill-ask .tc-review-outcome'); if (!o.querySelector('button')) { const b = document.createElement('button'); b.className = 'bcn-btn'; b.textContent = 'Get the next ones ready for me'; o.append(b); }
      const r = o.getBoundingClientRect(), b = o.querySelector('button').getBoundingClientRect(), w = o.querySelector('.tc-review-outcome-words').getBoundingClientRect(); return { inside: b.right <= r.right && b.top >= w.bottom, words: Math.round(w.width) }; });
    R.ok('the receipt keeps its words and its button inside it', fit.inside && fit.words > 150, JSON.stringify(fit));
    await paid.close();

    R.test('13. the last row went', async () => {});
    const Z = TABLES(); Z.dashboard_widgets_v = [Z.dashboard_widgets_v[0]];
    const last = await suite.open(CANVAS + '&board=' + D1, Z, opts());
    last.on('pageerror', (e) => errors.push(String(e)));
    await last.waitForSelector('.tc-onyou');
    await last.click('.dw[data-widget-id="T1"] .tc-row-open');
    await act(last, 'Due date…');
    await last.fill('.tc-review input[type=date]', '2027-03-03');
    await last.evaluate(() => { window.__EMPTY__ = true; });
    await last.click('.tc-review .bcn-btn--primary');
    await until(last, () => /No rows matched/.test(document.querySelector('.dw[data-widget-id="T1"]').innerText));
    await last.waitForTimeout(700);
    R.eq(await last.locator('.tc-onyou').count(), 0, 'nothing that left the board still needs you');
    R.has(await last.$eval('.dw[data-widget-id="T1"]', (e) => e.innerText), 'is due Mar 3, 2027', 'and the receipt stays');
    R.eq(await last.evaluate(() => {
      const r = document.querySelector('.tc-row-detail .tc-review-outcome').getBoundingClientRect(), hit = document.elementFromPoint(r.x + 20, r.y + r.height / 2);
      return !!(hit && hit.closest('.tc-row-detail'));
    }), true, 'where it can be seen');
    R.eq(await last.evaluate(() => document.querySelector('.tc-row-detail').getBoundingClientRect().right <= document.querySelector('.dw[data-widget-id="T1"]').getBoundingClientRect().right), true, 'inside its tile');
    await shot(last, 'last-row');
    await last.evaluate(() => { window.__EMPTY__ = false; });
    await last.click('.dw[data-widget-id="T1"] [data-act="reload"]');
    await until(last, () => /^Read again at \d/.test((document.querySelector('.tc-board-host #status, #status') || {}).textContent || ''));
    await until(last, () => /is due Mar 3, 2027/.test((document.querySelector('.dw[data-widget-id="T1"] tr.tc-row-work') || {}).innerText || ''));
    R.ok('and goes back under its row when the row returns', true);
    await last.close();
    R.eq(errors.length, 0, 'no page errors: ' + errors.join(' | '));

    R.test('17. a slow catalog never holds back the record\'s own actions', async () => {});
    const late = await suite.open(CANVAS + '&board=' + D1, TABLES(), opts());
    await late.addInitScript(() => { window.__LATE__ = true; }); await late.reload(); await ready(late);
    await late.click('.dw[data-widget-id="T1"] .tc-row-open');
    await late.waitForSelector('.tc-row-detail [data-more]');
    R.eq(JSON.stringify(await offered(late)), JSON.stringify(['Approve…', 'More', '· Due date…', '· Add a note…', '· Give to…', '· Create a task…']));
    await act(late, 'Due date…');
    R.ok('and they work', await late.waitForSelector('.tc-row-review input[type="date"]').then(() => true, () => false));
    await late.close();

    R.test('8. a phone, and dark', async () => {});
    const phone = await suite.open(CANVAS + '&board=' + D1, TABLES(), opts({ viewport: { width: 390, height: 844 } }));
    await phone.setViewportSize({ width: 390, height: 844 });
    await ready(phone);
    await phone.waitForSelector('[data-board-needs] li'); await shot(phone, 'needs-phone');
    await phone.click('.dw[data-widget-id="T1"] .tc-row-open');
    await phone.waitForSelector('.tc-row-acts button');
    await act(phone, 'Due date…');
    R.eq(await phone.evaluate(() => document.documentElement.scrollWidth), 390);
    R.eq(await phone.evaluate(() => [...document.querySelectorAll('.tc-row-detail button, .tc-row-detail input')].every((b) => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= 390; })), true, 'every control is on the screen');
    await shot(phone, 'row-phone');
    await phone.click('.dw[data-widget-id="T1"] [data-timeline]'); await phone.waitForSelector('.tc-dot');
    await phone.$eval('.dw[data-widget-id="T1"] .dw-table-wrap', (e) => { e.scrollLeft = 1e4; });
    R.eq(await phone.evaluate(() => document.documentElement.scrollWidth), 390, 'nor does the timeline widen the page');
    await phone.focus('.tc-dot'); await phone.keyboard.press('PageUp'); await phone.waitForSelector('[data-what-if]');
    await shot(phone, 'timeline-phone');
    await phone.setViewportSize({ width: 1440, height: 900 });
    await phone.evaluate(() => localStorage.setItem('silo.theme', 'dark')); await phone.reload(); await ready(phone);
    await phone.click('.dw[data-widget-id="T1"] .tc-row-open');
    await phone.waitForSelector('.tc-row-acts button');
    await act(phone, 'Approve…');
    await shot(phone, 'row-dark');
    await phone.close();
  } catch (e) {
    R.ok('suite ran without throwing', false, String(e && e.stack || e));
  } finally {
    await suite.close();
  }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
