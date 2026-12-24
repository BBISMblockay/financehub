'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const rec = { service_kind: 'record_write', inputs: { 'x-silo-record': true, 'x-silo-modes': ['create', 'edit', 'bogus'], required: ['title'],
  'x-order': ['title', 'budget', 'launch_id'], 'x-target': { find_by: 'title', order: 'updated_at' },
  properties: { title: { type: 'string', title: 'Title', maxLength: 50 }, budget: { type: 'number', title: 'Budget' },
    launch_id: { type: 'string', title: 'Launch', 'x-record': { table: 'launch_calendar', find_by: 'title', column: 'launch_id' } } } } };
const call = { service_kind: 'rpc', inputs: { 'x-silo-call': true, required: ['p_ids'],
  properties: { p_ids: { type: 'array', title: 'Ids' }, p_lines: { type: 'object', title: 'Lines' }, p_note: { type: 'string', title: 'Note' } } } };

test('the review form, its modes and how to pick the record come from the catalog row', async () => {
  const { workForm, workKind } = await import('../../beacon-work-review.mjs');
  const f = workForm(rec);
  assert.equal(f.kind, 'record');
  assert.deepEqual(f.modes, ['create', 'edit']);
  assert.deepEqual(f.fields.map((x) => [x.key, x.kind, x.type]), [['title', 'text', 'text'], ['budget', 'text', 'number'], ['launch_id', 'record', 'text']]);
  assert.equal(f.target.find_by, 'title');
  assert.equal(workForm({ ...rec, service_kind: 'rpc' }), null, 'a record form is a record_write row');
  assert.equal(workForm({ ...rec, inputs: { ...rec.inputs, 'x-silo-modes': [] } }), null);
  assert.equal(workKind(call), 'call');
  assert.deepEqual(workForm(call).modes, ['run']);
});

test('what is still needed: required on create only, numbers, lists and lines parse, a record for edit or delete', async () => {
  const { workForm, workNeeds, workPayload } = await import('../../beacon-work-review.mjs');
  const f = workForm(rec);
  assert.deepEqual(workNeeds(f, 'create', { title: '', budget: 'lots' }), ['Title', 'Budget']);
  assert.deepEqual(workNeeds(f, 'create', { title: 'Hats', budget: '250' }), []);
  assert.deepEqual(workNeeds(f, 'edit', { title: '' }, null), ['the record']);
  assert.deepEqual(workNeeds(f, 'edit', { title: '' }, { id: 'x' }), []);
  assert.deepEqual(workNeeds(f, 'delete', {}, null), ['the record']);
  const c = workForm(call);
  assert.deepEqual(workNeeds(c, 'run', { p_ids: '', p_lines: '{bad' }), ['Ids', 'Lines']);
  assert.deepEqual(workPayload(c, { p_ids: 'a, b', p_lines: '[{"sku":"X"}]', p_note: ' ' }), { p_ids: ['a', 'b'], p_lines: [{ sku: 'X' }] });
  assert.deepEqual(workPayload(f, { title: 'Hats', budget: '' }, new Set(['budget'])), { budget: null }, 'an edit clears a field it changed');
});

test('a server action skill opens the shared review; a malformed one opens nothing', () => {
  const window = {};
  vm.runInNewContext(readFileSync(join(__dirname, '../../beacon-native-work.js'), 'utf8'), { window });
  const w = window.SiloBeaconNativeWork;
  const ok = w.fromServerSkill({ id: 'record_work', values: { capability: 'edit_ad_idea', mode: 'delete', name: 'Hats', fields: { title: 'x' } } });
  assert.equal(ok.id, 'record_work');
  assert.deepEqual([ok.values.mode, ok.values.name, ok.values.fields.title], ['delete', 'Hats', 'x']);
  for (const bad of [{ capability: 'X' }, { capability: 'edit_ad_idea', mode: 'drop' }, { capability: 'edit_ad_idea', fields: { title: 1 } },
    { capability: 'edit_ad_idea', id: 'x' }])
    assert.equal(w.fromServerSkill({ id: 'record_work', values: bad }), null, JSON.stringify(bad));
});

test('which actions take a record that is already open, and how', async () => {
  const { takesRecord } = await import('../../beacon-work-review.mjs');
  const pick = (table) => ({ type: 'string', title: 'Record', 'x-record': { table, find_by: 'name', column: 'rec' } });
  const act = (more, required = ['rec'], table = 'bills') => ({ service_ref: 'notes', service_kind: 'record_write', ...more,
    inputs: { type: 'object', required, properties: { rec: pick(table), body: { type: 'string', title: 'Body' } }, 'x-target': { find_by: 'body' }, ...more.inputs } });
  const record = (modes) => ({ inputs: { 'x-silo-record': true, 'x-silo-modes': modes } });
  assert.deepEqual(takesRecord(act({ service_kind: 'edge', inputs: { 'x-silo-edge': true } }), 'bills'), { modes: ['run'], field: 'rec', find_by: 'name' });
  assert.equal(takesRecord(act({ service_kind: 'edge', inputs: { 'x-silo-edge': true } }), 'launches'), null, 'another kind of record');
  assert.equal(takesRecord(act({ service_kind: 'edge', inputs: { 'x-silo-edge': true } }, []), 'bills'), null, 'only mentions one');
  assert.deepEqual(takesRecord(act(record(['create', 'delete'])), 'bills').modes, ['create'], 'a line can be added from it, not picked from under it');
  assert.equal(takesRecord(act(record(['edit'])), 'bills'), null);
  assert.deepEqual(takesRecord(act({ ...record(['create', 'edit', 'delete']), service_ref: 'bills' }), 'bills'), { modes: ['edit', 'delete'], field: null, find_by: 'body' });
  assert.equal(takesRecord(act(record(['create'])), null), null);
});

test('a function that says what it did is quoted; one that does not shows its fields', async () => {
  const { resultLine } = await import('../../beacon-work-review.mjs');
  assert.equal(resultLine({ ok: true, sent_at: '2026-12-24T07:10:54Z', message: ' Sent to BILL with invoice.pdf ' }), 'Sent to BILL with invoice.pdf');
  assert.equal(resultLine({ ok: true, message: ' ' }), 'ok true · message  ');
  assert.equal(resultLine({ ok: true, count: 2 }), 'ok true · count 2');
});
