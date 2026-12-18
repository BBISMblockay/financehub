import assert from 'node:assert/strict';
import test from 'node:test';
import { matchBeaconNativeDiscovery as match, readBeaconNativeDiscovery as read } from './beacon-native-discovery.mjs';

const company = '12345678-1234-1234-1234-123456789abc';
function fake({ rows = [], error = null, enabled = true } = {}) {
  const calls = [];
  const q = { then: (resolve) => Promise.resolve({ data: rows, error }).then(resolve) };
  for (const k of ['select', 'eq', 'is', 'order', 'ilike', 'limit']) q[k] = (...args) => (calls.push([k, ...args]), q);
  return { calls, from: (name) => (calls.push(['from', name]), q), rpc: async (name) => (calls.push(['rpc', name]), { data: enabled }) };
}

test('discovery is explicit and does not swallow report execution or connection writes', () => {
  assert.deepEqual(match('Show my saved reports named Returns?'), { kind: 'reports', term: 'Returns' });
  assert.equal(match('Which apps are connected?').kind, 'connections');
  for (const query of ['Run my saved report', 'Connect Gmail', 'Show sales', 'What can you do?', 'Create a report']) assert.equal(match(query), null);
});

test('reports use the native visible view and only reveal bounded metadata', async () => {
  const db = fake({ rows: [{ title: '<Launch>', visibility: 'private', answer: 'DO NOT INCLUDE', queries_run: ['DO NOT INCLUDE'] }] });
  const result = await read(db, match('Find saved reports matching 10%_off'), company);
  assert.deepEqual(result.items, [{ label: '<Launch>', state: 'Private' }]);
  assert.ok(!result.answer.includes('DO NOT INCLUDE'));
  assert.ok(result.answer.includes('\\<Launch\\>'));
  assert.deepEqual(db.calls.slice(0, 5), [
    ['from', 'silo_chat_saved_reports_v'], ['select', 'title,visibility'],
    ['eq', 'company_entity_id', company], ['eq', 'source', 'ask_silo'], ['is', 'archived_at', null],
  ]);
  assert.ok(db.calls.some(([key, col, val]) => key === 'ilike' && col === 'title' && val === '%10\\%\\_off%'));
  assert.deepEqual(db.calls.at(-1), ['limit', 13]);
});

test('connections honor the flag and never read or expose credential material', async () => {
  const db = fake({ rows: [{ label: 'Gmail', enabled: true, has_token: true, needs_reauth: true, auth_token: 'secret', server_url: 'secret' }] });
  const result = await read(db, match('List connected tools'), company);
  assert.deepEqual(result.items, [{ label: 'Gmail', state: 'Sign in again' }]);
  assert.ok(!JSON.stringify(result).includes('secret'));
  assert.deepEqual(db.calls.slice(0, 4), [['rpc', 'silo_actions_enabled'], ['from', 'silo_mcp_connections_v'], ['select', 'label,enabled,needs_reauth,has_token,is_actions_only'], ['eq', 'company_entity_id', company]]);
  const off = fake({ enabled: false });
  assert.equal((await read(off, match('List connected tools'), company)).status, 'disabled');
  assert.deepEqual(off.calls, [['rpc', 'silo_actions_enabled']]);
});

test('missing scope makes no calls and unavailable is distinct from no rows', async () => {
  const db = fake();
  assert.equal(await read(db, match('List saved reports'), ''), null);
  assert.deepEqual(db.calls, []);
  assert.equal((await read(db, match('List saved reports'), company)).status, 'empty');
  assert.equal(await read(fake({ error: { message: 'Unavailable' } }), match('List saved reports'), company), null);
});


test('the native read recognizes the live natural-language report phrasing', () => {
  assert.deepEqual(match('List my saved Ask SILO reports'), {kind:'reports',term:''});
  assert.equal(match('List my saved Ask SILO reports and email them'), null);
});

