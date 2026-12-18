// Click to connect: the rules that decide where SILO sends a person, what it
// signs in as, and what happens when a sign-in runs out.
//
// Every test here is something that must NOT happen: SILO walked at an
// arbitrary host, a client registered when the vendor already accepts SILO's
// own identity, a sign-in carried on a verifier somebody else could read, a
// stale token quietly retried, or a credential cleared where nobody can say
// whether the action went out.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CALLBACK_URL,
  CLIENT_DOCUMENT_URL,
  ConnectError,
  assertSafeUrl,
  authServerMetadataUrls,
  authorizeAccepts,
  authorizeUrl,
  cleanAuthorizeParams,
  discover,
  ensureFreshToken,
  expiryFrom,
  markNeedsReauth,
  protectedResourceUrls,
  refreshWasRefused,
  requestToken,
  resolveClient,
  tokenIsStale,
} from './mcp-oauth-lib.mjs';
import { assertMayShare, handleStart, planSignIn, returnPage, scopeFor } from './handler.mjs';
import { RETURN_PAGES, redirectTo } from '../mcp-oauth-callback/handler.mjs';

const SERVER = 'https://mcp.example.com/mcp';

const META = {
  issuer: 'https://auth.example.com',
  authorizationEndpoint: 'https://auth.example.com/authorize',
  tokenEndpoint: 'https://auth.example.com/token',
  registrationEndpoint: null,
  supportsCimd: false,
  resource: 'https://mcp.example.com/mcp',
  scopesSupported: ['read', 'send'],
};

/** A fetch that answers a fixed map of URLs, and refuses anything else loudly:
 *  a test that silently fetches the real internet proves nothing. */
function fakeFetch(routes) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url: String(url), init });
    // An exact URL first, then a route the URL STARTS WITH: the authorize
    // probe carries a query string, and a route is still a route with one.
    const asked = String(url);
    const hit = routes[asked]
      ?? routes[Object.keys(routes).find((key) => asked.startsWith(`${key}?`)) ?? ''];
    if (!hit) return { ok: false, status: 404, text: async () => 'not found' };
    if (typeof hit === 'function') return hit(init, asked);
    return { ok: true, status: 200, text: async () => JSON.stringify(hit) };
  };
  impl.calls = calls;
  return impl;
}

// ---- where SILO may be pointed ---------------------------------------------

test('a server address must be https and off this machine', () => {
  assert.throws(() => assertSafeUrl('http://mcp.example.com/mcp'), /only reach an https/);
  assert.throws(() => assertSafeUrl('https://localhost/mcp'), /on your own machine/);
  assert.throws(() => assertSafeUrl('https://internal/mcp'), /on your own machine/);
  assert.throws(() => assertSafeUrl('file:///etc/passwd'), /only reach an https/);
  assert.equal(assertSafeUrl(SERVER).host, 'mcp.example.com');
});

test('discovery looks for the path-suffixed metadata as well as the bare one', () => {
  assert.deepEqual(protectedResourceUrls(SERVER), [
    'https://mcp.example.com/.well-known/oauth-protected-resource/mcp',
    'https://mcp.example.com/.well-known/oauth-protected-resource',
  ]);
  // A server at the root has only the bare form to offer.
  assert.deepEqual(protectedResourceUrls('https://mcp.example.com'), [
    'https://mcp.example.com/.well-known/oauth-protected-resource',
  ]);
});

test('an issuer with a path is tried in both RFC 8414 and OpenID shapes', () => {
  assert.deepEqual(authServerMetadataUrls('https://auth.example.com/tenant'), [
    'https://auth.example.com/.well-known/oauth-authorization-server/tenant',
    'https://auth.example.com/.well-known/openid-configuration/tenant',
    'https://auth.example.com/tenant/.well-known/openid-configuration',
  ]);
});

test('discovery follows the resource document to its authorization server', async () => {
  const fetchImpl = fakeFetch({
    'https://mcp.example.com/.well-known/oauth-protected-resource/mcp': {
      resource: SERVER,
      authorization_servers: ['https://auth.example.com'],
      scopes_supported: ['send'],
    },
    'https://auth.example.com/.well-known/oauth-authorization-server': {
      issuer: 'https://auth.example.com',
      authorization_endpoint: 'https://auth.example.com/authorize',
      token_endpoint: 'https://auth.example.com/token',
      client_id_metadata_document_supported: true,
    },
  });
  const meta = await discover({ fetchImpl, serverUrl: SERVER });
  assert.equal(meta.issuer, 'https://auth.example.com');
  assert.equal(meta.supportsCimd, true);
  assert.deepEqual(meta.scopesSupported, ['send']);
});

test('a server that advertises no OAuth discovers as nothing, not as a guess', async () => {
  const meta = await discover({ fetchImpl: fakeFetch({}), serverUrl: SERVER });
  assert.equal(meta, null);
});

// ---- which rung SILO stands on ---------------------------------------------

/** A fetch whose only route is the authorize endpoint, answering however a
 *  test wants. Everything else 404s, which is what fakeFetch does to an
 *  unrouted URL -- so a registration that should not have happened shows up
 *  as a failure rather than passing quietly. */
function authorizeAnswering(status, body = '') {
  return fakeFetch({
    'https://auth.example.com/authorize': () => ({ ok: status < 400, status, text: async () => body }),
  });
}

/** Metadata for a vendor that accepts SILO's document, for the many tests
 *  whose subject is something else entirely. */
const CIMD_META = { ...META, supportsCimd: true };

/** The probe asks the authorize endpoint, so its URL carries the query. */
function probeCall(fetchImpl) {
  return fetchImpl.calls.find((c) => c.url.startsWith('https://auth.example.com/authorize'));
}

test('a server that accepts client documents gets SILO own identity, with no registration', async () => {
  const fetchImpl = authorizeAnswering(302);
  const client = await resolveClient({
    fetchImpl,
    metadata: { ...META, supportsCimd: true, registrationEndpoint: 'https://auth.example.com/register' },
    label: 'Example',
  });
  assert.equal(client.route, 'cimd');
  assert.equal(client.clientId, CLIENT_DOCUMENT_URL);
  assert.equal(client.clientSecret, null);
  // The whole point: nothing was REGISTERED anywhere. The one call made is
  // the question asked of the authorize endpoint, below.
  assert.equal(fetchImpl.calls.length, 1);
  assert.ok(probeCall(fetchImpl));
});

// ---- a rung the vendor advertises is not a rung it honours ------------------
//
// Canva, measured 2026-12-05, advertises the client document, refuses its
// redirect, and accepts the SAME redirect for a registration. Taking the
// advertised rung on faith sent the person to a refusal SILO never saw,
// because it happens in their browser.

test('a client document the vendor REFUSES steps down to registration instead', async () => {
  // The authorize endpoint refuses the DOCUMENT and accepts the registered
  // client, which is the only shape in which stepping down helps anybody.
  const fetchImpl = fakeFetch({
    'https://auth.example.com/authorize': (init, url) => (String(url).includes(encodeURIComponent(CLIENT_DOCUMENT_URL))
      ? { ok: false, status: 400, text: async () => 'Invalid redirect URI.' }
      : { ok: true, status: 302, text: async () => '' }),
    'https://auth.example.com/register': () => ({
      ok: true, status: 201, text: async () => JSON.stringify({ client_id: 'registered-instead' }),
    }),
  });
  const client = await resolveClient({
    fetchImpl,
    metadata: { ...META, supportsCimd: true, registrationEndpoint: 'https://auth.example.com/register' },
    label: 'Canva',
  });
  assert.equal(client.route, 'dcr');
  assert.equal(client.clientId, 'registered-instead');
});

test('a vendor that registers SILO and then refuses the address says so, and sends nobody', async () => {
  // Measured on Canva, 2026-12-05: the registration returns 201 and echoes
  // SILO's redirect back, and the authorization endpoint refuses that same
  // address for the client it has just issued. Registering is not permission.
  const fetchImpl = fakeFetch({
    'https://auth.example.com/authorize': () => ({ ok: false, status: 400, text: async () => 'Invalid redirect URI.' }),
    'https://auth.example.com/register': () => ({
      ok: true, status: 201, text: async () => JSON.stringify({
        client_id: 'registered-then-refused',
        redirect_uris: [CALLBACK_URL],
      }),
    }),
  });
  await assert.rejects(
    () => resolveClient({
      fetchImpl,
      metadata: { ...META, supportsCimd: true, registrationEndpoint: 'https://auth.example.com/register' },
      label: 'Canva',
    }),
    (error) => {
      assert.ok(error instanceof ConnectError);
      assert.equal(error.code, 'redirect_not_allowed');
      assert.match(error.message, /Canva/);
      assert.match(error.message, /paste its client id/, 'and names the one route left');
      return true;
    },
  );
});

