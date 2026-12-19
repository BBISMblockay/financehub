import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { nativeRecordProposalTool, nativeRecordProposalBody, wantsNativeRecordProposal } from './native-record-proposal.mjs';

const company = '11111111-1111-4111-8111-111111111111';
const caps = [
  { capability: 'set_po_status', noun: 'PO status', active: true, needs_connection: false, record_write: { column: 'po_status' } },
  { capability: 'set_task_stage', noun: 'task stage', active: true, needs_connection: false, record_write: { column: 'stage' } },
  { capability: 'send_po_email', active: true, needs_connection: true },
  { capability: 'create_silo_task', active: true, needs_connection: false },
  { capability: 'set_something_else', active: false, needs_connection: false, record_write: { column: 'status' } },
  { capability: 'invalid/id', active: true, needs_connection: false, record_write: { column: 'status' } }
];
const opts = { enabled: true, beacon: true, question: 'Could you check the open PO for last week and move it to Shipped?', capabilities: caps };
const input = { capability: 'set_po_status', targets: ['PO-114'], value: 'Shipped' };

test('compound Beacon asks discover only live declared operations, not email, create, or an inventory row', () => {
  const tool = nativeRecordProposalTool(opts);
  assert.deepEqual(tool.input_schema.properties.capability.enum, ['set_po_status', 'set_task_stage']);
  assert.equal(nativeRecordProposalTool({ ...opts, beacon: false }), null);
  assert.equal(nativeRecordProposalTool({ ...opts, enabled: false }), null);
  assert.equal(nativeRecordProposalTool({ ...opts, capabilities: [{ capability: 'set_investment_type', active: true, needs_connection: false }] }), null);
  // Wording no longer removes the tool: "move it, but don't email" kept losing it.
  assert.ok(nativeRecordProposalTool({ ...opts, question: "Move PO-114 to Shipped but don't email the factory" }));
  assert.ok(nativeRecordProposalTool({ ...opts, question: 'How would I move that PO?' }));
  assert.equal(wantsNativeRecordProposal('Review this PO without changing status.'), false);
  assert.equal(wantsNativeRecordProposal('can you mark this task as complete?'), true);
});

test('only exact scoped proposal data crosses to typed runner; connection, input overrides and duplicate targets refused', () => {
  const tool = nativeRecordProposalTool(opts);
  assert.deepEqual(nativeRecordProposalBody(tool, input, company), {
    mode: 'draft_native_record', capability: 'set_po_status', target: 'PO-114', targets: ['PO-114'],
    inputs: { value: 'Shipped' }, expected_company: company
  });
  assert.equal(nativeRecordProposalBody(tool, input, 'another company'), null);
  assert.equal(nativeRecordProposalBody(tool, { ...input, capability: 'send_po_email' }, company), null);
  assert.equal(nativeRecordProposalBody(tool, { ...input, connection: 'a mailbox' }, company), null);
  assert.equal(nativeRecordProposalBody(tool, { ...input, targets: ['PO-114', 'po-114'] }, company), null);
  assert.equal(nativeRecordProposalBody(tool, { ...input, value: '  ' }, company), null);
  assert.equal(nativeRecordProposalBody(null, input, company), null);
});

test('backend wiring keeps the existing card and caller RLS gate, not a direct executor', () => {
  const chat = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
  const runner = readFileSync(new URL('../silo-action-run/handler.mjs', import.meta.url), 'utf8');
  const branch = chat.slice(chat.indexOf("} else if (use.name === 'propose_silo_record_change')"), chat.indexOf("} else if (use.name === 'propose_po_email_send')"));
  assert.match(chat, /const WRITE_TOOLS = new Set\(\[[\s\S]*?'propose_silo_record_change'/);
  assert.match(branch, /nativeRecordProposalBody\(nativeProposalTool, use\.input, companyAtStart\.companyId\)/);
  assert.match(branch, /attemptedNativeProposal = true/);
  assert.match(branch, /out\.action\.kind === 'record_write'/);
  assert.doesNotMatch(branch, /\.(?:rpc|insert|update)\(/);
  assert.match(runner, /options\.recordOnly[^\n]+declared\?\.record_write[^\n]+declared\.needs_connection !== false/);
  assert.match(runner, /expectedCompany && record\.company !== expectedCompany/);
  const receiving = chat.slice(chat.indexOf('const receiptRequest = matchBeaconReceivingPreview'), chat.indexOf('const invoiceIntent ='));
  assert.match(receiving, /\.eq\('id', receipt\.draftId\)\.eq\('company_entity_id', companyAtStart\.companyId\)/);
  assert.match(receiving, /current\.companyId !== companyAtStart\.companyId/);
  assert.doesNotMatch(receiving, /\.(?:insert|update|delete)\(/);
  assert.match(runner, /company_entity_id: record\.company,([\s\S]{1,200})capability: declared\.capability/);
});
