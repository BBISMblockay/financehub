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
import { handleCallback, sameEndpoint } from './handler.mjs';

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

/** Records every write, so a test can assert that NONE happened.
 *
 *  `insertError` is what Postgres says when the new row collides with one the
 *  person already has, and `existing` is what a read of the connections table
 *  then finds -- the two halves of a sign-in to a vendor already connected by
 *  hand. `filters` records the eq/is calls so a test can prove the candidate
 *  was read with the OWNER the unique index keys on. */
function fakeAdmin({
  state = STATE,
  mayShare = true,
  shareError = null,
  insertError = null,
  existing = [],
  selectError = null,
} = {}) {
  const writes = [];
  const rpcs = [];
  const filters = [];
  return {
    writes,
    rpcs,
    filters,
    rpc: async (name, args) => {
      rpcs.push({ name, args });
      if (name === 'silo_mcp_user_may_share') return { data: mayShare, error: shareError };
      return { data: null, error: null };
    },
    from: (table) => {
      let op = 'select';
      const q = {
        delete: () => q,
        update: (patch) => { op = 'update'; writes.push({ table, op: 'update', patch }); return q; },
        insert: (rowOrRows) => { op = 'insert'; writes.push({ table, op: 'insert', row: rowOrRows }); return q; },
        eq: (column, value) => { filters.push({ table, op: 'eq', column, value }); return q; },
        is: (column, value) => { filters.push({ table, op: 'is', column, value }); return q; },
        gt: () => q,
        select: () => q,
        maybeSingle: async () => (op === 'insert' && insertError
          ? { data: null, error: insertError }
          : { data: { id: 'conn-new' }, error: null }),
        then: (resolve, reject) => Promise.resolve()
          .then(() => {
            if (table === 'silo_mcp_oauth_states') return { data: [state], error: null };
            if (table === 'silo_mcp_connections' && op === 'select') {
              // An error WITH rows beside it: the point is that the error is
              // read, not that the rows happen to be missing.
              return { data: existing, error: selectError };
            }
            return { data: [], error: null };
          })
          .then(resolve, reject),
      };
      return q;
    },
  };
}

const DUPLICATE = {
  message: 'duplicate key value violates unique constraint "silo_mcp_connections_owner_label_unique"',
};

/** The hand-made row the directory sign-in collides with: same workspace,
 *  same person, same name, same vendor -- an address pasted with an API key
 *  before the directory existed. */
const BY_HAND = {
  id: 'conn-by-hand',
  label: 'Orders inbox',
  // The SAME address the catalog carries, which is Blake's real case: the
  // hand-made Resend row and the catalog row both read
  // https://mcp.resend.com/mcp.
  server_url: 'https://mcp.example.com/mcp',
  is_actions_only: false,
};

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

test('an OAuth sign-in clears any header a pasted key was travelling in', async () => {
  // A connection can be made with a key in the vendor's own header and later
  // be signed in to properly. Leaving that header set would send the new
  // bearer token in X-API-Key, on a row the page shows as healthy -- refused
  // every call, with nothing to look at. Found in review.
  const admin = fakeAdmin({ mayShare: true });
  await run(admin);
  const inserted = admin.writes.find((w) => w.table === 'silo_mcp_connections' && w.op === 'insert');
  assert.equal(inserted.row.auth_kind, 'bearer');
  assert.equal(inserted.row.auth_header, null, 'an OAuth token travels the standard way');
});

test('the person is sent back to the page they pressed Sign in on', async () => {
  const chat = fakeAdmin({ state: { ...STATE, is_shared: false, return_page: 'silo-chat' } });
  assert.match((await run(chat)).headers.get('location'), /\/v2\/silo-chat\.html\?/);
  const integrations = fakeAdmin({ state: { ...STATE, is_shared: false, return_page: 'integrations' } });
  assert.match((await run(integrations)).headers.get('location'), /\/v2\/integrations\.html\?/);
});

// ── a vendor connected by hand, now signed in to properly ──────────────────
//
// Measured on the first live press, 2026-12-05: Resend had been connected by
// pasting its address and an API key, the directory sign-in to the same vendor
// completed at Resend's end, and the callback threw the credential away --
// PostgREST answered 409 on silo_mcp_connections_owner_label_unique and the
// person was told "already connected" seconds after signing in.

test('a sign-in to a vendor already connected BY HAND upgrades that row', async () => {
  const admin = fakeAdmin({
    state: { ...STATE, is_shared: false },
    insertError: DUPLICATE,
    existing: [BY_HAND],
  });
  const res = await run(admin);
  assert.match(res.headers.get('location'), /mcp_connected=conn-by-hand/,
    'the person lands on the connection they just signed in to');
  const update = admin.writes.find((w) => w.table === 'silo_mcp_connections' && w.op === 'update');
  assert.ok(update, 'the existing row must receive the credential');
  assert.equal(update.patch.auth_token, 'tok');
  assert.equal(update.patch.oauth_redirect_uri, CALLBACK_URL);
  assert.equal(update.patch.registration_route, 'cimd',
    'and stops being a pasted key, which is the entire point of the directory');
});