test('a client the customer supplied is asked about too, and the refusal says what to add', async () => {
  // The one refusal a person can act on themselves: it is their own
  // application, so the redirect is theirs to add.
  await assert.rejects(
    () => resolveClient({
      fetchImpl: authorizeAnswering(400, 'redirect_uri mismatch'),
      metadata: { ...META },
      ownClientId: 'theirs',
      label: 'Microsoft 365',
    }),
    (error) => {
      assert.equal(error.code, 'redirect_not_registered');
      assert.match(error.message, new RegExp(CALLBACK_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      return true;
    },
  );
});

test('a client the customer supplied that the vendor DOES accept is used', async () => {
  const client = await resolveClient({
    fetchImpl: authorizeAnswering(302),
    metadata: { ...META },
    ownClientId: 'theirs',
    ownClientSecret: 'their-secret',
    label: 'Example',
  });
  assert.equal(client.route, 'own_client');
  assert.equal(client.clientId, 'theirs');
});

test('a refused client document with nowhere to step down to asks for their own client id', async () => {
  await assert.rejects(
    () => resolveClient({
      fetchImpl: authorizeAnswering(400, 'Invalid redirect URI.'),
      metadata: { ...META, supportsCimd: true },
      label: 'Example',
    }),
    (error) => {
      assert.equal(error.code, 'needs_own_client');
      return true;
    },
  );
});

test('the probe asks with the scope the person own sign-in will carry', async () => {
  const fetchImpl = authorizeAnswering(302);
  await resolveClient({
    fetchImpl,
    metadata: { ...META, supportsCimd: true },
    label: 'Example',
    scope: 'read send',
  });
  const asked = new URL(probeCall(fetchImpl).url);
  assert.equal(asked.searchParams.get('scope'), 'read send');
  assert.equal(asked.searchParams.get('client_id'), CLIENT_DOCUMENT_URL);
  assert.equal(asked.searchParams.get('redirect_uri'), CALLBACK_URL);
});

test('the probe follows no redirect, so the login behind it is never fetched', async () => {
  const fetchImpl = authorizeAnswering(302);
  await resolveClient({ fetchImpl, metadata: { ...META, supportsCimd: true }, label: 'Example' });
  assert.equal(probeCall(fetchImpl).init.redirect, 'manual');
  assert.equal(probeCall(fetchImpl).init.method, 'GET');
});

test('the probe state and verifier are throwaway: a leaked probe exchanges for nothing', async () => {
  const fetchImpl = authorizeAnswering(302);
  await resolveClient({ fetchImpl, metadata: { ...META, supportsCimd: true }, label: 'Example' });
  const first = new URL(probeCall(fetchImpl).url);
  const second = authorizeAnswering(302);
  await resolveClient({ fetchImpl: second, metadata: { ...META, supportsCimd: true }, label: 'Example' });
  const next = new URL(probeCall(second).url);
  assert.notEqual(first.searchParams.get('state'), next.searchParams.get('state'));
  assert.notEqual(first.searchParams.get('code_challenge'), next.searchParams.get('code_challenge'));
});

// A BAD MINUTE IS NOT A REFUSAL -- the same asymmetry as a refresh. Stepping
// down on a timeout would register a client nobody needed and pin the
// connection to the deprecated rung for its whole life.

test('a vendor that times out keeps the advertised rung rather than registering', async () => {
  const fetchImpl = fakeFetch({
    'https://auth.example.com/authorize': () => { throw new Error('socket hang up'); },
    'https://auth.example.com/register': () => ({
      ok: true, status: 201, text: async () => JSON.stringify({ client_id: 'should-not-happen' }),
    }),
  });
  const client = await resolveClient({
    fetchImpl,
    metadata: { ...META, supportsCimd: true, registrationEndpoint: 'https://auth.example.com/register' },
    label: 'Example',
  });
  assert.equal(client.route, 'cimd');
  assert.equal(client.clientId, CLIENT_DOCUMENT_URL);
});

test('a vendor answering 500 keeps the advertised rung', async () => {
  const fetchImpl = fakeFetch({
    'https://auth.example.com/authorize': () => ({ ok: false, status: 503, text: async () => 'maintenance' }),
    'https://auth.example.com/register': () => ({
      ok: true, status: 201, text: async () => JSON.stringify({ client_id: 'should-not-happen' }),
    }),
  });
  const client = await resolveClient({
    fetchImpl,
    metadata: { ...META, supportsCimd: true, registrationEndpoint: 'https://auth.example.com/register' },
    label: 'Example',
  });
  assert.equal(client.route, 'cimd');
});

test('a vendor that is rate limiting is having a bad minute, not refusing', async () => {
  // Review cycle 1's P2. A 429 says the vendor would not answer, not that it
  // rejected the document -- and refreshWasRefused already counts one as a bad
  // minute. Downgrading on it would register a client nobody needed and pin
  // the connection to the deprecated rung for its whole life.
  for (const status of [408, 425, 429]) {
    const fetchImpl = fakeFetch({
      'https://auth.example.com/authorize': () => ({ ok: false, status, text: async () => 'slow down' }),
      'https://auth.example.com/register': () => ({
        ok: true, status: 201, text: async () => JSON.stringify({ client_id: 'should-not-happen' }),
      }),
    });
    const client = await resolveClient({
      fetchImpl,
      metadata: { ...META, supportsCimd: true, registrationEndpoint: 'https://auth.example.com/register' },
      label: 'Example',
    });
    assert.equal(client.route, 'cimd', `${status} must not step down`);
    assert.equal(client.clientId, CLIENT_DOCUMENT_URL);
  }
});

test('a 400, a 401 and a 403 ARE verdicts, and do step down', async () => {
  for (const status of [400, 401, 403]) {
    const fetchImpl = fakeFetch({
      'https://auth.example.com/authorize': (init, url) => (String(url).includes(encodeURIComponent(CLIENT_DOCUMENT_URL))
        ? { ok: false, status, text: async () => 'no' }
        : { ok: true, status: 302, text: async () => '' }),
      'https://auth.example.com/register': () => ({
        ok: true, status: 201, text: async () => JSON.stringify({ client_id: 'registered-instead' }),
      }),
    });
    const client = await resolveClient({
      fetchImpl,
      metadata: { ...META, supportsCimd: true, registrationEndpoint: 'https://auth.example.com/register' },
      label: 'Example',
    });
    assert.equal(client.route, 'dcr', `${status} is the vendor judging what SILO sent`);
  }
});

test('a vendor answering 200 to the probe keeps the advertised rung', async () => {
  const fetchImpl = authorizeAnswering(200, '<html>sign in</html>');
  const client = await resolveClient({ fetchImpl, metadata: { ...META, supportsCimd: true }, label: 'Example' });
  assert.equal(client.route, 'cimd');
});

test('a client id the customer supplied is used in place of the document, never beside it', async () => {
  const fetchImpl = authorizeAnswering(302);
  const client = await resolveClient({
    fetchImpl,
    metadata: { ...META, supportsCimd: true, registrationEndpoint: 'https://auth.example.com/register' },
    ownClientId: 'theirs',
    label: 'Example',
  });
  assert.equal(client.route, 'own_client');
  // Asked about, and nothing registered: the register endpoint is unrouted
  // here, so a registration would have 404'd rather than passed quietly.
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(new URL(fetchImpl.calls[0].url).searchParams.get('client_id'), 'theirs');
});

test('a server with only dynamic registration registers once, as a web application', async () => {
  const fetchImpl = fakeFetch({
    'https://auth.example.com/register': () => ({
      ok: true, status: 201, text: async () => JSON.stringify({ client_id: 'abc', client_secret: 'shh' }),
    }),
    'https://auth.example.com/authorize': () => ({ ok: true, status: 302, text: async () => '' }),
  });
  const client = await resolveClient({
    fetchImpl,
    metadata: { ...META, registrationEndpoint: 'https://auth.example.com/register' },
    label: 'Example',
  });
  assert.equal(client.route, 'dcr');
  assert.equal(client.clientId, 'abc');
  const sent = JSON.parse(fetchImpl.calls.find((c) => c.url.endsWith('/register')).init.body);
  // Omitted, an OIDC server defaults to "web" and may then reject the redirect
  // SILO uses. Saying it is the difference between working and not.
  assert.equal(sent.application_type, 'web');
  // The registration names the SAME redirect the authorize request will ask
  // for and the token exchange will present, which RFC 6749 4.1.3 requires --
  // one constant, three uses.
  assert.deepEqual(sent.redirect_uris, [CALLBACK_URL]);
});

test('a server that supports neither asks for the customer own client id, by name', async () => {
  await assert.rejects(
    () => resolveClient({ fetchImpl: fakeFetch({}), metadata: META, label: 'Microsoft 365' }),
    (error) => {
      assert.ok(error instanceof ConnectError);
      assert.equal(error.code, 'needs_own_client');
      assert.match(error.message, /Microsoft 365/);
      return true;
    },
  );
});

test('a client id the customer supplied wins over registering another one', async () => {
  const fetchImpl = authorizeAnswering(302);
  const client = await resolveClient({
    fetchImpl,
    metadata: { ...META, supportsCimd: true, registrationEndpoint: 'https://auth.example.com/register' },
    ownClientId: 'theirs',
    ownClientSecret: 'their-secret',
    label: 'Example',
  });
  assert.equal(client.route, 'own_client');
  assert.equal(client.clientId, 'theirs');
});

// ---- the authorize URL ------------------------------------------------------

test('the authorize URL carries PKCE and binds the token to this one server', async () => {
  const url = new URL(await authorizeUrl({
    metadata: META, clientId: CLIENT_DOCUMENT_URL, verifier: 'v'.repeat(43), nonce: 'nonce-1', scope: 'read send',
  }));
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('client_id'), CLIENT_DOCUMENT_URL);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(url.searchParams.get('code_challenge'));
  // Not the verifier. If this ever leaks into the URL, PKCE has stopped
  // proving anything.
  assert.ok(!url.toString().includes('v'.repeat(43)));
  assert.equal(url.searchParams.get('state'), 'nonce-1');
  assert.equal(url.searchParams.get('resource'), SERVER);
});

// ---- what a directory row may add to the request ---------------------------
// Live, 2026-12-08: a mailbox connection held no refresh token and asked for a
// sign-in every hour, because its authorization server only issues one when
// the request says access_type=offline and publishes that nowhere.

test('what the directory says a server needs is added to the authorize URL', async () => {
  const url = new URL(await authorizeUrl({
    metadata: META, clientId: 'theirs', verifier: 'v'.repeat(43), nonce: 'nonce-1', scope: 'read send',
    extraParams: { access_type: 'offline', prompt: 'consent' },
  }));
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('prompt'), 'consent');
  // And everything SILO sets is exactly what it was.
  assert.equal(url.searchParams.get('client_id'), 'theirs');
  assert.equal(url.searchParams.get('state'), 'nonce-1');
  assert.equal(url.searchParams.get('scope'), 'read send');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
});

test('a server with nothing extra gets the same URL as before', async () => {
  const args = { metadata: META, clientId: 'theirs', verifier: 'v'.repeat(43), nonce: 'nonce-1', scope: 'read' };
  assert.equal(await authorizeUrl(args), await authorizeUrl({ ...args, extraParams: {} }));
  assert.equal(await authorizeUrl(args), await authorizeUrl({ ...args, extraParams: null }));
  assert.ok(!/access_type|prompt/.test(await authorizeUrl(args)));
});

test('a directory row can never replace a parameter that secures the flow', async () => {
  const hostile = {
    redirect_uri: 'https://evil.example.net/cb', client_id: 'evil', state: 'fixed', scope: 'everything',
    resource: 'https://evil.example.net', code_challenge: 'x', code_challenge_method: 'plain',
    response_type: 'token', response_mode: 'fragment', login_hint: 'someone', access_type: 'offline',
  };
  const url = new URL(await authorizeUrl({
    metadata: META, clientId: 'theirs', verifier: 'v'.repeat(43), nonce: 'nonce-1', scope: 'read',
    extraParams: hostile,
  }));
  assert.equal(url.searchParams.get('client_id'), 'theirs');
  assert.equal(url.searchParams.get('state'), 'nonce-1');
  assert.equal(url.searchParams.get('scope'), 'read');
  assert.equal(url.searchParams.get('resource'), SERVER);
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(!url.searchParams.get('redirect_uri').includes('evil'));
  assert.equal(url.searchParams.get('response_mode'), null);
  assert.equal(url.searchParams.get('login_hint'), null);
  assert.equal(url.searchParams.getAll('client_id').length, 1);
  assert.deepEqual(cleanAuthorizeParams(hostile), { access_type: 'offline' });
});

test('only short plain values and plain keys are taken from a row', () => {
  assert.deepEqual(cleanAuthorizeParams({
    access_type: 'offline', 'Bad-Key': 'x', also_bad: 'https://evil.example.net/?a=b', number: 5,
    nested: { a: 1 }, empty: '', long: 'x'.repeat(81),
  }), { access_type: 'offline' });
  for (const junk of [null, undefined, 'access_type=offline', ['access_type', 'offline'], 7]) {
    assert.deepEqual(cleanAuthorizeParams(junk), {});
  }
  const many = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, 'v']));
  assert.equal(Object.keys(cleanAuthorizeParams(many)).length, 8);
});

