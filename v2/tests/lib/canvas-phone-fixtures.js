/* One made-up company for the canvas on a phone: what needs this person, a
 * tracker of late orders with a notice about one of them, and a board with a
 * filter and more columns than a phone is wide. */
'use strict';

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
    { record_type: 'po', label: 'PO', card_query: 'select POCARD {{keys}} {{company}}', target_table: 'po_headers', key_columns: ['po_name'], alias_columns: [], needs_query: 'select NEEDS_po {{company}} any({{keys}})', active: true, row_actions: ['set_po_arrival', 'create_silo_task'], next_offer: 'purchasing.no_arrival' },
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

const BOARD = '22222222-2222-4222-8222-222222222221';
const cols = [['PO', 'text', 'po_name'], ['Vendor', 'text', 'vendor'], ['Due', 'date', 'due'], ['Days late', 'number', 'late'], ['Units', 'number', 'units'], ['Amount', 'money', 'amount'],
  ['Status', 'choice', null], ['What the vendor said', 'text', null], ['Notes', 'text', null]]
  .map(([name, type, field]) => ({ name, type, ...(field ? { field } : {}), ...(type === 'choice' ? { options: ['Open', 'Chased', 'Done'] } : {}) }));
const LATE = [['PO-1042', 'Harbor Mill', '2026-12-28', 3, 1200, 12672], ['PO-1047', 'Beam Packaging', '2026-12-26', 5, 5000, 1850], ['PO-1051', 'Northline Textiles', '2026-12-22', 9, 800, 9400], ['PO-1055', 'Ridge Caps', '2026-12-30', 1, 640, 5120]];
const REGION = [{ key: 'region', type: 'enum', label: 'Region', default: 'All', options: ['All', 'North', 'South'] }];
const tile = (id, title, visual_type, visual_config, layout, query_sql, sort_order) => ({ id, dashboard_id: BOARD, company_entity_id: CO.id, title, visual_type, visual_config, layout, sort_order,
  report_id: 'R' + id, report_title: title, query_sql, query_index: 0, report_query_count: 1, report_source: 'user', report_visibility: 'company', report_columns_metadata: null, report_parameters: REGION });
/** Everything this suite's pages read. `meta` is the workspace's own switches. */
const tables = (meta) => TABLES({
  entities: [{ id: CO.id, meta }],
  silo_builds: [{ id: 'b-1', title: 'Late orders', company_entity_id: CO.id, created_by: USER, version: 3, shared: false, updated_at: '2026-12-30T10:00:00Z', last_run_at: '2026-12-31T15:00:00Z', last_ok_at: '2026-12-31T15:00:00Z', last_run_outcome: 'ok', schedule: null,
    spec: { sources: [{ id: 'S1', kind: 'sql', sql: 'select LATE' }], blocks: [{ type: 'grid', title: 'Late orders', source: 'S1', key: 'po_name', columns: cols }] },
    rows: LATE.map((r, i) => ({ _key: r[0], _source: 'S1', PO: r[0], Vendor: r[1], Due: r[2], 'Days late': r[3], Units: r[4], Amount: r[5], Status: 'Open', 'What the vendor said': i ? '' : 'Ships Jan 8, one carton short.', Notes: '' })) }],
  dashboards_v: [{ id: BOARD, name: 'Weekly trading', description: null, visibility: 'company', source: 'user', created_by: USER, created_by_name: 'Jenny', company_entity_id: CO.id, updated_at: '2026-12-30T10:00:00Z', filter_state: {}, widget_count: 3 }],
  dashboard_widgets_v: [tile('K1', 'Net sales', 'kpi', { y_field: 'net_sales', aggregate: 'sum' }, { x: 0, y: 0, w: 4, h: 2 }, "select DAYS '{{region}}'", 0),
    tile('K2', 'Sales by day', 'bar', { x_field: 'day', y_field: 'net_sales' }, { x: 4, y: 0, w: 8, h: 5 }, "select DAYS '{{region}}'", 1),
    tile('K3', 'By product type', 'table', {}, { x: 0, y: 5, w: 12, h: 6 }, "select TYPES '{{region}}'", 2)],
  silo_build_versions: [], report_email_schedules: [], dashboard_filter_views: [], beacon_chats: [], silo_notifications_v: [], silo_handoffs: [],
});
const more = `if (s.includes('DAYS')) return [4200, 9100, 8800, 7600, 6900, 7300].map((net_sales, i) => ({ day: 'Dec ' + (25 + i), net_sales }));
    if (s.includes('TYPES')) return [['Tees', 5100, 210, 24.3, '41%'], ['Caps', 3000, 100, 30, '38%'], ['Shorts', 2100, 60, 35, '44%'], ['Bags', 900, 12, 75, '51%']].map(([product_type, net_sales, units, average_price, margin]) => ({ product_type, net_sales, units, average_price, margin }));
    if (s.includes('NEEDS_po')) return [{ key: 'PO-1042', headline: 'PO-1042 is 3 days late', detail: 'Harbor Mill', action: 'set_po_arrival', rank: 1 }, { key: 'PO-1051', headline: 'PO-1051 is 9 days late', detail: 'Northline Textiles', action: 'set_po_arrival', rank: 2 }];
    if (s.includes('LATE')) return ${JSON.stringify(LATE.map(([po_name, vendor, due, late, units, amount]) => ({ po_name, vendor, due, late, units, amount })))};
    `;
const query = String(RPC.chat_run_readonly_query).replace(/return \[\];\n  }$/, () => more + 'return [];\n  }');
const ANSWER = 'Three orders are late, and **PO-1042** is the one to chase first: the Canvas Tote sells out on Jan 6.\n\n| PO | Vendor | Due | Days late | Units | Amount |\n|---|---|---|---:|---:|---:|\n| PO-1042 | Harbor Mill | Dec 28 | 3 | 1,200 | $12,672 |\n| PO-1047 | Beam Packaging | Dec 26 | 5 | 5,000 | $1,850 |\n| PO-1051 | Northline Textiles | Dec 22 | 9 | 800 | $9,400 |\n\nHarbor Mill last wrote on Dec 29 and gave Jan 8 as the new date.';
const EDGE = { 'silo-chat': { body: { answer: ANSWER, queries_run: [] } },
  'silo-action-run': { body: { ok: true, action: { id: 'aaaaaaaa-0000-4000-8000-000000000001', kind: 'po_email', to: 'orders@harbormill.example', subject: 'PO-1042: can part of it ship early?', body: 'Hello,\n\nCan any of it ship sooner?\n\nThank you', via: 'Gmail', po_name: 'PO-1042' } } } };
module.exports = { tables, rpc: { ...RPC, chat_run_readonly_query: query }, edge: EDGE, CO, BOARD };
