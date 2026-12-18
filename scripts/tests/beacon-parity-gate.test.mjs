import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateBeaconParity } from '../lib/beacon-parity-gate.mjs';
const revision = 'a'.repeat(40);
const op = { id:'ar_create_draft', verb:'save', implementation:'canvas' };
const kinds = ['canvas_open','review','no_effect_before_review','record_result','no_duplicate','wrong_company_refused','permission_denied'];
const proof = (kind, more = {}) => ({ operationId:op.id, revision, surface:'beacon', tenant:'test_company', kind, status:'passed', scenarioId:'test-co-proof-1', reference:'#1838/test', ...more });
test('save must verify a native record, review boundary and duplicate retry in deployed Beacon', () => {
  assert.equal(evaluateBeaconParity([op], kinds.map(x => proof(x)), revision)[0].status,'live');
  const missing = evaluateBeaconParity([op], kinds.filter(x=>x!=='record_result').map(x => proof(x)), revision)[0];
  assert.deepEqual(missing.missing,['record_result']);
  assert.equal(missing.status,'unverified');
});
test('old commit, page-only, or unknown raw evidence never counts', () => {
  const rows = [
    ...kinds.map(kind => proof(kind, { revision:'b'.repeat(40) })),
    ...kinds.map(kind => proof(kind, { surface:'native_page' })),
    ...kinds.map(kind => proof(kind, { tenant:'production' })),
    ...kinds.map(kind => proof(kind, { reference:'<raw content>' })),
  ];
  assert.equal(evaluateBeaconParity([op], rows, revision)[0].status,'unverified');
  assert.equal(evaluateBeaconParity([{...op,implementation:'api_only'}], kinds.map(x=>proof(x)),revision)[0].status,'not_wired');
});
test('a verified draft never counts as a sent invoice; a failure blocks green status', () => {
  const send = {...op, verb:'send'};
  assert.equal(evaluateBeaconParity([send], kinds.map(x=>proof(x)),revision)[0].status,'unverified');
  const failed = [...kinds.map(x=>proof(x)), proof('record_result', {status:'failed'})];
  assert.equal(evaluateBeaconParity([op],failed,revision)[0].status,'failed');
});
test('a saved routine is not proof of an enabled and revocable background workflow', () => {
  const watch = {...op, verb:'monitor'};
  const rows = [proof('canvas_open'), proof('schedule_result')];
  assert.equal(evaluateBeaconParity([watch],rows,revision)[0].status,'unverified');
  rows.push(proof('background_receipt'), proof('revocation_stops'), proof('expiry_stops'), proof('wrong_company_refused'), proof('permission_denied'));
  assert.equal(evaluateBeaconParity([watch],rows,revision)[0].status,'live');
});

test('separate partial scenarios cannot be combined into a synthetic green result', () => {
  const rows = kinds.map((kind, i) => proof(kind, { scenarioId: 'test-scenario-' + (i % 2) }));
  assert.equal(evaluateBeaconParity([op], rows, revision)[0].status, 'unverified');
});
test('planning status is not live proof, and a combined operation is split', async () => {
  const { parityOperationsFromInventory } = await import('../lib/beacon-parity-gate.mjs');
  const rows = parityOperationsFromInventory({schema_version:1, operations:[
    {id:'ap_file', verb:'review', beacon_status:'live_inline_review_verified_test_company'},
    {id:'report_deliver', verb:'schedule/send', beacon_status:'existing_approval_path_requires_access'},
    {id:'transfer_stock', verb:'save', beacon_status:'not_declared', native_status:'not_found_in_audit'},
  ]});
  assert.deepEqual(rows.map(x => [x.id,x.verb]), [
    ['ap_file','prepare'],['report_deliver:schedule','schedule'],['report_deliver:send','send'],['transfer_stock','save']]);
  assert.deepEqual(evaluateBeaconParity(rows, [], revision).map(x=>x.status), ['unverified','not_wired','not_wired','absent']);
});

test('checked-in repo-wide map can emit every proof obligation without silently enabling it', async () => {
  const { readFile } = await import('node:fs/promises');
  const { parityOperationsFromInventory } = await import('../lib/beacon-parity-gate.mjs');
  const catalog = JSON.parse(await readFile(new URL('../../docs/ops/beacon-capability-inventory.json', import.meta.url), 'utf8'));
  const rows = parityOperationsFromInventory(catalog);
  assert(rows.length >= catalog.operations.length);
  assert.equal(new Set(rows.map(x => x.id)).size, rows.length);
  assert.equal(evaluateBeaconParity(rows, [], revision).filter(row => row.status === 'live').length, 0);
});
