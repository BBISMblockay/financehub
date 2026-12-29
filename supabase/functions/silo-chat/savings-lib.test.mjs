// Ways to send less with each question (savings-lib.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as S from './savings-lib.mjs';
import { buildConnectionsSection } from './connections-lib.mjs';
import { buildSchemaIndex } from './schema-map-lib.mjs';

test('people get the live set; only an allowed workspace chooses', () => {
  const on = { scenario_bank: 'allowed' };
  assert.deepEqual([...S.LIVE_SAVINGS], ['transcript', 'steady'], 'the live set changed');
  assert.deepEqual([...S.requestSavings(['steady', 'nonsense', 'transcript'], on)], ['transcript', 'steady']);
  for (const meta of [null, undefined, {}, 'allowed', { scenario_bank: 'no' }]) assert.deepEqual([...S.requestSavings(['apps'], meta)], [...S.LIVE_SAVINGS]);
  for (const asked of [undefined, null, 'apps', {}]) assert.deepEqual([...S.requestSavings(asked, on)], [...S.LIVE_SAVINGS]);
});

test('the cache marker sits on the newest user turn, on a copy', () => {
  const msgs = [{ role: 'user', content: 'q' }, { role: 'assistant', content: [{ type: 'tool_use', id: 't' }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'r' }, { type: 'text', text: 'n' }] }];
  const before = JSON.stringify(msgs);
  const out = S.cacheTranscript(msgs);
  assert.equal(JSON.stringify(msgs), before, 'the caller\'s messages changed');
  assert.equal(JSON.stringify(out).split('cache_control').length - 1, 1);
  assert.deepEqual(out[2].content[1], { type: 'text', text: 'n', cache_control: { type: 'ephemeral' } });
  assert.deepEqual(S.cacheTranscript([{ role: 'user', content: 'q' }])[0].content, [{ type: 'text', text: 'q', cache_control: { type: 'ephemeral' } }]);
  for (const left of [[], [{ role: 'user', content: ' ' }], [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }]]) assert.equal(S.cacheTranscript(left), left);
});

const tool = (name) => ({ name, description: `Does ${name}`, inputSchema: { type: 'object', properties: { q: { type: 'string', description: 'words to look for' } } } });
const APP = { id: 'a', label: 'Mail', enabled: true, has_token: true, tools: ['search', 'send', 'odd'].map(tool),
  tool_allowlist: ['search', 'send'], write_allowlist: ['send'], last_error: null };

test('the short app list keeps every rule and name, and the detail is one call away', () => {
  const full = buildConnectionsSection([APP]);
  const brief = S.briefConnectionsSection([APP]);
  assert.ok(brief.startsWith(full.split('\n\n### ')[0]), 'the rules above the list differ');
  assert.match(brief, /### Mail\nRead: search\nChanges something, propose only: send/);
  assert.ok(!brief.includes('words to look for'));
  const one = S.describeConnectedTools([APP], 'Mail');
  assert.ok(one.startsWith('### Mail') && full.endsWith(one));
  assert.match(S.describeConnectedTools([APP], 'Nope'), /^Error: no connected system/);
  assert.equal(S.briefConnectionsSection([]), '');
});

test('the names-only index keeps every table and drops only column names', () => {
  const rows = ['orders_v', 'bills_v'].map((n) => ({ relname: n, relkind: 'view', columns: [{ name: `${n}_id`, type: 'uuid' }] }));
  const text = buildSchemaIndex(rows);
  const lean = S.namesOnlyIndex(text);
  assert.ok(text.includes('orders_v_id') && lean.includes('orders_v') && lean.includes('bills_v'), text);
  assert.ok(!lean.includes('orders_v_id') && lean.includes('describe_relations'));
  assert.equal(S.namesOnlyIndex(''), '');
});
