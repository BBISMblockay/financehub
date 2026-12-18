import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { File } from 'node:buffer';
import { paymentDraft, verifyPaymentDraftContext } from '../../v2/beacon-payment-draft.js';

const window = {};
vm.runInNewContext(await readFile(new URL('../../v2/beacon-native-work.js', import.meta.url), 'utf8'), { window });
const work = window.SiloBeaconNativeWork;
test('both live PO phrasings enter the deterministic preview', () => {
  for (const q of [
    "Show me the purchase order draft preview. Don't save or send anything.",
    'Draft a PO from this calculator.',
    "Show me the purchase order draft preview. Don’t save or send anything.",
  ]) assert.equal(work.match(q)?.id, 'purchase_order_draft');
  assert.equal(work.prepare('purchase_order_draft', { purchaseOrder: { quantity: -30 } }).values.quantity, '');
});
test('AP intake remains distinct from existing records and customer invoices', () => {
  for (const q of ['Upload an invoice to Request Manager', 'Add a vendor invoice to Request Manager', 'Start a payment request from this invoice'])
    assert.equal(work.match(q)?.id, 'payment_request_draft');
  for (const q of ['Email a PO', 'Draft a PO and send it', 'Pay this invoice',
    'Show existing POs', 'Attach invoice INV-5 to request 123', 'What is the balance?'])
    assert.equal(work.match(q), null);
  // A customer invoice is money owed TO the company, so it must never reach AP
  // intake -- but since #1838 it has a native draft of its own, and asserting
  // that it matches NOTHING is what left this suite failing from the hour it
  // was written. The boundary under test is which lane it enters, not whether
  // Beacon knows the phrase.
  assert.equal(work.match('Draft a customer invoice')?.id, 'customer_invoice_draft');
});
test('report schedule uses selected report, never a guessed identity', () => {
  const result = work.match('Preview the report schedule', { reportId: 'not-a-report' });
  assert.equal(result?.id, 'report_schedule_preview');
  assert.equal(result.reportId, '');
});
test('AP handoff carries the exact file, unreviewed, without payment or submission fields', () => {
  const pdf = new File(['%PDF-1.7'], 'test-invoice.pdf', { type: 'application/pdf' });
  const read = { suggestion: { currency: 'CAD' } };
  const ids = ['file-id', 'draft-id'];
  const draft = paymentDraft({ vendor_name: 'Test Vendor', amount_due: '12.00', request_type: 'payroll_payment',
    requester_email: 'wrong@example.test', reviewed: true }, pdf, read, 'caller@example.test', () => ids.shift());
  assert.equal(draft.status, 'draft'); assert.equal(draft.reviewed, false);
  assert.equal(draft.files[0].blob, pdf); assert.equal(draft.files[0].id, draft.primaryId);
  assert.equal(draft.fields.vendor_name, 'Test Vendor'); assert.equal(draft.fields.amount_due, '12.00');
  assert.equal(draft.fields.request_type, 'invoice_vendor_payment');
  assert.equal(draft.fields.requester_email, 'caller@example.test');
  assert.equal(draft.suggestion.currency, 'CAD');
  assert.equal(draft.payload, undefined); assert.equal(draft.requestSaved, undefined);
  assert.throws(() => paymentDraft({}, new File(['hi'], 'different.html'), null, ''), /PDF or image/);
});
test('AP handoff rejects different session, company and revoked membership', async () => {
  function db({ current = 'actor', active = 'company', member = 'company', enabled = true } = {}) {
    return {
      auth: { getUser: async () => ({ data: { user: { id: current } } }) },
      from(table) {
        const q = { select: () => q, eq: () => q,
          single: async () => { assert.equal(table, 'profiles'); return { data: { active_company_id: active, is_active: enabled } }; },
          maybeSingle: async () => { assert.equal(table, 'entity_memberships'); return { data: member ? { entity_id: member } : null }; } };
        return q;
      },
    };
  }
  assert.equal((await verifyPaymentDraftContext(db(), 'company', 'actor')).id, 'actor');
  for (const state of [{ current: 'other' }, { active: 'other' }, { member: '' }, { enabled: false }]) {
    await assert.rejects(verifyPaymentDraftContext(db(state), 'company', 'actor'));
  }
});
