'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const row = { inputs: { type: 'object', 'x-silo-edit': true, required: ['body'], 'x-order': ['subject', 'body'],
  'x-target': { find_by: 'subject', show: ['recipient_email', 'bad col'], where: { state: 'draft' }, order: 'updated_at' },
  properties: { body: { type: 'string', title: 'Message', maxLength: 20000 }, subject: { type: 'string', title: 'Subject', maxLength: 300 } } } };

test('the edit form and how to pick the record come from the catalog row', async () => {
  const { editForm } = await import('../../beacon-record-edit.mjs');
  const f = editForm(row);
  assert.deepEqual(f.fields.map(x => x.key), ['subject', 'body']);
  assert.deepEqual(f.target, { find_by: 'subject', show: ['recipient_email'], where: { state: 'draft' }, order: 'updated_at' });
  assert.equal(editForm({ inputs: { ...row.inputs, 'x-silo-edit': false } }), null);
  assert.equal(editForm({ inputs: { ...row.inputs, 'x-target': { find_by: 'a;b' } } }), null);
  assert.equal(editForm({ inputs: { ...row.inputs, properties: { l: { 'x-record': { table: 't', find_by: 'n' } } } } }), null, 'an edit links nothing');
});

test('the named record is picked only when exactly one fits; otherwise the newest', async () => {
  const { editForm, pickTarget } = await import('../../beacon-record-edit.mjs');
  const f = editForm(row);
  const rows = [{ id: 'a', subject: 'Spring collab' }, { id: 'b', subject: 'Partner with us' }, { id: 'c', subject: 'Partner again' }];
  assert.equal(pickTarget(rows, f, '').id, 'a');
  assert.equal(pickTarget(rows, f, 'spring').id, 'a');
  assert.equal(pickTarget(rows, f, 'partner'), null, 'two fit: the person picks');
  assert.equal(pickTarget([], f, ''), null);
});

test('a server edit skill opens the shared edit review; a malformed one opens nothing', () => {
  const window = {};
  vm.runInNewContext(readFileSync(join(__dirname, '../../beacon-native-work.js'), 'utf8'), { window });
  const w = window.SiloBeaconNativeWork;
  const ok = w.fromServerSkill({ id: 'record_edit', values: { capability: 'rewrite_outreach_draft', name: 'Partner', fields: { body: 'Hi.' } } });
  assert.equal(ok.id, 'record_edit');
  assert.equal(ok.values.name, 'Partner');
  assert.equal(ok.values.fields.body, 'Hi.');
  for (const bad of [{ capability: 'X' }, { capability: 'rewrite_outreach_draft', name: 7 }, { capability: 'rewrite_outreach_draft', fields: { body: 1 } },
    { capability: 'rewrite_outreach_draft', id: 'x' }])
    assert.equal(w.fromServerSkill({ id: 'record_edit', values: bad }), null, JSON.stringify(bad));
});
