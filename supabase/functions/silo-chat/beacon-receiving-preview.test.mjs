import assert from 'node:assert/strict';
import test from 'node:test';
import { matchBeaconReceivingPreview as match, readBeaconReceivingPreview as read } from './beacon-receiving-preview.mjs';

const ID = '12345678-1234-1234-1234-123456789abc';
const native = {
  draft_id: ID, po_name: 'PO-104', state: 'pending',
  totals: { units_receiving: 0 }, notes: 'do not include notes',
  source_url: 'https://secret.invalid', received_by: 'do not include actor',
  lines: [{ sku: 'SKU-1', qty: 0, ordered: 2, source_text: 'do not include source' }],
};
function fake(data, error = null) {
  const calls = [];
  return { calls, rpc: async (...args) => (calls.push(args), { data, error }) };
}

test('explicit receiving read never intercepts confirm, create, or freeform PO changes', () => {
  assert.deepEqual(match('Preview the receiving draft for PO-104?'), { po: '104' });
  assert.deepEqual(match('Open the receipt draft ' + ID), { draftId: ID });
  for (const q of ['Confirm receipt for PO-104', 'Create a receiving draft for PO-104', 'Get PO-104', 'Show receipt draft PO-10 and PO-104']) assert.equal(match(q), null);
});

test('exact native read returns bounded projected preview with zero and no source payload', async () => {
  const db = fake([native, { ...native, draft_id: 'a' + ID.slice(1), po_name: 'PO-1040' }]);
  const res = await read(db, match('Preview receipt draft PO-104'));
  assert.equal(res.status, 'preview');
  assert.deepEqual(res.lines, [{ sku: 'SKU-1', title: '', variant: '', receiving: 0, ordered: 2 }]);
  assert.deepEqual(res.totals, { lines: 1, receiving: 0 });
  assert.ok(res.answer.includes('Nothing was changed'));
  assert.ok(!JSON.stringify(res).includes('do not include'));
  assert.ok(!JSON.stringify(res).includes('secret.invalid'));
  assert.deepEqual(db.calls, [['silo_receiving_pending_drafts']]);
});

test('distinguishes ambiguous, confirmed or absent and failed reads', async () => {
  const req = { po: '104' };
  assert.equal((await read(fake([native, { ...native, draft_id: 'a' + ID.slice(1) }]), req)).status, 'ambiguous');
  assert.equal((await read(fake([{ ...native, state: 'confirmed' }]), req)).status, 'not_found');
  assert.equal(await read(fake([], { message: 'failed' }), req), null);
  const res = await read(fake([{ ...native, lines: Array(30).fill(native.lines[0]) }]), { draftId: ID });
  assert.equal(res.lines.length, 12);
  assert.equal(res.totals.lines, 30);
});
