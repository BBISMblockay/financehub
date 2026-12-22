'use strict';
// A function that edits one record, on the shared canvas review (Blake
// 2026-12-21, "Edit a payment request"): the person picks the record, SILO
// fills what they saw (p_reviewed_*) from the record itself and never asks
// for it, the fields show the record's current values, only what changed is
// sent, and the press always settles, even when the review sits in an answer.
const assert = require('node:assert/strict');
const { test } = require('node:test');

const PR = '11111111-1111-4111-8111-111111111111';

function fakeDocument() {
  class El {
    constructor(tag) {
      this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.listeners = {};
      this.textContent = ''; this.className = ''; this.hidden = false; this.disabled = false; this.dataset = {}; this._value = '';
      this.ownerDocument = doc; this.style = {};
      const self = this;
      this.classList = { toggle(c, on) { const set = new Set(self.className.split(' ').filter(Boolean)); if (on) set.add(c); else set.delete(c); self.className = [...set].join(' '); },
        contains(c) { return self.className.split(' ').includes(c); } };
    }
    toggleAttribute(k, on) { if (on) this.attrs[k] = ''; else delete this.attrs[k]; }
    removeAttribute(k) { delete this.attrs[k]; }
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
    append(...n) { this.children.push(...n); }
    replaceChildren(...n) { this.children = [...n]; }
    addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
    fire(t) { for (const fn of this.listeners[t] || []) fn({ target: this }); }
    all() { return [this, ...this.children.flatMap((c) => (c.all ? c.all() : []))]; }
  }
  // Object.assign(node('option'), { value }) sets a plain property: keep it.
  const doc = { createElement: (t) => { const e = new El(t); if (t === 'option') Object.defineProperty(e, 'value', { get() { return this._value; }, set(v) { this._value = String(v); } }); return e; } };
  return doc;
}

const row = { capability: 'edit_payment_request', label: 'Edit a payment request', service_kind: 'rpc', service_ref: 'beacon_edit_payment_request',
  page_href: '/v2/request_manager.html', inputs: { type: 'object', 'x-silo-call': true, required: ['p_payment_request_id', 'p_reviewed_amount_due'],
    'x-order': ['p_payment_request_id', 'p_reviewed_amount_due', 'p_amount_due', 'p_priority', 'p_internal_notes'],
    properties: {
      p_payment_request_id: { type: 'string', title: 'Payment Request', 'x-record': { table: 'payment_requests', find_by: 'invoice_number', column: 'p_payment_request_id' } },
      p_reviewed_amount_due: { type: 'number', title: 'Reviewed Amount Due' },
      p_amount_due: { type: 'number', title: 'Amount Due' },
      p_priority: { type: 'string', title: 'Priority' },
      p_internal_notes: { type: 'string', title: 'Internal Notes' } } } };
const bill = { id: PR, invoice_number: 'BANK-491', amount_due: 125, priority: 'normal', internal_notes: null };

function fakeDb(calls) {
  return {
    from(table) {
      const chain = {
        select() { return chain; }, eq() { return chain; }, ilike() { return chain; }, order() { return chain; }, limit() { return chain; },
        maybeSingle: async () => ({ data: table === 'silo_action_capabilities' ? row : bill, error: null }),
        then(ok, bad) { return Promise.resolve({ data: [{ id: PR, invoice_number: 'BANK-491' }], error: null }).then(ok, bad); },
      };
      return chain;
    },
    rpc: async (fn, args) => { calls.push([fn, args]); return { data: { result: { saved: true } }, error: null }; },
  };
}
const tick = () => new Promise((r) => setImmediate(r));

