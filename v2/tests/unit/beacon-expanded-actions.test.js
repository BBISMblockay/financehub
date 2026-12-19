'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const base = join(__dirname, '../..');
const window = {};
vm.runInNewContext(readFileSync(join(base, 'beacon-native-work.js'), 'utf8'), { window });
const routes = window.SiloBeaconNativeWork;

test('discrete AP, AR, new PO, and changed existing PO intents do not send or finalize', () => {
  assert.equal(routes.match('Draft a customer invoice. Don’t save or send anything.')?.id, 'customer_invoice_draft');
  assert.equal(routes.match('Draft a PO from this calculator.')?.id, 'purchase_order_draft');
  assert.equal(routes.match('Turn this invoice into a payment request')?.id, 'payment_request_draft');
  const route = routes.match('Update expected arrival on PO-104 to 2027-01-12.');
  assert.equal(route.id, 'po_expected_arrival');
  assert.equal(route.values.poName, 'PO-104');
  assert.equal(route.values.next, '2027-01-12');
  for (const q of ['Send a customer invoice','Create a customer invoice and send it','Finalize this invoice','Approve PO-104','Pay a vendor invoice']) {
    assert.equal(routes.match(q), null);
  }
});

test('reviewed Stripe creation uses native draft action and explicit workspace only', async () => {
  const { createReviewedInvoice, invoiceDraftBody } = await import('../../beacon-customer-invoice.js');
  const form = { customer: 'cus_test', currency: 'usd', dueDays: 14, memo: 'Sample', lines: [{ description: 'Unit', quantity: 2, unit_amount: '7.00' }] };
  assert.equal(invoiceDraftBody(form,'co','attempt').action, 'create_invoice');
  const calls = [];
  const db = {
    auth: { getUser: async () => ({ data: { user: { id: 'actor' } } }) },
    rpc: async name => ({ data: name === 'can_manage_client_invoices' ? true : 'stripe' }),
    from(table) {
      const q = { select: () => q, eq: () => q,
        single: async () => ({ data: { active_company_id: 'co', is_active: true } }),
        maybeSingle: async () => ({ data: table === 'stripe_connect_status_v' ? { charges_enabled: true } :
          table === 'stripe_invoice_customers' ? { stripe_customer_id: 'cus_test' } : { status: 'ambiguous' } }) };
      return q;
    },
    functions: { invoke: async (name, payload) => {
      if (payload.body.action === 'beacon_draft_contract') return { data: { draft_contract: 2, company_entity_id: 'co' } };
      calls.push([name, payload.body]); return { data: { invoice_id: 'ref', stripe_invoice_id: 'in_test' } };
    } },
  };
  const ledger = { storageAvailable: () => true, pending: () => null, formSignature: () => 'signature', begin: () => ({ request_id: 'attempt', durable: true }), clear: () => {} };
  await assert.rejects(createReviewedInvoice({ db, companyId: 'co', userId: 'actor', form, reviewed: false, ledger }));
  await assert.rejects(createReviewedInvoice({ db, companyId: 'other', userId: 'actor', form, reviewed: true, ledger }));
  await assert.rejects(createReviewedInvoice({ db, companyId: 'co', userId: 'actor', form, reviewed: true, ledger: { ...ledger, storageAvailable: () => false } }));
  assert.equal(calls.length, 0);
  const result = await createReviewedInvoice({ db, companyId: 'co', userId: 'actor', form, reviewed: true, ledger });
  assert.equal(result.invoice_id, 'ref');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].expected_company_id, 'co');
  assert.equal(calls[0][1].action, 'create_invoice');
  db.functions.invoke = async () => ({ data: { draft_contract: 2, company_entity_id: 'other' } });
  await assert.rejects(createReviewedInvoice({ db, companyId: 'co', userId: 'actor', form, reviewed: true, ledger }), /No draft was created/);
});

test('PO save: lines checked before a request is spent, one native call, cost may wait', async () => {
  const { saveReviewedPo, poLinesArgs } = await import('../../beacon-po-draft.js');
  const id = 'a2128c45-74a9-46da-9d0e-1dbc69f17bed';
  const p2 = 'b2128c45-74a9-46da-9d0e-1dbc69f17bed';
  const valid = { companyId: id, requestId: id, factoryId: id, lines: [{ productId: id, qty: 24, unitCost: '' }, { productId: p2, qty: 6, unitCost: '4.50' }] };
  assert.throws(() => poLinesArgs({ ...valid, lines: [{ productId: id, qty: -30 }] }));
  assert.throws(() => poLinesArgs({ ...valid, lines: [{ productId: id, qty: 1, unitCost: 'NaN' }] }));
  assert.throws(() => poLinesArgs({ ...valid, lines: [{ productId: id, qty: 1 }, { productId: id, qty: 2 }] }), /appears once/);
  assert.throws(() => poLinesArgs({ ...valid, lines: [] }));
  assert.deepEqual(poLinesArgs(valid).p_lines, [{ product_id: id, quantity: 24 }, { product_id: p2, quantity: 6, unit_cost: 4.5 }]);
  const calls = [];
  const db = { auth: { getUser: async () => ({ data: { user: { id: 'actor' } } }) },
    rpc: async (name, args) => { calls.push([name,args]); return { data: { po_header_id: id, status: 'Draft', lines: 2 } }; } };
  await assert.rejects(saveReviewedPo({ db, userId: 'actor', reviewed: false, ...valid }));
  assert.equal(calls.length, 0);
  assert.equal((await saveReviewedPo({ db, userId: 'actor', reviewed: true, ...valid })).status, 'Draft');
  assert.equal(calls[0][0], 'beacon_save_po_draft_lines');
  assert.equal(calls[0][1].p_request_id, id);
});

