/* /v2/today.html?canvas=beacon — from an email in a tracker to its bill or PO
 * (record-links.mjs). Plan: https://claude.ai/artifact/UiKX8RD1pWYF2fENMD7WZM
 *
 *   1. the rules: whole numbers, a second sign, one record left
 *   2. a row says the bill and PO it is about, and opens them where it stands
 *   3. two that could be it are both shown and none is chosen, until a person does
 *   4. a choice stays on the row through a save and a refresh, by id alone
 *   5. it is read again each time a row opens; what cannot be read says so
 *   6. nothing matches: a person finds one
 *   7. switched off nothing is there and nothing is read; it fits a phone
 */
'use strict';
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');
const R = createReporter('record-links');
const SHOTS = process.env.V2_SHOT_DIR, MUT = process.env.RECORD_LINKS_MUTATION || '';
const L = 'record-links.mjs', B = 'silo-builds.mjs', K = 'silo-build-core.mjs', T = 'today-canvas.js';
const MUTATIONS = {
  // The number alone links a bill.
  numberalone: [L, 'x.sure && x.by.length', 'x.sure'],
  // The first of two that agree is taken.
  firstoftwo: [L, 'agreed.length === 1', 'agreed.length'],
  // A list cut short still decides.
  cutshort: [L, 'if (whole && agreed', 'if (agreed'],
  // An order number or a phone number passes for an invoice number.
  anynumber: [L, "sure: hits.some((n) => n.led === led.kind || /\\p{L}/u.test(of(n.raw)))", 'sure: true'],
  // A PO's number links a bill.
  ponumber: [L, "numbers.filter((n) => n.led !== 'po'), core, bills", 'numbers, core, bills'],
  // Only the spellings somebody thought of are asked for, so one of two is missed.
  fewspellings: [L, "'^(\\\\W|_)*((invoice|inv|bill)(\\\\W|_)*)*'", "'^((invoice|inv)(\\\\W|_)*)*'"],
  // A credit is money owed.
  creditowed: [L, 'if (/[-\\u2212\\u2013]$/.test(before)', 'if (false && /[-\\u2212\\u2013]$/.test(before)'],
  // Closed is taken for paid.
  closedispaid: [L, "text(b.workflow_status).replace(/_/g, ' ').trim() ||", "(b.completed ? 'paid' : text(b.workflow_status)) ||"],
  // What SILO linked stays beside the person's correction, there or in the table.
  bothstay: [L, 'found.linked.filter((x) => !over(x))', 'found.linked.filter((x) => !chosen.some((c) => c.rec.id === x.rec.id))'],
  // A correction takes the email's other bills away too.
  alltaken: [L, '(num(c.rec) === num(x.rec) || !', '(true || !'],
  // Or hides that another of its invoices is still open.
  otherhidden: [L, 'found.possible.filter((x) => !over(x))', 'found.possible.filter((x) => !chosen.some((c) => typeOf(c.rec) === typeOf(x.rec)))'],
  // A credit in brackets with a space in them is money owed.
  spacedcredit: [L, '/\\(\\s*$/.test(before)', '/\\($/.test(before)'],
  // An answer from before the refresh is put over the one after it.
  lateanswer: [B, 'if (st.aboutRun !== run) return;', 'if (st.aboutSig !== sig) return;'],
  // The other tab's choice goes with this one's.
  otherpick: [B, 'const next = { ...r._pick };\n      for', 'const next = {};\n      for'],
  // The table goes on naming a record that has gone, or could not be read.
  oldabout: [B, 'cells.forEach((td) => saysAbout(td, m.get(td.dataset.key)));', ''],
  unreadunsaid: [B, '(m.size || m.failed) && st.open == null', 'm.size && st.open == null'],
  // Part of a company's name is enough.
  partname: [L, "includes(' ' + n + ' ')) return true;\n  if (!said.sender)", "includes(n)) return true;\n  if (!said.sender)"],
  // An amount written inside a longer one is taken for it.
  partamount: [L, "if (/[\\d.,-]$/.test(before) && !m[1]) continue;", ''],
  // Earlier replies under the message count as what it says.
  quoted: [L, 'splitMessage(row._full, rowSender(row, columns)).body', 'row._full'],
  // Another company's bills are asked for.
  anycompany: [L, ".select(cols).eq('company_entity_id', o.companyId)", '.select(cols)'],
  // A failed read says nothing matches.
  failedempty: [L, 'p.error = true;', 'p.found = { linked: [], possible: [] };'],
  // A person's choice is lost on the next refresh.
  pickgone: [K, "'_look', '_pick', '_checks']) if", "'_look', '_checks']) if"],
  // And on a save that met another session's.
  pickovertaken: [B, 'if (Object.keys(next).length) row._pick = next; else delete row._pick;', ''],
  // The choice goes to SILO with the rows.
  picksent: [B, '_miss, _look, _pick, _checks, ...r }) => r)', '_miss, _look, _checks, ...r }) => r)'],
  // "No money actions" stops at the bill opened beside a message.
  moneybeside: [T, 'work = recordWork(refusedIn(state));', 'work = recordWork();'],
  // One already open when it is turned off stays open.
  moneyopen: [B, 'if (off !== !!st.moneyOff && records) records.left();', ''],
  // The checks ticked for one bill stand for another.
  picktick: [B, 'delete st.bills[key]; recheck(r);', 'delete st.bills[key];'],
  // The bill's amount changed in SILO and the row still says Verified.
  billmoved: [B, 't.about !== undefined && t.about !== about', 'false'],
  // A bill looked for before the message was read counts.
  toosoon: [L, '|| !p.told) return;', ') return;'],
  // Which bill a check was made beside is taken for a change made here.
  stampwins: [B, 'const tick = (t) => (t ? [t.by, t.at, t.of] : null);', 'const tick = (t) => t;'],
  // A message that could not be read, and the row says Verified.
  // A message given up on counts as read.
  misssure: [B, '!row._manual && !row._full,', '!row._manual && !row._full && !row._miss,'],
  // It can be ticked before it is read.
  tickblind: [B, '((unread || (none', '((false || (none'],
  // A bill SILO never found can be ticked as matching.
  tickless: [B, "(none && t.getAttribute('data-check') === 'bill')", 'false'],
  // Or was, and still reads as verified.
  surenone: [B, 'if (unread || none) pay.verified = false;', 'if (unread) pay.verified = false;'],
  // The tick that is not so stays.
  wrongstays: [B, 'if (wrong) { delete r._checks.bill;', 'if (wrong) {'],
  // It goes on the page and comes back with the next visit.
  wrongunsaved: [B, 'recheck(r); if (wrong) typedNow(false); return;', 'recheck(r); return;'],
  // The boxes are not told that nothing was found.
  nonequiet: [B, '{ recheck(r); if (wrong) typedNow(false); return; }', '{ if (wrong) typedNow(false); return; }'],
  unreadsure: [B, 'if (unread || none) pay.verified = false;', ''],
  // A stamp is lost where two saves meet.
  stamplost: [B, 'ticks[k] = { ...t, about: hereT[k].about };', ';'],
  // It is there for every company.
  everyone: [T, "S.on.links = on('email_links');", 'S.on.links = true;'],
};
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }
const V2 = path.join(__dirname, '../..');
for (const [name, [file, from]] of Object.entries(MUTATIONS)) if (!fs.readFileSync(path.join(V2, file), 'utf8').includes(from)) { console.error(`mutation ${name}: pattern missing in ${file}`); process.exit(3); }
const transform = (rel, source) => (MUT && rel.endsWith('/' + MUTATIONS[MUT][0]) ? source.split(MUTATIONS[MUT][1]).join(MUTATIONS[MUT][2]) : source);

