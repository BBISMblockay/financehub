'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const ID = '22222222-2222-4333-8444-555555555555';
const row = { capability: 'create_marketing_item', label: 'Create a marketing calendar item', inputs: {
  type: 'object', 'x-silo-create': true, required: ['launch', 'item_title'],
  properties: {
    launch: { type: 'string', title: 'Launch', 'x-record': { table: 'launch_calendar', find_by: 'title', column: 'launch_id' } },
    item_title: { type: 'string', title: 'Title', maxLength: 10 },
    channel: { type: 'string', title: 'Type', default: 'email' },
    scheduled_date: { type: 'string', title: 'Date', format: 'date' },
    products: { type: 'string', title: 'Products', enum: ['a', 'b'], 'x-enumLabels': ['Attach later', 'Not known'] },
  } } };

test('the form is read from the catalog row and refuses an undeclared or unsafe one', async () => {
  const { createForm } = await import('../../beacon-record-create.mjs');
  const f = createForm(row);
  assert.deepEqual(f.map(x => [x.key, x.kind, x.required]), [['launch', 'record', true], ['item_title', 'text', true],
    ['channel', 'text', false], ['scheduled_date', 'date', false], ['products', 'choice', false]]);
  assert.deepEqual(f[4].options, [{ value: 'a', label: 'Attach later' }, { value: 'b', label: 'Not known' }]);
  assert.equal(f[2].fallback, 'email');
  assert.equal(createForm({ inputs: { type: 'object', properties: { a: {} } } }), null, 'no x-silo-create, no form');
  assert.equal(createForm({ inputs: { 'x-silo-create': true, properties: { 'a;drop': {} } } }), null);
  assert.equal(createForm({ inputs: { 'x-silo-create': true, properties: { a: { 'x-record': { table: 'x y', find_by: 'n' } } } } }), null);
});

test('Create waits for what is still needed, and sends only declared non-empty values', async () => {
  const { createForm, stillNeeded, createPayload } = await import('../../beacon-record-create.mjs');
  const f = createForm(row);
  assert.deepEqual(stillNeeded(f, {}), ['Launch', 'Title']);
  assert.deepEqual(stillNeeded(f, { launch: 'Spring Drop', item_title: 'Email' }), ['Launch'], 'a linked record must be chosen, not named');
  assert.deepEqual(stillNeeded(f, { launch: ID, item_title: 'x'.repeat(11), scheduled_date: '3/1', products: 'z' }), ['Title', 'Date', 'Products']);
  assert.deepEqual(stillNeeded(f, { launch: ID, item_title: 'Email' }), []);
  assert.deepEqual(createPayload(f, { launch: ID, item_title: ' Email ', channel: '', status: 'live' }), { launch: ID, item_title: 'Email' });
});

test('a server create skill opens the shared review; a malformed one opens nothing', () => {
  const window = {};
  vm.runInNewContext(readFileSync(join(__dirname, '../../beacon-native-work.js'), 'utf8'), { window });
  const w = window.SiloBeaconNativeWork;
  const ok = w.fromServerSkill({ id: 'record_create', values: { capability: 'create_ad_idea', fields: { title: 'Dugout reveal' } } });
  assert.equal(ok.id, 'record_create');
  assert.equal(ok.values.capability, 'create_ad_idea');
  assert.equal(ok.values.fields.title, 'Dugout reveal');
  for (const bad of [{ capability: 'Create Ad' }, { capability: 'create_ad_idea', fields: [] },
    { capability: 'create_ad_idea', fields: { title: 7 } }, { capability: 'create_ad_idea', url: '/x' }])
    assert.equal(w.fromServerSkill({ id: 'record_create', values: bad }), null, JSON.stringify(bad));
  assert.equal(w.fromServerSkill({ id: 'record_create', values: { capability: 'create_ad_idea' }, extra: 1 }), null);
});
