/* /v2/shipments.html -- the freight page PO Report's Shipments and Bookings
 * tabs were retired into (2026-12-16). This suite carries the coverage those
 * three po-report-* suites held, against the page that now owns the behaviour.
 *
 * Runs the page's own inline script over the in-memory fake SDK. No
 * credentials, no external request, no production write.
 *
 * Every assertion here is SYNCHRONOUS on purpose: v2/tests/lib/assert.js runs
 * test(fn) without awaiting, so an `async` assertion is counted a pass the
 * instant it starts and never gates anything. Read first, then assert.
 *
 * Mutations (each must fail this suite):
 *   SHIPMENTS_PAGE_MUTATION=bookingdates  the shipment's own dates beat the booking's
 *   SHIPMENTS_PAGE_MUTATION=blankqty      a blank assignment counts as zero units
 *   SHIPMENTS_PAGE_MUTATION=inferred      an inferred unit figure is not marked
 *   SHIPMENTS_PAGE_MUTATION=search        carrier and tracking drop out of search
 *   SHIPMENTS_PAGE_MUTATION=statusfilter  the exact status filter matches everything
 *   SHIPMENTS_PAGE_MUTATION=csvsafety     a formula-like cell is exported unprefixed
 *   SHIPMENTS_PAGE_MUTATION=exportfilter  the export ignores the active filter
 *   SHIPMENTS_PAGE_MUTATION=emptybooking  a booking with no shipment is dropped
 *   SHIPMENTS_PAGE_MUTATION=draftflags    the over-receipt flags are not shown
 *   SHIPMENTS_PAGE_MUTATION=confirmsays   a refused PO status still reads as done
 *   SHIPMENTS_PAGE_MUTATION=modes         the booking modes are not the CHECK's
 *   SHIPMENTS_PAGE_MUTATION=stampco       an assigned line is written with no company
 *   SHIPMENTS_PAGE_MUTATION=stepwhy       the reason for an AI-set step is dropped
 *   SHIPMENTS_PAGE_MUTATION=deeplink      ?receipt= lands on an unopened strip
 */
'use strict';

const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

const PAGE = '/v2/shipments.html';

const MUTATIONS = {
  bookingdates: [PAGE, 'eta: (b && (b.ata || b.eta)) || s.eta || null,', 'eta: s.eta || (b && (b.ata || b.eta)) || null,'],
  blankqty: [PAGE, '          if (l.qty != null) return sum + num(l.qty);\n'
    + '          const pl = state.poLines.find((p) => String(p.id) === String(l.po_line_id));\n'
    + '          return sum + num(pl?.qty);',
  '          return sum + num(l.qty);'],
  inferred: [PAGE, 'return state.shipmentLines.some((l) => String(l.shipment_id) === String(shipmentId) && l.qty == null);', 'return false;'],
  search: [PAGE, 's.carrier, s.tracking_number, s.notes,', 's.notes,'],
  searchassigned: [PAGE, 'const assignedMatches = matchingAssignedLines(q);', 'const assignedMatches = new Map();'],
  searchloosecontainer: [PAGE, 's.notes, s.container_ref,', 's.notes,'],
  incomingdate: [PAGE, 'date >= from', 'date > from'],
  incomingsamespo: [PAGE, 'candidate && String(candidate.po_header_id) === String(po.id)', 'candidate'],
  incomingfilename: [PAGE, "download: 'incoming-shipments.csv'", "download: 'different.csv'"],
  bookingcsv: [PAGE, "const rows = state.bookings;\n      if (!rows.length) return;", "const rows = [];\n      if (!rows.length) return;"],
  statusfilter: [PAGE, 'if (state.status && st !== state.status) return false;', ''],
  csvsafety: [PAGE, "const safe = /^(?:\\s*[=+@-]|[\\t\\r\\n])/.test(s) ? `'${s}` : s;", 'const safe = s;'],
  csvlead: [PAGE, "const safe = /^(?:\\s*[=+@-]|[\\t\\r\\n])/.test(s) ? `'${s}` : s;", "const safe = /^[=+\\-@]/.test(s) ? `'${s}` : s;"],
  csvunknown: [PAGE, '        && l.qty == null && !state.poLines.some((p) => String(p.id) === String(l.po_line_id)));', '        && false);'],
  csvbookingdates: [PAGE, "          '', '', '', b.etd, b.ata || b.eta, b.ata, 'booking', 0, '',", "          b.etd, b.eta, b.ata, b.etd, b.ata || b.eta, b.ata, 'booking', 0, '',"],
  csvunits: [PAGE, "return state.shipmentLines.some((l) => String(l.shipment_id) === String(s.id)) ? unitsFor(s.id) : '';",
    'return unitsFor(s.id);'],
  csvcolumns: [PAGE, "'effective_arrival', 'dates_from',", "'dates_from',"],
  draftby: [PAGE, '        <p class="ship-sub">${by}</p>', ''],
  draftread: [PAGE, '} else if (state.draftsRead) {', '} else if (true) {'],
  exportfilter: [PAGE, 'function exportCsv() {\n      const rows = visibleShipments();', 'function exportCsv() {\n      const rows = state.shipments.slice();'],
  emptybooking: [PAGE, 'if (!state.shipments.some((s) => String(s.booking_id) === k) && !byBooking.has(k)) byBooking.set(k, []);', ''],
  draftflags: [PAGE, 'const flags = receiptFlags(d);', 'const flags = [];'],
  confirmsays: [PAGE, 'else if (data && data.po_status_requested && data.po_status_applied !== true) {', 'else if (false) {'],
  modes: [PAGE, "const BOOKING_MODES = ['Ocean','Air','Truck','Rail','Parcel','Other'];", "const BOOKING_MODES = ['Sea','Courier'];"],
  stepwhy: [PAGE, "${c.reason ? escapeHtml(c.reason) : '\\u2014'}", ''],
  deeplink: [PAGE, 'state.openDrafts.add(String(wanted));', ''],
  stampco: [PAGE, '        if (_co?.id) payload.company_entity_id = _co.id;\n        const { error } = await sb.from(\'incoming_shipment_lines\').insert(payload);',
    '        const { error } = await sb.from(\'incoming_shipment_lines\').insert(payload);'],
};
const MUT = process.env.SHIPMENTS_PAGE_MUTATION || '';
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }
const stale = (name, rel) => {
  console.error(`mutation ${name}: pattern missing in ${rel} -- the mutation is stale, not caught`);
  process.exit(3);
};
const transform = (rel, source) => {
  if (!MUT) {
    for (const [name, [file, from]] of Object.entries(MUTATIONS)) {
      if (rel.endsWith(file) && !source.includes(from)) stale(name, rel);
    }
    return source;
  }
  if (!rel.endsWith(MUTATIONS[MUT][0])) return source;
  const [, from, to] = MUTATIONS[MUT];
  if (!source.includes(from)) stale(MUT, rel);
  return source.split(from).join(to);
};