/** The module as shipped, or with this run's guard taken out. */
async function rules() {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'record-links-'));
  for (const f of [L, K]) fs.writeFileSync(path.join(dir, f), transform('/' + f, fs.readFileSync(path.join(V2, f), 'utf8')));
  return import(pathToFileURL(path.join(dir, L)).href);
}

/** The page's own merge, with this run's guard taken out. */
async function rulesOfBuilds() {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'record-links-builds-'));
  for (const f of fs.readdirSync(V2).filter((x) => x.endsWith('.mjs'))) fs.writeFileSync(path.join(dir, f), transform('/' + f, fs.readFileSync(path.join(V2, f), 'utf8')));
  return import(pathToFileURL(path.join(dir, B)).href);
}

const USER = 'test-user', CO = { id: '11111111-1111-1111-1111-111111111111', title: 'Acme', entity_key: 'acme' };
const id = (n) => `bbbbbbbb-0000-4000-8000-00000000000${n}`, BUILD = '44444444-4444-4444-8444-444444444441';
const bill = (n, invoice_number, vendor_name, amount_due, more) => ({ id: id(n), company_entity_id: CO.id, invoice_number, vendor_name, amount_due, due_date: '2027-01-0' + n, workflow_status: 'New', completed: false, assigned_to: null, internal_po_number: null, ...more });
const BILLS = [bill(1, 'INV-20418', 'Harbor Mill Textiles LLC', 18420), bill(2, '1042', 'Beam Packaging', 2310), bill(3, '1042', 'Beam Packaging', 1180), bill(4, '20418', 'Harbor Mill Textiles LLC', 18420, { company_entity_id: 'other-company' }), bill(5, 'A-77', 'Quiet Dye House', 50)];
const PO = { id: id(9), company_entity_id: CO.id, po_name: 'PO-1187', status: 'Confirmed', expected_arrival_date: '2027-01-18', factories: { factory_name: 'Harbor Mill Textiles', contact_email: 'ap@harbormill.example', cc_emails: [] } };
const COLS = [{ name: 'Subject', type: 'text', field: 'subject' }, { name: 'From', type: 'text', field: 'from' }, { name: 'Action Item', type: 'text', fill: 'What is asked' }];
const ROWS = [
  { _key: 'a', _source: 'C1', Subject: 'Invoice INV-20418 for the tote order', From: 'Harbor Mill Textiles <ap@harbormill.example>', 'Action Item': 'Approve it', _full: 'Hi, attached is invoice INV-20418 for $18,420.00, against PO-1187. Could you approve it by Friday?\n\nOn Mon, Dec 28, 2026 at 9:00 AM Beam Packaging <x@beam.example> wrote:\n> invoice 1042 for $2,310.00' },
  { _key: 'b', _source: 'C1', Subject: 'Second notice: invoice 1042', From: 'Beam Packaging <billing@beampackaging.example>', 'Action Item': 'Pay or reply', _full: 'This is a second notice for invoice 1042. Please reply.' },
  { _key: 'c', _source: 'C1', Subject: 'Lunch Tuesday?', From: 'Dana <dana@gmail.com>', 'Action Item': '', _full: 'Tacos at noon?' }];
