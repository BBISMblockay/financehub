/* /v2/po-costing.html — the drafted freight split, where freight already lives.
 *
 * $158,015.23 of freight and duty sits on production as bills nobody has
 * allocated, and for most of it the bill's own text already names the POs it
 * belongs to. SILO drafts that split. The danger in a draft is not that it is
 * wrong: it is that it looks decided. So what this suite mostly proves is what
 * a draft does NOT do.
 *
 * What this proves:
 *   A  a drafted bill shows on the PO's freight card: the bill, what would
 *      land HERE, and one action
 *   B  the figure the card promises is the figure the dialog fills in — the
 *      same allocateToCents the hand path uses, summing to the bill's balance
 *      to the cent
 *   C  an ambiguous bill (needs a choice) stays off the card, and an already
 *      allocated bill says nothing at all anywhere
 *   D  the bank says which bills SILO can place, and the chip filters to them
 *   E  a draft whose set has a line with no cost splits by UNITS, because a
 *      value split would weigh that whole PO at nothing
 *   F  nothing is written until the person allocates, and then it goes through
 *      silo_allocate_landed_cost_bill — the same guard as the hand path
 *   G  a draft that cannot be read leaves the page exactly as it was
 *
 * Mutations (CI runs each and requires this suite to FAIL):
 *   PO_DRAFT_MUTATION=cardalways  an ambiguous draft shows on the card too
 *   PO_DRAFT_MUTATION=halfsplit   the card's figure is not the dialog's split
 *   PO_DRAFT_MUTATION=valueonly   the units fallback is ignored
 *   PO_DRAFT_MUTATION=nofilter    "SILO can place" does not filter
 *   PO_DRAFT_MUTATION=readfail    an unreadable draft is reported as no match
 *   PO_DRAFT_MUTATION=dropship    a container draft loses its container in the dialog
 *
 * Run: node v2/tests/browser/po-costing-drafts.test.js
 */
'use strict';

const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

const MUTATIONS = {
  cardalways: ['/po-costing.html',
    "if (!sum || !bill || sum.state !== 'drafted') return null;",
    'if (!sum || !bill) return null;'],
  halfsplit: ['/po-costing.html',
    'const shares = Lib.draftSplit(rows, bill.remaining, sum.basis);',
    'const shares = rows.map(() => Lib.num(bill.remaining) / rows.length);'],
  valueonly: ['/po-costing.html',
    "wiz.method = sum.basis === 'units' ? 'units' : 'value';",
    "wiz.method = 'value';"],
  nofilter: ['/po-costing.html',
    "if (wiz.draftOnly && draftOf(b)?.state !== 'drafted') return false;",
    'if (false) return false;'],
  dropship: ['/po-costing.html',
    'shipmentId: r.shipment_id || null,',
    'shipmentId: null,'],
  readfail: ['/po-costing.html',
    "        console.error('drafts:', err);\n        drafts = null;",
    "        console.error('drafts:', err);\n        drafts = { targets: [], summary: new Map(), bills: new Map() };"],
};
const MUT = process.env.PO_DRAFT_MUTATION || '';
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

const r = createReporter('po-costing-drafts');
const cents = (n) => Math.round(n * 100) / 100;
const moneyOf = (s) => Number(String(s).replace(/[^0-9.\-]/g, ''));