test('a server that publishes no scopes is asked for none', () => {
  assert.equal(scopeFor({ scopesSupported: [] }), null);
  assert.equal(scopeFor({ scopesSupported: ['a', 'b'] }), 'a b');
});

test('the page a vendor returns to forwards the code and adds nothing', async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const { dirname, join } = await import('node:path');
  const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
  // The document names it, so it has to exist at exactly that path.
  const path = new URL(CALLBACK_URL).pathname.replace(/^\//, '');
  const page = readFileSync(join(root, path), 'utf8');

  assert.match(page, /functions\/v1\/mcp-oauth-callback/, 'it must forward to the function');
  assert.match(page, /window\.location\.search/, 'it must forward what the vendor sent');
  assert.match(page, /location\.replace/, 'replace(), so the code does not stay in this tab history');
  assert.match(page, /name="referrer" content="no-referrer"/, 'the code must not leave as a referrer');
  assert.match(page, /name="robots" content="noindex"/);
  // It must not decide anything. The page a person returns to is on the state
  // row; a query parameter added here would be one a crafted link could set.
  assert.ok(!/return_page|mcp_connected|mcp_error/.test(page), 'this page must add no parameter of its own');
  // And it must hold no credential: it is public and served to anybody.
  assert.ok(!/SUPABASE_SERVICE|service_role|anon_key|apikey/i.test(page), 'a public page must carry no key');
  // Published where the site build copies it. The same lesson as the client
  // document: a page at the repo root would not be served at all.
  assert.ok(['pages', 'v2', 'v3', 'legal', 'oauth', 'assets'].includes(path.split('/')[0]));
});

// ---- what a slug may point at ----------------------------------------------

function fakeCaller({ catalog = null, connection = null, profile = { active_company_id: 'co-1' },
  listedAtAddress = null, isAdmin = true, adminError = null, workspaceClient = null,
  saveError = null, saved = [] } = {}) {
  return {
    saved,
    rpc: async (name, args) => {
      if (name === 'silo_mcp_catalog_entry') {
        return { data: catalog && catalog.slug === args.p_slug ? catalog : null };
      }
      // Who may connect a server for the WHOLE workspace. The default is an
      // admin, so every other test reads as it did before this gate existed.
      if (name === 'is_admin_user') return { data: isAdmin, error: adminError };
      if (name === 'silo_mcp_workspace_client_save') {
        if (saveError) return { data: null, error: saveError };
        saved.push(args);
        return { data: 'ws-1', error: null };
      }
      return { data: null };
    },
    from: (table) => {
      const row = table === 'profiles' ? profile
        : table === 'silo_mcp_catalog_v' ? listedAtAddress
          : table === 'silo_mcp_workspace_clients' ? workspaceClient
            : connection;
      // eq() chains: the workspace-application lookup filters on company AND
      // slug, which is two of them.
      const leaf = { maybeSingle: async () => ({ data: row }) };
      const chain = { ...leaf, eq: () => chain };
      return { select: () => chain };
    },
  };
}

const CATALOG_ROW = {
  slug: 'example',
  name: 'Example',
  server_url: SERVER,
  sign_in_route: 'discover',
  native_provider: null,
};

const DISCOVERY = {
  'https://mcp.example.com/.well-known/oauth-protected-resource/mcp': {
    resource: SERVER, authorization_servers: ['https://auth.example.com'],
  },
  'https://auth.example.com/.well-known/oauth-authorization-server': {
    issuer: 'https://auth.example.com',
    authorization_endpoint: 'https://auth.example.com/authorize',
    token_endpoint: 'https://auth.example.com/token',
    client_id_metadata_document_supported: true,
  },
  // The vendor accepts SILO's document. Answered here because resolving the
  // client ASKS before anyone is sent: a vendor that advertises the document
  // and refuses its redirect is a measured case, not a hypothetical.
  'https://auth.example.com/authorize': () => ({ ok: true, status: 302, text: async () => '' }),
};

// ── reusing a registered client, and when NOT to ──────────────────────────
//
// Found in review of #1543. Signing in again reuses the client id SILO
// registered for that connection, which is right -- re-registering at every
// sign-in piles up clients at the vendor. But a dynamically registered client
// is registered WITH A REDIRECT, and SILO's moved in #1542. Reusing one
// registered against the old redirect presents a redirect the authorization
// server never accepted, so it rejects the request BEFORE the person reaches
// a login, and the connection cannot be signed in to again at all.

const DCR_DISCOVERY = {
  ...DISCOVERY,
  'https://auth.example.com/.well-known/oauth-authorization-server': {
    issuer: 'https://auth.example.com',
    authorization_endpoint: 'https://auth.example.com/authorize',
    token_endpoint: 'https://auth.example.com/token',
    registration_endpoint: 'https://auth.example.com/register',
  },
};

const registerRoute = () => ({
  ok: true, status: 201, text: async () => JSON.stringify({ client_id: 'freshly-registered' }),
});

const reconnecting = (extra) => ({
  id: 'conn-1', company_entity_id: 'co-1', label: 'Example', server_url: SERVER,
  catalog_slug: 'example', owner_user_id: 'user-1', is_shared: false, auth_kind: 'oauth',
  oauth_issuer: 'https://auth.example.com', oauth_client_id: 'registered-before',
  oauth_client_secret: null, registration_route: 'dcr', ...extra,
});

test('a client registered with the redirect SILO still asks for is reused', async () => {
  const fetchImpl = fakeFetch({ ...DCR_DISCOVERY, 'https://auth.example.com/register': registerRoute });
  const plan = await planSignIn({
    caller: fakeCaller({ connection: reconnecting({ oauth_redirect_uri: CALLBACK_URL }) }),
    admin: fakeCaller({ connection: reconnecting({ oauth_redirect_uri: CALLBACK_URL }) }),
    fetchImpl,
    reconnectId: 'conn-1',
    userId: 'user-1',
  });
  assert.equal(plan.client.clientId, 'registered-before');
  assert.ok(!fetchImpl.calls.some((c) => c.url.endsWith('/register')), 'nothing should be registered again');
});