const tables = (meta = { email_links: 'on' }) => ({
  entities: [{ id: CO.id, title: 'Acme', entity_key: 'acme', meta }], profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }], company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  ...Object.fromEntries('silo_today_checks silo_board_areas silo_today_record_sources silo_today_watch_offers silo_today_watch_mutes silo_today_kept silo_chat_saved_reports silo_chat_responses report_email_schedules supported_business_timezones silo_build_versions dashboard_filter_views beacon_chats launch_tasks payment_request_activity beacon_review_schedules report_email_schedules_v silo_routines silo_action_capabilities silo_notifications_v dashboards_v dashboard_widgets_v'.split(' ').map((t) => [t, []])),
  silo_record_types: [['bill', 'Bill', 'payment_requests'], ['po', 'Purchase order', 'po_headers']].map(([record_type, label, target_table]) => ({ record_type, company_entity_id: null, label, target_table, active: true, key_columns: [], alias_columns: [], alias_query: null, row_actions: ['create_silo_task'], card_query: `select CARD_${record_type} {{company}} any({{keys}})` })),
  payment_requests: BILLS, po_headers: [PO],
  silo_builds: [{ id: BUILD, title: 'Vendor emails', company_entity_id: CO.id, created_by: USER, version: 3, shared: false, updated_at: new Date().toISOString(), schedule: null, notify: null, rows: ROWS,
    spec: { kind: 'tracker', sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', tool: 'search_threads', arguments: { query: 'newer_than:2d' } }],
      blocks: [{ type: 'grid', title: 'Vendor emails', source: 'C1', key: 'id', detail: { tool: 'get_thread', argument: 'threadId', text: 'text' }, columns: COLS }] } }],
});
const RPC = { chat_run_readonly_query: (a) => { const q = String((a && a.query) || ''); return q.includes('CARD_bill') ? [{ key: (/bbbbbbbb[0-9a-f-]+/.exec(q) || [])[0], name: 'INV-20418', facts: [{ text: 'the bill itself' }] }] : q.includes('CARD_po') ? [{ key: 'PO-1187', name: 'PO-1187', facts: [{ text: 'the order itself' }] }] : []; },
  silo_business_timezone: () => 'America/Los_Angeles', silo_operation_on_for_me: () => true, silo_operation_catalog: () => [], silo_findings_state: () => ({ on: false, live: false, covers: [], unread: [] }), silo_today_desk: () => ({ areas: [], suggest: [], used: 0, per_day: 3 }) };
const EDGE = { 'silo-chat': { body: { answer: 'ok', queries_run: [] } }, 'silo-action-run': { body: { ok: true, structured: { threads: [{ id: 'a', subject: ROWS[0].Subject, from: ROWS[0].From }, { id: 'b', subject: ROWS[1].Subject, from: ROWS[1].From }, { id: 'c', subject: ROWS[2].Subject, from: ROWS[2].From }] } } } };
const until = (page, fn, arg, ms) => page.waitForFunction(fn, arg, { timeout: ms || 8000 }).then(() => true, () => false);
const side = (page) => page.$eval('[data-row-links]', (e) => e.innerText.replace(/\s+/g, ' ')).catch(() => '');
const settled = (page) => until(page, () => { const e = document.querySelector('[data-row-links]'); return !!e && e.childNodes.length > 0 && !/Looking/.test(e.innerText); });
const openRow = async (page, k) => { await page.click(`tr[data-row="${k}"] [data-row-open]`); await settled(page); };
const billReads = (page) => page.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'payment_requests').length);
const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(500); await page.screenshot({ path: `${SHOTS}/${name}.png` }); } };

