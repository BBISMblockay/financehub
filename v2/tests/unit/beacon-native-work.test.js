'use strict';
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const vm = require('node:vm');

class Element {
  constructor(tag, doc) {
    this.tagName = tag;
    this.ownerDocument = doc;
    this.childNodes = [];
    this.attributes = {};
    this.events = {};
    this.validity = { valid: true };
  }
  append(...nodes) { nodes.forEach((n) => this.appendChild(n)); }
  appendChild(n) { this.childNodes.push(n); return n; }
  setAttribute(k, v) { this.attributes[k] = v; }
  addEventListener(k, fn) { this.events[k] = fn; }
}

const document = { createElement: (tag) => new Element(tag, document) };
const window = {};
const source = readFileSync(join(__dirname, '../../beacon-native-work.js'), 'utf8');
const deny = () => { throw Error('Preparation must not use network, storage, or navigation.'); };
vm.runInNewContext(source, { window, fetch: deny, localStorage: { setItem: deny }, location: { assign: deny } });
const W = window.SiloBeaconNativeWork;
const descendants = (e) => [e, ...e.childNodes.flatMap(descendants)];
const find = (e, tag) => descendants(e).find((n) => n.tagName === tag);
const id = 'cd863e55-9f4c-424b-92ca-1d7191e48955';

test('preparation matches explicit language but not existing actions, writes, or questions', () => {
  for (const q of ['can you create draft PO from that', 'Draft a purchase order.', 'please open a PO draft for this', 'Draft a PO from this calculator.', 'Show me the purchase order draft preview. Don’t save or send anything.']) {
    assert.equal(W.match(q).id, 'purchase_order_draft');
  }
  for (const q of ['Preview the report schedule', 'Could you prepare a report schedule draft?']) {
    assert.equal(W.match(q).id, 'report_schedule_preview');
  }
  for (const q of ['send a PO', 'move PO 311 to Delivered', "don't draft a PO", 'draft a PO and email it',
    'schedule report every Monday', 'schedule this report', 'what is a purchase order?', 'review overdue POs']) {
    assert.equal(W.match(q), null, q);
  }
  assert.equal(W.match('Turn this invoice into a payment request')?.id, 'payment_request_draft');
  assert.equal(W.match('Turn this invoice into a payment request and pay it'), null);
  assert.equal(W.prepare('__proto__'), null);
  assert.equal(W.match('draft a PO' + ' '.repeat(220)), null);
});

test('PO draft keeps missing fields blank and does not consume untyped calculator data', () => {
  const d = W.match('draft a PO', { quantity: 240, calculator: { stock: 240 }, purchaseOrder: { unitCost: Infinity, quantity: -2, currency: 'javascript:' } });
  assert.equal(d.values.quantity, '');
  assert.equal(d.values.unitCost, '');
  assert.equal(d.values.currency, '');
  const typed = W.prepare('purchase_order_draft', { purchaseOrder: { sku: 'BB-101', supplier: 'Factory A', quantity: 42, unitCost: 0, currency: 'USD' } });
  assert.equal(typed.values.quantity, '42');
  assert.equal(typed.values.unitCost, '0');
  assert.equal(typed.values.currency, 'USD');
});

test('PO preview is editable, labels missing fields, and never puts data in the native link', () => {
  let closed = 0;
  const host = document.createElement('div');
  const preview = W.mount(host, W.match('draft a PO'), { onClose: () => closed++ });
  const input = find(preview, 'input');
  const status = descendants(preview).find((n) => n.attributes['aria-live'] === 'polite');
  assert.match(status.textContent, /Still needed: SKU, Factory/);
  input.value = '<script>never in href</script>';
  input.events.input();
  assert.match(status.textContent, /Still needed: Factory/);
  const anchor = find(preview, 'a');
  assert.equal(anchor.href, '/v2/po-builder.html');
  assert.equal(anchor.target, '_blank');
  assert.equal(anchor.rel, 'noopener noreferrer');
  assert.equal(find(preview, 'form'), undefined);
  find(preview, 'button').events.click();
  assert.equal(closed, 1);
});