const CO = 'test-company';
const d = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

const po = (id, name, factory) => ({
  id, po_name: name, factory_id: 'f1', factory_name: factory, company_entity_id: CO,
  status: 'In Production', order_date: d(-60), req_ship_date: d(-10),
  expected_arrival_date: d(6), date_bucket: 'Spring 2027',
  total_units: 0, total_retail_value: 0, total_estimated_cost: 0,
  created_at: '2027-01-01T00:00:00Z',
});

const ship = (id, poId, status, o = {}) => Object.assign({
  id, po_header_id: poId, company_entity_id: CO, shipment_status: status,
  carrier: 'Maersk', tracking_number: '418992301', ship_date: d(-18), eta: d(8),
  received_date: null, notes: null, booking_id: null,
  created_at: '2027-01-02T00:00:00Z', updated_at: '2027-02-02T10:00:00Z',
}, o);

const booking = (id, ref, o = {}) => Object.assign({
  booking_id: id, booking_ref: ref, forwarder: 'Pacific Forwarding', carrier: 'Maersk',
  mode: 'Ocean', container_ref: 'MSKU4189923', origin_port: 'Ningbo', destination_port: 'LA',
  etd: d(-18), eta: d(4), ata: null, effective_eta: d(4), status: 'In Transit', notes: null,
  po_count: 2, shipment_count: 2, po_names: 'PO-2041, PO-2044', assigned_units: 9640,
  company_entity_id: CO,
}, o);

const pl = (id, poId, sku, variant, qty, title) => ({
  id, po_header_id: poId, qty, sku_snapshot: sku, title_snapshot: title,
  variant_title_snapshot: variant, company_entity_id: CO,
});