(async () => {
  const S = await rules();
  R.test('1. the rules', () => {});
  const say = (subject, from, full) => S.saidBy({ Subject: subject, From: from, _full: full }, COLS);
  const goes = (said, bills, pos = [], whole) => { const r = S.settle(said, S.numbersIn(said.words), bills, pos, whole); return { linked: r.linked.map((x) => x.rec.id), possible: r.possible.map((x) => x.rec.id) }; };
  const is = (got, linked, possible, words) => R.eq(JSON.stringify(got), JSON.stringify({ linked, possible }), words);
  const H = 'Harbor Mill Textiles <ap@harbormill.example>', one = say('Invoice INV-20418', H, 'For $18,420.00, against PO-1187.');
  is(goes(one, [BILLS[0]], [PO]), [id(1), id(9)], [], 'number, vendor and amount, and the PO with its supplier');
  is(goes(one, [bill(1, 'INV-20418', 'Someone Else', 9)]), [], [id(1)], 'the number alone links nothing');
  is(goes(one, [bill(1, '20418', 'Someone Else', 18420)]), [id(1)], [], 'the exact amount is a second sign, INV or not');
  is(goes(one, [bill(1, '20418', 'Someone Else', 18420), bill(2, '20418', 'Harbor Mill Textiles', 5)]), [], [id(1), id(2)], 'two that each agree on something are two');
  is(goes(one, [BILLS[0]], [], false), [], [id(1)], 'a list that was cut short decides nothing');
  is(goes(say('Invoice INV-20418', H, 'Against PO 1187.'), [bill(1, '1187', 'Harbor Mill Textiles', 1)]), [], [], 'a PO number is no invoice number');
  is(goes(one, [bill(1, '2041', 'Harbor Mill Textiles', 18420), bill(2, '120418', 'Harbor Mill Textiles', 18420)]), [], [], 'only whole numbers');
  is(goes(say('Your order 77881', H, 'Call 77881.'), [bill(1, '77881', 'Harbor Mill Textiles', 1)]), [], [id(1)], 'a number nobody calls an invoice is only possible');
  is(goes(say('Invoices 1041, 1042 and 1043', H, ''), [1041, 1042, 1043].map((n, i) => bill(i + 1, String(n), 'Harbor Mill Textiles', 1))), [id(1), id(2), id(3)], [], 'three named together are three');
  is(goes(say('Invoice 1042', 'Al <al@gmail.com>', 'From Harbor Millworks'), [bill(1, '1042', 'Harbor Mill', 1)]), [], [id(1)], 'part of a name is another company');
  is(goes(say('Invoice 1042', 'Al <al@gmail.com>', 'All of it'), [bill(1, '1042', 'Gmail', 1)]), [], [id(1)], 'a public mailbox is nobody\'s name');
  is(goes(say('Invoice 1042', 'Al <al@x.example>', 'Total 9918,420.00'), [bill(1, '1042', 'Zed', 918420), bill(2, '1042', 'Zed', 420)]), [], [id(1), id(2)], 'an amount inside a longer one is not it');
  const owes = (words) => S.saysAmount(50, words);
  R.eq(['credit -$50.00', 'a credit of $50.00', 'refund: $50.00', '($50.00)', 'adjustment ( $50.00 )', '$50.00 CR', '$50.00-', '-$50.00', '\u2212$50.00'].filter(owes).join('|'), '', 'money the other way is no sign of a bill');
  R.eq(['Invoice 1042 - $50.00', 'Invoice 1042 \u2013 $50.00', '(total $50.00)', '$50.00 due', 'USD 50.00'].filter((w) => !owes(w)).join('|'), '', 'a dash or a bracket beside it is not');
  R.eq(['INV-1042', 'INV 1042', 'Bill #1042', 'bill inv.1042', '#1042', 'invoice1042', ' 1042 '].map(S.core).join(), Array(7).fill('1042').join(), 'one number, however it is written');
  R.eq(S.core('INVERNESS-12'), 'INVERNESS-12', 'and a name that starts like one is not');
  const at = (rec, by = ['vendor']) => ({ rec, by }), left = (found, own) => { const c = S.chose({ linked: [], possible: [], ...found }, own.map((rec) => ({ rec, own: true }))); return [c.done, c.possible].map((l) => l.map((x) => x.rec.id.slice(-1)).join('')).join('/'); };
  R.eq(left({ linked: [at(bill(1, '1042', 'A', 1)), at(bill(2, '1043', 'A', 1)), at(PO)] }, [bill(3, 'INV-1042', 'B', 1)]), '329/', 'a correction stands in for the bill of its own number');
  R.eq(left({ possible: [at(bill(1, '1042', 'A', 1)), at(bill(2, '1042', 'B', 1)), at(bill(3, '1043', 'A', 1)), at(bill(4, '1043', 'B', 1))] }, [bill(1, '1042', 'A', 1)]), '1/34', 'one invoice settled leaves the other one open');
  is(goes(say('Invoice 1042', 'Al <al@x.example>', 'An adjustment ( $50.00 ) is due to you'), [bill(1, '1042', 'Zed', 50)]), [], [id(1)], 'and links no bill');
  R.eq(left({ linked: [at(bill(1, '1042', 'A', 1)), at(PO)] }, [bill(5, 'A-77', 'B', 1)]), '59/', 'one the email does not name, for the bill it linked');
  is(goes(S.saidBy(ROWS[0], COLS), [BILLS[1]]), [], [], 'what an earlier reply quoted is not what this one is about');
  is(goes(say('Invoice 5', H, 'due 2026-12-31, 12/31/2026, https://x.example/20418 and $1,042.00'), [bill(1, '2026', 'Harbor Mill Textiles', 1), bill(2, '20418', 'Harbor Mill Textiles', 1), bill(3, '1042', 'Harbor Mill Textiles', 1)]), [], [], 'dates, links and money are no numbers');
  is(goes(one, [], [{ ...PO, factories: { factory_name: 'Other' } }]), [], [id(9)], 'a PO whose supplier is not in it is only possible');
  is(goes(say('PO-1187', 'Al <ap@harbormill.example>', ''), [], [PO]), [id(9)], [], 'the supplier\'s own address is a sign');

  const suite = await startSuite({ viewport: { width: 1440, height: 1000 }, transform, secureContext: true });
  const opts = { cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: RPC, edge: EDGE };
  const open = async (t) => { const p = await suite.open('/v2/today.html?canvas=beacon&build=' + BUILD, t, opts); await until(p, () => document.querySelector('[data-canvas-build] tr[data-row="a"]')); return p; };
  try {
    const page = await open(tables()), errors = []; page.on('pageerror', (e) => errors.push(String(e)));
    R.test('2. what a row is about', () => {});
    await until(page, () => document.querySelectorAll('[data-row-about]').length === 3);
    R.eq(JSON.stringify(await page.$$eval('[data-row-about]', (es) => es.map((e) => e.textContent))), JSON.stringify(['INV-20418, PO-1187', '2 possible', '']), 'the table says it for each');
    await shot(page, 'table');
    await openRow(page, 'a');
    const a = await side(page);
    R.has(a, 'Number, vendor and amount verified'); R.has(a, 'PO number and supplier verified'); R.has(a, '$18,420.00 · due Jan 1, 2027');
    R.eq(await page.$$eval('[data-link-record]', (es) => es.map((e) => e.dataset.linkRecord).join()), `bill|${id(1)},po|${id(9)}`, 'the bill and the PO of this company, once each');
    R.eq(await page.$$eval('[data-row-full] mark', (es) => es.map((e) => e.textContent).join('|')), 'INV-20418|$18,420.00|PO-1187', 'what they were matched by is marked');
    await page.click('[data-link-open]');
    R.ok('the invoice panel opens where it stands', await until(page, () => !!document.querySelector('.rl-open .tc-bill') && /\$18,420\.00/.test(document.querySelector('.rl-open').innerText)));
    await shot(page, 'opened');
    await page.click('[data-link-open] >> nth=1');
    R.ok('then the PO, and only that', await until(page, () => /the order itself/.test(document.querySelector('[data-row-links]').innerText) && !document.querySelector('.rl-open .tc-bill')));

    R.test('3. two that could be it', () => {});
    await openRow(page, 'b');
    R.has(await side(page), '2 possible bills, none chosen');
    R.eq(await page.$$eval('[data-link-open]', (es) => es.length), 0, 'nothing is opened as the one');
    await shot(page, 'possible');
    await page.click(`[data-link-pick="${id(2)}"]`); await settled(page); await until(page, () => /Chosen by you/.test(document.querySelector('[data-row-links]').innerText));
    R.has(await side(page), 'Chosen by you'); R.eq((await side(page)).includes('possible'), false, 'and the other is out of the way');
    await shot(page, 'chosen');

    R.test('4. the choice stays', () => {});
    R.ok('it is saved, by id', await until(page, (want) => window.__QUERIES__.some((q) => q.table === 'silo_builds' && q.patch && (q.patch.rows || []).some((r) => r._key === 'b' && JSON.stringify(r._pick) === want)), JSON.stringify({ bill: id(2) }), 9000));
    const wrote = await page.evaluate(() => JSON.stringify(window.__QUERIES__.filter((q) => q.table === 'silo_builds' && q.patch).map((q) => q.patch)));
    R.eq(/18420|INV-20418"|linked|possible/.test(wrote.replace(/"(?:Subject|_full|Action Item)":"(?:[^"\\]|\\.)*"/g, '')), false, 'what SILO found is not');
    await page.click('[data-side-close]');
    await page.click('[data-build-run]'); await page.waitForTimeout(900);
    await until(page, () => (document.querySelectorAll('[data-row-about]')[1] || {}).textContent === '1042');
    R.eq(await page.$$eval('[data-row-about]', (es) => (es[1] || {}).textContent), '1042', 'and is there after a refresh');
    const sent = await page.evaluate(async () => { const m = await import(document.querySelector('script[src*="silo-builds.mjs"]').src);
      const g = { title: 't', version: 1, spec: { kind: 'tracker', sources: [], blocks: [{ type: 'grid', columns: [{ name: 'Subject', type: 'text' }] }] } }, at = (Subject, _pick) => ({ ...g, rows: [{ _key: 'b', Subject, ...(_pick ? { _pick } : {}) }] });
      const met = (a, b, c) => JSON.stringify((m.laidOver(a, b, c).rows[0] || {})._pick || null);
      return { mine: met(at('x'), at('x', { bill: '1' }), at('y')), theirs: met(at('x'), at('x'), at('y', { bill: '2' })), gone: met(at('x', { bill: '1' }), at('x'), at('x', { bill: '1' })), both: met(at('x'), at('x', { po: '9' }), at('x', { bill: '1' })), half: met(at('x', { bill: '1' }), at('x'), at('x', { bill: '1', po: '9' })), ctx: JSON.stringify(m.contextOf({ title: 't', spec: { blocks: [], sources: [] }, rows: [{ _key: 'b', _pick: { bill: 'x' } }] }, 'revise')) }; });
    R.eq([sent.mine, sent.theirs, sent.gone].join(), '{"bill":"1"},{"bill":"2"},null', 'saved from two places, each keeps what was chosen, or taken back');
    R.eq([sent.both, sent.half].join(), '{"bill":"1","po":"9"},{"po":"9"}', 'a bill chosen in one tab and a PO in another are both kept');
    R.eq(sent.ctx.includes('_pick'), false, 'it does not go to SILO with a change');
    await openRow(page, 'b'); await page.click('[data-link-unpick]'); await until(page, () => /none chosen/.test(document.querySelector('[data-row-links]').innerText));
    R.has(await side(page), '2 possible bills, none chosen', 'and can be taken back');

    R.test('5. read again each time', () => {});
    await page.click('[data-side-close]');
    await page.evaluate((k) => { window.__FIXTURE_TABLES__.payment_requests = window.__FIXTURE_TABLES__.payment_requests.filter((b) => b.id !== k); }, id(3));
    await openRow(page, 'b');
    R.has(await side(page), 'Number and vendor verified', 'one of them gone, the other is the one');
    await page.evaluate(() => { window.__FIXTURE_BROKEN__ = ['payment_requests']; });
    await openRow(page, 'a');
    R.has(await side(page), 'could not be read', 'a failed read is not "no match"');
    await page.evaluate(() => { window.__FIXTURE_BROKEN__ = []; });
    await page.click('[data-row-links] button'); await settled(page);
    R.has(await side(page), 'Number, vendor and amount verified', 'and can be tried again');

    R.test('6. find one', () => {});
    await openRow(page, 'c');
    R.has(await side(page), 'No bill or PO matches');
    await page.click('[data-link-find]'); await page.fill('.rl-find input', 'quiet'); await page.click('.rl-find button');
    await until(page, () => document.querySelector('.rl-find + div [data-link-pick]'));
    await page.click(`[data-link-pick="${id(5)}"]`); await until(page, () => /Chosen by you/.test(document.querySelector('[data-row-links]').innerText));
    R.has(await side(page), 'Quiet Dye House');
    R.eq(errors.join(), '', 'no page errors');

    R.test('6b. as the records stand', () => {});
    const about = (p) => p.$$eval('[data-row-about]', (es) => es.map((e) => e.textContent)), said = (p, want) => until(p, (w) => JSON.stringify([...document.querySelectorAll('[data-row-about]')].map((e) => e.textContent)) === w, JSON.stringify(want));
    const kept = tables(); kept.payment_requests = [bill(1, '20418', 'Harbor Mill Textiles LLC', 18420, { workflow_status: 'rejected', completed: true }), bill(2, '1042', 'Beam Packaging', 2310, { workflow_status: 'in_review' }),
      bill(3, 'BILL-1042', 'Beam Packaging', 1180, { workflow_status: 'paid', completed: true }), bill(5, 'A-77', 'Quiet Dye House', 50, { workflow_status: 'cancelled', completed: true })];
    const two = await open(kept); await said(two, ['20418, PO-1187', '2 possible', '']);
    R.eq((await about(two)).join('|'), '20418, PO-1187|2 possible|', 'one written BILL-1042 is another 1042, in the table');
    await openRow(two, 'b');
    R.has(await side(two), '2 possible bills, none chosen', 'and in the row');
    R.eq(await two.$$eval('[data-link-record] .bcn-pill', (es) => es.map((e) => e.textContent).sort().join()), 'In review,Paid', 'each by its own status');
    await openRow(two, 'a');
    R.eq(await two.$$eval('[data-link-record="bill|' + id(1) + '"] .bcn-pill', (es) => es.map((e) => e.textContent).join()), 'Rejected', 'a rejected bill is not a paid one');

    R.test('6c. a correction', () => {});
    await two.click('[data-link-find]'); await two.fill('.rl-find input', 'quiet'); await two.click('.rl-find button');
    await until(two, () => document.querySelector('.rl-find + div [data-link-pick]'));
    await two.click(`[data-link-pick="${id(5)}"]`); await until(two, () => /Chosen by you/.test(document.querySelector('[data-row-links]').innerText));
    R.eq(await two.$$eval('[data-link-record]', (es) => es.map((e) => e.dataset.linkRecord).join()), `bill|${id(5)},po|${id(9)}`, 'the bill SILO linked is out of the way, the PO is not');
    await two.click('[data-side-close]'); await said(two, ['A-77, PO-1187', '2 possible', '']);
    R.eq((await about(two))[0], 'A-77, PO-1187', 'in the table too');

    R.test('6d. the table after a refresh', () => {});
    const gone = await open(tables()); await said(gone, ['INV-20418, PO-1187', '2 possible', '']);
    await gone.evaluate(() => { window.__FIXTURE_TABLES__.payment_requests = []; window.__FIXTURE_TABLES__.po_headers = []; });
    await gone.click('[data-build-run]'); await until(gone, () => ![...document.querySelectorAll('[data-row-about]')].some((e) => e.textContent), null, 5000); await gone.waitForTimeout(500);
    R.eq((await about(gone)).join(''), '', 'what has gone is not named');
    const broke = await open(tables()); await said(broke, ['INV-20418, PO-1187', '2 possible', '']);
    await broke.evaluate(() => { window.__FIXTURE_BROKEN__ = ['payment_requests']; });
    await broke.click('[data-build-run]'); await until(broke, () => /not read/.test((document.querySelector('th.rl-col') || {}).textContent || ''), null, 5000);
    R.eq(await broke.$$eval('th.rl-col', (es) => es.map((e) => e.textContent).join()), 'Record, not read', 'a failed read says so');
    R.eq((await about(broke)).join(''), '', 'and names nothing');

    const late = await open(tables()); await said(late, ['INV-20418, PO-1187', '2 possible', '']);
    await late.evaluate(() => { let held; window.__HOLD_READ__ = (q) => (q.table === 'payment_requests' && !held ? held = new Promise((ok) => { window.__LET_GO__ = ok; }) : null); });
    await late.click('[data-build-run]'); R.ok('one read is still out', await until(late, () => !!window.__LET_GO__));
    const asked = await billReads(late);
    await late.evaluate(() => { window.__FIXTURE_TABLES__.payment_requests = []; window.__FIXTURE_TABLES__.po_headers = []; });
    await late.click('[data-build-run]'); R.ok('when the next one is asked', await until(late, (n) => window.__QUERIES__.filter((q) => q.table === 'payment_requests').length > n, asked));
    await late.waitForTimeout(400); await late.evaluate(() => { if (document.activeElement) document.activeElement.blur(); window.__LET_GO__(); }); await late.waitForTimeout(400);
    R.eq((await about(late)).join(''), '', 'an older answer does not bring back what has gone');

    R.test('7. off, and on a phone', () => {});
    const off = await open(tables({ ask_about: 'on' })); await off.waitForTimeout(600);
    R.eq(await off.$$eval('[data-row-about], .rl-col', (es) => es.length), 0, 'no column');
    await off.click('tr[data-row="a"] [data-row-open]'); await off.waitForTimeout(600);
    R.eq(await off.$$eval('[data-row-links]', (es) => es.length), 0); R.eq(await billReads(off), 0, 'and nothing read');
    const phone = await open(tables()); await phone.setViewportSize({ width: 390, height: 844 });
    await openRow(phone, 'b'); await shot(phone, 'phone');
    R.eq(await phone.evaluate(() => { const b = document.querySelector('[data-row-links]').getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth; }), true, 'it fits');

    R.test('9. a payment', () => {});
    const paying = tables({ email_links: 'on', build_briefs: 'on' }), g = paying.silo_builds[0].spec.blocks[0];
    g.columns = [...COLS, { name: 'Kind', type: 'choice', options: ['Bill', 'Reply'] }]; g.pay = { column: 'Kind', is: ['Bill'] };
    paying.silo_builds[0].rows = ROWS.map((r) => ({ ...r, Kind: r._key === 'c' ? 'Reply' : 'Bill' }));
    paying.payment_requests = BILLS.map((x) => ({ ...x, workflow_status: 'new' }));
    paying.silo_record_types[0].row_actions = ['approve_payment_request', 'create_silo_task'];
    paying.silo_action_capabilities = [{ capability: 'approve_payment_request', money: true }, { capability: 'create_silo_task', money: false }];
    const pay = await open(paying); pay.on('pageerror', (e) => errors.push(String(e)));
    const offers = () => pay.$$eval('.rl-open button', (l) => l.map((x) => x.textContent.trim())), approve = async () => (await offers()).some((x) => /^Approve/.test(x)), task = async () => (await offers()).some((x) => /task/i.test(x));
    const beside = async () => { await pay.click('[data-link-open]'); await until(pay, () => !!document.querySelector('.rl-open .tc-bill') && [...document.querySelectorAll('.rl-open button')].some((x) => /task|Approve/i.test(x.textContent))); };
    await openRow(pay, 'a'); await beside();
    R.eq([await approve(), await task()].join(), 'true,true', 'a bill beside a message can be approved');
    await pay.click('[data-build-more]'); await pay.click('[data-build-money]'); await pay.waitForTimeout(600);
    R.eq(await approve(), false, 'turned off, the open one closes'); await settled(pay); await beside(); await shot(pay, 'nomoney');
    R.eq([await approve(), await task()].join(), 'false,true', 'and opened again it offers what is not money');
    await openRow(pay, 'b'); await pay.click(`[data-link-pick="${id(2)}"]`); await settled(pay);
    for (const k of ['bill', 'sender', 'number']) await pay.check(`[data-check="${k}"]`);
    const ticks = () => pay.$$eval('[data-check]', (l) => l.filter((x) => x.checked).length); R.eq(await ticks(), 3);
    R.eq(await pay.evaluate(() => { document.querySelector('[data-link-unpick]').click(); return [...document.querySelectorAll('[data-check]')].filter((x) => x.checked).length; }), 0, 'gone at the press'); await settled(pay); R.eq(await ticks(), 0, 'another bill is not the one that was checked');
    await openRow(pay, 'a'); for (const k of ['bill', 'sender', 'number']) await pay.check(`[data-check="${k}"]`);
    const again = async () => { await pay.click('[data-side-close]'); await openRow(pay, 'a'); };
    await again(); R.eq([await ticks(), await pay.getAttribute('[data-row-checks]', 'data-row-checks')].join(), '3,verified', 'the same bill keeps them');
    await pay.evaluate((b) => { window.__FIXTURE_TABLES__.payment_requests.find((x) => x.id === b).amount_due = 99000; }, id(1));
    await again(); R.eq([await ticks(), await pay.getAttribute('[data-row-checks]', 'data-row-checks')].join(), '0,open', 'another amount on the bill SILO matched does not');
    await pay.waitForTimeout(1500); R.eq(await pay.evaluate(() => { const u = window.__QUERIES__.filter((q) => q.table === 'silo_builds' && q._op === 'update'); return !!u[u.length - 1].patch.rows.find((r) => r._key === 'a')._checks; }), false, 'and that is saved');
    // Two it could be, and one of them changes.
    await pay.click('[data-side-close]'); await openRow(pay, 'b'); for (const k of ['bill', 'sender', 'number']) await pay.check(`[data-check="${k}"]`);
    await pay.evaluate((b) => { window.__FIXTURE_TABLES__.payment_requests.find((x) => x.id === b).amount_due = 7; }, id(3));
    await pay.click('[data-side-close]'); await openRow(pay, 'b'); R.eq(await ticks(), 0, 'nor another amount on one it could be');
    // Only the message links it, and the message is not kept in the build.
    const BR = await import(pathToFileURL(path.join(V2, 'silo-build-brief.mjs')).href), lite = JSON.parse(JSON.stringify(paying)), kb = lite.silo_builds[0], kg = kb.spec.blocks[0];
    kb.rows = kb.rows.map((r) => (r._key === 'a' ? { ...r, From: 'Al <al@gmail.com>', _miss: undefined } : r)); const full = kb.rows[0]._full; delete kb.rows[0]._full;
    for (const [k] of BR.CHECKS) kb.rows[0] = BR.ticking(kb.rows[0], kg.pay, k, true, USER, '2026-12-30T10:00:00Z', kg.columns);
    const mark = (list) => BR.briefMark([{ _key: '', found: list.map((x) => [x.id, x.vendor_name, x.invoice_number, x.amount_due].join(' ')).sort().join('|') }], [{ name: 'found' }]);
    for (const t of Object.values(kb.rows[0]._checks)) t.about = mark([BILLS[0]]);
    lite.payment_requests.push({ ...BILLS[0], id: id(7), vendor_name: 'Someone Else', amount_due: 5, workflow_status: 'new' });
    const lean = await suite.open('/v2/today.html?canvas=beacon&build=' + BUILD, lite, { ...opts, edge: { ...EDGE, 'silo-action-run': { body: { ok: true, structured: { text: full } } } } }); await until(lean, () => document.querySelector('[data-canvas-build] tr[data-row="a"]'));
    await lean.click('tr[data-row="a"] [data-row-open]'); await until(lean, () => !!document.querySelector('[data-row-full]')); await settled(lean); await lean.waitForTimeout(500);
    R.eq(await lean.$$eval('[data-check]', (l) => l.filter((x) => x.checked).length), 3, 'a bill looked for before the message is read clears nothing');
    const deaf = await suite.open('/v2/today.html?canvas=beacon&build=' + BUILD, lite, { ...opts, edge: { ...EDGE, 'silo-action-run': { body: { ok: false, error: 'The mailbox is not connected' } } } }); await until(deaf, () => document.querySelector('[data-canvas-build] tr[data-row="a"]'));
    await deaf.click('tr[data-row="a"] [data-row-open]'); await settled(deaf); await deaf.waitForTimeout(500);
    R.eq(await deaf.evaluate(() => [document.querySelectorAll('[data-check]:checked').length, document.querySelector('[data-row-checks]').dataset.rowChecks].join()), '3,open', 'a message that could not be read keeps them, and is not verified');
    // Tried as often as it is, and given up on.
    const lost = JSON.parse(JSON.stringify(lite)); lost.silo_builds[0].rows[0]._miss = 'Could not be read';
    const never = await suite.open('/v2/today.html?canvas=beacon&build=' + BUILD, lost, { ...opts, edge: { ...EDGE, 'silo-action-run': { body: { ok: false, error: 'The mailbox is not connected' } } } }); await until(never, () => document.querySelector('[data-canvas-build] tr[data-row="a"]'));
    await never.click('tr[data-row="a"] [data-row-open]'); await settled(never); await never.waitForTimeout(500);
    const pays = () => never.evaluate(() => [document.querySelectorAll('[data-check]:checked').length, document.querySelectorAll('[data-check]:disabled').length, document.querySelector('[data-row-checks]').dataset.rowChecks, !!document.querySelector('[data-row-again]')].join());
    R.eq(await pays(), '3,0,open,true', 'nor is one given up on');
    await never.click('[data-row-again]'); await settled(never); await never.waitForTimeout(300); R.eq(await pays(), '3,0,open,true', 'nor when it fails again');
    await never.uncheck('[data-check="sender"]'); R.eq(await pays(), '2,1,open,true', 'a tick can be taken back, and not made, until it is read');
    // SILO looked, and has no bill it could be.
    const bare = JSON.parse(JSON.stringify(paying)), bb = bare.silo_builds[0]; bare.payment_requests = [];
    for (const [k] of BR.CHECKS) bb.rows = bb.rows.map((r) => (r._key === 'b' ? BR.ticking(r, kg.pay, k, true, USER, '2026-12-30T10:00:00Z', kg.columns) : r));
    bb.rows = bb.rows.map((r) => (r._key === 'a' ? BR.ticking(r, kg.pay, 'bill', true, USER, '2026-12-30T10:00:00Z', kg.columns) : r));
    const none = await open(bare), says = () => none.evaluate(() => [...document.querySelectorAll('[data-check]')].map((x) => (x.checked ? 'x' : '-') + (x.disabled ? 'off' : 'on')).concat(document.querySelector('[data-row-checks]').dataset.rowChecks).join());
    await openRow(none, 'a'); await settled(none); await none.waitForTimeout(300); R.eq(await says(), '-off,-on,-on,open', 'with no bill found, a match cannot be ticked');
    const held = (k) => none.evaluate((key) => { const u = window.__QUERIES__.filter((q) => q.table === 'silo_builds' && q._op === 'update'); return u.length ? Object.keys(u[u.length - 1].patch.rows.find((r) => r._key === key)._checks || {}).join() : 'nothing saved'; }, k);
    await none.waitForTimeout(1200); R.eq(await held('a'), '', 'one ticked before is taken off, and saved');
    await none.check('[data-check="sender"]'); await none.check('[data-check="number"]'); R.eq(await says(), '-off,xon,xon,open', 'and the other two do not make it verified'); await shot(none, 'nobill');
    await none.click('[data-side-close]'); await openRow(none, 'b'); await settled(none); await none.waitForTimeout(1500); R.eq(await says(), '-off,xon,xon,open', 'the other two stay');
    R.eq(await held('b'), 'sender,number', 'and that is saved');
    // Someone else's: nothing of it changes, and it does not say verified.
    const theirs = JSON.parse(JSON.stringify(bare)); Object.assign(theirs.silo_builds[0], { created_by: 'someone-else', shared: true });
    const seen = await open(theirs); await openRow(seen, 'b'); await settled(seen); await seen.waitForTimeout(300);
    R.eq(await seen.evaluate(() => [document.querySelectorAll('[data-check]:checked').length, document.querySelector('[data-row-checks]').dataset.rowChecks].join()), '3,open', 'one another person ticked is not verified either');
    // Taken back in another tab: opening the row here does not bring it back.
    const B2 = await rulesOfBuilds(), base = { spec: kb.spec, rows: [BR.CHECKS.reduce((r, [k]) => BR.ticking(r, kg.pay, k, true, USER, 'now', kg.columns), ROWS[0].Kind ? ROWS[0] : { ...ROWS[0], Kind: 'Bill' })] }, copy = (x) => JSON.parse(JSON.stringify(x));
    const here = copy(base), there = copy(base); for (const t of Object.values(here.rows[0]._checks)) t.about = 'x'; delete there.rows[0]._checks.sender;
    R.eq(Object.keys(B2.laidOver(base, here, there).rows[0]._checks).join(), 'bill,number', 'one taken back elsewhere stays back');
    R.eq(B2.laidOver(base, here, { ...copy(base), title: 'Renamed' }).rows[0]._checks.bill.about, 'x', 'and what it was made beside is kept');
    R.eq(errors.join('|'), '');
  } finally { await suite.close(); }

  R.test('8. where rows meet', () => {});
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'record-links-core-')); fs.writeFileSync(path.join(dir, K), transform('/' + K, fs.readFileSync(path.join(V2, K), 'utf8')));
  const core = await import(pathToFileURL(path.join(dir, K)).href), merged = core.mergeRows([{ _key: 'b', Subject: 'x', _pick: { bill: id(2) } }], [{ _key: 'b', Subject: 'y' }], COLS, 'refresh');
  R.eq(JSON.stringify(merged.rows[0]._pick), JSON.stringify({ bill: id(2) }), 'a refresh that replaces rows keeps the choice');
  process.exit(R.summary().fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