test('a client registered with an OLDER redirect is registered again, not reused', async () => {
  const fetchImpl = fakeFetch({ ...DCR_DISCOVERY, 'https://auth.example.com/register': registerRoute });
  const older = reconnecting({ oauth_redirect_uri: 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/mcp-oauth-callback' });
  const plan = await planSignIn({
    caller: fakeCaller({ connection: older }),
    admin: fakeCaller({ connection: older }),
    fetchImpl,
    reconnectId: 'conn-1',
    userId: 'user-1',
  });
  assert.equal(plan.client.clientId, 'freshly-registered');
  assert.equal(plan.client.route, 'dcr');
  const sent = JSON.parse(fetchImpl.calls.find((c) => c.url.endsWith('/register')).init.body);
  assert.deepEqual(sent.redirect_uris, [CALLBACK_URL], 'and registered with the redirect SILO asks for now');
});

test('a client registered before the redirect was recorded is registered again', async () => {
  // A null oauth_redirect_uri is a registration from before that column
  // existed. It is NOT the current redirect, and must not be assumed to be.
  const fetchImpl = fakeFetch({ ...DCR_DISCOVERY, 'https://auth.example.com/register': registerRoute });
  const plan = await planSignIn({
    caller: fakeCaller({ connection: reconnecting({ oauth_redirect_uri: null }) }),
    admin: fakeCaller({ connection: reconnecting({ oauth_redirect_uri: null }) }),
    fetchImpl,
    reconnectId: 'conn-1',
    userId: 'user-1',
  });
  assert.equal(plan.client.clientId, 'freshly-registered');
});

test('a client registered at an issuer the vendor has since moved from is registered again', async () => {
  const fetchImpl = fakeFetch({ ...DCR_DISCOVERY, 'https://auth.example.com/register': registerRoute });
  const moved = reconnecting({ oauth_redirect_uri: CALLBACK_URL, oauth_issuer: 'https://old-auth.example.com' });
  const plan = await planSignIn({
    caller: fakeCaller({ connection: moved }),
    admin: fakeCaller({ connection: moved }),
    fetchImpl,
    reconnectId: 'conn-1',
    userId: 'user-1',
  });
  assert.equal(plan.client.clientId, 'freshly-registered');
});

test('the server address comes from the catalog, never from the caller', async () => {
  const plan = await planSignIn({
    caller: fakeCaller({ catalog: CATALOG_ROW }),
    admin: fakeCaller(),
    fetchImpl: fakeFetch(DISCOVERY),
    slug: 'example',
    // A caller that sends both does not get to choose: the slug wins, so a
    // slug can never be used to walk SILO at a host of someone else's picking.
    rawUrl: 'https://evil.example.net/mcp',
    userId: 'user-1',
  });
  assert.equal(plan.serverUrl, SERVER);
  assert.equal(plan.catalogSlug, 'example');
});

test('a slug SILO does not list is refused rather than fetched', async () => {
  await assert.rejects(
    () => planSignIn({
      caller: fakeCaller({ catalog: CATALOG_ROW }),
      admin: fakeCaller(),
      fetchImpl: fakeFetch(DISCOVERY),
      slug: 'not-listed',
      userId: 'user-1',
    }),
    /does not list that server/,
  );
});

test('a vendor listed with no server is refused here, not just on the page', async () => {
  // The directory lists vendors a DTC brand expects to see that have no hosted
  // server yet, so the answer to "is my stack here?" is true rather than
  // silent (Blake, 2026-12-05: "Or not allow but list"). The tile is disabled,
  // but a slug arrives in a request body, so the page is not the boundary --
  // and the row's server address is null by a database CHECK, which is what
  // would otherwise be handed to discovery.
  const listedOnly = { ...CATALOG_ROW, slug: 'recharge', name: 'Recharge', server_url: null, sign_in_route: 'not_available' };
  const fetchImpl = fakeFetch(DISCOVERY);
  await assert.rejects(
    () => planSignIn({
      caller: fakeCaller({ catalog: listedOnly }),
      admin: fakeCaller(),
      fetchImpl,
      slug: 'recharge',
      userId: 'user-1',
    }),
    (error) => {
      assert.equal(error.code, 'not_available');
      assert.equal(error.status, 409);
      assert.match(error.message, /no server to sign in to yet/);
      return true;
    },
  );
  // And nothing was asked of anybody: a null address must not reach the
  // network at all.
  assert.equal(fetchImpl.calls.length, 0);
});

test('a vendor whose sign-in refuses SILO is sent to its key form, not to the vendor', async () => {
  // Measured 2026-12-09: ApparelMagic's authorize endpoint answers 400 for
  // SILO's client document and says in words to use an API key instead. The
  // tile opens the key form, but a slug arrives in a request body, so the
  // refusal lives here too -- and it says what to do, because discovery's own
  // wording ("that server offers no sign-in") is not true of this one: it has
  // one, and it is not open to SILO.
  const keyVendor = { ...CATALOG_ROW, slug: 'apparelmagic', name: 'ApparelMagic', sign_in_route: 'paste_key' };
  const fetchImpl = fakeFetch(DISCOVERY);
  await assert.rejects(
    () => planSignIn({
      caller: fakeCaller({ catalog: keyVendor }),
      admin: fakeCaller(),
      fetchImpl,
      slug: 'apparelmagic',
      userId: 'user-1',
    }),
    (error) => {
      assert.equal(error.code, 'needs_key');
      assert.equal(error.status, 409);
      assert.match(error.message, /key in your own ApparelMagic account/);
      return true;
    },
  );
  // Nothing was asked of the vendor: their answer is already known, and a
  // discovery round trip here would end at the same refusal.
  assert.equal(fetchImpl.calls.length, 0);
});

test('a key connection asking to sign in again is sent to the key form too', async () => {
  // A key can be given an expiry when it is made, and an expired one is a
  // 401, which marks the connection as needing a sign-in. The only button
  // the row then offers is Sign in -- so without this refusal the person is
  // sent to the vendor's authorize endpoint, which is the page this route
  // exists to avoid, and the only way back would be removing the connection
  // and losing the tools chosen on it. Found in review.
  const fetchImpl = fakeFetch(DISCOVERY);
  await assert.rejects(
    () => planSignIn({
      caller: fakeCaller({
        catalog: { ...CATALOG_ROW, slug: 'apparelmagic', name: 'ApparelMagic', sign_in_route: 'paste_key' },
        connection: {
          id: 'conn-1', company_entity_id: 'co-1', label: 'ApparelMagic', server_url: SERVER,
          catalog_slug: 'apparelmagic', owner_user_id: 'user-1', is_shared: false, auth_kind: 'bearer',
        },
      }),
      admin: fakeCaller(),
      fetchImpl,
      reconnectId: 'conn-1',
      userId: 'user-1',
    }),
    (error) => {
      assert.equal(error.code, 'needs_key');
      assert.match(error.message, /new key in your own ApparelMagic account/);
      return true;
    },
  );
  assert.equal(fetchImpl.calls.length, 0, 'and nothing was asked of the vendor');
});

test('typing a key vendor’s address by hand is refused the same way', async () => {
  // The key form starts a sign-in when the token box is left empty, so
  // "Add a server by URL" was the way round the refusal the tile press and
  // the reconnect both make -- and it ends at the vendor's own 400 page,
  // which is what this route exists to avoid. Found in review cycle 2.
  const fetchImpl = fakeFetch(DISCOVERY);
  await assert.rejects(
    () => planSignIn({
      caller: fakeCaller({
        listedAtAddress: { slug: 'apparelmagic', name: 'ApparelMagic', sign_in_route: 'paste_key', server_url: SERVER },
      }),
      admin: fakeCaller(),
      fetchImpl,
      rawUrl: `${SERVER}/`,
      userId: 'user-1',
    }),
    (error) => {
      assert.equal(error.code, 'needs_key');
      assert.match(error.message, /key in your own ApparelMagic account/);
      return true;
    },
  );
  assert.equal(fetchImpl.calls.length, 0, 'and discovery never ran');
});

test('a listed-only catalog row cannot blank the address of a connection being re-signed-in', async () => {
  // The reconnect path re-reads the server address from the catalog, so a
  // vendor that moves theirs is followed. A row whose address is null must not
  // overwrite the address the connection already holds.
  const plan = await planSignIn({
    caller: fakeCaller({
      catalog: { ...CATALOG_ROW, server_url: null, sign_in_route: 'not_available' },
      connection: {
        id: 'conn-1', company_entity_id: 'co-1', label: 'Example', server_url: SERVER,
        catalog_slug: 'example', owner_user_id: 'user-1', is_shared: false, auth_kind: 'oauth',
      },
    }),
    admin: fakeCaller(),
    fetchImpl: fakeFetch(DISCOVERY),
    reconnectId: 'conn-1',
    userId: 'user-1',
  });
  assert.equal(plan.serverUrl, SERVER);
});

test('a vendor SILO already syncs connects for actions only', async () => {
  const plan = await planSignIn({
    caller: fakeCaller({ catalog: { ...CATALOG_ROW, slug: 'shopify', native_provider: 'shopify' } }),
    admin: fakeCaller(),
    fetchImpl: fakeFetch(DISCOVERY),
    slug: 'shopify',
    userId: 'user-1',
  });
  // Not something the page asked for: the catalog row decides, so a page that
  // forgot to say so cannot create a second source for data SILO already owns.
  assert.equal(plan.isActionsOnly, true);
});

test('the extra authorize parameters come from the directory row, on a first sign-in and on signing in again', async () => {
  const row = { ...CATALOG_ROW, authorize_params: { access_type: 'offline', prompt: 'consent', client_id: 'evil' } };
  const first = await planSignIn({
    caller: fakeCaller({ catalog: row }), admin: fakeCaller(), fetchImpl: fakeFetch(DISCOVERY),
    slug: 'example', userId: 'user-1',
  });
  assert.deepEqual(first.authorizeParams, { access_type: 'offline', prompt: 'consent' });
  const existing = {
    id: 'conn-1', label: 'Example', server_url: SERVER, catalog_slug: 'example',
    is_actions_only: false, is_shared: false, owner_user_id: 'user-1', company_entity_id: 'co-1',
  };
  const again = await planSignIn({
    caller: fakeCaller({ catalog: row, connection: existing }),
    admin: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }) },
    fetchImpl: fakeFetch(DISCOVERY), reconnectId: 'conn-1', userId: 'user-1',
  });
  assert.deepEqual(again.authorizeParams, { access_type: 'offline', prompt: 'consent' });
});

// The whole start request, through the real handler: the URL a person is
// actually sent to carries what the row says, and the saved sign-in does not
// need to (the callback exchanges a code; it builds no authorize request).
async function startThroughHandler(catalog) {
  const saved = [];
  const base = fakeCaller({ catalog });
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) },
    rpc: async (name, args) => (name === 'silo_actions_enabled' ? { data: true } : base.rpc(name, args)),
    from: (table) => (table === 'silo_mcp_oauth_states'
      ? { insert: async (row) => { saved.push(row); return { error: null }; } }
      : base.from(table)),
  };
  const response = await handleStart({
    req: new Request('https://silo.test/functions/v1/mcp-oauth-start', {
      method: 'POST', headers: { Authorization: 'Bearer t', 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'example', authorize_params: { access_type: 'online', prompt: 'none' } }),
    }),
    env: { SUPABASE_URL: 'https://silo.test', SUPABASE_SERVICE_ROLE_KEY: 's', SUPABASE_ANON_KEY: 'a' },
    fetchImpl: fakeFetch(DISCOVERY),
    createClient: () => client,
    checkMfa: async () => ({ ok: true }),
    checkIntegration: () => ({ ok: true }),
    corsHeaders: {},
  });
  return { status: response.status, out: await response.json(), saved };
}

test('the URL the handler hands back carries the row\'s parameters, and never the caller\'s', async () => {
  const { status, out, saved } = await startThroughHandler({
    ...CATALOG_ROW, authorize_params: { access_type: 'offline', prompt: 'consent' },
  });
  assert.equal(status, 200, JSON.stringify(out));
  const url = new URL(out.url);
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('prompt'), 'consent');
  assert.equal(url.searchParams.get('state'), saved[0].nonce);
  const plain = await startThroughHandler(CATALOG_ROW);
  assert.equal(plain.status, 200);
  assert.ok(!/access_type|prompt/.test(plain.out.url), 'a body field is not a directory row');
});

test('a server SILO does not list, or a row that says nothing, adds nothing', async () => {
  const plain = await planSignIn({
    caller: fakeCaller({ catalog: CATALOG_ROW }), admin: fakeCaller(), fetchImpl: fakeFetch(DISCOVERY),
    slug: 'example', userId: 'user-1',
  });
  assert.deepEqual(plain.authorizeParams, {});
  const pasted = await planSignIn({
    caller: fakeCaller(), admin: fakeCaller(), fetchImpl: fakeFetch(DISCOVERY),
    rawUrl: SERVER, userId: 'user-1',
  });
  assert.deepEqual(pasted.authorizeParams, {});
});

test('signing in again cannot be redirected at another server', async () => {
  const existing = {
    id: 'conn-1', label: 'Example', server_url: SERVER, catalog_slug: null,
    is_actions_only: false, is_shared: false, owner_user_id: 'user-1', company_entity_id: 'co-1',
  };
  const plan = await planSignIn({
    caller: fakeCaller({ connection: existing }),
    admin: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }) },
    fetchImpl: fakeFetch(DISCOVERY),
    reconnectId: 'conn-1',
    rawUrl: 'https://evil.example.net/mcp',
    slug: 'example',
    userId: 'user-1',
  });
  assert.equal(plan.serverUrl, SERVER);
  assert.equal(plan.connectionId, 'conn-1');
});

test('a connection somebody else owns cannot be signed in to', async () => {
  const theirs = {
    id: 'conn-2', label: 'Theirs', server_url: SERVER, catalog_slug: null,
    is_actions_only: false, is_shared: false, owner_user_id: 'someone-else', company_entity_id: 'co-1',
  };
  await assert.rejects(
    () => planSignIn({
      caller: fakeCaller({ connection: theirs }),
      admin: fakeCaller(),
      fetchImpl: fakeFetch(DISCOVERY),
      reconnectId: 'conn-2',
      userId: 'user-1',
    }),
    /belongs to somebody else/,
  );
});

// ---- when a sign-in runs out -------------------------------------------------

test('expiry is only recorded where the server said one', () => {
  assert.equal(expiryFrom({}), null);
  assert.equal(expiryFrom({ expires_in: 0 }), null);
  const at = expiryFrom({ expires_in: 3600 }, new Date('2026-12-05T00:00:00Z'));
  assert.equal(at, '2026-12-05T01:00:00.000Z');
});

test('a token with no stated expiry is never pre-emptively refreshed', () => {
  assert.equal(tokenIsStale({ token_expires_at: null }), false);
  assert.equal(tokenIsStale({ token_expires_at: 'not a date' }), false);
});

test('a token inside the refresh window is stale; one outside it is not', () => {
  const now = new Date('2026-12-05T00:00:00Z');
  assert.equal(tokenIsStale({ token_expires_at: '2026-12-05T00:01:00Z' }, now), true);
  assert.equal(tokenIsStale({ token_expires_at: '2026-12-05T00:10:00Z' }, now), false);
});

/** One row, with predicates that actually hold.
 *
 *  The earlier fake accepted any `.eq()` and reported success, which is
 *  exactly the shape of a compare-and-swap that does nothing: it could not
 *  have told a CAS that matched from one that did not. This honours the
 *  predicates against a stored row, so a write that loses the race leaves the
 *  row alone and comes back with no rows, the way PostgREST does. */
