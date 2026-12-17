/* What the booking layer still does on /v2/po-report.html once the Shipments
 * and Bookings tabs moved to /v2/shipments.html (2026-12-16): the PO card's
 * plan beside what the shipments say, and the per-PO shipment drawer, which is
 * still the only place on this page a shipment is put on a booking. The old
 * incoming CSV is checked here; the freight page exports have their own suite.
 *
 * Driven through the real inline page script and DOM with synthetic, in-memory
 * SDK data. No credentials, external requests or production writes.
 *
 * Mutations: PO_BOOKING_MUTATION=own-dates  (shipment dates beat the booking's)
 *            PO_BOOKING_MUTATION=no-ata     (actual arrival stops winning)
 *            PO_BOOKING_MUTATION=no-conflict(the conflict badge is dropped)
 *            PO_BOOKING_MUTATION=no-slip    (the slip label is dropped)
 *            PO_BOOKING_MUTATION=no-link    (the tab strip keeps no way across)
 *            PO_BOOKING_MUTATION=no-forward (an AI's confirm link stops forwarding)
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '../../..');
let source = fs.readFileSync(path.join(root, 'v2/po-report.html'), 'utf8');
const mutations = {
  /* The booking's own ETA, which the drawer states so a person putting a
     shipment on a container can see what it will travel on. (The effective-date
     model itself is mutated in shipments-page.test.js, where the dates are now
     read: own-dates and no-ata moved there as `bookingdates`.) */
  'own-eta': ['ETA ${dateLabel(eff.booking.ata || eff.booking.eta)}', 'ETA ${dateLabel(s.eta)}'],
  'no-ata': ['ETA ${dateLabel(eff.booking.ata || eff.booking.eta)}', 'ETA ${dateLabel(eff.booking.eta)}'],
  'no-link': ['<a class="bcn-tab po-report-tab-out" href="/v2/shipments.html">', '<a class="bcn-tab po-report-tab-out">'],
  /* The confirm_in_silo link every AI connection is handed points at
     /v2/po-report.html?receipt=<id> (20261117220000). Dropping the forward,
     or moving it after loadData's early return, strands every link already
     sent out on a report with no delivery on it. */
  'csv-no-scope': ['new Map(state.filteredPOs.map(po => [String(po.id), po]))', 'new Map(state.poRows.map(po => [String(po.id), po]))'],
  'csv-no-inference': ['const value = assignment.qty ?? line?.qty;', 'const value = assignment.qty;'],
  'csv-no-variance': ['po_arrival_variance_days: po.arrival_variance_days,', ''],
  'no-forward': ["location.replace(`/v2/shipments.html?receipt=${encodeURIComponent(wanted)}`);", 'void 0;'],
  'no-conflict': ['${r.status_conflicts_with_shipments ?', '${false ?'],
  'no-slip': ['${escapeHtml(ARRIVAL_STATE_LABEL[r.arrival_state] || \'—\')}${arrivalSlipLabel(r)}', '${escapeHtml(ARRIVAL_STATE_LABEL[r.arrival_state] || \'—\')}'],
};
if(process.env.PO_BOOKING_MUTATION) {
  const mutation = mutations[process.env.PO_BOOKING_MUTATION];
  assert.ok(mutation && source.includes(mutation[0]), 'known mutation target');
  source = source.replace(...mutation);
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if(url.pathname === '/v2/po-report.html') return route.fulfill({ contentType: 'text/html', body: source.replace(/<script\b[^>]*src=[^>]*>[\s\S]*?<\/script>/g, '') });
      // The page an AI connection's ?receipt= link is forwarded to. Its own
      // behaviour is shipments-page.test.js's; here only that we arrive.
      if(url.pathname === '/v2/shipments.html') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Shipments</title>' });
      if(url.hostname === 'fixture.test' && url.pathname.endsWith('.css')) {
        const file = path.join(root, url.pathname);
        if(fs.existsSync(file)) return route.fulfill({ contentType: 'text/css', body: fs.readFileSync(file) });
      }
      return route.abort();
    });
    await page.addInitScript(() => {
      // Two POs in one container, which is the situation the booking exists
      // for: PO-A planned 2026-09-18, PO-B planned 2026-07-30, both riding on
      // BK-1042 whose ETA is 2026-11-06. PO-C is marked Received while its
      // shipment is still in transit -- a real production contradiction.
      const base = { factory_name: 'Incotexco', date_bucket: 'Fall', status: 'Sent to Factory' };
      window.fixture = {
        v_po_incoming_summary: [
          { ...base, id: 'pA', po_name: 'Incotexco-480', expected_arrival_date: '2026-09-18',
            current_eta: '2026-11-06', effective_arrival_date: '2026-11-06', arrival_variance_days: 49,
            arrival_state: 'booked', shipment_count: 1, status_conflicts_with_shipments: false },
          { ...base, id: 'pB', po_name: 'Incotexco-486', expected_arrival_date: '2026-07-30',
            current_eta: '2026-11-06', effective_arrival_date: '2026-11-06', arrival_variance_days: 99,
            arrival_state: 'booked', shipment_count: 1, status_conflicts_with_shipments: false },
          { ...base, id: 'pC', po_name: 'Creytex-325', status: 'Received', expected_arrival_date: '2026-07-01',
            current_eta: '2026-11-20', effective_arrival_date: '2026-11-20', arrival_variance_days: 142,
            arrival_state: 'in_transit', shipment_count: 1, status_conflicts_with_shipments: true },
          { ...base, id: 'pD', po_name: 'Creytex-400', expected_arrival_date: '2026-12-15',
            current_eta: null, effective_arrival_date: '2026-12-15', arrival_variance_days: null,
            arrival_state: 'unknown', shipment_count: 0, status_conflicts_with_shipments: false },
        ],
        v_po_incoming_lines: ['pA','pB','pC','pD'].map((po, i) => ({
          po_header_id: po, po_line_id: 'l' + i, product_title: 'Tee ' + i, sku: 'TEE-' + i,
          qty: 100, status: po === 'pC' ? 'Received' : 'Sent to Factory', expected_arrival_date: '2026-09-18' })),
        factories: [],
        v_shipment_booking_summary: [
          { booking_id: 'b1', booking_ref: 'BK-1042', forwarder: 'Flexport', mode: 'Ocean',
            container_ref: 'MSKU7654321', origin_port: 'Ningbo', destination_port: 'LAX',
            etd: '2026-10-29', eta: '2026-11-06', ata: null, effective_eta: '2026-11-06',
            status: 'Booked', po_count: 2, shipment_count: 2, po_names: 'Incotexco-480, Incotexco-486',
            assigned_units: 200, notes: null },
        ],
        shipment_bookings: [
          { id: 'b1', booking_ref: 'BK-1042', forwarder: 'Flexport', mode: 'Ocean',
            container_ref: 'MSKU7654321', etd: '2026-10-29', eta: '2026-11-06', ata: null, status: 'Booked' },
        ],
        incoming_shipments: [
          { id: 'sA', po_header_id: 'pA', booking_id: 'b1', shipment_status: 'Not Shipped', ship_date: '2026-10-28', eta: null },
          { id: 'sB', po_header_id: 'pB', booking_id: 'b1', shipment_status: 'Not Shipped', ship_date: '2026-10-29', eta: null },
          { id: 'sC', po_header_id: 'pC', booking_id: null, shipment_status: 'In Transit', eta: '2026-11-20' },
        ],
        incoming_shipment_lines: [
          { id: 'aA', shipment_id: 'sA', po_line_id: 'l0', qty: null },
          { id: 'aB', shipment_id: 'sB', po_line_id: 'l1', qty: null },
        ],
      };
      // The booking summary view is derived, so a write to shipment_bookings
      // has to show up in it -- exactly as reloading the page would.
      window.resyncBookings = () => {
        window.fixture.v_shipment_booking_summary = window.fixture.shipment_bookings.map(b => {
          const ships = window.fixture.incoming_shipments.filter(s => s.booking_id === b.id);
          const poNames = [...new Set(ships.map(s => (window.fixture.v_po_incoming_summary.find(p => p.id === s.po_header_id) || {}).po_name).filter(Boolean))].sort();
          return { booking_id: b.id, booking_ref: b.booking_ref, forwarder: b.forwarder ?? null,
            mode: b.mode ?? null, container_ref: b.container_ref ?? null, origin_port: b.origin_port ?? null,
            destination_port: b.destination_port ?? null, etd: b.etd ?? null, eta: b.eta ?? null,
            ata: b.ata ?? null, effective_eta: b.ata ?? b.eta ?? null, status: b.status ?? 'Booked',
            po_count: poNames.length, shipment_count: ships.length,
            po_names: poNames.join(', ') || null, assigned_units: ships.length * 100, notes: b.notes ?? null };
        });
      };
      window.__SILO_CONFIG__ = { SUPABASE_URL: 'https://fixture.test', SUPABASE_ANON_KEY: 'fixture' };
      // po-report.html checks for a session at boot (unconditionally since the
      // dead REQUIRE_AUTH flag was removed), so a hand-rolled client needs one.
      window.supabase = { createClient: () => ({
        auth: {
          getSession: async () => ({ data: { session: { access_token: 'fixture', user: { id: 'test-user', email: 'owner@example.test' } } }, error: null }),
          getUser: async () => ({ data: { user: { id: 'test-user', email: 'owner@example.test' } }, error: null }),
          onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
          signOut: async () => ({ error: null }),
        },
        from(table) {
        let payload, op = 'select', ids, single = false;
        const query = {
          select() { return query; }, order() { return query; }, single() { single = true; return query; },
          insert(value) { op = 'insert'; payload = value; return query; },
          update(value) { op = 'update'; payload = value; return query; },
          delete() { op = 'delete'; return query; },
          eq(key, value) { ids = [value]; return query; }, in(key, values) { ids = values; return query; },
          then(resolve) {
            if(window.failSave && op !== 'select') { window.failSave = false; return Promise.resolve({ error: { message: 'Synthetic save failure' } }).then(resolve); }
            let rows = window.fixture[table] || [];
            if(op === 'update') rows.filter(r => ids.includes(r.id)).forEach(r => Object.assign(r, payload));
            if(op === 'delete') {
              window.fixture[table] = rows = rows.filter(r => !ids.includes(r.id));
              // The database's ON DELETE SET NULL, not a cascade.
              if(table === 'shipment_bookings') {
                window.fixture.incoming_shipments.forEach(s => { if(ids.includes(s.booking_id)) s.booking_id = null; });
              }
            }
            let inserted = [];
            if(op === 'insert') {
              const refs = new Set(rows.map(r => String(r.booking_ref || '').toLowerCase()));
              for(const r of [payload].flat()) {
                if(table === 'shipment_bookings' && refs.has(String(r.booking_ref || '').toLowerCase())) {
                  return Promise.resolve({ error: { message: 'duplicate key value violates unique constraint' } }).then(resolve);
                }
                inserted.push({ id: 'new-' + rows.length + inserted.length, ...r });
              }
              rows.push(...inserted);
            }
            if(op !== 'select') window.resyncBookings();
            const source = window.fixture[table] || [];
            const out = single ? (inserted[0] || source[0] || null) : source;
            return Promise.resolve({ data: JSON.parse(JSON.stringify(out ?? null)), error: null }).then(resolve);
          }
        };
        return query;
      } }) };
    });
    await page.goto('https://fixture.test/v2/po-report.html');
    await page.waitForFunction(() => document.querySelector('#poTableCount').textContent !== '0');
    // Creytex-325 is marked Received, which the default "open incoming" scope
    // hides -- and it is the PO whose status contradicts its shipments, so the
    // whole book is in scope for this test.
    await page.click('[data-scope="all"]');
    await page.waitForFunction(() => document.querySelector('#poTableCount').textContent === '4');

    // -- Shipments and bookings are one link away, not two tabs -------------
    const out = page.locator('.po-report-tab-out');
    assert.equal(await out.count(), 1, 'one way across to the freight page');
    assert.equal(await out.getAttribute('href'), '/v2/shipments.html');
    assert.equal(await page.locator('[data-tab="shipments"], [data-tab="bookings"]').count(), 0,
      'the retired tabs are gone, not hidden');
    assert.equal(await page.locator('#shipmentTbody, #bookingTbody, #receiptCard, #stepCard').count(), 0,
      'and so are the tables and cards they carried');

    // -- The PO card: plan, what the shipments say, and the slip ------------
    const card = name => page.locator('.po-list article').filter({ hasText: name }).first();
    const slipped = await card('Incotexco-486').textContent();
    assert.match(slipped, /Planned/);
    assert.match(slipped, /Shipments say/);
    assert.match(slipped, /99 days late/, 'the slip is stated, not left to be worked out');
    assert.match(await card('Creytex-325').textContent(), /Status vs shipments/,
      'a PO marked Received whose shipment is still in transit is badged');
    assert.doesNotMatch(await card('Incotexco-480').textContent(), /Status vs shipments/);
    const quiet = await card('Creytex-400').textContent();
    assert.match(quiet, /No shipment logged/);
    assert.doesNotMatch(quiet, /days late/, 'no shipment logged is not "on time" and not "late"');

    // -- Preserve the original PO-scoped CSV bytes and filename ------------
    await page.evaluate(async () => {
      const fixture = window.fixture;
      Object.assign(fixture.incoming_shipments[0], { notes: '=DO_NOT_RUN', carrier: 'Ship Co' });
      Object.assign(fixture.incoming_shipments[2], {
        container_ref: 'LOOSE-7', ship_date: '2026-10-15', received_date: '2026-11-19',
      });
      fixture.incoming_shipment_lines[1].qty = 23;
      fixture.incoming_shipment_lines.push({ id: 'bad', shipment_id: 'sB', po_line_id: 'l0', qty: null });
      fixture.shipment_bookings[0].ata = '2026-11-02';
      window.resyncBookings();
      await loadShipments();
      const url = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (blob) => {
        window.csvDownload = blob.text().then(text => ({ text, file: window.csvName }));
        return url(blob);
      };
      HTMLAnchorElement.prototype.click = function () { window.csvName = this.download; };
    });
    const legacyCsv = async () => {
      await page.click('#btnExportShipments');
      return page.evaluate(() => window.csvDownload);
    };
    const header = 'shipment_id,po_id,po_name,factory,po_status,po_planned_arrival,po_current_eta,po_arrival_variance_days,po_shipments_say,booking_ref,forwarder,booking_mode,container_ref,booking_po_count,shipment_status,carrier,tracking_number,ship_date,eta,received_date,effective_ship_date,effective_eta,effective_received,dates_from,assigned_lines,assigned_products,assignment_quantities,units,quantity_basis,includes_inferred_quantities,notes';
    const bookedInferred = "sA,pA,Incotexco-480,Incotexco,Sent to Factory,2026-09-18,2026-11-06,49,booked,BK-1042,Flexport,Ocean,MSKU7654321,2,Not Shipped,Ship Co,,2026-10-28,,,2026-10-29,2026-11-02,2026-11-02,booking,1,Tee 0 · TEE-0,100 (full PO line default),100,includes full PO line defaults,yes,'=DO_NOT_RUN";
    const bookedUnknown = 'sB,pB,Incotexco-486,Incotexco,Sent to Factory,2026-07-30,2026-11-06,99,booked,BK-1042,Flexport,Ocean,MSKU7654321,2,Not Shipped,,,2026-10-29,,,2026-10-29,2026-11-02,2026-11-02,booking,2,Tee 1 · TEE-1 | Line details unavailable,23 (assigned) | unknown (unknown),,unknown,no,';
    const loose = 'sC,pC,Creytex-325,Incotexco,Received,2026-07-01,2026-11-20,142,in_transit,,,,LOOSE-7,,In Transit,,,2026-10-15,2026-11-20,2026-11-19,2026-10-15,2026-11-20,2026-11-19,shipment,0,,,,unassigned,no,';
    const expected = (rows) => ({ file: 'incoming-shipments.csv', text: [header, ...rows].join('\n') });
    assert.deepEqual(await legacyCsv(), expected([bookedInferred, bookedUnknown, loose]),
      'CSV preserves exact header, arrival fields, assignment bases, missing quantities and formula guard');
    await page.selectOption('#shipmentStatusFilter', 'In Transit');
    assert.deepEqual(await legacyCsv(), expected([loose]), 'shipment status filters this CSV only');
    assert.equal(await page.locator('#poTableCount').textContent(), '4');
    await page.selectOption('#shipmentStatusFilter', '');
    await page.selectOption('#statusFilter', 'Sent to Factory');
    assert.deepEqual(await legacyCsv(), expected([bookedInferred, bookedUnknown]),
      'PO Report scope filters the CSV even when shipment status is clear');
    await page.selectOption('#statusFilter', '');
    await page.fill('#searchInput', 'tee-0');
    assert.deepEqual(await legacyCsv(), expected([bookedInferred]),
      'same-PO product search does not leak into a different shipment');
    // Fresh fixture for the separate drawer/write tests, with the original
    // booking date and normal download behavior.
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#poTableCount').textContent !== '0');
    await page.click('[data-scope="all"]');
    await page.waitForFunction(() => document.querySelector('#poTableCount').textContent === '4');

    // -- The drawer is still where a shipment is put on a booking -----------
    await card('Creytex-325').locator('[data-ship-po]').first().click();
    await page.locator('#shipDrawer').waitFor({ state: 'visible' });
    const note = () => page.locator('.po-ship-booking-note').first().textContent();
    const select = page.locator('[data-booking-select="sC"]');
    assert.equal(await select.inputValue(), '');
    assert.match(await note(), /No booking/);
    await select.selectOption('b1');
    await page.waitForFunction(() => window.fixture.incoming_shipments.find(s => s.id === 'sC').booking_id === 'b1');
    // sC has an ETA of its own (2026-11-20). On the booking, the BOOKING's
    // 2026-11-06 is what it travels on -- one container, one date.
    assert.match(await note(), /travels on/);
    assert.match(await note(), /ETA 2026-11-06/, "the booking's ETA, not the shipment's own 2026-11-20");

    // -- Actual arrival beats the estimate ---------------------------------
    await page.evaluate(() => {
      window.fixture.shipment_bookings[0].ata = '2026-11-02';
      window.resyncBookings();
      return loadShipments().then(() => renderShipDrawer());
    });
    assert.match(await note(), /ETA 2026-11-02 \(actual\)/, 'the actual arrival wins over the estimate');
    await page.evaluate(() => {
      window.fixture.shipment_bookings[0].ata = null;
      window.resyncBookings();
      return loadShipments().then(() => renderShipDrawer());
    });

    // -- Creating a booking from the drawer, and the duplicate message ------
    await select.selectOption('');
    await page.waitForFunction(() => window.fixture.incoming_shipments.find(s => s.id === 'sC').booking_id == null);
    await page.click('[data-new-booking-for="sC"]');
    await page.fill('[data-new-booking="ref"]', 'BK-1042');
    await page.click('[data-create-booking="sC"]');
    await page.waitForFunction(() => !document.querySelector('#status').hidden);
    assert.match(await page.locator('#status').textContent(), /already exists/,
      'a duplicate reference points at the existing booking instead of making a second');
    assert.equal(await page.evaluate(() => window.fixture.shipment_bookings.length), 1);
    await page.fill('[data-new-booking="ref"]', 'BK-2001');
    await page.fill('[data-new-booking="forwarder"]', 'Maersk');
    await page.fill('[data-new-booking="eta"]', '2027-02-02');
    await page.click('[data-create-booking="sC"]');
    await page.waitForFunction(() => window.fixture.shipment_bookings.length === 2);
    assert.equal(await page.evaluate(() => window.fixture.incoming_shipments.find(s => s.id === 'sC').booking_id),
      await page.evaluate(() => window.fixture.shipment_bookings.find(b => b.booking_ref === 'BK-2001').id),
      'the new booking is attached to the shipment it was created from');
    assert.equal(await page.evaluate(() => window.fixture.shipment_bookings.find(b => b.booking_ref === 'BK-2001').eta), '2027-02-02');

    // -- A booking with no dates does not blank the shipment's own ----------
    await page.evaluate(() => {
      const b = window.fixture.shipment_bookings.find(x => x.booking_ref === 'BK-2001');
      b.eta = null; b.etd = null; window.resyncBookings();
      return loadShipments().then(() => renderShipDrawer());
    });
    assert.match(await note(), /no dates yet/);
    assert.equal(await page.locator('.po-ship-booking-note a').first().getAttribute('href'), '/v2/shipments.html',
      'and it links to where the dates are filled in now');

    // -- An AI connection's confirm link still reaches the delivery ---------
    // 20261117220000 hands every connection /v2/po-report.html?receipt=<id>,
    // and those links are already out there, so this page forwards them. Last,
    // because it navigates away.
    await page.goto('https://fixture.test/v2/po-report.html?receipt=draft-7');
    await page.waitForFunction(() => location.pathname === '/v2/shipments.html');
    assert.equal(new URL(page.url()).pathname + new URL(page.url()).search,
      '/v2/shipments.html?receipt=draft-7',
      "an AI connection's confirm link lands on the page that holds the delivery");

    assert.deepEqual(errors, []);
    console.log('PASS po-report arrival: one link out and no retired tab left behind, plan-vs-shipments on the PO card, attach/create/no-dates from the drawer, the AI confirm link forwarding');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