const tables = () => ({
  v_po_header_summary: [
    po('po-2041', 'PO-2041', 'Northline Mills'),
    po('po-2044', 'PO-2044', 'Northline Mills'),
    po('po-2052', 'PO-2052', 'Harbour Knit'),
    /* A formula-like factory name: a CSV must not be able to carry one live. */
    po('po-2061', '=cmd|calc', 'Vale Textiles'),
  ],
  v_shipment_booking_summary: [
    booking('bk-1', 'BK-0188', { notes: '=check insurance' }),
    booking('bk-2', 'BK-0191', {
      forwarder: 'Altus Air', mode: 'Air', container_ref: 'AWB 180-44719022',
      etd: d(-6), eta: d(-2), ata: d(-2), effective_eta: d(-2), status: 'Arrived',
      po_count: 1, shipment_count: 1, po_names: 'PO-2052', assigned_units: 3120,
    }),
    /* Nothing rides on this one: it still has to be reachable and exportable. */
    booking('bk-3', 'BK-0199', {
      /* Dates but no shipment: the export must keep them in the EFFECTIVE
         columns, never in a shipment's own. */
      forwarder: 'Nothing yet', container_ref: 'TBD', etd: d(2), eta: d(30), ata: null,
      effective_eta: d(30), status: 'Draft', po_count: 0, shipment_count: 0,
      po_names: null, assigned_units: null,
    }),
  ],
  incoming_shipments: [
    /* s1 and s2 carry their own eta d(8); their booking says d(4). The booking
       wins, which is what puts them in "Arriving". */
    ship('s1', 'po-2041', 'Shipped', { booking_id: 'bk-1' }),
    ship('s2', 'po-2044', 'In Transit', { booking_id: 'bk-1', tracking_number: '418992302' }),
    ship('s3', 'po-2052', 'Delivered', { booking_id: 'bk-2', carrier: 'Altus', tracking_number: '18044719022' }),
    ship('s4', 'po-2061', 'Delayed', { carrier: 'DHL', tracking_number: '7729104466', container_ref: 'LOOSE-S4', ship_date: d(-30), eta: d(-5) }),
    /* Nothing assigned at all, so its unit figure would mean nothing. */
    ship('s5', 'po-2044', 'Booked', { carrier: 'ONE', tracking_number: '5550001' }),
    /* A note whose formula hides behind a tab, which a spreadsheet strips
       before evaluating, and a line pointing at a PO line this read does not
       carry -- so its unit figure is unknown, not a count. */
    ship('s6', 'po-2041', 'Shipped', { carrier: 'ONE', tracking_number: '5550002',
      notes: '\t=HYPERLINK("http://example.invalid","click")' }),
  ],
  incoming_shipment_lines: [
    { id: 'l1', shipment_id: 's1', po_line_id: 'p1', qty: 1840, company_entity_id: CO },
    /* Blank qty: the whole PO line, and the figure is inferred, not counted. */
    { id: 'l4', shipment_id: 's4', po_line_id: 'p4', qty: null, company_entity_id: CO },
    { id: 'l6', shipment_id: 's6', po_line_id: 'p-out-of-reach', qty: null, company_entity_id: CO },
  ],
  po_lines: [
    pl('p1', 'po-2041', 'CLT-YS', 'Youth S', 1840, 'Classic Logo Tee'),
    pl('p2', 'po-2044', 'HH-M', 'M', 7800, 'Heavy Hoodie'),
    pl('p3', 'po-2052', 'HH-L', 'L', 3120, 'Heavy Hoodie'),
    pl('p4', 'po-2061', 'VT-S', 'S', 3000, 'Vale Tee'),
    pl('p5', 'po-2061', 'VT-M', 'M', 2660, 'Vale Tee'),
  ],
});

/* What silo_receiving_pending_drafts answers: lines[] and totals, NOT
   line_count / total_units. A page reading the wrong keys shows a person
   approving an INVENTORY WRITE nothing at all -- that shipped once already.
   These fixtures are stringified into the page, so they take no closure. */
const RPC = {
  silo_receiving_pending_drafts: () => [{
    draft_id: 'd1',
    po_header_id: 'po-2052',
    po_name: 'PO-2052',
    shipment_status: 'Delivered',
    via: 'Claude',
    source_label: 'packing list.pdf',
    source_url: 'javascript:alert(1)',
    qty_basis: 'expected',
    container_ref: 'AWB 180-44719022',
    tracking_number: '18044719022',
    carrier: 'Altus',
    warehouse_location: 'LA-1',
    received_by: 'ops@example.com',
    notes: 'Two cartons short',
    suggested_po_status: 'Received',
    over_receipt_lines: ['p3'],
    lines_to_check: ['p3'],
    po_lines_not_in_this_receipt: [],
    totals: { units_receiving: 3200 },
    lines: [{ sku: 'HH-L', variant: 'L', ordered: 3120, qty: 3200, match: 'check', source_text: 'HEAVY HOOD L' }],
  }],
  silo_po_status_changes_recent: () => [{
    po_name: 'PO-2044',
    old_status: 'Confirmed',
    new_status: 'Shipped',
    via_app: 'Claude',
    requested_by_email: 'ops@example.com',
    /* A URL a connected app stored. Only http(s) may reach an href. */
    source_url: 'javascript:alert(2)',
    source_label: 'factory message',
    reason: 'Factory confirmed handover',
    created_at: '2027-02-01T09:00:00Z',
  }],
  /* The suite moves this answer with window.__CONFIRM__ before pressing. */
  silo_receiving_confirm_draft: () => (window.__CONFIRM__
    || { changed: true, po_status_requested: true, po_status_applied: true }),
  silo_receiving_reject_draft: () => ({ changed: true }),
};

const r = createReporter('shipments-page');

const text = (p, sel) => p.$eval(sel, (n) => n.textContent.replace(/\s+/g, ' ').trim()).catch(() => null);
const rowText = (p, id) => text(p, `[data-shipment-row="${id}"]`);
const shownRows = (p) => p.$$eval('[data-shipment-row]', (ns) => ns.map((n) => n.getAttribute('data-shipment-row')));
const writes = (p) => p.evaluate(() => (window.__QUERIES__ || [])
  .filter((q) => q._op && q._op !== 'select' && q._op !== 'rpc')
  .map((q) => ({ t: q.table, op: q._op, rows: q.rows, patch: q.patch })));