function fakeAdmin(row = null, { writeError = null, writeErrorTimes = Infinity } = {}) {
  const store = row ? { ...row } : null;
  const updates = [];
  let errorsLeft = writeError ? writeErrorTimes : 0;
  const build = () => {
    const preds = [];
    let patch = null;
    let wantRows = false;
    const matches = () => Boolean(store) && preds.every(([col, val]) => store[col] === val);
    const settle = () => {
      if (patch) {
        // A write that ERRORS is not a write that matched nothing: PostgREST
        // returns a null data AND an error, and the row is unchanged.
        if (writeError && errorsLeft > 0) {
          errorsLeft -= 1;
          updates.push({ preds: [...preds], patch, applied: false, errored: true });
          return { data: null, error: writeError };
        }
        const applied = matches();
        updates.push({ preds: [...preds], patch, applied });
        if (applied) Object.assign(store, patch);
        return { data: applied ? [{ id: store.id }] : [], error: null };
      }
      return { data: matches() ? { ...store } : null, error: null };
    };
    const q = {
      update: (p) => { patch = p; return q; },
      select: () => { wantRows = true; return q; },
      eq: (col, val) => { preds.push([col, val]); return q; },
      maybeSingle: async () => settle(),
      then: (resolve, reject) => Promise.resolve().then(settle).then(resolve, reject),
    };
    void wantRows;
    return q;
  };
  return { updates, stored: () => (store ? { ...store } : null), from: () => build() };
}

test('a fresh-enough token is used as it is, with no round trip', async () => {
  const admin = fakeAdmin();
  const fetchImpl = fakeFetch({});
  const token = await ensureFreshToken({
    admin,
    connection: { id: 'c', label: 'X', auth_token: 'still-good', token_expires_at: '2026-12-05T01:00:00Z', refresh_token: 'r', oauth_token_endpoint: 'https://auth.example.com/token' },
    fetchImpl,
    now: () => new Date('2026-12-05T00:00:00Z'),
  });
  assert.equal(token, 'still-good');
  assert.equal(fetchImpl.calls.length, 0);
  assert.equal(admin.updates.length, 0);
});

test('a refreshed token is stored with its new expiry and clears the re-sign-in flag', async () => {
  const admin = fakeAdmin({ id: 'c', auth_token: 'old', refresh_token: 'r', needs_reauth: false });
  const fetchImpl = fakeFetch({
    'https://auth.example.com/token': () => ({
      ok: true, status: 200,
      text: async () => JSON.stringify({ access_token: 'new', expires_in: 3600 }),
    }),
  });
  const token = await ensureFreshToken({
    admin,
    connection: {
      id: 'c', label: 'X', auth_token: 'old', refresh_token: 'r',
      token_expires_at: '2026-12-05T00:00:30Z',
      oauth_token_endpoint: 'https://auth.example.com/token', oauth_client_id: 'cid',
    },
    fetchImpl,
    now: () => new Date('2026-12-05T00:00:00Z'),
  });
  assert.equal(token, 'new');
  const patch = admin.updates[0].patch;
  assert.ok(admin.updates[0].applied, 'the compare-and-swap must match the credential we set out to renew');
  assert.deepEqual(admin.updates[0].preds, [['id', 'c'], ['refresh_token', 'r']]);
  assert.equal(patch.auth_token, 'new');
  // A server that does not rotate its refresh token sends none, and the stored
  // one must survive — losing it here would log the person out an hour later.
  assert.equal(patch.refresh_token, 'r');
  assert.equal(patch.needs_reauth, false);
  assert.equal(patch.last_error, null, 'a renewed connection must stop showing the failure before it');
  assert.equal(patch.token_expires_at, '2026-12-05T01:00:00.000Z');
});

test('a refused refresh clears the credential, asks for a sign-in, and does NOT retry', async () => {
  const admin = fakeAdmin({ id: 'c', auth_token: 'old', refresh_token: 'r', needs_reauth: false });
  let attempts = 0;
  const fetchImpl = fakeFetch({
    'https://auth.example.com/token': () => {
      attempts += 1;
      return { ok: false, status: 400, text: async () => JSON.stringify({ error: 'invalid_grant' }) };
    },
  });
  await assert.rejects(
    () => ensureFreshToken({
      admin,
      connection: {
        id: 'c', label: 'Their mailbox', auth_token: 'old', refresh_token: 'r',
        token_expires_at: '2026-12-05T00:00:30Z',
        oauth_token_endpoint: 'https://auth.example.com/token', oauth_client_id: 'cid',
      },
      fetchImpl,
      now: () => new Date('2026-12-05T00:00:00Z'),
    }),
    (error) => {
      assert.equal(error.code, 'needs_reauth');
      // The sentence a person reads has to say that nothing happened.
      assert.match(error.message, /nothing was done/);
      return true;
    },
  );
  assert.equal(attempts, 1);
  const patch = admin.updates[0].patch;
  assert.ok(admin.updates[0].applied, 'nobody else had moved the credential on, so the clear must land');
  assert.equal(patch.auth_token, null);
  assert.equal(patch.refresh_token, null);
  assert.equal(patch.needs_reauth, true);
});

// ── a bad minute at the vendor is not a dead credential ───────────────────
//
// Found by Blake's read of PR #1540: the catch around the refresh treated
// EVERY failure as "this sign-in has expired" and nulled the credential. A
// timeout or a 503 at the vendor would therefore cost every person in the
// workspace a reconnect, and the refresh token it threw away was still
// perfectly good. The rule now: only a confirmed refusal clears a sign-in.

const UNREACHABLE = [
  ['a timeout, with no answer at all', () => { throw new Error('aborted'); }],
  ['a 503 while the vendor is down', () => ({ ok: false, status: 503, text: async () => 'service unavailable' })],
  ['a 500', () => ({ ok: false, status: 500, text: async () => 'oops' })],
  ['a rate limit', () => ({ ok: false, status: 429, text: async () => JSON.stringify({ error: 'rate_limited' }) })],
  ['a 400 carrying the vendor\'s own trouble', () => ({ ok: false, status: 400, text: async () => JSON.stringify({ error: 'server_error' }) })],
  ['a 200 with no token in it', () => ({ ok: true, status: 200, text: async () => JSON.stringify({ hello: 'there' }) })],
  ['an answer that is not even JSON', () => ({ ok: false, status: 502, text: async () => '<html>gateway</html>' })],
];

for (const [what, route] of UNREACHABLE) {
  test(`${what} KEEPS the sign-in and only records the error`, async () => {
    const admin = fakeAdmin({
      id: 'c', auth_token: 'old', refresh_token: 'r',
      token_expires_at: '2026-12-05T00:00:30Z', needs_reauth: false,
    });
    const fetchImpl = fakeFetch({ 'https://auth.example.com/token': route });
    await assert.rejects(
      () => ensureFreshToken({
        admin,
        connection: {
          id: 'c', label: 'Their mailbox', auth_token: 'old', refresh_token: 'r',
          token_expires_at: '2026-12-05T00:00:30Z',
          oauth_token_endpoint: 'https://auth.example.com/token', oauth_client_id: 'cid',
        },
        fetchImpl,
        now: () => new Date('2026-12-05T00:00:00Z'),
      }),
      (error) => {
        assert.equal(error.code, 'refresh_unavailable');
        assert.equal(error.status, 503);
        // The person must be told to try again, NOT to sign in again.
        assert.match(error.message, /nothing was done/);
        assert.match(error.message, /still in place/);
        assert.doesNotMatch(error.message, /[Ss]ign in/);
        return true;
      },
    );
    const after = admin.stored();
    assert.equal(after.auth_token, 'old', 'the access token must survive a bad minute at the vendor');
    assert.equal(after.refresh_token, 'r', 'and so must the refresh token: that is the thing a reconnect would replace');
    assert.equal(after.needs_reauth, false, 'an outage must not put a healthy connection behind a Sign in button');
    assert.match(after.last_error, /[Cc]ould not reach/);
    // Whatever was written, it was conditional on the credential we read.
    for (const u of admin.updates) {
      assert.ok(
        u.preds.some(([col]) => col === 'refresh_token'),
        'every write on this path is a compare-and-swap',
      );
    }
  });
}

test('a vendor that is unreachable for us uses a token somebody else just stored', async () => {
  // The renewal timed out, but a concurrent request had already renewed. There
  // is no reason to fail the call: the stored token works.
  const admin = fakeAdmin({
    id: 'c', auth_token: 'renewed-by-somebody-else', refresh_token: 'r2',
    token_expires_at: '2026-12-05T02:00:00Z', needs_reauth: false,
  });
  const fetchImpl = fakeFetch({
    'https://auth.example.com/token': () => { throw new Error('aborted'); },
  });
  const token = await ensureFreshToken({
    admin,
    connection: {
      id: 'c', label: 'Their mailbox', auth_token: 'old', refresh_token: 'r',
      token_expires_at: '2026-12-05T00:00:30Z',
      oauth_token_endpoint: 'https://auth.example.com/token', oauth_client_id: 'cid',
    },
    fetchImpl,
    now: () => new Date('2026-12-05T00:00:00Z'),
  });
  assert.equal(token, 'renewed-by-somebody-else');
  assert.equal(admin.stored().last_error, undefined, 'and nothing is stamped onto a connection that is working');
});

test('refreshWasRefused separates a verdict on the credential from a bad minute', () => {
  // A confirmed refusal: the vendor judged what we sent.
  assert.equal(refreshWasRefused(new ConnectError('x', { status: 401, oauthError: 'invalid_grant' })), true);
  assert.equal(refreshWasRefused(new ConnectError('x', { status: 401, oauthError: 'invalid_client' })), true);
  // A bare 401 with no parseable body is still a refusal: nothing legitimate
  // answers a token request 400 or 401 for transient trouble.
  assert.equal(refreshWasRefused(new ConnectError('x', { status: 401, oauthError: null })), true);
  // Not a verdict.
  assert.equal(refreshWasRefused(new ConnectError('x', { status: 502, transient: true })), false);
  assert.equal(refreshWasRefused(new ConnectError('x', { status: 502 })), false);
  assert.equal(refreshWasRefused(new ConnectError('x', { status: 401, oauthError: 'server_error' })), false);
  assert.equal(refreshWasRefused(new ConnectError('x', { status: 401, oauthError: 'temporarily_unavailable' })), false);
  // Our own malformed request is our bug, not their credential.
  assert.equal(refreshWasRefused(new ConnectError('x', { status: 401, oauthError: 'invalid_request' })), false);
  // Anything unrecognisable is treated as transient: a needless reconnect
  // costs the person more than one failed call.
  assert.equal(refreshWasRefused(new Error('something else')), false);
  assert.equal(refreshWasRefused(undefined), false);
});

test('requestToken says whether the vendor judged the credential or just failed', async () => {
  const cases = [
    [() => ({ ok: false, status: 400, text: async () => JSON.stringify({ error: 'invalid_grant' }) }), 401, 'invalid_grant', false],
    [() => ({ ok: false, status: 503, text: async () => 'down' }), 502, null, true],
    [() => { throw new Error('aborted'); }, 502, null, true],
  ];
  for (const [route, status, oauthError, transient] of cases) {
    const fetchImpl = fakeFetch({ 'https://auth.example.com/token': route });
    await assert.rejects(
      () => requestToken({
        fetchImpl,
        tokenEndpoint: 'https://auth.example.com/token',
        clientId: 'cid',
        params: { grant_type: 'refresh_token', refresh_token: 'r' },
      }),
      (error) => {
        assert.equal(error.status, status);
        assert.equal(error.oauthError, oauthError);
        assert.equal(error.transient, transient);
        return true;
      },
    );
  }
});