test('adopting leaves the tool choices, the enabled flag and the owner alone', async () => {
  const admin = fakeAdmin({
    state: { ...STATE, is_shared: false },
    insertError: DUPLICATE,
    existing: [BY_HAND],
  });
  await run(admin);
  const update = admin.writes.find((w) => w.table === 'silo_mcp_connections' && w.op === 'update');
  for (const key of ['tool_allowlist', 'write_allowlist', 'enabled', 'owner_user_id', 'is_shared']) {
    assert.ok(!(key in update.patch), `adopting must not reconfigure ${key}`);
  }
});

test('a name that matches a DIFFERENT vendor is refused, not repointed', async () => {
  // A label is the person's own word and two servers can wear it. Moving a
  // credential to another vendor's address because the names matched would
  // repoint calls somebody else's work already runs through.
  const admin = fakeAdmin({
    state: { ...STATE, is_shared: false },
    insertError: DUPLICATE,
    existing: [{ ...BY_HAND, server_url: 'https://mcp.somewhere-else.com/mcp' }],
  });
  const res = await run(admin);
  assert.match(res.headers.get('location'), /mcp_error=already_connected/);
  assert.equal(admin.writes.filter((w) => w.table === 'silo_mcp_connections' && w.op === 'update').length, 0);
});

test('a name that matches a different ACCOUNT on the same host is refused too', async () => {
  // Review cycle 1's P1. One vendor can host an endpoint per account, so a
  // shared host says nothing about which account is behind it: adopting
  // across two would move already-enabled calls to the other account with
  // nobody choosing it. The host-only guard this replaces allowed exactly
  // that.
  const admin = fakeAdmin({
    state: { ...STATE, is_shared: false, server_url: 'https://mcp.example.com/account-b/mcp' },
    insertError: DUPLICATE,
    existing: [{ ...BY_HAND, server_url: 'https://mcp.example.com/account-a/mcp' }],
  });
  const res = await run(admin);
  assert.match(res.headers.get('location'), /mcp_error=already_connected/);
  assert.equal(admin.writes.filter((w) => w.table === 'silo_mcp_connections' && w.op === 'update').length, 0);
});

test('only the host case is forgiven, and the path is compared exactly', () => {
  // The host's case is the one thing a URL cannot carry meaning in. Everything
  // else is compared as written: a path can be the account, a query or a
  // fragment can carry a tenant, and a TRAILING SLASH is a different path in
  // HTTP -- review cycle 1 on #1545 caught the first version collapsing it,
  // and a gateway may route /account and /account/ to different resources.
  // No equivalence between paths is built in either, because reading /sse and
  // /mcp as one server is a guess about a vendor's routing, and guessing wrong
  // here moves a credential.
  assert.equal(sameEndpoint('https://MCP.Example.com/mcp', 'https://mcp.example.com/mcp'), true);
  assert.equal(sameEndpoint('https://mcp.example.com/mcp', 'https://mcp.example.com/mcp'), true);
  assert.equal(sameEndpoint('https://mcp.example.com/mcp/', 'https://mcp.example.com/mcp'), false);
  assert.equal(sameEndpoint('https://mcp.example.com/account/', 'https://mcp.example.com/account'), false);
  assert.equal(sameEndpoint('https://mcp.example.com/sse', 'https://mcp.example.com/mcp'), false);
  assert.equal(sameEndpoint('https://mcp.example.com/mcp?tenant=a', 'https://mcp.example.com/mcp?tenant=b'), false);
  assert.equal(sameEndpoint('https://mcp.example.com/mcp#a', 'https://mcp.example.com/mcp#b'), false);
  assert.equal(sameEndpoint('https://mcp.example.com/a/mcp', 'https://mcp.example.com/b/mcp'), false);
  assert.equal(sameEndpoint('http://mcp.example.com/mcp', 'http://mcp.example.com/mcp'), false,
    'a scheme assertSafeUrl would never have allowed matches nothing');
  assert.equal(sameEndpoint(null, 'https://mcp.example.com/mcp'), false);
  assert.equal(sameEndpoint('not a url', 'https://mcp.example.com/mcp'), false);
});

test('an actions-only connection cannot be relaxed by adopting it', async () => {
  // Actions-only exists because SILO holds that vendor's data natively. The
  // flag may be set here and never cleared.
  const admin = fakeAdmin({
    state: { ...STATE, is_shared: false, is_actions_only: false },
    insertError: DUPLICATE,
    existing: [{ ...BY_HAND, is_actions_only: true }],
  });
  await run(admin);
  const update = admin.writes.find((w) => w.table === 'silo_mcp_connections' && w.op === 'update');
  assert.equal(update.patch.is_actions_only, true);
});