// Three POs of one order, as the bill names them. p1 is the one on screen.
const headers = [
  { id: 'p1', po_name: 'CapCo-96', status: 'Shipped', internal_notes: null },
  { id: 'p2', po_name: 'CapCo-90', status: 'Shipped', internal_notes: null },
  { id: 'p3', po_name: 'CapCo-95', status: 'Shipped', internal_notes: null },
  { id: 'p4', po_name: 'WearCo-1', status: 'Shipped', internal_notes: null },
];
const lines = [
  { id: 'l1', po_header_id: 'p1', sku_snapshot: 'CAP-96', title_snapshot: 'Fitted Cap', variant_title_snapshot: null, unit_cost: 9.315, qty: 1000, retail_price: 32, line_notes: null, created_at: '2026-10-01' },
  { id: 'l2', po_header_id: 'p2', sku_snapshot: 'CAP-90', title_snapshot: 'Fitted Cap', variant_title_snapshot: null, unit_cost: 6.305, qty: 1000, retail_price: 32, line_notes: null, created_at: '2026-10-01' },
  { id: 'l3', po_header_id: 'p3', sku_snapshot: 'CAP-95', title_snapshot: 'Fitted Cap', variant_title_snapshot: null, unit_cost: 6.525, qty: 1000, retail_price: 32, line_notes: null, created_at: '2026-10-01' },
  // No cost on this line: the reason the units fallback exists.
  { id: 'l4', po_header_id: 'p4', sku_snapshot: 'TEE-1', title_snapshot: 'Tee', variant_title_snapshot: null, unit_cost: null, qty: 400, retail_price: 28, line_notes: null, created_at: '2026-10-01' },
];
const BILL_1 = 16646.6;
const BILL_4 = 1000;
const bills = [
  { bill_id: 'b1', source: 'payment_request', kind: 'freight', vendor_name: 'Air Tiger Express', bill_ref: 'ARJFK261100867', bill_date: '2026-11-20', amount: BILL_1, allocated: 0, remaining: BILL_1, allocation_count: 0, po_names: null, allocation_state: 'unallocated', notes: 'CapCo-90, CapCo-95, CapCo-96' },
  { bill_id: 'b2', source: 'payment_request', kind: 'freight', vendor_name: 'Andes Logistics', bill_ref: 'XMD4010', bill_date: '2026-11-30', amount: 20966.57, allocated: 0, remaining: 20966.57, allocation_count: 0, po_names: null, allocation_state: 'unallocated', notes: 'Youth Mesh Shorts' },
  { bill_id: 'b3', source: 'payment_request', kind: 'freight', vendor_name: 'Andes Logistics', bill_ref: 'XMD3997', bill_date: '2026-11-30', amount: 17036.64, allocated: 0, remaining: 17036.64, allocation_count: 0, po_names: null, allocation_state: 'unallocated', notes: null },
  { bill_id: 'b4', source: 'payment_request', kind: 'freight', vendor_name: 'Pacific Forwarding', bill_ref: 'FR-9', bill_date: '2026-11-25', amount: BILL_4, allocated: 0, remaining: BILL_4, allocation_count: 0, po_names: null, allocation_state: 'unallocated', notes: 'WearCo-1, CapCo-95' },
  { bill_id: 'b5', source: 'payment_request', kind: 'duty', vendor_name: 'Customs Broker', bill_ref: 'DT-7', bill_date: '2026-11-02', amount: 500, allocated: 500, remaining: 0, allocation_count: 1, po_names: 'CapCo-96', allocation_state: 'allocated', notes: null },
];