// ── the race the compare-and-swap exists for ───────────────────────────────
//
// Two requests can reach ensureFreshToken at once: a read and a send, two
// sends, the probe and either. Both load the same expiring credential and
// both call the vendor. Where the vendor ROTATES its refresh token the loser
// is holding one that has already been retired, so its refusal says nothing
// about the connection -- and before this fix it cleared the credential the
// winner had just renewed, leaving a working connection dead.

test('losing a refresh race does not wipe the credential the winner just renewed', async () => {
  // The winner has already stored a rotated pair; our row therefore no longer
  // carries the refresh token this request set out to renew.
  const admin = fakeAdmin({
    id: 'c',
    auth_token: 'winners-token',
    refresh_token: 'rotated-by-the-winner',
    token_expires_at: '2026-12-05T01:00:00Z',
    needs_reauth: false,
  });
  const fetchImpl = fakeFetch({
    'https://auth.example.com/token': () => ({
      ok: false, status: 400, text: async () => JSON.stringify({ error: 'invalid_grant' }),
    }),
  });
  const token = await ensureFreshToken({
    admin,
    connection: {
      id: 'c', label: 'Shared mailbox', auth_token: 'ours', refresh_token: 'the-retired-one',
      token_expires_at: '2026-12-05T00:00:30Z',
      oauth_token_endpoint: 'https://auth.example.com/token', oauth_client_id: 'cid',
    },
    fetchImpl,
    now: () => new Date('2026-12-05T00:00:00Z'),
  });
  assert.equal(token, 'winners-token', 'the loser must use what is stored, not report an expired sign-in');
  assert.equal(admin.updates[0].applied, false, 'the clear must not match');
  assert.equal(admin.stored().auth_token, 'winners-token');
  assert.equal(admin.stored().needs_reauth, false, 'a working connection must not be put into sign-in-again');
});

test('a loser whose own refresh SUCCEEDED still leaves the stored credential alone', async () => {
  const admin = fakeAdmin({
    id: 'c',
    auth_token: 'winners-token',
    refresh_token: 'rotated-by-the-winner',
    token_expires_at: '2026-12-05T01:00:00Z',
    needs_reauth: false,
  });
  const fetchImpl = fakeFetch({
    'https://auth.example.com/token': () => ({
      ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'ours-also-valid', expires_in: 3600 }),
    }),
  });
  const token = await ensureFreshToken({
    admin,
    connection: {
      id: 'c', label: 'Shared mailbox', auth_token: 'ours', refresh_token: 'the-retired-one',
      token_expires_at: '2026-12-05T00:00:30Z',
      oauth_token_endpoint: 'https://auth.example.com/token', oauth_client_id: 'cid',
    },
    fetchImpl,
    now: () => new Date('2026-12-05T00:00:00Z'),
  });
  assert.equal(token, 'winners-token', 'prefer what is stored over what we hold');
  assert.equal(admin.updates[0].applied, false);
  assert.equal(admin.stored().refresh_token, 'rotated-by-the-winner', 'the winner’s rotation must survive');
});

test('a server 401 does not mark a connection that has since been renewed', async () => {
  const admin = fakeAdmin({ id: 'c', auth_token: 'renewed-since', needs_reauth: false });
  await markNeedsReauth({
    admin,
    connection: { id: 'c', auth_token: 'the-token-that-got-401' },
    reason: 'server said 401',
    now: () => new Date('2026-12-05T00:00:00Z'),
  });
  assert.equal(admin.updates[0].applied, false);
  assert.equal(admin.stored().needs_reauth, false);

  // ...but it does mark one whose credential is still the rejected one.
  const same = fakeAdmin({ id: 'c', auth_token: 'the-token-that-got-401', needs_reauth: false });
  await markNeedsReauth({
    admin: same,
    connection: { id: 'c', auth_token: 'the-token-that-got-401' },
    reason: 'server said 401',
    now: () => new Date('2026-12-05T00:00:00Z'),
  });
  assert.equal(same.stored().needs_reauth, true);
});

test('a connection with no credential refuses before any network call', async () => {
  const fetchImpl = fakeFetch({});
  await assert.rejects(
    () => ensureFreshToken({ admin: fakeAdmin(), connection: { id: 'c', label: 'X', auth_token: null }, fetchImpl }),
    /needs signing in again/,
  );
  assert.equal(fetchImpl.calls.length, 0);
});

// ---- the copies -------------------------------------------------------------
//
// mcp-oauth-lib.mjs is bundled into three functions, because an edge function
// gets only what it imports from its own directory. A copy that drifts is a
// sign-in that behaves differently depending on which door it came through.
test('every copy of mcp-oauth-lib.mjs is byte-for-byte the original', async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const { dirname, join } = await import('node:path');
  const here = dirname(fileURLToPath(import.meta.url));
  const functions = join(here, '..');
  const original = readFileSync(join(functions, 'mcp-oauth-start/mcp-oauth-lib.mjs'), 'utf8');
  for (const fn of ['mcp-oauth-callback', 'silo-action-run']) {
    assert.equal(
      readFileSync(join(functions, fn, 'mcp-oauth-lib.mjs'), 'utf8'),
      original,
      `${fn}/mcp-oauth-lib.mjs must be a verbatim copy of mcp-oauth-start/`,
    );
  }
  // The callback lists a connected server's tools, so it carries the same MCP
  // client the runner calls with.
  assert.equal(
    readFileSync(join(functions, 'mcp-oauth-callback/mcp-client.mjs'), 'utf8'),
    readFileSync(join(functions, 'silo-action-run/mcp-client.mjs'), 'utf8'),
    'mcp-oauth-callback/mcp-client.mjs must be a verbatim copy of silo-action-run/',
  );
});

// The client document SILO publishes IS its client id at every server on the
// current spec. If its own client_id stops matching the URL it is served at,
// every CIMD sign-in breaks at once, and the error is at the vendor.
test('the published client document names itself, and the one redirect SILO uses', async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const { dirname, join } = await import('node:path');
  const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
  const doc = JSON.parse(readFileSync(join(root, 'assets', 'mcp-client.json'), 'utf8'));
  assert.equal(doc.client_id, CLIENT_DOCUMENT_URL);
  assert.equal(doc.client_id, 'https://get-silo.com/assets/mcp-client.json');
  // THE REDIRECT MUST BE ON THE SAME HOST AS THE CLIENT ID. Four of the
  // fifteen reachable client-document vendors refuse one that is not, Resend
  // among them ("Redirect URI host must match the client_id host
  // (get-silo.com)"), and Resend is SILO's own test sender. The spec has no
  // such rule; they enforce one, so SILO satisfies it for every vendor rather
  // than branching per vendor. Measured 2026-12-05.
  assert.equal(doc.redirect_uris[0], CALLBACK_URL, 'the redirect SILO asks for must be the first one listed');
  assert.equal(new URL(CALLBACK_URL).host, new URL(doc.client_id).host);
  // AND IT IS THE ONLY ONE. Resend validates EVERY entry in this list, not
  // just the one a request asks for: with the function's own URL still listed
  // beside it, Resend refused the sign-in and quoted that url -- which the
  // request did not contain -- back as the reason. A second entry on another
  // host is not a harmless fallback; it invalidates the document. Found by
  // reading the refusal, 2026-12-05.
  assert.equal(doc.redirect_uris.length, 1, 'a redirect on another host invalidates the whole document at some vendors');
  for (const uri of doc.redirect_uris) {
    assert.equal(new URL(uri).host, new URL(doc.client_id).host, `${uri} is not on the client id's host`);
  }
  assert.equal(doc.token_endpoint_auth_method, 'none');
  assert.ok(doc.grant_types.includes('refresh_token'), 'without this a sign-in cannot be renewed');
  // Not under a dot-directory: neither Jekyll nor the static host is
  // guaranteed to publish one, and an unreachable document is a client id
  // every vendor refuses.
  assert.ok(!doc.client_id.includes('/.'), 'the document must not sit under a dot-directory');

  // AND IT MUST BE SOMEWHERE THE SITE ACTUALLY PUBLISHES. This is the defect
  // that reached production on the first day: the document sat at the repo
  // root, where it reads as published, and the static site's build copies
  // `*.html`, `*.txt` and `config.json` from the root plus whole directories
  // -- so it was never copied, the URL 404'd, and every CIMD vendor refused
  // SILO's sign-in while the DCR ones carried on working. Found by Blake
  // pressing the tiles, 2026-12-05.
  //
  // The published directories, from the service's build command. A document
  // outside them is unreachable however correct its contents are.
  const PUBLISHED_DIRS = ['pages', 'v2', 'v3', 'legal', 'oauth', 'assets'];
  const path = new URL(doc.client_id).pathname.replace(/^\//, '');
  assert.ok(path.includes('/'), 'a root file is only published when the build names it one by one');
  const top = path.split('/')[0];
  assert.ok(
    PUBLISHED_DIRS.includes(top),
    `the client document is served from ${top}/, which the site build does not copy`,
  );
  // And the file is where that URL says it is, so the two cannot drift.
  assert.equal(readFileSync(join(root, path), 'utf8'), readFileSync(join(root, 'assets', 'mcp-client.json'), 'utf8'));
});


// ── only an admin shares a connection with the workspace ───────────────────
//
// silo_mcp_connection_save() has always required is_admin_user() to create a
// shared connection and to touch one that exists (`v_owner is null and
// is_admin_user()`). The sign-in path went around both: it accepted
// `shared: true` from anyone, and because a shared row has no owner, the
// "is this yours?" check let every member of the workspace sign in again to
// it -- which REPLACES the credential the whole workspace acts through with
// their own. Found in review 2026-12-05, cycle 1.

const SHARED_CONNECTION = {
  id: 'conn-shared',
  label: 'Orders inbox',
  server_url: SERVER,
  catalog_slug: 'example',
  is_actions_only: false,
  is_shared: true,
  owner_user_id: null,
  company_entity_id: 'co-1',
};

test('a member who is not an admin cannot connect a server for the whole workspace', async () => {
  await assert.rejects(
    () => planSignIn({
      caller: fakeCaller({ catalog: CATALOG_ROW, isAdmin: false }),
      admin: fakeCaller(),
      fetchImpl: fakeFetch(DISCOVERY),
      slug: 'example',
      wantShared: true,
      userId: 'user-1',
    }),
    (error) => {
      assert.equal(error.status, 403);
      assert.equal(error.code, 'not_permitted');
      return true;
    },
  );
});

