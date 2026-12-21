'use strict';
// The canvas line-cost, receiving and approval reviews (20261221010000): the
// person finds the record, sees what it holds, checks what SILO filled in and
// presses; the save carries exactly what they saw. A changed PO number clears
// the review; a PO with several shipments is never picked for them.
const assert = require('node:assert/strict');
const { test } = require('node:test');

const PO = 'bbbbbbbb-0000-4000-8000-000000000001';
const L1 = 'cccccccc-0000-4000-8000-000000000001';
const L2 = 'cccccccc-0000-4000-8000-000000000002';
const S1 = 'dddddddd-0000-4000-8000-000000000001';
const S2 = 'dddddddd-0000-4000-8000-000000000002';
const PR = 'eeeeeeee-0000-4000-8000-000000000001';

function fakeDocument() {
  class El {
    constructor(tag) {
      this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.listeners = {}; this.parent = null;
      this.textContent = ''; this.className = ''; this.hidden = false; this.disabled = false; this._value = ''; this.ownerDocument = doc;
    }
    get options() { return this.children.filter((c) => c.tagName === 'OPTION'); }
    get value() {
      if (this.tagName !== 'SELECT') return this._value;
      const o = this.options.find((x) => x._selected) || this.options[0];
      return o ? o._value : '';
    }
    set value(v) {
      if (this.tagName !== 'SELECT') { this._value = String(v); return; }
      for (const o of this.options) o._selected = false;
      const o = this.options.find((x) => x._value === String(v));
      if (o) o._selected = true;
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    append(...n) { for (const c of n) c.parent = this; this.children.push(...n); }
    replaceChildren(...n) { for (const c of n) c.parent = this; this.children = [...n]; }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
    addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
    fire(t) { for (const fn of this.listeners[t] || []) fn({ target: this, preventDefault() {} }); }
    all() { return [this, ...this.children.flatMap((c) => c.all())]; }
  }
  // An option's value is set with Object.assign({ value }).
  const doc = { createElement: (t) => { const e = new El(t); if (t === 'option') Object.defineProperty(e, 'value', { get() { return this._value; }, set(v) { this._value = String(v); } }); return e; } };
  return doc;
}

function fakeDb(tables, calls) {
  return {
    from(table) {
      const q = { table, eq: {} };
      const chain = {
        select() { return chain; }, eq(k, v) { q.eq[k] = v; return chain; }, ilike(k, v) { q.ilike = v; return chain; },
        order() { return chain; }, limit() { return chain; },
        then(ok, bad) { return Promise.resolve({ data: tables[table](q), error: null }).then(ok, bad); },
      };
      return chain;
    },
    rpc: async (name, args) => { calls.push([name, args]); return { data: { invoice_number: 'INV-1' }, error: null }; },
  };
}
const tick = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const button = (root, text) => root.all().find((n) => n.tagName === 'BUTTON' && n.textContent === text);
const inputFor = (root, label) => root.all().find((n) => n.attrs['aria-label'] === label);
const lines = () => [{ id: L1, sku_snapshot: 'SKU-A', qty: 20, unit_cost: 4 }, { id: L2, sku_snapshot: 'SKU-B', qty: 10, unit_cost: 6 }];

test('line costs: the PO is found by its number, the named SKU is filled in, and only changed lines are sent', async () => {
  const { mountPoLines } = await import('../../beacon-po-lines-review.mjs');
  const calls = [];
  const db = fakeDb({ po_headers: (q) => (q.eq.po_name === 'PO-1' ? [{ id: PO, po_name: 'PO-1' }] : []), po_lines: lines }, calls);
  const root = fakeDocument().createElement('div');
  mountPoLines(root, { db, companyId: 'co' }, { poName: 'PO-1', lines: { 'sku-a': '4.2', 'SKU-Q': '9' } }, 'costs');
  await tick();
  assert.equal(inputFor(root, 'New cost for SKU-A').value, '4.2');
  assert.equal(inputFor(root, 'New cost for SKU-B').value, '');
  assert.ok(root.all().some((n) => n.textContent === 'Not on this PO: sku-q'), 'a SKU the PO lacks is named');
  const save = button(root, 'Save 1 line');
  assert.ok(save, 'the press says how many lines it saves');
  assert.equal(save.disabled, false);
  save.fire('click'); await tick();
  assert.deepEqual(calls, [['beacon_save_po_line_costs', { p_po: PO, p_lines: [{ id: L1, from: 4, to: 4.2 }] }]]);
});

test('line costs: editing the PO number clears the review and keeps Save off', async () => {
  const { mountPoLines } = await import('../../beacon-po-lines-review.mjs');
  const db = fakeDb({ po_headers: () => [{ id: PO, po_name: 'PO-1' }], po_lines: lines }, []);
  const root = fakeDocument().createElement('div');
  mountPoLines(root, { db, companyId: 'co' }, { poName: 'PO-1', lines: { 'SKU-A': '5' } }, 'costs');
  await tick();
  const name = root.all().find((n) => n.tagName === 'INPUT' && n.value === 'PO-1');
  name.value = 'PO-2'; name.fire('input');
  assert.equal(button(root, 'Save costs').disabled, true);
  assert.equal(inputFor(root, 'New cost for SKU-A'), undefined, 'the old PO\'s lines are gone');
});

test('quantities: whole numbers only, only changed lines sent, then PO Builder\'s Pipeline sync runs on the PO', async () => {
  const { mountPoLines, qtyChanges } = await import('../../beacon-po-lines-review.mjs');
  assert.deepEqual(qtyChanges(lines(), { [L1]: '1,200', [L2]: '10' }), [{ id: L1, from: 20, to: 1200 }]);
  assert.equal(qtyChanges(lines(), { [L1]: '2.5' }), null, 'a fraction is not a quantity');
  const calls = [], synced = [];
  const db = fakeDb({ po_headers: (q) => (q.eq.id ? [{ id: PO, po_name: 'PO-1', is_new_product_po: false }] : [{ id: PO, po_name: 'PO-1' }]), po_lines: lines }, calls);
  db.from = ((from) => (t) => { const c = from(t); c.maybeSingle = async () => ({ data: { id: PO, po_name: 'PO-1', is_new_product_po: false }, error: null }); return c; })(db.from.bind(db));
  const doc = fakeDocument();
  doc.defaultView = { SiloPoPipeline: { sync: async (_db, o) => { synced.push(o); return { errors: [] }; } } };
  const root = doc.createElement('div');
  mountPoLines(root, { db, companyId: 'co' }, { poName: 'PO-1', lines: { 'SKU-A': '200' } }, 'qty');
  await tick();
  assert.equal(inputFor(root, 'New quantity for SKU-A').value, '200');
  assert.ok(root.all().some((n) => n.textContent === 'Units 30 → 210'), 'the change to the PO is spelled out: ' + root.all().filter((n) => n.className === 'tc-review-effect-item').map((n) => n.textContent).join(' | '));
  button(root, 'Save 1 line').fire('click'); await tick(10);
  assert.deepEqual(calls, [['beacon_save_po_line_qty', { p_po: PO, p_lines: [{ id: L1, from: 20, to: 200 }] }]]);
  assert.deepEqual(synced.map((o) => [o.po.id, o.companyId, o.create]), [[PO, 'co', false]]);
  assert.ok(!root.all().some((n) => /Pipeline not updated/.test(n.textContent)), 'the sync was reported as failed');
});

test('receiving: one shipment is the one; units the person named are filled in and sent with what the shipment held', async () => {
  const { mountPoLines } = await import('../../beacon-po-lines-review.mjs');
  const calls = [];
  const db = fakeDb({ po_headers: () => [{ id: PO, po_name: 'PO-1' }], po_lines: lines,
    incoming_shipments: () => [{ id: S1, tracking_number: 'TRK-1', shipment_status: 'In Transit', received_date: null }],
    incoming_shipment_lines: () => [] }, calls);
  const root = fakeDocument().createElement('div');
  mountPoLines(root, { db, companyId: 'co' }, { poName: 'PO-1', date: '2026-12-21', lines: { 'SKU-A': '18' } }, 'receive');
  await tick(10);
  button(root, 'Receive 18 units').fire('click'); await tick();
  assert.deepEqual(calls, [['beacon_receive_shipment', { p_shipment: S1, p_from_status: 'In Transit', p_from_received: null,
    p_received: '2026-12-21', p_lines: [{ po_line_id: L1, held: false, from: null, to: 18 }] }]]);
});

test('receiving: with two shipments nothing is picked for the person', async () => {
  const { mountPoLines } = await import('../../beacon-po-lines-review.mjs');
  const db = fakeDb({ po_headers: () => [{ id: PO, po_name: 'PO-1' }], po_lines: lines,
    incoming_shipments: () => [{ id: S1, tracking_number: 'TRK-1', shipment_status: 'In Transit' }, { id: S2, tracking_number: 'TRK-2', shipment_status: 'Booked' }],
    incoming_shipment_lines: () => [] }, []);
  const root = fakeDocument().createElement('div');
  mountPoLines(root, { db, companyId: 'co' }, { poName: 'PO-1', lines: { 'SKU-A': '18' } }, 'receive');
  await tick(10);
  const pick = root.all().find((n) => n.tagName === 'SELECT');
  assert.equal(pick.value, '');
  assert.equal(button(root, 'Receive').disabled, true);
});

test('approval: the bill is picked by the person and approved with exactly what they saw', async () => {
  const { mountPaymentApprove } = await import('../../beacon-payment-approve.mjs');
  const calls = [];
  const bill = { id: PR, invoice_number: 'INV-1', vendor_name: 'Vendor A', amount_due: '125.00', due_date: '2026-12-28', workflow_status: 'in_review', completed: false };
  const db = fakeDb({ payment_requests: () => [bill] }, calls);
  const root = fakeDocument().createElement('div');
  mountPaymentApprove(root, { db, companyId: 'co' }, { name: 'INV-1' });
  await tick();
  const pick = root.all().find((n) => n.tagName === 'SELECT');
  assert.equal(pick.value, '', 'one match is listed, not picked');
  assert.equal(button(root, 'Approve').disabled, true);
  pick.value = PR; pick.fire('change');
  button(root, 'Approve').fire('click'); await tick();
  assert.deepEqual(calls, [['beacon_approve_payment_request', { p_id: PR, p_vendor: 'Vendor A', p_amount: 125, p_due: '2026-12-28', p_status: 'in_review' }]]);
});