test('report preview does not invent delivery or accept raw URLs or anonymous report IDs', () => {
  const host = document.createElement('div');
  const invalid = W.mount(host, W.prepare('report_schedule_preview', { reportId: 'https://wrong.invalid' }));
  assert.equal(find(invalid, 'a'), undefined);
  const good = W.prepare('report_schedule_preview', { reportId: id, reportTitle: 'Inventory', timezone: 'America/Los_Angeles' });
  assert.equal(good.values.weekday, '');
  assert.equal(good.values.time, '');
  const saved = W.mount(host, good);
  assert.equal(find(saved, 'a').href, '/v3/dashboard.html?report=' + id + '&openSchedule=1');
  assert.match(descendants(saved).map((n) => n.textContent).join(' '), /This preview hasn’t activated a schedule/);
  assert.equal(find(saved, 'button'), undefined);
});


test('line costs, receiving, approval and the invoice open from what was said, and only that', () => {
  const costs = W.fromServerSkill({ id: 'po_line_costs', values: { poName: 'PO-1', lines: { 'SKU-A': '4.2', 'SKU-B': 'lots' } } });
  assert.deepEqual(JSON.parse(JSON.stringify(costs.values)), { poName: 'PO-1', lines: { 'SKU-A': '4.2' } }, 'a non-number is dropped');
  const recv = W.fromServerSkill({ id: 'shipment_receive', values: { poName: 'PO-1', date: '2026-12-21', lines: { 'SKU-A': '18' } } });
  assert.equal(recv.values.date, '2026-12-21'); assert.equal(recv.values.lines['SKU-A'], '18');
  assert.equal(W.fromServerSkill({ id: 'po_line_costs', values: { poName: 'PO-1', approve: true } }), null, 'an unknown key opens nothing');
  assert.equal(W.fromServerSkill({ id: 'payment_approve', values: { name: 'INV-1' } }).values.name, 'INV-1');
  assert.equal(W.fromServerSkill({ id: 'payment_approve', values: { name: 'INV-1', amount: 125 } }), null);
  assert.equal(W.fromServerSkill({ id: 'customer_invoice_draft' }).id, 'customer_invoice_draft');
  const bill = { vendor_name: 'Acme', amount_due: '301', due_date: '2026-12-25', invoice_number: 'A-1' };
  assert.deepEqual(JSON.parse(JSON.stringify(W.fromServerSkill({ id: 'payment_request_draft', values: bill }).values)), bill, 'a typed bill keeps what was said');
  assert.deepEqual(JSON.parse(JSON.stringify(W.fromServerSkill({ id: 'payment_request_draft' }).values)), {});
  for (const bad of [{ workflow_status: 'approved' }, { amount_due: 301 }, { vendor_name: 'x'.repeat(2001) }]) {
    assert.equal(W.fromServerSkill({ id: 'payment_request_draft', values: bad }), null, JSON.stringify(bad).slice(0, 40));
  }
  assert.equal(W.fromServerSkill({ id: 'payment_request_draft', values: bill, correction: true }).correction, true);
  assert.equal(W.fromServerSkill({ id: 'payment_request_draft', values: bill }).correction, undefined);
  assert.equal(W.fromServerSkill({ id: 'payment_request_draft', values: bill, correction: 'yes' }), null);
  assert.equal(W.capabilityOf({ id: 'payment_request_draft' }), 'file_invoice_as_payment_request');
  assert.equal(W.fromServerSkill({ id: 'customer_invoice_draft', values: { customer: 'cus_1' } }), null, 'nothing reaches the invoice');
  assert.equal(W.capabilityOf({ id: 'payment_approve' }), 'approve_payment_request', 'the off switch names the action');
  assert.equal(W.capabilityOf({ id: 'shipment_receive' }), 'receive_shipment');
  assert.equal(W.capabilityOf({ id: 'po_line_costs' }), 'set_po_line_costs');
});