(async () => {
  const suite = await startSuite({ viewport: { width: 1500, height: 980 }, transform });

  const fixture = {
    v_po_costing_summary: headers.map((h, i) => ({ po_header_id: h.id, po_name: h.po_name, po_status: h.status, phase: 'shipped', landed_total: 0, shipped_at: '2026-11-10', costing_updated_at: `2026-11-1${i}` })),
    po_headers: headers,
    po_lines: lines,
    // Shipped, so Step 3 (freight) is reachable -- that is where the draft is.
    po_costing: [{ id: 'c1', po_header_id: 'p1', phase: 'shipped', shipped_at: '2026-11-10T00:00:00Z', freight_amount: 0, duty_pct: 0, misc_amount: 0, alloc_method: 'proportional', fob_locked_at: '2026-11-01T00:00:00Z', freight_applied_at: null }],
    po_costing_lines: [],
    v_po_landed_cost_allocations: [],
    v_landed_cost_bill_balance: bills,
    incoming_shipments: [],
    incoming_shipment_lines: [],
  };

  const page = await suite.open('/v2/po-costing.html?po_id=p1', fixture, {
    rpc: {
      // The rpc stubs are stringified into the page, so they close over
      // nothing: the rows live inside them. This is the shape
      // landed_cost_draft_targets() returns.
      landed_cost_draft_targets: () => [
        { bill_id: 'b1', rung: 'po_name', po_header_id: 'p2', po_name: 'CapCo-90', shipment_id: null, shipment_label: null, reason: 'named on the bill', units: 1000, line_value: 6305, uncosted_lines: 0, match_strength: 3 },
        { bill_id: 'b1', rung: 'po_name', po_header_id: 'p3', po_name: 'CapCo-95', shipment_id: null, shipment_label: null, reason: 'named on the bill', units: 1000, line_value: 6525, uncosted_lines: 0, match_strength: 3 },
        { bill_id: 'b1', rung: 'po_name', po_header_id: 'p1', po_name: 'CapCo-96', shipment_id: null, shipment_label: null, reason: 'named on the bill', units: 1000, line_value: 9315, uncosted_lines: 0, match_strength: 3 },
        // Ambiguous: products on the bill match this PO, nothing stronger.
        { bill_id: 'b2', rung: 'product', po_header_id: 'p1', po_name: 'CapCo-96', shipment_id: null, shipment_label: null, reason: 'products on this PO are listed on the bill', units: 1000, line_value: 9315, uncosted_lines: 0, match_strength: 1 },
        // A set where one PO has a line with no cost at all.
        { bill_id: 'b4', rung: 'po_name', po_header_id: 'p4', po_name: 'WearCo-1', shipment_id: null, shipment_label: null, reason: 'named on the bill', units: 400, line_value: 0, uncosted_lines: 1, match_strength: 3 },
        { bill_id: 'b4', rung: 'po_name', po_header_id: 'p3', po_name: 'CapCo-95', shipment_id: null, shipment_label: null, reason: 'named on the bill', units: 1000, line_value: 6525, uncosted_lines: 0, match_strength: 3 },
      ],
      landed_cost_draft_summary: () => [
        { bill_id: 'b1', rung: 'po_name', target_count: 3, po_count: 3, basis: 'value', state: 'drafted' },
        { bill_id: 'b2', rung: 'product', target_count: 1, po_count: 1, basis: 'value', state: 'needs_choice' },
        { bill_id: 'b4', rung: 'po_name', target_count: 2, po_count: 2, basis: 'units', state: 'drafted' },
      ],
      silo_allocate_landed_cost_bill: () => null,
    },
    ready: () => !!document.querySelector('#freightDraft .lcb-draft-row'),
  });

  const rpcCalls = () => page.evaluate(() => (window.__QUERIES__ || [])
    .filter((q) => String(q.table || '').startsWith('rpc:'))
    .map((q) => ({ name: String(q.table).slice(4), args: q.args })));

  // ── A. the draft is on the freight card ─────────────────────────────────
  await page.click('[data-phase-tab="freight"]');
  const card = await page.$$eval('#freightDraft .lcb-draft-row', (rows) => rows.map((el) => ({
    pill: el.querySelector('.bcn-pill')?.textContent.trim(),
    title: el.querySelector('.lcb-draft-title')?.textContent.trim(),
    meta: el.querySelector('.lcb-draft-meta')?.textContent.trim(),
    here: el.querySelector('.lcb-draft-meta strong')?.textContent.trim(),
    action: el.querySelector('[data-review-draft]')?.textContent.trim(),
    bill: el.querySelector('[data-review-draft]')?.getAttribute('data-review-draft'),
  })));
  r.eq(card.length, 1, 'one drafted bill reaches this PO, so one line on the card');
  r.eq(await page.getAttribute('#freightDraft', 'data-drafts'), 'drafted');
  r.eq(card[0].pill, 'Drafted');
  r.ok('the bill is named with its reference', /Air Tiger Express/.test(card[0].title) && /ARJFK261100867/.test(card[0].title));
  r.ok('and its own amount', /16,646.60/.test(card[0].title));
  r.ok('the card says why', /named on the bill/.test(card[0].meta));
  r.ok('and across how many POs, by what basis', /factory value/.test(card[0].meta) && /3 POs/.test(card[0].meta));
  r.ok('the other POs on the bill are named', /CapCo-90/.test(card[0].meta) && /CapCo-95/.test(card[0].meta));
  r.eq(card[0].action, 'REVIEW SPLIT');
  r.ok('a per-unit figure is shown', /a unit/.test(card[0].meta));
  const cardShare = moneyOf(card[0].here);
  r.eq(cents(cardShare), cents(BILL_1 * 9315 / 22145), 'the share is this PO factory value of the bill');

  // ── C. ambiguity and already-placed money stay off the card ─────────────
  r.ok('the ambiguous bill is not on the card', !card.some((c) => c.bill === 'b2'));

  // ── F/G. a draft writes nothing by itself ───────────────────────────────
  const beforeApply = await rpcCalls();
  r.ok('the drafts are read, and read is all they are',
    beforeApply.filter((c) => /^landed_cost_draft_/.test(c.name)).length === 2);
  r.ok('a draft on screen has called nothing that changes anything',
    !beforeApply.some((c) => /allocate|refresh_po|set_|save/.test(c.name)),
    beforeApply.map((c) => c.name).join(', '));
  r.ok('nothing has been allocated', !beforeApply.some((c) => c.name === 'silo_allocate_landed_cost_bill'));

  // ── B. the card's figure is the dialog's split ──────────────────────────
  await page.click('[data-review-draft="b1"]');
  await page.waitForFunction(() => document.querySelector('.cs-split-table tbody tr'));
  const step = await page.evaluate(() => ({
    dots: [...document.querySelectorAll('[data-cs-step]')].map((el) => ({ n: el.getAttribute('data-cs-step'), active: el.classList.contains('active') })),
    head: document.querySelector('.cs-draft-head')?.textContent.trim() || '',
    method: [...document.querySelectorAll('[data-method]')].filter((b) => b.classList.contains('is-sel')).map((b) => b.getAttribute('data-method')),
    rows: [...document.querySelectorAll('.cs-split-table tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent.trim())),
    total: document.querySelector('.cs-split-table tfoot .bcn-mono')?.textContent.trim(),
  }));
  r.ok('the dialog opens on step 3, pre-filled', step.dots.find((d) => d.n === '3')?.active === true);
  r.ok('it says it is a draft and what it stands on', /draft/i.test(step.head) && /named on the bill/.test(step.head));
  r.ok('and that nothing is written yet', /nothing is written/i.test(step.head));
  r.eq(step.method, ['value'], 'split by factory value, as the summary said');
  r.eq(step.rows.length, 3, 'all three POs the bill names are in the split, not only the one on screen');
  const mine = step.rows.find((cells) => cells[0] === 'CapCo-96');
  r.eq(moneyOf(mine[4]), cardShare, 'the dialog fills in exactly what the card promised');
  r.ok('every row says why it is there', step.rows.every((cells) => /named on the bill/.test(cells[1])));
  r.eq(moneyOf(step.total), BILL_1, 'the shares total the bill to the cent');

  // ── F. confirming goes through the existing guard ────────────────────────
  await page.click('#csNext');          // REVIEW
  await page.click('#csApply');         // ALLOCATE
  await page.waitForFunction(() => (window.__QUERIES__ || []).some((q) => q.table === 'rpc:silo_allocate_landed_cost_bill'));
  const applied = (await rpcCalls()).find((c) => c.name === 'silo_allocate_landed_cost_bill');
  r.eq(applied.args.p_bill_id, 'b1', 'the bill the draft was for');
  r.eq(applied.args.p_rows.length, 3, 'one row per PO in the draft');
  r.eq(cents(applied.args.p_rows.reduce((s, x) => s + x.amount, 0)), BILL_1,
    'and what is written sums to the bill, not to what the screen rounded to');
  r.ok('the method is recorded', applied.args.p_rows.every((x) => x.method === 'value'));

  // ── D. the bank says which bills SILO can place ─────────────────────────
  const page2 = await suite.open('/v2/po-costing.html?po_id=p1', fixture, {
    rpc: {
      landed_cost_draft_targets: () => [
        { bill_id: 'b1', rung: 'po_name', po_header_id: 'p1', po_name: 'CapCo-96', shipment_id: null, shipment_label: null, reason: 'named on the bill', units: 1000, line_value: 9315, uncosted_lines: 0, match_strength: 3 },
        { bill_id: 'b2', rung: 'product', po_header_id: 'p1', po_name: 'CapCo-96', shipment_id: null, shipment_label: null, reason: 'products on this PO are listed on the bill', units: 1000, line_value: 9315, uncosted_lines: 0, match_strength: 1 },
        { bill_id: 'b4', rung: 'po_name', po_header_id: 'p4', po_name: 'WearCo-1', shipment_id: null, shipment_label: null, reason: 'named on the bill', units: 400, line_value: 0, uncosted_lines: 1, match_strength: 3 },
        { bill_id: 'b4', rung: 'po_name', po_header_id: 'p3', po_name: 'CapCo-95', shipment_id: null, shipment_label: null, reason: 'named on the bill', units: 1000, line_value: 6525, uncosted_lines: 0, match_strength: 3 },
      ],
      landed_cost_draft_summary: () => [
        { bill_id: 'b1', rung: 'po_name', target_count: 1, po_count: 1, basis: 'value', state: 'drafted' },
        { bill_id: 'b2', rung: 'product', target_count: 1, po_count: 1, basis: 'value', state: 'needs_choice' },
        { bill_id: 'b4', rung: 'po_name', target_count: 2, po_count: 2, basis: 'units', state: 'drafted' },
      ],
      silo_allocate_landed_cost_bill: () => null,
    },
    ready: () => !!document.querySelector('#freightDraft .lcb-draft-row'),
  });
  await page2.click('#btnCombinedShipment');
  await page2.waitForFunction(() => document.querySelectorAll('[data-bill]').length > 0);
  const bank = await page2.evaluate(() => ({
    chip: [...document.querySelectorAll('[data-draft-filter]')].map((b) => b.textContent.trim()),
    rows: [...document.querySelectorAll('[data-bill]')].map((el) => ({
      bill: el.getAttribute('data-bill'),
      state: el.querySelector('.cs-draft-state')?.textContent.trim() || '',
    })),
  }));
  r.ok('the bank offers a "SILO can place" filter with a count',
    bank.chip.some((t) => /SILO can place 2/.test(t)));
  r.eq(bank.rows.find((x) => x.bill === 'b1').state, 'drafted · 1 PO');
  r.eq(bank.rows.find((x) => x.bill === 'b4').state, 'drafted · 2 POs');
  r.eq(bank.rows.find((x) => x.bill === 'b2').state, 'needs a choice · 1 PO');
  r.eq(bank.rows.find((x) => x.bill === 'b3').state, 'nothing to go on');
  r.eq(bank.rows.find((x) => x.bill === 'b5').state, '',
    'an allocated bill is already placed, so a draft says nothing about it');

  await page2.click('[data-draft-filter="drafted"]');
  const filtered = await page2.$$eval('[data-bill]', (els) => els.map((e) => e.getAttribute('data-bill')));
  r.eq(filtered.sort(), ['b1', 'b4'], 'the chip filters to what SILO can place');

  // ── E. the units fallback ───────────────────────────────────────────────
  await page2.click('[data-bill="b4"]');
  await page2.click('#csNext');
  await page2.waitForFunction(() => document.querySelector('.cs-split-table tbody tr'));
  const units = await page2.evaluate(() => ({
    method: [...document.querySelectorAll('[data-method]')].filter((b) => b.classList.contains('is-sel')).map((b) => b.getAttribute('data-method')),
    head: document.querySelector('.cs-draft-head')?.textContent.trim() || '',
    rows: [...document.querySelectorAll('.cs-split-table tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent.trim())),
  }));
  r.eq(units.method, ['units'], 'a set with an uncosted line splits by units, not by value');
  r.ok('and says so', /units/.test(units.head));
  const wear = units.rows.find((cells) => cells[0] === 'WearCo-1');
  r.ok('the uncosted PO still takes a share', moneyOf(wear[4]) > 0);
  r.eq(cents(units.rows.reduce((s, cells) => s + moneyOf(cells[4]), 0)), BILL_4,
    'and the units split still totals the bill');

  // ── B2. a container bill: the card and the dialog weigh the SAME units ──
  // The failure this guards is invisible on a one-container PO. PO p1 holds
  // 1,000 units and sent 100 in this container; p3 holds 1,000 and sent all of
  // them. Weighed on the purchase orders the two look equal, so the card would
  // promise half the bill and the dialog -- which reads the container's own
  // lines -- would pre-fill a fourteenth of it.
  const shipFixture = {
    ...fixture,
    incoming_shipments: [
      { id: 's1', po_header_id: 'p1', shipment_status: 'In Transit', ship_date: '2026-11-05', eta: null, received_date: null, container_ref: 'FCVX577', carrier: 'Ocean', booking_id: null },
      { id: 's3', po_header_id: 'p3', shipment_status: 'In Transit', ship_date: '2026-11-05', eta: null, received_date: null, container_ref: 'FCVX577', carrier: 'Ocean', booking_id: null },
    ],
    // qty null on a shipment line means the whole PO line.
    incoming_shipment_lines: [
      { shipment_id: 's1', po_line_id: 'l1', qty: 100 },
      { shipment_id: 's3', po_line_id: 'l3', qty: null },
    ],
    v_landed_cost_bill_balance: bills.concat([
      { bill_id: 'b6', source: 'payment_request', kind: 'freight', vendor_name: 'Ocean Line', bill_ref: 'OL-55', bill_date: '2026-11-22', amount: 1200, allocated: 0, remaining: 1200, allocation_count: 0, po_names: null, allocation_state: 'unallocated', notes: 'FCVX577' },
    ]),
  };
  const page4 = await suite.open('/v2/po-costing.html?po_id=p1', shipFixture, {
    rpc: {
      landed_cost_draft_targets: () => [
        { bill_id: 'b6', rung: 'ship_ref', po_header_id: 'p1', po_name: 'CapCo-96', shipment_id: 's1', shipment_label: 'FCVX577', reason: 'the bill names FCVX577', units: 100, line_value: 931.5, uncosted_lines: 0, match_strength: 2 },
        { bill_id: 'b6', rung: 'ship_ref', po_header_id: 'p3', po_name: 'CapCo-95', shipment_id: 's3', shipment_label: 'FCVX577', reason: 'the bill names FCVX577', units: 1000, line_value: 6525, uncosted_lines: 0, match_strength: 2 },
      ],
      landed_cost_draft_summary: () => [
        { bill_id: 'b6', rung: 'ship_ref', target_count: 2, po_count: 2, basis: 'value', state: 'drafted' },
      ],
      silo_allocate_landed_cost_bill: () => null,
    },
    ready: () => !!document.querySelector('#freightDraft .lcb-draft-row'),
  });
  await page4.click('[data-phase-tab="freight"]');
  const promised = moneyOf(await page4.$eval('#freightDraft .lcb-draft-meta strong', (el) => el.textContent));
  r.eq(cents(promised), cents(1200 * 931.5 / 7456.5),
    'the card weighs this PO on the units that travelled in the container');
  await page4.click('[data-review-draft="b6"]');
  await page4.waitForFunction(() => document.querySelector('.cs-split-table tbody tr'));
  const ship = await page4.evaluate(() => [...document.querySelectorAll('.cs-split-table tbody tr')]
    .map((tr) => [...tr.children].map((td) => td.textContent.trim())));
  const here = ship.find((cells) => cells[0] === 'CapCo-96');
  r.ok('the dialog names the container, not the whole PO', /FCVX577/.test(here[1]));
  r.eq(moneyOf(here[2]), 100, 'and weighs it on the container units');
  r.eq(moneyOf(here[4]), promised, 'the dialog pre-fills exactly what the card promised');
  r.eq(cents(ship.reduce((s2, cells) => s2 + moneyOf(cells[4]), 0)), 1200,
    'and the two shares still total the bill');

  // ── G. an unreadable draft changes nothing ──────────────────────────────
  const page3 = await suite.open('/v2/po-costing.html?po_id=p1', fixture, {
    rpc: { landed_cost_draft_targets: () => ({ __error: { message: 'function landed_cost_draft_targets does not exist', code: '42883' } }) },
    ready: () => !!document.querySelector('#freightBillList'),
  });
  await page3.click('[data-phase-tab="freight"]');
  const quiet = await page3.evaluate(() => ({
    draft: document.getElementById('freightDraft').hidden,
    state: document.getElementById('freightDraft').dataset.drafts,
    list: document.getElementById('freightBillList').textContent.trim(),
    note: document.getElementById('freightAllocatedNote').textContent.trim(),
    canAllocate: !!document.getElementById('btnCombinedShipment'),
  }));
  r.ok('no draft is claimed', quiet.draft === true);
  r.eq(quiet.state, 'unread', 'and an unreadable draft is not reported as "no match"');
  r.ok('the page reads as it did before drafts existed', /Allocate a bill/.test(quiet.list));
  r.eq(quiet.note, 'No bills allocated yet.');
  r.ok('and a bill can still be allocated by hand', quiet.canAllocate);

  await suite.close();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
