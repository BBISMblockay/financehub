'use strict';
// The linked-record and target pickers on the canvas reviews: the person
// always picks, a changed search clears the pick, and a slower, older lookup
// never replaces a newer one (Blake's review of #1877, the wrong-launch bug).
const assert = require('node:assert/strict');
const { test } = require('node:test');

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

function fakeDocument() {
  class El {
    constructor(tag) {
      this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.listeners = {};
      this.textContent = ''; this.className = ''; this.hidden = false; this.disabled = false; this.dataset = {}; this._value = '';
      this.ownerDocument = doc;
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
    append(...n) { this.children.push(...n); }
    replaceChildren(...n) { this.children = [...n]; }
    addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
    fire(t) { for (const fn of this.listeners[t] || []) fn({ target: this }); }
    all() { return [this, ...this.children.flatMap((c) => (c.all ? c.all() : []))]; }
    querySelectorAll() { return []; }
  }
  const doc = { createElement: (t) => new El(t) };
  return doc;
}

// A query chain whose lookups resolve only when the test says so.
function fakeDb(row, lookups) {
  return {
    from(table) {
      const q = { table, filters: [] };
      const chain = {
        select() { return chain; }, eq(k, v) { q.filters.push([k, v]); return chain; },
        ilike(k, v) { q.term = v; return chain; }, order() { return chain; }, limit() { return chain; },
        match() { return chain; },
        maybeSingle: async () => ({ data: row, error: null }),
        then(ok, bad) { return new Promise((res) => lookups.push({ q, res })).then(ok, bad); },
      };
      return chain;
    },
    rpc: async () => ({ data: null, error: null }),
  };
}

const tick = () => new Promise((r) => setImmediate(r));
const byLabel = (root, l) => root.all().find((n) => n.attrs['aria-label'] === l);
// The Find button next to a given search box.
const findNear = (root, search) => root.all().find((n) => n.children.includes(search)).children.find((n) => n.tagName === 'BUTTON');

const createRow = { capability: 'create_marketing_item', label: 'Create', inputs: {
  type: 'object', 'x-silo-create': true, required: ['launch'],
  properties: { launch: { type: 'string', title: 'Launch', 'x-record': { table: 'launch_calendar', find_by: 'title', column: 'launch_id' } } } } };

for (const [name, path, mount, extra] of [
  ['create review', '../../beacon-record-create.mjs', 'mountRecordCreate', {}],
  ['shared work review', '../../beacon-work-review.mjs', 'mountWorkReview', { mode: 'create' }],
]) {
  test(`${name}: one fuzzy match is never picked for the person`, async () => {
    const lookups = [];
    const row = name === 'create review' ? createRow
      : { ...createRow, service_kind: 'record_write', service_ref: 'marketing_calendar',
        inputs: { ...createRow.inputs, 'x-silo-record': true, 'x-silo-modes': ['create'], 'x-target': { find_by: 'item_title' } } };
    const doc = fakeDocument(); const root = doc.createElement('div');
    globalThis.crypto ||= require('node:crypto').webcrypto;
    const mod = await import(path);
    await mod[mount](root, { db: fakeDb(row, lookups), companyId: 'co' }, { capability: row.capability, fields: { launch: 'spring' }, ...extra });
    await tick();
    const pick = byLabel(root, 'Launch'); const search = byLabel(root, 'Find launch');
    assert.ok(pick && search, 'the picker rendered');
    findNear(root, search).fire('click'); await tick();
    // The lookup made on opening is older than the click's: answer the click.
    const first = lookups.splice(0);
    first.pop().res({ data: [{ id: A, title: 'Spring Drop' }], error: null }); await tick(); await tick();
    for (const l of first) l.res({ data: [{ id: B, title: 'Spring Two' }], error: null });
    await tick(); await tick();
    assert.deepEqual(pick.options.map((o) => o._value), ['', A], 'an older answer never lands');
    assert.equal(pick.value, '', 'a single fuzzy match stays unpicked');
    pick.value = A; pick.fire('change');
    assert.equal(pick.value, A);

    // Editing the search clears what was picked.
    search.value = 'summer'; search.fire('input');
    assert.equal(pick.value, '', 'search edit clears the pick');

    // Two lookups: the older one answering last is ignored.
    findNear(root, search).fire('click'); await tick();
    search.value = 'fall'; search.fire('input');
    findNear(root, search).fire('click'); await tick();
    const [older, newer] = lookups.splice(0);
    newer.res({ data: [{ id: B, title: 'Fall Drop' }], error: null }); await tick(); await tick();
    older.res({ data: [{ id: A, title: 'Summer Drop' }], error: null }); await tick(); await tick();
    assert.deepEqual(pick.options.map((o) => o._value), ['', B], 'only the newest lookup is shown');
    assert.equal(pick.value, '');
  });
}

test('edit targets: named rows come first and nothing is chosen for the person', async () => {
  const { orderTargets } = await import('../../beacon-record-edit.mjs');
  const form = { target: { find_by: 'subject' } };
  const rows = [{ id: 'a', subject: 'Spring collab' }, { id: 'b', subject: 'Partner with us' }, { id: 'c', subject: 'Partner again' }];
  assert.deepEqual(orderTargets(rows, form, 'partner').map((r) => r.id), ['b', 'c', 'a']);
  assert.deepEqual(orderTargets(rows, form, '').map((r) => r.id), ['a', 'b', 'c']);
});

test('edit and delete: the record is searched in the database by name, never chosen for the person', async () => {
  const lookups = [];
  const row = { capability: 'edit_ad_idea', label: 'Edit', service_kind: 'record_write', service_ref: 'ad_ideas', inputs: {
    type: 'object', 'x-silo-record': true, 'x-silo-modes': ['edit', 'delete'], 'x-target': { find_by: 'title', order: 'updated_at' },
    properties: { title: { type: 'string', title: 'Title' } } } };
  const doc = fakeDocument(); const root = doc.createElement('div');
  globalThis.crypto ||= require('node:crypto').webcrypto;
  const { mountWorkReview } = await import('../../beacon-work-review.mjs');
  const opened = mountWorkReview(root, { db: fakeDb(row, lookups), companyId: 'co' }, { capability: row.capability, mode: 'edit', name: 'old hats' });
  for (let i = 0; i < 5 && !lookups.length; i++) await tick();
  assert.equal(lookups.length, 1);
  assert.equal(lookups[0].q.term, '%old hats%', 'the named record is searched server-side, past the newest 25');
  lookups.shift().res({ data: [{ id: A, title: 'Old hats idea' }], error: null }); await opened; await tick();
  const pick = byLabel(root, 'Record'); const search = byLabel(root, 'Find record');
  assert.deepEqual(pick.options.map((o) => o._value), ['', A]);
  assert.equal(pick.value, '', 'one match is listed, not picked');
  pick.value = A; pick.fire('change');
  const title = root.all().find((n) => n.name === 'title');
  assert.equal(title.disabled, false, 'picked: the fields open');
  search.value = 'new'; search.fire('input');
  assert.equal(pick.value, '');
  assert.equal(title.disabled, true, 'a changed search drops the pick');
});

// "fix that one" on a bill just named listed every bill (practice week, 2026-12-23).
test('a function edit looks up the record that was named, and leaves the pick to the person', async () => {
  const row = { capability: 'edit_payment_request', label: 'Edit', service_kind: 'rpc', service_ref: 'fn', inputs: {
    type: 'object', 'x-silo-call': true, required: ['p_bill_id'], properties: {
      p_bill_id: { type: 'string', title: 'Bill', 'x-record': { table: 'payment_requests', find_by: 'invoice_number' } }, p_amount_due: { type: 'number', title: 'Amount' } } } };
  globalThis.crypto ||= require('node:crypto').webcrypto;
  const { mountWorkReview } = await import('../../beacon-work-review.mjs');
  // `answers` = what each lookup finds, in order; returns what was looked up.
  const open = async (said, answers, find = null) => {
    const lookups = []; const asked = [];
    const doc = fakeDocument(); const root = doc.createElement('div');
    await mountWorkReview(root, { db: fakeDb(row, lookups), companyId: 'co' }, { capability: row.capability, ...said });
    for (const rows of answers) {
      for (let i = 0; i < 5 && !lookups.length; i++) await tick();
      const l = lookups.shift(); asked.push(l.q.term || l.q.filters.find(([k]) => k === 'id')?.[1] || 'all');
      l.res({ data: rows.map((id) => ({ id, invoice_number: 'INV ' + id[0] })), error: null }); await tick(); await tick();
    }
    assert.equal(lookups.length, 0, 'no further lookup');
    if (find) {
      const box = byLabel(root, 'Find bill'); box.value = find; box.fire('input'); findNear(root, box).fire('click'); await tick();
      const { q, res } = lookups.shift(); res({ data: [], error: null }); await tick();
      const more = lookups.splice(0).length;
      assert.ok(q.filters.some(([k]) => k === 'company_entity_id'), 'still inside the company');
      return [q.term || q.filters.find(([k]) => k === 'id')?.[1] || 'all', more];
    }
    const pick = byLabel(root, 'Bill');
    assert.equal(pick.value, '', 'listed, not picked');
    return { asked, listed: pick.options.map((o) => o._value).filter(Boolean), search: byLabel(root, 'Find bill').value };
  };
  assert.deepEqual(await open({ name: 'INV 1' }, [[A]]), { asked: ['%INV 1%'], listed: [A], search: 'INV 1' });
  assert.deepEqual(await open({ name: 'INV', fields: { p_bill_id: A } }, [[A, B]]), { asked: ['%INV%'], listed: [A, B], search: 'INV' }, 'two that fit are both listed');
  assert.deepEqual(await open({ fields: { p_bill_id: A } }, [[A]]), { asked: [A], listed: [A], search: '' }, 'by its id when no name was said');
  assert.deepEqual(await open({ name: 'Vendor', fields: { p_bill_id: A } }, [[], [A]]), { asked: ['%Vendor%', A], listed: [A], search: 'Vendor' });
  assert.deepEqual(await open({ name: 'Vendor' }, [[], [A, B]]), { asked: ['%Vendor%', 'all'], listed: [A, B], search: '' }, 'a name that finds nothing never hides the list');
  assert.deepEqual(await open({ name: A }, [[A]]), { asked: [A], listed: [A], search: '' }, 'an id said as the name is an id');
  assert.deepEqual(await open({}, [[A, B]], B), [B, 1], 'an id typed into Find is an id, then a name');
  assert.deepEqual(await open({ name: A }, [[], [B]]), { asked: [A, '%' + A + '%'], listed: [B], search: '' }, 'an invoice number shaped like an id is still found by name');
  assert.deepEqual(await open({ name: A }, [[], [], [A, B]]), { asked: [A, '%' + A + '%', 'all'], listed: [A, B], search: '' });
  row.inputs.properties.p_bill_id['x-record'].find_by = 'id';
  assert.deepEqual((await open({ name: A }, [[A]])).asked, [A], 'records found only by id');
  assert.deepEqual(await open({}, [[A, B]], B), [B, 0], 'where the id is the name, a miss is a miss, never the whole list');
  row.inputs.properties.p_bill_id['x-record'].find_by = 'invoice_number';
  assert.deepEqual(await open({}, [[A, B]]), { asked: ['all'], listed: [A, B], search: '' });
});