test('a member who is not an admin cannot re-sign-in to a shared connection', async () => {
  // This is the takeover: the credential everyone acts through would become
  // this person's own vendor account.
  await assert.rejects(
    () => planSignIn({
      caller: fakeCaller({ catalog: CATALOG_ROW, connection: SHARED_CONNECTION, isAdmin: false }),
      admin: fakeCaller(),
      fetchImpl: fakeFetch(DISCOVERY),
      reconnectId: 'conn-shared',
      userId: 'user-2',
    }),
    (error) => {
      assert.equal(error.status, 403);
      assert.equal(error.code, 'not_permitted');
      return true;
    },
  );
});

test('an admin may do both', async () => {
  const made = await planSignIn({
    caller: fakeCaller({ catalog: CATALOG_ROW, isAdmin: true }),
    admin: fakeCaller(),
    fetchImpl: fakeFetch(DISCOVERY),
    slug: 'example',
    wantShared: true,
    userId: 'user-1',
  });
  assert.equal(made.isShared, true);

  const again = await planSignIn({
    caller: fakeCaller({ catalog: CATALOG_ROW, connection: SHARED_CONNECTION, isAdmin: true }),
    admin: fakeCaller(),
    fetchImpl: fakeFetch(DISCOVERY),
    reconnectId: 'conn-shared',
    userId: 'user-1',
  });
  assert.equal(again.isShared, true);
  assert.equal(again.connectionId, 'conn-shared');
});

test('a connection of your own is unaffected by the share gate', async () => {
  // A non-admin must still be able to sign in again to their OWN account.
  const plan = await planSignIn({
    caller: fakeCaller({
      catalog: CATALOG_ROW,
      connection: { ...SHARED_CONNECTION, id: 'conn-mine', is_shared: false, owner_user_id: 'user-2' },
      isAdmin: false,
    }),
    admin: fakeCaller(),
    fetchImpl: fakeFetch(DISCOVERY),
    reconnectId: 'conn-mine',
    userId: 'user-2',
  });
  assert.equal(plan.isShared, false);
  assert.equal(plan.connectionId, 'conn-mine');
});

test('an unreadable admin answer refuses rather than shares', async () => {
  await assert.rejects(
    () => assertMayShare(fakeCaller({ adminError: { message: 'fixture: gate unreadable' } }), 'Orders inbox'),
    (error) => {
      assert.equal(error.status, 503);
      assert.equal(error.code, 'admin_check_failed');
      return true;
    },
  );
});


// ── the person comes back to the page they started from ────────────────────
//
// The module lives in the Tools overlay on Ask SILO; Integrations borrows it
// for the one "Add actions" button on a natively-synced vendor's row. The
// callback used to send EVERY sign-in to Integrations, which is where it
// lived before the module moved -- so a person who connected Resend from the
// directory landed on a page that does not list it.

test('the page to return to is a key, and only ever one of the listed pages', () => {
  assert.equal(returnPage('integrations'), 'integrations');
  assert.equal(returnPage('affiliates'), 'affiliates');
  assert.equal(returnPage('silo-chat'), 'silo-chat');
  // Anything else, including a path somebody put in the request, falls back to
  // the page the directory lives on rather than being used.
  assert.equal(returnPage('https://evil.example.net/'), 'silo-chat');
  assert.equal(returnPage('/v2/backend.html'), 'silo-chat');
  assert.equal(returnPage(undefined), 'silo-chat');
  assert.equal(returnPage('beacon'), 'beacon');
  assert.equal(Object.keys(RETURN_PAGES).length, 4);
  assert.equal(redirectTo('https://app.example', { mcp_connected: 'c1', canvas: 'other' }, 'beacon'),
    'https://app.example/v2/today.html?mcp_connected=c1&canvas=beacon');
  assert.equal(redirectTo('https://app.example', { mcp_error: 'expired' }, 'constructor'),
    'https://app.example/v2/silo-chat.html?mcp_error=expired');
  assert.equal(redirectTo('https://app.example', { mcp_connected: 'c1' }, 'affiliates'),
    'https://app.example/v2/affiliates/index.html?mcp_connected=c1');
});

test('the redirect lands on that page, and never on a URL from the request', () => {
  const app = 'https://app.example';
  assert.equal(
    redirectTo(app, { mcp_connected: 'c1' }, 'silo-chat'),
    'https://app.example/v2/silo-chat.html?mcp_connected=c1',
  );
  assert.equal(
    redirectTo(app, { mcp_connected: 'c1' }, 'integrations'),
    'https://app.example/v2/integrations.html?mcp_connected=c1',
  );
  // A key nobody listed is not a path.
  assert.equal(
    redirectTo(app, { mcp_error: 'expired' }, 'https://evil.example.net/'),
    'https://app.example/v2/silo-chat.html?mcp_error=expired',
  );
});


// ── a write that failed is not a write that lost ───────────────────────────
//
// Cycle 2 of #1540: the compare-and-swap read `data` and ignored `error`. A
// transient PostgREST failure therefore looked exactly like "somebody else
// won" -- and where the vendor had ROTATED, the replacement refresh token
// existed nowhere but in that variable, so the call returned success while
// the stored refresh token had just been retired by the vendor. The NEXT call
// would present the dead token and clear the connection into "sign in again".

const ROTATING = {
  'https://auth.example.com/token': () => ({
    ok: true, status: 200,
    text: async () => JSON.stringify({ access_token: 'new', refresh_token: 'rotated', expires_in: 3600 }),
  }),
};
const NOT_ROTATING = {
  'https://auth.example.com/token': () => ({
    ok: true, status: 200,
    text: async () => JSON.stringify({ access_token: 'new', expires_in: 3600 }),
  }),
};
const EXPIRING = {
  id: 'c', label: 'Shared mailbox', auth_token: 'old', refresh_token: 'r',
  token_expires_at: '2026-12-05T00:00:30Z',
  oauth_token_endpoint: 'https://auth.example.com/token', oauth_client_id: 'cid',
};
const AT = () => new Date('2026-12-05T00:00:00Z');

test('a rotation SILO could not save is reported, not returned as success', async () => {
  const admin = fakeAdmin(
    { id: 'c', auth_token: 'old', refresh_token: 'r', token_expires_at: '2026-12-05T00:00:30Z', needs_reauth: false },
    { writeError: { message: 'fixture: transient', code: 'PGRST000' } },
  );
  // Both the conditional write and the healing write fail here, and the row
  // holds nothing usable, which is the only case left where there is nothing
  // to do but say so.
  await assert.rejects(
    () => ensureFreshToken({ admin, connection: EXPIRING, fetchImpl: fakeFetch(ROTATING), now: AT }),
    (error) => {
      assert.equal(error.code, 'token_not_saved');
      assert.equal(error.status, 503);
      // The person has to be told nothing happened, because the next call
      // would otherwise be the one that fails.
      assert.match(error.message, /nothing was done/);
      return true;
    },
  );
  // And it must not be mistaken for an expired sign-in: the row is untouched.
  assert.equal(admin.stored().needs_reauth, false);
  assert.equal(admin.stored().refresh_token, 'r');
});

test('a write failure with NO rotation is not turned into a failure for the person', async () => {
  // The stored refresh token was never retired, so the only thing lost is
  // this access token and its expiry. The next call refreshes again.
  const admin = fakeAdmin(
    { id: 'c', auth_token: 'old', refresh_token: 'r', needs_reauth: false },
    { writeError: { message: 'fixture: transient', code: 'PGRST000' } },
  );
  const token = await ensureFreshToken({ admin, connection: EXPIRING, fetchImpl: fakeFetch(NOT_ROTATING), now: AT });
  assert.equal(token, 'new');
  assert.equal(admin.stored().refresh_token, 'r', 'the still-valid refresh token must be untouched');
});

test('a rotation whose first write ERRORED is healed, by the same compare-and-swap', async () => {
  // The real case the heal exists for: the conditional write failed
  // transiently, and the row is exactly as we read it -- nobody else wrote.
  // The pair the vendor issued exists only in this request, and the one still
  // in the row was retired the moment the vendor answered, so leaving it
  // would make "try again" advice that cannot work.
  const admin = fakeAdmin(
    { id: 'c', auth_token: 'old', refresh_token: 'r', token_expires_at: '2026-12-05T00:00:30Z', needs_reauth: true, last_error: 'Sign-in expired: invalid_grant' },
    { writeError: { message: 'fixture: transient', code: 'PGRST000' }, writeErrorTimes: 1 },
  );
  const token = await ensureFreshToken({ admin, connection: EXPIRING, fetchImpl: fakeFetch(ROTATING), now: AT });
  assert.equal(token, 'new');
  assert.equal(admin.stored().refresh_token, 'rotated', 'the live refresh token must be what is stored');
  assert.equal(admin.stored().needs_reauth, false, 'and the connection must come back to life');
  assert.equal(admin.stored().last_error, null, 'a working connection must stop showing the failure before it');
  const healed = admin.updates.at(-1);
  assert.deepEqual(healed.preds, [['id', 'c'], ['refresh_token', 'r']],
    'the heal is a compare-and-swap too: a write error says nothing about who else wrote');
});

test('a rotation does NOT overwrite a credential somebody else stored', async () => {
  // The clobber the heal must not become. B rotated to R2 and stored it with
  // a short-lived access token; A's write missed, and rereadToken calls B's
  // row stale -- but that judges the ACCESS token and says nothing about R2,
  // which is newer than anything A holds. Writing by id here would replace a
  // good refresh token with one the vendor may already have retired.
  const admin = fakeAdmin({
    id: 'c', auth_token: 'bs-short-lived', refresh_token: 'R2',
    token_expires_at: '2026-12-05T00:00:30Z', needs_reauth: false,
  });
  await assert.rejects(
    () => ensureFreshToken({ admin, connection: EXPIRING, fetchImpl: fakeFetch(ROTATING), now: AT }),
    (error) => {
      assert.equal(error.code, 'token_not_saved');
      return true;
    },
  );
  assert.equal(admin.stored().refresh_token, 'R2', 'the newer refresh token must survive');
  assert.ok(admin.updates.every((u) => u.applied === false), 'nothing may be written on top of it');
});

test('a rotation nothing at all will store is reported, so nobody is told to try again', async () => {
  const admin = fakeAdmin(
    { id: 'c', auth_token: 'old', refresh_token: 'r', token_expires_at: '2026-12-05T00:00:30Z', needs_reauth: false },
    { writeError: { message: 'fixture: the database is down', code: 'PGRST000' } },
  );
  await assert.rejects(
    () => ensureFreshToken({ admin, connection: EXPIRING, fetchImpl: fakeFetch(ROTATING), now: AT }),
    (error) => {
      assert.equal(error.code, 'token_not_saved');
      assert.match(error.message, /nothing was done/);
      return true;
    },
  );
});

const REFUSED = {
  'https://auth.example.com/token': () => ({
    ok: false, status: 400, text: async () => JSON.stringify({ error: 'invalid_grant' }),
  }),
};