test('the candidate is read with the owner the unique index keys on', async () => {
  const mine = fakeAdmin({ state: { ...STATE, is_shared: false }, insertError: DUPLICATE, existing: [BY_HAND] });
  await run(mine);
  assert.ok(mine.filters.some((f) => f.column === 'owner_user_id' && f.op === 'eq' && f.value === 'user-2'),
    'a personal connection is looked for among that person own, never a colleague own');

  const shared = fakeAdmin({ state: { ...STATE, is_shared: true }, insertError: DUPLICATE, existing: [BY_HAND] });
  await run(shared);
  assert.ok(shared.filters.some((f) => f.column === 'owner_user_id' && f.op === 'is' && f.value === null),
    'a shared connection has no owner, and is looked for that way');
});

test('a collision with nothing readable behind it refuses rather than guessing', async () => {
  const admin = fakeAdmin({ state: { ...STATE, is_shared: false }, insertError: DUPLICATE, existing: [] });
  const res = await run(admin);
  assert.match(res.headers.get('location'), /mcp_error=already_connected/);
});

test('a read that ERRORED is not read as nothing to adopt', async () => {
  const admin = fakeAdmin({
    state: { ...STATE, is_shared: false },
    insertError: DUPLICATE,
    existing: [BY_HAND],
    selectError: { message: 'fixture: unreadable' },
  });
  const res = await run(admin);
  assert.match(res.headers.get('location'), /mcp_error=already_connected/);
  assert.equal(admin.writes.filter((w) => w.table === 'silo_mcp_connections' && w.op === 'update').length, 0);
});

test('a save that failed for ANY OTHER reason is still a save failure', async () => {
  const admin = fakeAdmin({
    state: { ...STATE, is_shared: false },
    insertError: { message: 'fixture: disk on fire' },
    existing: [BY_HAND],
  });
  const res = await run(admin);
  assert.match(res.headers.get('location'), /mcp_error=save_failed/,
    'only the unique index means "the same vendor, already connected"');
  assert.equal(admin.writes.filter((w) => w.table === 'silo_mcp_connections' && w.op === 'update').length, 0);
});

// ---- the workspace's own registered application ----------------------------
//
// Found in review of #1654, cycle 1: the start function used to store the
// application before anybody reached the vendor. resolveClient asks the
// authorize endpoint about the client ID only -- the SECRET is first used at
// the token endpoint -- so a mistyped secret became the workspace default and
// every later sign-in inherited it. It is stored here instead, after the
// exchange.

const OFFERED = {
  ...STATE,
  is_shared: false,
  share_client: true,
  catalog_slug: 'gmail',
  registration_route: 'own_client',
  client_id: 'their-app.apps.googleusercontent.com',
  client_secret: 'their-secret',
};

test('an offered application is stored only after the exchange, with the state row’s own values', async () => {
  const admin = fakeAdmin({ state: OFFERED });
  const res = await run(admin);
  assert.equal(res.status, 302);
  const put = admin.rpcs.find((c) => c.name === 'silo_mcp_workspace_client_put');
  assert.ok(put, 'the application is saved at the callback');
  assert.deepEqual(put.args, {
    p_company: 'co-1',
    p_user: 'user-2',
    p_slug: 'gmail',
    p_client_id: 'their-app.apps.googleusercontent.com',
    p_client_secret: 'their-secret',
    p_issuer: 'https://auth.example.com',
    p_redirect_uri: CALLBACK_URL,
  });
  // And the authority is asked again here, where the service role is writing.
  assert.ok(admin.rpcs.some((c) => c.name === 'silo_mcp_user_may_share'));
});

test('the offer is dropped when the person is no longer an admin, and their own connection still lands', async () => {
  const admin = fakeAdmin({ state: OFFERED, mayShare: false });
  const res = await run(admin);
  assert.equal(res.status, 302);
  assert.ok(!admin.rpcs.some((c) => c.name === 'silo_mcp_workspace_client_put'));
  assert.ok(admin.writes.some((w) => w.table === 'silo_mcp_connections' && w.op === 'insert'),
    'the sign-in they came back for is not thrown away with the offer');
});

test('a sign-in with no offer stores no application', async () => {
  const admin = fakeAdmin({ state: { ...OFFERED, share_client: false } });
  await run(admin);
  assert.ok(!admin.rpcs.some((c) => c.name === 'silo_mcp_workspace_client_put'));
});

test('an offer on a client SILO registered itself stores nothing', async () => {
  // Only an application the customer registered is theirs to share.
  const admin = fakeAdmin({ state: { ...OFFERED, registration_route: 'dcr' } });
  await run(admin);
  assert.ok(!admin.rpcs.some((c) => c.name === 'silo_mcp_workspace_client_put'));
});