test('a function edit fills what was seen from the record, sends only the change, and settles', async () => {
  const { mountWorkReview, workForm } = await import('../../beacon-work-review.mjs');
  const f = workForm(row);
  assert.deepEqual(f.fields.filter((x) => x.hidden).map((x) => x.key), ['p_reviewed_amount_due'], 'the compare value is never asked for');
  const doc = fakeDocument();
  const root = doc.createElement('div');
  const calls = [];
  // isCurrent false: the review sits inside an answer, not its own view.
  await mountWorkReview(root, { db: fakeDb(calls), companyId: 'co', isCurrent: () => false }, { capability: 'edit_payment_request' });
  await tick(); await tick();
  const all = () => root.all();
  const pick = all().find((n) => n.tagName === 'SELECT' && n.attrs['aria-label'] === 'Payment Request');
  pick.value = PR; pick.fire('change');
  await tick(); await tick();
  const amount = all().find((n) => n.name === 'p_amount_due');
  assert.equal(amount.value, '125', 'the current amount is shown to change');
  assert.equal(amount.tagName, 'INPUT', 'one value is one line, not a text box');
  assert.equal(all().find((n) => n.name === 'p_internal_notes').tagName, 'TEXTAREA');
  const title = all().find((n) => n.className === 'tc-review-title');
  assert.equal(title.textContent, 'BANK-491', 'the card is titled with the record');
  assert.equal(all().find((n) => n.className === 'tc-review-kind').textContent, 'Payment request');
  const line = all().find((n) => n.className.startsWith('tc-review-row') && n.children.includes(amount));
  assert.equal(line.children.find((n) => n.className === 'tc-review-was').textContent, '125', 'the current value sits beside the new one');
  const press = all().find((n) => n.tagName === 'BUTTON' && n.className.includes('bcn-btn--primary'));
  assert.equal(press.textContent, 'Save change');
  assert.equal(press.disabled, true, 'nothing changed yet');
  amount.value = '140'; amount.fire('input');
  assert.equal(press.disabled, false);
  assert.equal(press.textContent, 'Change amount due to 140', 'the press says what it will do');
  assert.ok(line.classList.contains('is-changed'), 'the changed field is marked');
  assert.ok(all().some((n) => n.className === 'tc-review-effect-item' && n.textContent === 'Amount Due 125 → 140'), 'the change is spelled out');
  press.fire('click');
  await tick(); await tick();
  assert.deepEqual(calls[0][1].p_args, { p_payment_request_id: PR, p_reviewed_amount_due: '125', p_amount_due: '140' },
    'what was seen comes from the record; unchanged fields are not sent');
  const result = all().find((n) => n.attrs.role === 'status' && n.tagName === 'P');
  assert.equal(result.textContent, 'BANK-491: amount due 125 → 140', 'the press settles with what happened');
  assert.ok(all().some((n) => n.className === 'tc-review-outcome tc-review-outcome--done' && !n.hidden), 'the card shows the result in place of the press');
});

test('the value the person asked for survives the record pick', async () => {
  const { mountWorkReview } = await import('../../beacon-work-review.mjs');
  const doc = fakeDocument();
  const root = doc.createElement('div');
  const calls = [];
  await mountWorkReview(root, { db: fakeDb(calls), companyId: 'co', isCurrent: () => false },
    { capability: 'edit_payment_request', fields: { p_amount_due: '200' } });
  await tick(); await tick();
  const all = () => root.all();
  const pick = all().find((n) => n.tagName === 'SELECT' && n.attrs['aria-label'] === 'Payment Request');
  pick.value = PR; pick.fire('change');
  await tick(); await tick();
  const amount = all().find((n) => n.name === 'p_amount_due');
  assert.equal(amount.value, '200', 'the asked-for amount is kept, not replaced by the record');
  const line = all().find((n) => n.className.startsWith('tc-review-row') && n.children.includes(amount));
  assert.equal(line.children.find((n) => n.className === 'tc-review-was').textContent, '125', 'the record value shows as was');
  const press = all().find((n) => n.tagName === 'BUTTON' && n.className.includes('bcn-btn--primary'));
  assert.equal(press.disabled, false, 'the change is ready to press');
  press.fire('click');
  await tick(); await tick();
  assert.deepEqual(calls[0][1].p_args, { p_payment_request_id: PR, p_reviewed_amount_due: '125', p_amount_due: '200' });
});

test('a refused function call shows the server\'s reason, not the client library\'s', async () => {
  const { edgeRefusal } = await import('../../beacon-work-review.mjs');
  const res = { clone() { return this; }, json: async () => ({ error: 'Request is not marked paid yet' }) };
  assert.equal(await edgeRefusal({ data: null, error: { message: 'Edge Function returned a non-2xx status code', context: res } }), 'Request is not marked paid yet');
  assert.equal(await edgeRefusal({ data: { error: 'No requester email on file' }, error: null }), 'No requester email on file');
  const bad = { json: async () => { throw new Error('html'); } };
  const fallback = await edgeRefusal({ data: null, error: { message: 'Edge Function returned a non-2xx status code', context: bad } });
  assert.ok(!/non-2xx/.test(fallback), 'never the library text');
  assert.ok(!/nothing was sent/i.test(fallback), 'an unknown outcome never claims nothing went out');
});

test('a row-level security refusal reads as access, not as Postgres', async () => {
  const { plainRefusal } = await import('../../beacon-work-review.mjs');
  const said = plainRefusal('new row violates row-level security policy for table "launch_tasks"');
  assert.ok(!/row-level|launch_tasks/.test(said), said);
  assert.ok(/nothing was saved/.test(said));
  assert.equal(plainRefusal('Request is not marked paid yet'), 'Request is not marked paid yet');
});