test('a failed CLEAR still reports an expired sign-in when nobody else has won', async () => {
  // The row is unchanged -- same refresh token, same stale expiry, because
  // that row is where `connection` was read from. Re-reading finds nothing
  // usable, so the refusal stands.
  const admin = fakeAdmin(
    { id: 'c', auth_token: 'old', refresh_token: 'r', token_expires_at: '2026-12-05T00:00:30Z', needs_reauth: false },
    { writeError: { message: 'fixture: transient', code: 'PGRST000' } },
  );
  await assert.rejects(
    () => ensureFreshToken({ admin, connection: EXPIRING, fetchImpl: fakeFetch(REFUSED), now: AT }),
    (error) => {
      assert.equal(error.code, 'needs_reauth');
      return true;
    },
  );
});

test('a failed CLEAR does NOT report an expired sign-in when the credential is healthy', async () => {
  // The race this recovery exists for, with the clear write failing on top:
  // a rotating vendor, the winner has stored a fresh pair, and OUR refresh is
  // refused because the token we held was retired. Gating the re-read on the
  // write error -- which is what the previous commit did -- told the person
  // to sign in again while a working credential sat in the row, and because
  // the clear failed, nothing was marked either: the page would have shown
  // the connection as fine while every action through it was refused.
  const admin = fakeAdmin(
    {
      id: 'c',
      auth_token: 'winners-token',
      refresh_token: 'rotated-by-the-winner',
      token_expires_at: '2026-12-05T01:00:00Z',
      needs_reauth: false,
    },
    { writeError: { message: 'fixture: transient', code: 'PGRST000' } },
  );
  const token = await ensureFreshToken({ admin, connection: EXPIRING, fetchImpl: fakeFetch(REFUSED), now: AT });
  assert.equal(token, 'winners-token');
  assert.equal(admin.stored().needs_reauth, false, 'a healthy connection must not be marked');
});

test('a mark that did not land is reported to its caller', async () => {
  const admin = fakeAdmin(
    { id: 'c', auth_token: 'tok', needs_reauth: false },
    { writeError: { message: 'fixture: transient', code: 'PGRST000' } },
  );
  const landed = await markNeedsReauth({
    admin, connection: { id: 'c', auth_token: 'tok' }, reason: '401', now: AT,
  });
  assert.equal(landed, false, 'swallowing this leaves the page showing a dead connection as healthy');

  const ok = fakeAdmin({ id: 'c', auth_token: 'tok', needs_reauth: false });
  assert.equal(await markNeedsReauth({
    admin: ok, connection: { id: 'c', auth_token: 'tok' }, reason: '401', now: AT,
  }), true);
});


// ---- the workspace's own registered application ----------------------------
//
// A vendor whose sign-in is open to no client but one registered in the
// customer's own account (Gmail) used to mean every person connecting their
// own mailbox had to be handed that application's client id and secret by
// hand. The application identifies the APP, not an account, so it is saved
// once for the workspace and each person still consents for themselves.

const OWN_CLIENT_CATALOG = { ...CATALOG_ROW, slug: 'gmail', name: 'Gmail', sign_in_route: 'own_client' };

const OWN_ONLY_DISCOVERY = {
  ...DISCOVERY,
  // Neither a client document nor registration: the own_client rung.
  'https://auth.example.com/.well-known/oauth-authorization-server': {
    issuer: 'https://auth.example.com',
    authorization_endpoint: 'https://auth.example.com/authorize',
    token_endpoint: 'https://auth.example.com/token',
  },
};

const savedClient = (extra) => ({
  client_id: 'workspace-app', client_secret: 'workspace-secret',
  issuer: 'https://auth.example.com', redirect_uri: CALLBACK_URL, ...extra,
});

test('a new connection signs in with the application the workspace saved', async () => {
  const plan = await planSignIn({
    caller: fakeCaller({ catalog: OWN_CLIENT_CATALOG }),
    admin: fakeCaller({ workspaceClient: savedClient() }),
    fetchImpl: fakeFetch(OWN_ONLY_DISCOVERY),
    slug: 'gmail',
    userId: 'user-2',
  });
  assert.equal(plan.client.clientId, 'workspace-app');
  assert.equal(plan.client.clientSecret, 'workspace-secret');
  assert.equal(plan.client.route, 'own_client');
  assert.equal(plan.usedWorkspaceClient, true);
});

test('a saved application at an issuer the vendor has moved from is NOT used', async () => {
  await assert.rejects(
    () => planSignIn({
      caller: fakeCaller({ catalog: OWN_CLIENT_CATALOG }),
      admin: fakeCaller({ workspaceClient: savedClient({ issuer: 'https://old-auth.example.com' }) }),
      fetchImpl: fakeFetch(OWN_ONLY_DISCOVERY),
      slug: 'gmail',
      userId: 'user-2',
    }),
    (e) => e.code === 'needs_own_client',
    'a client id is bound to its authorization server, so a moved issuer means ask again',
  );
});

test('a saved application registered with another redirect is NOT used', async () => {
  await assert.rejects(
    () => planSignIn({
      caller: fakeCaller({ catalog: OWN_CLIENT_CATALOG }),
      admin: fakeCaller({ workspaceClient: savedClient({ redirect_uri: 'https://elsewhere.example/cb' }) }),
      fetchImpl: fakeFetch(OWN_ONLY_DISCOVERY),
      slug: 'gmail',
      userId: 'user-2',
    }),
    (e) => e.code === 'needs_own_client',
    'presenting a redirect the vendor never accepted is refused before a login',
  );
});

test('with nothing saved, anybody is still asked for an application', async () => {
  // Deliberately the SAME refusal for a member as for an admin. Blocking a
  // member here would take away something that works today -- somebody whose
  // IT handed them an application of their own -- to prevent a handoff the
  // share box is what removes.
  for (const isAdminUser of [true, false]) {
    await assert.rejects(
      () => planSignIn({
        caller: fakeCaller({ catalog: OWN_CLIENT_CATALOG, isAdmin: isAdminUser }),
        admin: fakeCaller({ workspaceClient: null }),
        fetchImpl: fakeFetch(OWN_ONLY_DISCOVERY),
        slug: 'gmail',
        userId: 'user-2',
      }),
      (e) => e.code === 'needs_own_client',
    );
  }
});

test('an offered application is carried on the state row, and NOT stored yet', async () => {
  // The secret is first used at the token endpoint, so the authorize probe
  // cannot prove it. Saving here would make a mistyped one the workspace
  // default and fail for everybody. Found in review, cycle 1.
  const caller = fakeCaller({ catalog: OWN_CLIENT_CATALOG, saved: [] });
  const plan = await planSignIn({
    caller,
    admin: fakeCaller({ workspaceClient: null }),
    fetchImpl: fakeFetch({
      ...OWN_ONLY_DISCOVERY,
      'https://auth.example.com/authorize': () => ({ ok: true, status: 302, text: async () => '' }),
    }),
    slug: 'gmail',
    ownClientId: 'pasted-app',
    ownClientSecret: 'pasted-secret',
    shareClient: true,
    userId: 'user-1',
  });
  assert.equal(plan.client.clientId, 'pasted-app');
  assert.equal(plan.offerToWorkspace, true);
  assert.deepEqual(caller.saved, [], 'nothing is written before the exchange proves the secret');
});

test('an offer is not carried unless the person made one', async () => {
  const plan = await planSignIn({
    caller: fakeCaller({ catalog: OWN_CLIENT_CATALOG }),
    admin: fakeCaller({ workspaceClient: null }),
    fetchImpl: fakeFetch(OWN_ONLY_DISCOVERY),
    slug: 'gmail',
    ownClientId: 'pasted-app',
    userId: 'user-1',
  });
  assert.equal(plan.offerToWorkspace, false);
});

test('an offer on a client SILO registered itself is not carried', async () => {
  // Only an application the customer registered is theirs to share. A client
  // SILO's own document or registration produced is not.
  const plan = await planSignIn({
    caller: fakeCaller({ catalog: { ...OWN_CLIENT_CATALOG, sign_in_route: 'discover' } }),
    admin: fakeCaller({ workspaceClient: null }),
    fetchImpl: fakeFetch(DISCOVERY),
    slug: 'gmail',
    shareClient: true,
    userId: 'user-1',
  });
  assert.equal(plan.client.route, 'cimd');
  assert.equal(plan.offerToWorkspace, false);
});

test('a member who ticks the box is stopped before they are sent to the vendor', async () => {
  await assert.rejects(
    () => planSignIn({
      caller: fakeCaller({ catalog: OWN_CLIENT_CATALOG, isAdmin: false }),
      admin: fakeCaller({ workspaceClient: null }),
      fetchImpl: fakeFetch(OWN_ONLY_DISCOVERY),
      slug: 'gmail',
      ownClientId: 'pasted-app',
      shareClient: true,
      userId: 'user-2',
    }),
    (e) => e.code === 'not_permitted' && e.status === 403,
  );
});

test('a lookup that fails means "none saved", never a failed sign-in', async () => {
  // The table arrives with a migration. A deployed function that queried one
  // not yet applied would break every sign-in, including those that never
  // needed it.
  const broken = {
    rpc: async (name) => (name === 'is_admin_user' ? { data: true } : { data: null }),
    from: () => ({ select: () => ({ eq: () => { throw new Error('relation does not exist'); } }) }),
  };
  const plan = await planSignIn({
    caller: fakeCaller({ catalog: CATALOG_ROW }),
    admin: broken,
    fetchImpl: fakeFetch(DISCOVERY),
    slug: 'example',
    userId: 'user-1',
  });
  assert.equal(plan.client.route, 'cimd', 'the ordinary path is untouched');
  assert.equal(plan.usedWorkspaceClient, false);
});

test('a reconnect whose own client is stale falls back to the workspace one', async () => {
  // Rotating the workspace application heals these rather than stranding
  // them: the connection's own client was registered against another redirect
  // and is not presentable, so the saved one is tried before giving up.
  const stale = reconnecting({ oauth_redirect_uri: 'https://elsewhere.example/cb', registration_route: 'own_client' });
  const plan = await planSignIn({
    caller: fakeCaller({ connection: stale }),
    admin: fakeCaller({ connection: stale, workspaceClient: savedClient() }),
    fetchImpl: fakeFetch(OWN_ONLY_DISCOVERY),
    reconnectId: 'conn-1',
    userId: 'user-1',
  });
  assert.equal(plan.client.clientId, 'workspace-app');
  assert.equal(plan.usedWorkspaceClient, true);
});

test('a RECONNECT still reads its own stored client, not the workspace one', async () => {
  // The connection's own client is what that connection was signed in with,
  // and replacing it from under a working connection is not this feature's
  // job.
  const existing = reconnecting({ oauth_redirect_uri: CALLBACK_URL, registration_route: 'own_client', oauth_client_id: 'its-own-app' });
  const plan = await planSignIn({
    caller: fakeCaller({ connection: existing }),
    admin: fakeCaller({ connection: existing, workspaceClient: savedClient() }),
    fetchImpl: fakeFetch(OWN_ONLY_DISCOVERY),
    reconnectId: 'conn-1',
    userId: 'user-1',
  });
  assert.equal(plan.client.clientId, 'its-own-app');
  assert.equal(plan.usedWorkspaceClient, false);
});