test('server skill choices can open native review, never a URL or a write', () => {
  const blank = W.fromServerSkill({ id: 'purchase_order_draft' });
  assert.equal(blank.id, 'purchase_order_draft');
  assert.equal(blank.values.sku, '');
  assert.equal(blank.values.quantity, '');
  assert.equal(W.fromServerSkill({ id: 'purchase_order_draft', route: '/v2/po-builder.html' }), null);
  assert.equal(W.fromServerSkill({ id: 'purchase_order_draft', approved: true }), null);
  // A prefill of what the person named, never anything else.
  const seeded = W.fromServerSkill({ id: 'purchase_order_draft', values: { factory: 'Pilot Test Vendor', sku: 'TEE-XL', quantity: 24 } });
  assert.equal(seeded.values.sku, 'TEE-XL'); assert.equal(seeded.values.quantity, 24); assert.equal(seeded.values.factory, 'Pilot Test Vendor');
  for (const bad of [{ cost: 4 }, { quantity: 0 }, { quantity: '24' }, { sku: '' }, { sku: 'a\u0007' }, [], null]) {
    assert.equal(W.fromServerSkill({ id: 'purchase_order_draft', values: bad }), null, JSON.stringify(bad));
  }
  // The arrival and launch-archive reviews take what the person named, nothing else.
  const arrival = W.fromServerSkill({ id: 'po_expected_arrival', values: { poName: 'BANK-PO-104', next: '2026-12-25' } });
  assert.equal(arrival.id, 'po_expected_arrival'); assert.equal(arrival.values.poName, 'BANK-PO-104'); assert.equal(arrival.values.next, '2026-12-25');
  assert.equal(W.fromServerSkill({ id: 'po_expected_arrival', values: {} }).values.poName, '', 'opens empty');
  const archive = W.fromServerSkill({ id: 'launch_archive_review', values: { archive: true, title: 'BANK Test Launch' } });
  assert.equal(archive.values.archive, true); assert.equal(archive.values.title, 'BANK Test Launch');
  for (const bad of [{ id: 'po_expected_arrival', values: { poId: 'x' } }, { id: 'po_expected_arrival', values: { poName: 7 } },
    { id: 'po_expected_arrival', route: '/v2/po-builder.html' }, { id: 'launch_archive_review', values: { title: 'x' } },
    { id: 'launch_archive_review', values: { archive: 'yes' } }, { id: 'launch_archive_review', values: { archive: true, launchId: 'x' } }]) {
    assert.equal(W.fromServerSkill(bad), null, JSON.stringify(bad));
  }
  window.SiloBeaconReviewedFields = { has: (id) => id === 'task_due_date' };
  const draft = W.fromServerSkill({ id: 'reviewed_native_field',
    intent: { id: 'task_due_date', name: 'Review samples', value: '2027-01-12' } });
  assert.equal(draft.intent.name, 'Review samples');
  assert.equal(draft.intent.value, '2027-01-12');
  assert.equal(W.fromServerSkill({ id: 'reviewed_native_field',
    intent: { id: 'task_due_date', recordId: 'client-picked-id' } }), null);
  assert.equal(W.fromServerSkill({ id: 'reviewed_native_field',
    intent: { id: 'unregistered_action' } }), null);
  assert.equal(W.fromServerSkill({ id: 'reviewed_native_field', intent: { id: 'task_due_date', name: 'Review samples', clear: true } }).intent.clear, true);
  for (const more of [{ clear: 'yes' }, { clear: true, value: '2027-01-12' }])
    assert.equal(W.fromServerSkill({ id: 'reviewed_native_field', intent: { id: 'task_due_date', ...more } }), null, JSON.stringify(more));
});
