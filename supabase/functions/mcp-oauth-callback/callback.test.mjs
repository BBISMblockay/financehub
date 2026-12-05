// mcp-oauth-callback: what happens between the vendor's redirect and the row.
//
// The callback carries NO SILO session -- that is the whole reason it is in
// NO_JWT_FUNCTIONS -- and it writes with the service role. So every piece of
// authority it acts on has to be re-asked here, from the state row, and not
// assumed because the start function checked it minutes ago.
//
// This suite exists for the finding review cycle 1 raised on PR #1540: a
// SHARED connection is the whole workspace's credential, and nothing stopped
// the callback landing one for a person who is not an admin.
//
// Run: node --test supabase/functions/mcp-oauth-callback/callback.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';

import { CALLBACK_URL } from './mcp-oauth-lib.mjs';
import { handleCallback } from './handler.mjs';

const APP = 'https://app.example';
const STATE = {
  nonce: 'n1',
  company_entity_id: 'co-1',
  user_id: 'user-2',
  catalog_slug: 'example',
  label: 'Orders inbox',
  server_url: 'https://mcp.example.com/mcp',
  issuer: 'https://auth.example.com',
  token_endpoint: 'https://auth.example.com/token',
  client_id: 'https://get-silo.com/assets/mcp-client.json',
  client_secret: null,
  scope: null,
  code_verifier: 'v',
  registration_route: 'cimd',
  return_page: 'silo-chat',
  connection_id: null,
  is_shared: true,
  is_actions_only: false,
};

/** Records every write, so a test can assert that NONE happened. */
function fakeAdmin({ state = STATE, mayShare = true, shareError = null } = {}) {
  const writes = [];
  const rpcs = [];
  return {
    writes,
    rpcs,
    rpc: async (name, args) => {
      rpcs.push({ name, args });
      if (name === 'silo_mcp_user_may_share') return { data: mayShare, error: shareError };
      return { data: null, error: null };
    },
    from: (table) => {
      const q = {
        delete: () => q,
        update: (patch) => { writes.push({ table, op: 'update', patch }); return q; },
        insert: (rowOrRows) => { writes.push({ table, op: 'insert', row: rowOrRows }); return q; },
        eq: () => q,
        gt: () => q,
        select: () => q,
        maybeSingle: async () => ({ data: { id: 'conn-new' }, error: null }),
        then: (resolve, reject) => Promise.resolve()
          .then(() => (table === 'silo_mcp_oauth_states' ? { data: [state], error: null } : { data: [], error: null }))
          .then(resolve, reject),
      };
      return q;
    },
  };
}

const fakeFetch = () => async (url) => {
  if (String(url).includes('/token')) {
    return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'tok', expires_in: 3600 }) };
  }
  return { ok: true, status: 200, text: async () => JSON.stringify({ result: { tools: [] } }), headers: new Headers() };
};

const run = (admin) => handleCallback({
  req: new Request(`${APP}/functions/v1/mcp-oauth-callback?code=c&state=n1`),
  env: { SUPABASE_URL: 'https://db.example', SUPABASE_SERVICE_ROLE_KEY: 'k', SILO_APP_URL: APP },
  fetchImpl: fakeFetch(),
  createClient: () => admin,
  now: () => new Date('2026-12-05T00:00:00Z'),
});

test('a shared connection is refused when the person is not an admin, and NOTHING is written', async () => {
  const admin = fakeAdmin({ mayShare: false });
  const res = await run(admin);
  assert.equal(res.status, 302);
  assert.match(res.headers.get('location'), /mcp_error=not_permitted/);
  assert.ok(admin.rpcs.some((r) => r.name === 'silo_mcp_user_may_share'),
    'the authority must be re-asked here, not taken from the state row');
  const connectionWrites = admin.writes.filter((w) => w.table === 'silo_mcp_connections');
  assert.equal(connectionWrites.length, 0,
    'a refused sign-in must not create or re-token the workspace’s connection');
});

test('it asks about the person and the workspace the STATE names', async () => {
  const admin = fakeAdmin({ mayShare: false });
  await run(admin);
  const asked = admin.rpcs.find((r) => r.name === 'silo_mcp_user_may_share');
  assert.deepEqual(asked.args, { p_user: 'user-2', p_company: 'co-1' });
});

test('an unreadable answer refuses too', async () => {
  const admin = fakeAdmin({ mayShare: null, shareError: { message: 'fixture: unreadable' } });
  const res = await run(admin);
  assert.match(res.headers.get('location'), /mcp_error=not_permitted/);
  assert.equal(admin.writes.filter((w) => w.table === 'silo_mcp_connections').length, 0);
});

test('an admin’s shared sign-in lands, with no owner', async () => {
  const admin = fakeAdmin({ mayShare: true });
  const res = await run(admin);
  assert.match(res.headers.get('location'), /mcp_connected=conn-new/);
  const inserted = admin.writes.find((w) => w.table === 'silo_mcp_connections' && w.op === 'insert');
  assert.ok(inserted, 'the connection must be created');
  assert.equal(inserted.row.owner_user_id, null, 'a shared connection belongs to nobody in particular');
  assert.equal(inserted.row.enabled, false, 'and comes up with nothing switched on');
});

test('a connection of one person’s own is not asked about at all', async () => {
  const admin = fakeAdmin({ state: { ...STATE, is_shared: false }, mayShare: false });
  const res = await run(admin);
  assert.match(res.headers.get('location'), /mcp_connected=conn-new/);
  assert.equal(admin.rpcs.filter((r) => r.name === 'silo_mcp_user_may_share').length, 0,
    'sharing is the only thing that needs an admin');
  const inserted = admin.writes.find((w) => w.table === 'silo_mcp_connections' && w.op === 'insert');
  assert.equal(inserted.row.owner_user_id, 'user-2');
});

test('the connection records WHICH redirect its client was registered with', async () => {
  // Without this, a later sign-in reuses a dynamically registered client id
  // and cannot tell whether it was registered against the redirect SILO asks
  // for today. SILO's redirect moved in #1542 -- four vendors refuse one that
  // is not on the client id's host -- and a client bound to the old redirect
  // is rejected by the authorization server before the person reaches a
  // login. Found in review of #1543.
  const admin = fakeAdmin({ mayShare: true });
  await run(admin);
  const inserted = admin.writes.find((w) => w.table === 'silo_mcp_connections' && w.op === 'insert');
  assert.equal(inserted.row.oauth_redirect_uri, CALLBACK_URL);
  assert.equal(new URL(inserted.row.oauth_redirect_uri).host, new URL(STATE.client_id).host,
    'the redirect recorded must be the one on the client id host, which is what the vendor accepted');
});

test('the person is sent back to the page they pressed Sign in on', async () => {
  const chat = fakeAdmin({ state: { ...STATE, is_shared: false, return_page: 'silo-chat' } });
  assert.match((await run(chat)).headers.get('location'), /\/v2\/silo-chat\.html\?/);
  const integrations = fakeAdmin({ state: { ...STATE, is_shared: false, return_page: 'integrations' } });
  assert.match((await run(integrations)).headers.get('location'), /\/v2\/integrations\.html\?/);
});