/* The page's export writes a Blob into an <a>. Capture it rather than download. */
const grabCsv = (p, button = 'btnExport') => p.evaluate((buttonId) => {
  const madeEl = document.createElement.bind(document);
  const BlobReal = window.Blob;
  let csv = null;
  document.createElement = function (tag) {
    const node = madeEl(tag);
    if (String(tag).toLowerCase() === 'a') node.click = function () {};
    return node;
  };
  window.Blob = function (parts, opts) { csv = String(parts[0]); return new BlobReal(parts, opts); };
  try { document.getElementById(buttonId).click(); } finally {
    window.Blob = BlobReal;
    document.createElement = madeEl;
  }
  return csv;
}, button);

(async () => {
  const suite = await startSuite({ viewport: { width: 1500, height: 980 }, secureContext: true, transform });
  const errors = [];
  suite.context.on('page', (p) => p.on('pageerror', (e) => errors.push(e.message)));
  try {
    const page = await suite.open(PAGE, tables(), {
      rpc: RPC,
      ready: () => document.querySelectorAll('[data-shipment-row]').length > 0,
    });

    console.log('\n-- the list is grouped by booking, with a group for the loose ones --');
    await page.click('[data-scope="all"]');
    await page.waitForTimeout(300);
    const groups = await page.$$eval('.ship-row-booking', (ns) => ns.map((n) => n.textContent.replace(/\s+/g, ' ').trim()));
    r.ok('each booking is a row of its own', groups.some((g) => /BK-0188/.test(g)) && groups.some((g) => /BK-0191/.test(g)), JSON.stringify(groups));
    r.ok('a shipment on no booking still has a home', groups.filter((g) => /No booking/.test(g)).length === 1, JSON.stringify(groups));
    r.ok('a booking nothing rides on is reachable', groups.some((g) => /BK-0199/.test(g)), JSON.stringify(groups));

    console.log('\n-- the booking decides the dates, as v_po_arrival does --');
    const s1 = await rowText(page, 's1');
    r.ok('a shipment on a booking says its dates come from it', /from booking/.test(s1 || ''), JSON.stringify(s1));
    await page.click('[data-scope="arriving"]');
    await page.waitForTimeout(300);
    const arriving = await shownRows(page);
    r.ok('and the booking ETA, not its own, is what puts it in Arriving',
      arriving.length === 2 && arriving.includes('s1') && arriving.includes('s2'), JSON.stringify(arriving));
    const kpiArriving = await text(page, '#kpiArriving');
    r.ok('the Arriving KPI counts the same two', kpiArriving === '2', JSON.stringify(kpiArriving));
    await page.click('[data-scope="all"]');
    await page.waitForTimeout(300);
    const s4 = await rowText(page, 's4');
    r.ok('a shipment on no booking shows its own date, and how late it is', /d late/.test(s4 || ''), JSON.stringify(s4));
    const bk2 = await text(page, '[data-booking-row="bk-2"]');
    r.ok('a booking that has landed says arrived, not a countdown', /arrived/i.test(bk2 || ''), JSON.stringify(bk2));

    console.log('\n-- units: the assignment wins, blank means the whole PO line --');
    r.ok('a counted assignment is its own number', /1,840/.test(s1 || ''), JSON.stringify(s1));
    r.ok('a blank assignment is the PO line, marked as inferred',
      /3,000\s*\*/.test(s4 || '') || /3,000\*/.test((s4 || '').replace(/\s/g, '')), JSON.stringify(s4));
    const s5 = await rowText(page, 's5');
    r.ok('a shipment with nothing assigned shows no unit figure at all', !/\d,\d\d\d/.test(s5 || ''), JSON.stringify(s5));
    const unassigned = await text(page, '#chipUnassignedCount');
    r.ok('and every such shipment is counted on its own chip', unassigned === '3', JSON.stringify(unassigned));

    console.log('\n-- search reaches the carrier, the tracking and the booking --');
    await page.fill('#search', '7729104466');
    await page.waitForTimeout(250);
    let shown = await shownRows(page);
    r.ok('a tracking number finds its shipment', shown.length === 1 && shown[0] === 's4', JSON.stringify(shown));
    await page.fill('#search', 'DHL');
    await page.waitForTimeout(250);
    shown = await shownRows(page);
    r.ok('so does a carrier', shown.length === 1 && shown[0] === 's4', JSON.stringify(shown));
    await page.fill('#search', 'MSKU4189923');
    await page.waitForTimeout(250);
    shown = await shownRows(page);
    r.ok('a container reaches the shipments riding on it', shown.length === 2, JSON.stringify(shown));
    for (const [query, expect] of [['loose-s4', ['s4']], ['clt-ys', ['s1']], ['vale tee', ['s4']], ['vt-m', []]]) {
      await page.fill('#search', query);
      await page.waitForTimeout(250);
      shown = await shownRows(page);
      r.ok('freight search for ' + query + ' matches only the assigned shipment', JSON.stringify(shown) === JSON.stringify(expect), JSON.stringify(shown));
    }
    await page.fill('#search', '');
    await page.waitForTimeout(250);

    console.log('\n-- the exact status filter is the one PO Report had --');
    await page.selectOption('#statusFilter', 'Delayed');
    await page.waitForTimeout(250);
    shown = await shownRows(page);
    r.ok('one step shows only the shipments at it', shown.length === 1 && shown[0] === 's4', JSON.stringify(shown));

    console.log('\n-- the export carries what the page is showing, and nothing else --');
    const filtered = String((await grabCsv(page)) || '').trim();
    const filteredLines = filtered.split('\n');
    r.ok('a filtered export is the filtered list', filteredLines.length === 2, String(filteredLines.length));
    r.ok('and it carries the columns the two retired exports carried between them',
      /effective_arrival/.test(filteredLines[0]) && /dates_from/.test(filteredLines[0])
      && /assigned_products/.test(filteredLines[0]) && /forwarder/.test(filteredLines[0])
      && /po_planned_arrival/.test(filteredLines[0]) && /quantity_basis/.test(filteredLines[0]),
      JSON.stringify(filteredLines[0]));
    r.ok('and it does not smuggle in an unrelated booking', !/BK-0199/.test(filtered), JSON.stringify(filteredLines));
    const bookingCsv = String((await grabCsv(page, 'btnExportBookings')) || '').trim().split('\n');
    r.ok('booking CSV stays one row per booking even with an active shipment filter',
      bookingCsv.length === 4 && bookingCsv.filter((line) => line.startsWith('BK-0188,')).length === 1
      && bookingCsv.some((line) => line.startsWith('BK-0199,')), JSON.stringify(bookingCsv));
    const firstBooking = bookingCsv.find((line) => line.startsWith('BK-0188,')) || '';
    r.ok('booking CSV preserves the old contract and protects notes from formulas',
      bookingCsv[0] === 'booking_ref,forwarder,mode,container_ref,origin_port,destination_port,etd,eta,actual_arrival,effective_eta,status,po_count,po_names,shipment_count,assigned_units,notes'
      && firstBooking.endsWith(`,In Transit,2,"PO-2041, PO-2044",2,9640,'=check insurance`), firstBooking);

    await page.selectOption('#statusFilter', '');
    await page.waitForTimeout(250);
    const full = String((await grabCsv(page)) || '');
    r.ok('an unfiltered export keeps a booking nothing rides on', /BK-0199/.test(full), JSON.stringify(full.slice(0, 160)));
    r.ok('a formula-like cell cannot run in a spreadsheet', /"'=cmd\|calc"/.test(full), JSON.stringify((full.match(/.{0,8}cmd\|calc/) || [])[0]));
    const fullRows = full.trim().split('\n');
    const head = fullRows[0].split(',').map((h) => h.replace(/"/g, ''));
    const rowFor = (id) => {
      const line = fullRows.find((l) => l.startsWith(`"${id}"`));
      const cells = line.split('","').map((c) => c.replace(/^"|"$/g, ''));
      return Object.fromEntries(head.map((h, i) => [h, cells[i]]));
    };
    const r1 = rowFor('s1');
    r.ok('a shipment on a booking exports what it travels on, and says so',
      r1.dates_from === 'booking' && r1.effective_eta === d(4) && r1.forwarder === 'Pacific Forwarding',
      JSON.stringify(r1));
    r.ok('and the products assigned to it, with the quantity basis',
      /Classic Logo Tee/.test(r1.assigned_products) && r1.quantity_basis === 'assigned' && r1.units === '1840',
      JSON.stringify([r1.assigned_products, r1.quantity_basis, r1.units]));
    const r4 = rowFor('s4');
    r.ok('a blank assignment exports as the whole PO line, not a count',
      /whole line/.test(r4.assigned_products) && r4.quantity_basis === 'includes whole PO lines',
      JSON.stringify([r4.assigned_products, r4.quantity_basis]));
    const r6 = rowFor('s6');
    r.ok('a whole-PO-line assignment whose PO line is out of reach is unknown, not a count',
      r6.units === '' && r6.quantity_basis === 'unknown', JSON.stringify([r6.units, r6.quantity_basis]));
    r.ok('a formula hiding behind a tab cannot run either',
      /"'\t=HYPERLINK/.test(full), JSON.stringify((full.match(/.{0,6}=HYPERLINK/) || [])[0]));
    const bookingRow = fullRows.find((l) => /BK-0199/.test(l)).split('","').map((c) => c.replace(/^"|"$/g, ''));
    const bk3 = Object.fromEntries(head.map((h, i) => [h, bookingRow[i]]));
    r.ok('a booking nothing rides on exports no shipment dates of its own',
      bk3.ship_date === '' && bk3.eta === '' && bk3.received_date === ''
      && bk3.effective_etd === d(2) && bk3.effective_eta === d(30), JSON.stringify(bk3));
    r.ok('and no unit figure where it has none',
      bk3.units === '' && bk3.quantity_basis === 'no shipment on this booking', JSON.stringify([bk3.units, bk3.quantity_basis]));
    const r5 = rowFor('s5');
    r.ok('a shipment with nothing assigned exports no unit figure, not a zero',
      r5.units === '' && r5.quantity_basis === 'unassigned', JSON.stringify([r5.units, r5.quantity_basis]));

    console.log('\n-- the drawer is where a shipment is worked, and it writes --');
    await page.click('[data-shipment-row="s4"]');
    await page.waitForTimeout(350);
    const drawer = await text(page, '#drawerBody');
    r.ok('the seven steps are the stepper', /Not Shipped/.test(drawer || '') && /Received/.test(drawer || ''), JSON.stringify((drawer || '').slice(0, 140)));
    r.ok('the booking picker is there, with a one-press New', /No booking/.test(drawer || ''), JSON.stringify((drawer || '').slice(0, 200)));
    const newFor = await page.$$eval('[data-new-booking-for]', (ns) => ns.map((n) => n.getAttribute('data-new-booking-for')));
    r.ok('and New carries the shipment it will attach', newFor.length === 1 && newFor[0] === 's4', JSON.stringify(newFor));
    await page.click('[data-ship-field="shipment_status"][data-value="In Transit"]');
    await page.waitForTimeout(500);
    let w = await writes(page);
    const statusWrite = w.find((x) => x.t === 'incoming_shipments' && x.op === 'update');
    r.ok('pressing a step writes that step', !!statusWrite && statusWrite.patch
      && statusWrite.patch.shipment_status === 'In Transit', JSON.stringify(statusWrite));

    console.log('\n-- the product picker assigns PO lines --');
    await page.click('[data-pick-group]');
    await page.waitForTimeout(300);
    await page.click('[data-pick-line="p5"]');
    await page.waitForTimeout(600);
    w = await writes(page);
    const lineInsert = w.find((x) => x.t === 'incoming_shipment_lines' && x.op === 'insert');
    r.ok('ticking a SKU puts it on the shipment', !!lineInsert && lineInsert.rows
      && String(lineInsert.rows.po_line_id) === 'p5' && String(lineInsert.rows.shipment_id) === 's4', JSON.stringify(lineInsert));
    r.ok('and it is stamped with the company', !!lineInsert && lineInsert.rows
      && lineInsert.rows.company_entity_id === CO, JSON.stringify(lineInsert && lineInsert.rows));
    await page.click('#drawerClose');
    await page.waitForTimeout(250);

    console.log('\n-- a drafted delivery shows what it would write, before Confirm --');
    const strip = await text(page, '#draftBody');
    r.ok('the units and line count are the keys the RPC actually returns',
      /3,200 units/.test(strip || '') && /1 line/.test(strip || ''), JSON.stringify(strip));
    r.ok('an over-receipt is on the row', /over ordered/.test(strip || ''), JSON.stringify(strip));
    r.ok('so is a match to check', /to check/.test(strip || ''), JSON.stringify(strip));
    r.ok('so is a document count rather than a warehouse count', /Document counts/.test(strip || ''), JSON.stringify(strip));
    r.ok('and the PO status it would set', /Sets PO to Received/.test(strip || ''), JSON.stringify(strip));
    await page.click('[data-draft-lines="d1"]');
    await page.waitForTimeout(300);
    const lines = await text(page, '.ship-draft-lines');
    r.ok('Review lines shows ordered, receiving and the variance',
      /3,120/.test(lines || '') && /3,200/.test(lines || '') && /\+80/.test(lines || ''), JSON.stringify(lines));
    const by = await text(page, '.ship-draft-lines .ship-sub');
    r.ok('the draft says whose connection drafted it, and from which document',
      /Drafted by Claude/.test(by || '') && /packing list\.pdf/.test(by || ''), JSON.stringify(by));
    const hrefs = await page.$$eval('a[href]', (ns) => ns.map((n) => n.getAttribute('href')));
    r.ok('a URL a connected app stored can never reach an href as javascript:',
      !hrefs.some((h) => /^javascript:/i.test(String(h || ''))), JSON.stringify(hrefs));

    console.log('\n-- confirming reports what the RPC actually did --');
    await page.evaluate(() => { window.__CONFIRM__ = { changed: true, po_status_requested: true, po_status_applied: false }; });
    await page.click('[data-confirm-receipt="d1"]');
    await page.waitForTimeout(900);
    const refused = await text(page, '#status');
    r.ok('a PO status the caller may not set is not reported as done',
      /not changed/i.test(refused || ''), JSON.stringify(refused));
    const stillLive = await page.$$eval('#draftBody button', (ns) => ns.filter((n) => n.disabled).length);
    r.ok('and the strip is not left dead afterwards', stillLive === 0, String(stillLive));

    await page.evaluate(() => { window.__CONFIRM__ = { changed: false }; });
    await page.click('[data-confirm-receipt="d1"]');
    await page.waitForTimeout(900);
    const answered = await text(page, '#status');
    r.ok('a draft someone already answered says so', /already answered/i.test(answered || ''), JSON.stringify(answered));

    console.log('\n-- a drafts read that failed is not reported as answered --');
    const unread = await suite.open(`${PAGE}?receipt=d1`, tables(), {
      rpc: Object.assign({}, RPC, { silo_receiving_pending_drafts: () => ({ __error: { message: 'function does not exist', code: '42883' } }) }),
      ready: () => document.querySelectorAll('[data-shipment-row]').length > 0,
    });
    await unread.waitForTimeout(400);
    const unreadStatus = await text(unread, '#status');
    r.ok('a delivery whose read failed says so, not "already answered"',
      /could not be read/i.test(unreadStatus || ''), JSON.stringify(unreadStatus));
    await unread.close();

    console.log('\n-- the steps a connected AI set are on the record --');
    const steps = await text(page, '#stepBody');
    r.ok('each change says what moved, and who asked for it',
      /PO-2044/.test(steps || '') && /Shipped/.test(steps || '') && /Claude/.test(steps || ''), JSON.stringify(steps));
    r.ok('and why it was set, which is the point of an audit card',
      /Factory confirmed handover/.test(steps || ''), JSON.stringify(steps));

    console.log('\n-- the booking vocabulary is the one the database allows --');
    await page.click('[data-booking-row="bk-1"]');
    await page.waitForTimeout(350);
    const modes = await page.$$eval('[data-booking-field="mode"] option', (ns) => ns.map((n) => n.value).filter(Boolean));
    const statuses = await page.$$eval('[data-booking-field="status"] option', (ns) => ns.map((n) => n.value).filter(Boolean));
    r.ok('every mode offered is one the mode CHECK accepts',
      modes.length === 6 && modes.includes('Ocean') && modes.includes('Parcel') && !modes.includes('Sea'), JSON.stringify(modes));
    r.ok('status is a list, not a free-text box over a NOT NULL CHECK',
      statuses.length === 7 && statuses.includes('Arrived') && statuses.includes('Cancelled'), JSON.stringify(statuses));
    await page.selectOption('[data-booking-field="status"]', 'Delayed');
    await page.waitForTimeout(500);
    w = await writes(page);
    const bookingWrite = w.find((x) => x.t === 'shipment_bookings' && x.op === 'update');
    r.ok('editing a booking field writes that field', !!bookingWrite && bookingWrite.patch
      && bookingWrite.patch.status === 'Delayed', JSON.stringify(bookingWrite));

    r.ok('the page threw nothing throughout', errors.length === 0, JSON.stringify(errors));
    await page.close();

    console.log('\n-- the exact old incoming CSV is preserved on the freight page --');
    const legacy = tables();
    const base = { factory_name: 'Incotexco', date_bucket: 'Fall', status: 'Sent to Factory' };
    legacy.v_po_incoming_summary = [
      { ...base, id: 'pA', po_name: 'Incotexco-480', expected_arrival_date: '2026-09-18',
        current_eta: '2026-11-06', effective_arrival_date: '2026-11-06', arrival_variance_days: 49, arrival_state: 'booked' },
      { ...base, id: 'pB', po_name: 'Incotexco-486', expected_arrival_date: '2026-07-30',
        current_eta: '2026-11-06', effective_arrival_date: '2026-11-06', arrival_variance_days: 99, arrival_state: 'booked' },
      { ...base, id: 'pC', po_name: 'Creytex-325', status: 'Received', expected_arrival_date: '2026-07-01',
        current_eta: '2026-11-20', effective_arrival_date: '2026-11-20', arrival_variance_days: 142, arrival_state: 'in_transit' },
      { id: 'wrong-scope', po_name: 'Other PO', factory_name: 'Other Factory', date_bucket: 'Spring', status: 'Draft' },
    ];
    legacy.v_po_incoming_lines = ['pA', 'pB', 'pC'].map((id, i) => ({
      po_header_id: id, po_line_id: 'l' + i, product_title: 'Tee ' + i, sku: 'TEE-' + i, qty: 100,
    }));
    // No participating PO is in the current freight table's limited PO
    // lookup. The legacy export must get its rows from the incoming views.
    legacy.v_po_header_summary = [];
    legacy.incoming_shipments = [
      ship('sA', 'pA', 'Not Shipped', { booking_id: 'b1', carrier: 'Ship Co', tracking_number: null, ship_date: '2026-10-28', eta: null, notes: '=DO_NOT_RUN' }),
      ship('sB', 'pB', 'Not Shipped', { booking_id: 'b1', carrier: null, tracking_number: null, ship_date: '2026-10-29', eta: null }),
      ship('sC', 'pC', 'In Transit', { container_ref: 'LOOSE-7', carrier: null, tracking_number: null, ship_date: '2026-10-15', eta: '2026-11-20', received_date: '2026-11-19' }),
    ];
    legacy.incoming_shipment_lines = [
      { id: 'aA', shipment_id: 'sA', po_line_id: 'l0', qty: null, company_entity_id: CO },
      { id: 'aB', shipment_id: 'sB', po_line_id: 'l1', qty: 23, company_entity_id: CO },
      { id: 'aX', shipment_id: 'sB', po_line_id: 'l0', qty: null, company_entity_id: CO },
    ];
    legacy.v_shipment_booking_summary = [booking('b1', 'BK-1042', {
      forwarder: 'Flexport', container_ref: 'MSKU7654321', etd: '2026-10-29',
      eta: '2026-11-06', ata: '2026-11-02', effective_eta: '2026-11-02',
    })];
    const csvPage = await suite.open(PAGE, legacy, {
      rpc: RPC, ready: () => !document.querySelector('#btnIncomingExport').disabled,
    });
    await csvPage.click('#btnIncomingExport');
    await csvPage.waitForFunction(() => !document.querySelector('#downloadIncomingCsv').disabled);
    const header = 'shipment_id,po_id,po_name,factory,po_status,po_planned_arrival,po_current_eta,po_arrival_variance_days,po_shipments_say,booking_ref,forwarder,booking_mode,container_ref,booking_po_count,shipment_status,carrier,tracking_number,ship_date,eta,received_date,effective_ship_date,effective_eta,effective_received,dates_from,assigned_lines,assigned_products,assignment_quantities,units,quantity_basis,includes_inferred_quantities,notes';
    const bookedInferred = "sA,pA,Incotexco-480,Incotexco,Sent to Factory,2026-09-18,2026-11-06,49,booked,BK-1042,Flexport,Ocean,MSKU7654321,2,Not Shipped,Ship Co,,2026-10-28,,,2026-10-29,2026-11-02,2026-11-02,booking,1,Tee 0 · TEE-0,100 (full PO line default),100,includes full PO line defaults,yes,'=DO_NOT_RUN";
    const bookedUnknown = 'sB,pB,Incotexco-486,Incotexco,Sent to Factory,2026-07-30,2026-11-06,99,booked,BK-1042,Flexport,Ocean,MSKU7654321,2,Not Shipped,,,2026-10-29,,,2026-10-29,2026-11-02,2026-11-02,booking,2,Tee 1 · TEE-1 | Line details unavailable,23 (assigned) | unknown (unknown),,unknown,no,';
    const loose = 'sC,pC,Creytex-325,Incotexco,Received,2026-07-01,2026-11-20,142,in_transit,,,,LOOSE-7,,In Transit,,,2026-10-15,2026-11-20,2026-11-19,2026-10-15,2026-11-20,2026-11-19,shipment,0,,,,unassigned,no,';
    const expected = (...rows) => [header, ...rows].join('\n');

    const legacyCsv = () => grabCsv(csvPage, 'downloadIncomingCsv');
    r.ok('the default Open incoming preserves the old shipment grain and exact bytes',
      await legacyCsv() === expected(bookedInferred, bookedUnknown));
    await csvPage.selectOption('#incoming-scope', 'all');
    r.ok('all rows preserve dates, formula guard, unknown and unassigned quantities exactly',
      await legacyCsv() === expected(bookedInferred, bookedUnknown, loose));
    await csvPage.selectOption('#incoming-shipmentStatus', 'In Transit');
    r.ok('shipment status matches exactly and only inside this export', await legacyCsv() === expected(loose));
    await csvPage.selectOption('#incoming-shipmentStatus', '');
    await csvPage.selectOption('#incoming-poStatus', 'Sent to Factory');
    r.ok('PO status is a separate filter', await legacyCsv() === expected(bookedInferred, bookedUnknown));
    await csvPage.selectOption('#incoming-poStatus', '');
    await csvPage.selectOption('#incoming-factory', 'Other Factory');
    r.ok('factory filter excludes unmatched freight', await csvPage.locator('#downloadIncomingCsv').isDisabled());
    await csvPage.selectOption('#incoming-factory', 'Incotexco');
    await csvPage.selectOption('#incoming-bucket', 'Spring');
    r.ok('the date bucket excludes unmatched freight', await csvPage.locator('#downloadIncomingCsv').isDisabled());
    await csvPage.selectOption('#incoming-bucket', 'Fall');
    await csvPage.fill('#incoming-from', '2026-11-06');
    await csvPage.fill('#incoming-to', '2026-11-06');
    r.ok('date boundaries are inclusive and use the PO effective arrival',
      await legacyCsv() === expected(bookedInferred, bookedUnknown));
    await csvPage.fill('#incoming-search', 'tee-0');
    r.ok('same-PO product search does not leak into a different shipment', await legacyCsv() === expected(bookedInferred));
    const downloadEvent = csvPage.waitForEvent('download');
    await csvPage.click('#downloadIncomingCsv');
    r.ok('the downloaded filename is unchanged', (await downloadEvent).suggestedFilename() === 'incoming-shipments.csv');
    await csvPage.close();

    console.log('\n-- the ?receipt= link PO Report forwards lands on the delivery --');
    const deep = await suite.open(`${PAGE}?receipt=d1`, tables(), {
      rpc: RPC,
      ready: () => document.querySelectorAll('[data-shipment-row]').length > 0,
    });
    await deep.waitForTimeout(400);
    const openLines = await deep.$$eval('.ship-draft-lines', (ns) => ns.length);
    r.ok('the drafted delivery is already open', openLines === 1, String(openLines));
    await deep.close();

    const gone = await suite.open(`${PAGE}?receipt=d-already-answered`, tables(), {
      rpc: RPC,
      ready: () => document.querySelectorAll('[data-shipment-row]').length > 0,
    });
    await gone.waitForTimeout(400);
    const goneStatus = await text(gone, '#status');
    r.ok('a delivery someone already answered says so rather than showing nothing',
      /already been answered/i.test(goneStatus || ''), JSON.stringify(goneStatus));
    await gone.close();
  } finally {
    await suite.close();
  }
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