test('arrival change is one save that compares the old date; stale result or a switch is not success', async () => {
  const { saveReviewedArrival } = await import('../../beacon-po-arrival.js');
  const calls = [];
  const fake = (answer) => ({
    auth: { getUser: async () => ({ data: { user: { id:'actor' } } }) },
    rpc: async (name, args) => { calls.push([name, args]); return name === 'beacon_save_po_arrival' ? answer : { data: true }; },
    from() {
      const q = { select: () => q, update: () => { throw Error('no direct update'); }, eq: () => q,
        single: async () => ({ data: { active_company_id:'co', is_active:true } }) };
      return q;
    },
  });
  const po = {id:'po-id', company_entity_id:'co', expected_arrival_date:'2027-01-08'};
  await assert.rejects(saveReviewedArrival({ db: fake({ data: null }), companyId:'co', userId:'actor', reviewed: true, po, next:'2027-01-12' }), /changed/);
  assert.deepEqual(calls.find(c => c[0] === 'beacon_save_po_arrival')[1], { p_po:'po-id', p_from:'2027-01-08', p_to:'2027-01-12' });
  await assert.rejects(saveReviewedArrival({ db: fake({ data: null, error: { message: 'This action is turned off for you in this workspace.' } }),
    companyId:'co', userId:'actor', reviewed: true, po, next:'2027-01-12' }), /turned off for you/);
  const ok = await saveReviewedArrival({ db: fake({ data: { id:'po-id', po_name:'PO-1', expected_arrival_date:'2027-01-12' } }),
    companyId:'co', userId:'actor', reviewed: true, po, next:'2027-01-12' });
  assert.equal(ok.expected_arrival_date, '2027-01-12');
});

test('a canvas review names the catalog action its switch closes', () => {
  const window = {};
  vm.runInNewContext(readFileSync(join(__dirname, '../../beacon-native-work.js'), 'utf8'), { window });
  const nw = window.SiloBeaconNativeWork;
  assert.equal(nw.capabilityOf({ id: 'po_expected_arrival' }), 'set_po_arrival');
  assert.equal(nw.capabilityOf({ id: 'launch_archive_review' }), 'archive_launch');
  assert.equal(nw.capabilityOf({ id: 'reviewed_native_field', intent: { id: 'task_due_date' } }), 'field_task_due_date');
});

test('a review whose switch cannot be read does not open', async () => {
  const window = {};
  vm.runInNewContext(readFileSync(join(__dirname, '../../beacon-native-work.js'), 'utf8'), { window });
  const nw = window.SiloBeaconNativeWork;
  const draft = { id: 'po_expected_arrival' };
  assert.equal(await nw.switchedOn({ rpc: async () => ({ data: true }) }, draft), true);
  assert.equal(await nw.switchedOn({ rpc: async () => ({ data: false }) }, draft), false);
  assert.equal(await nw.switchedOn({ rpc: async () => ({ error: { message: 'x' } }) }, draft), false, 'an error is not on');
  assert.equal(await nw.switchedOn({ rpc: async () => { throw Error('down'); } }, draft), false, 'a dropped read is not on');
});

test('source intake finds an existing record first and omits documents already attached', async () => {
  const { triageIntake } = await import('../../beacon-intake-triage.mjs');
  const hash = 'a'.repeat(64);
  const rows = [
    {companyId:'co', kind:'payment_request', id:'ap1', vendor:'Acme', invoiceNumber:'INV-1', attachmentHashes:[hash]},
    {companyId:'co', kind:'purchase_order', id:'po1', poNumber:'PO-104', expectedArrival:'2027-01-08'},
    {companyId:'other', kind:'payment_request', id:'excluded', vendor:'Other', invoiceNumber:'INV-3'},
  ];
  const source = id => ({ connector: 'external-mail', id });
  const docs = [
    {companyId:'co', kind:'vendor_invoice', vendor:'Acme', invoiceNumber:'INV-1', fileHash:hash, source:source('already')},
    {companyId:'co', kind:'po_update', poNumber:'PO-104', expectedArrival:'2027-01-12', source:source('update')},
    {companyId:'co', kind:'vendor_invoice', vendor:'Other', invoiceNumber:'INV-3', source:source('new')},
    {companyId:'co', kind:'vendor_invoice', vendor:'Other', invoiceNumber:'INV-3', source:source('second')},
    {companyId:'other', kind:'vendor_invoice', vendor:'Acme', invoiceNumber:'INV-1', source:source('exclude')},
  ];
  const results = triageIntake('co', docs, rows);
  assert.deepEqual(results.map(x => [x.intent,x.recordId]), [['review_existing','po1'], ['prepare_payment_request',undefined], ['check_other_document',undefined]]);
  assert.deepEqual(results[0].change,{field:'expected_arrival_date',from:'2027-01-08',to:'2027-01-12'});
  assert.equal(triageIntake('co', [docs[1]], [...rows, {...rows[1], id:'po2'}])[0].intent,'disambiguate');
});
