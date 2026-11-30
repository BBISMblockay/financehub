/* Shopify authorization: the shared rules (scripts/lib/shopify-auth-lib.mjs)
 * and every place that must use them.
 *
 * Proven:
 *   1. Every copy of the lib is byte-identical (each edge function deploys its
 *      own directory, so a copy that drifts is a function with other rules).
 *   2. Shop domains: only *.myshopify.com, because SILO sends a secret there.
 *   3. mayConnect: a disabled account never connects a store; any lookup
 *      error refuses; membership role before the legacy profile role.
 *   4. The OAuth app choice: the public app only once BOTH its keys are set;
 *      a state row with no app is the legacy app.
 *   5. Signatures: OAuth hmac (hex over sorted params) and webhook hmac
 *      (base64 over the raw body) verify with the right secret only, and the
 *      webhook reports WHICH app signed.
 *   6. Client credentials: the exact request Shopify documents, the secret
 *      never in an error, the same-organization refusal named as such.
 *   7. ensureShopifyAccessToken: untouched for OAuth / pasted tokens; reuses a
 *      token with time left; mints and writes back one near expiry; a missing
 *      credential row is an error, never a silent unauthenticated sync.
 *   8. Privacy webhooks: what each topic does, and shop/redact never erases a
 *      store's customer details while another connection still syncs it.
 *   9. The wiring: each function and sync entry point calls these rules in
 *      the order that makes them mean something.
 *
 * Mutations (each must make this file FAIL):
 *   SHOPIFY_AUTH_MUTATION=disabled-admin   (mayConnect ignores is_active)
 *   SHOPIFY_AUTH_MUTATION=no-refresh       (tokenNeedsRefresh always false)
 *   SHOPIFY_AUTH_MUTATION=redact-anyway    (shop/redact ignores a live connection)
 *   SHOPIFY_AUTH_MUTATION=any-domain       (normalizeShopDomain accepts any host)
 *
 * No network, no database. Run: node scripts/tests/shopify-auth.test.mjs */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const mutation = process.env.SHOPIFY_AUTH_MUTATION || '';
assert.ok(['', 'disabled-admin', 'no-refresh', 'redact-anyway', 'any-domain'].includes(mutation), `Unknown mutation ${mutation}`);

let libSrc = read('scripts/lib/shopify-auth-lib.mjs');
const swap = (from, to) => { assert.ok(libSrc.includes(from), `mutation anchor missing: ${from.slice(0, 60)}`); libSrc = libSrc.replace(from, to); };
if (mutation === 'disabled-admin') swap("if (!profile || profile.is_active !== true) return false;", 'if (!profile) return false;');
if (mutation === 'no-refresh') swap("if (connection?.auth_method !== 'client_credentials') return false;", 'return false;');
if (mutation === 'redact-anyway') swap('redactOrders: stillLive.length === 0', 'redactOrders: true');
if (mutation === 'any-domain') swap("return /^[a-z0-9][a-z0-9-]*\\.myshopify\\.com$/.test(s) ? s : null;", 'return s;');
const dir = mkdtempSync(join(tmpdir(), 'shopify-auth-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
writeFileSync(join(dir, 'lib.mjs'), libSrc);
const L = await import(pathToFileURL(join(dir, 'lib.mjs')).href);

let n = 0;
const test = async (name, fn) => { await fn(); n += 1; console.log(`ok ${n} - ${name}`); };

await test('every copy of the lib is identical', () => {
  const canon = read('scripts/lib/shopify-auth-lib.mjs');
  for (const p of [
    'supabase/functions/shopify-oauth-start/shopify-auth-lib.mjs',
    'supabase/functions/shopify-oauth-callback/shopify-auth-lib.mjs',
    'supabase/functions/shopify-connect-dev-app/shopify-auth-lib.mjs',
    'supabase/functions/shopify-compliance-webhook/shopify-auth-lib.mjs',
    'supabase/functions/test-shopify-connection/shopify-auth-lib.mjs',
    'supabase/functions/shopify-sync-run/lib/shopify-auth-lib.mjs',
    'supabase/functions/shopify-app-install/shopify-auth-lib.mjs',
    'supabase/functions/affiliate-invite/shopify-auth-lib.mjs',
    'supabase/functions/shopify-install-claim/shopify-auth-lib.mjs',
  ]) assert.equal(read(p), canon, `${p} has drifted from scripts/lib/shopify-auth-lib.mjs`);
});

await test('shop domains: only *.myshopify.com', () => {
  assert.equal(L.normalizeShopDomain('Bat-Nutz'), 'bat-nutz.myshopify.com');
  assert.equal(L.normalizeShopDomain('https://bat-nutz.myshopify.com/admin'), 'bat-nutz.myshopify.com');
  for (const bad of ['evil.com', 'bat-nutz.myshopify.com.evil.com', 'a@b.myshopify.com', '', null, 'x.myshopify.co']) {
    assert.equal(L.normalizeShopDomain(bad), null, String(bad));
  }
});

await test('mayConnect: active admins only, and an unknown answer is no', () => {
  const CO = 'co';
  const active = { is_active: true, role: 'user', active_company_id: CO };
  assert.equal(L.mayConnect({ profile: active, membership: { role: 'admin' }, companyId: CO }), true);
  assert.equal(L.mayConnect({ profile: active, membership: { role: 'member' }, companyId: CO }), false);
  assert.equal(L.mayConnect({ profile: { ...active, is_active: false }, membership: { role: 'owner_admin' }, companyId: CO }), false,
    'a disabled account keeps its memberships; it must not connect a store');
  assert.equal(L.mayConnect({ profile: { ...active, role: 'admin' }, membership: null, companyId: CO }), true);
  assert.equal(L.mayConnect({ profile: { ...active, role: 'admin' }, membership: null, companyId: 'other' }), false);
  assert.equal(L.mayConnect({ profile: active, profileError: {}, membership: { role: 'admin' }, companyId: CO }), false);
  assert.equal(L.mayConnect({ profile: active, membershipError: {}, membership: null, companyId: CO }), false);
});

await test('OAuth app choice: public only with both keys; no app on a state row = legacy', () => {
  const legacy = { SHOPIFY_CLIENT_ID: 'L', SHOPIFY_CLIENT_SECRET: 'Ls' };
  assert.equal(L.chooseOAuthApp(legacy).app, 'legacy');
  assert.equal(L.chooseOAuthApp({ ...legacy, SHOPIFY_PUBLIC_CLIENT_ID: 'P' }).app, 'legacy', 'a public id without its secret is not a usable app');
  assert.equal(L.chooseOAuthApp({ ...legacy, SHOPIFY_PUBLIC_CLIENT_ID: 'P', SHOPIFY_PUBLIC_CLIENT_SECRET: 'Ps' }).app, 'public');
  assert.equal(L.chooseOAuthApp({}), null);

  // SHOPIFY_CONNECT_APP pins the choice while the public app is in review.
  const both = { ...legacy, SHOPIFY_PUBLIC_CLIENT_ID: 'P', SHOPIFY_PUBLIC_CLIENT_SECRET: 'Ps' };
  assert.equal(L.chooseOAuthApp({ ...both, SHOPIFY_CONNECT_APP: 'legacy' }).app, 'legacy',
    "pinned to legacy, a live store's reconnect must not reach the unapproved public app");
  assert.equal(L.chooseOAuthApp({ ...both, SHOPIFY_CONNECT_APP: 'LEGACY' }).app, 'legacy', 'case is ignored');
  assert.equal(L.chooseOAuthApp({ ...both, SHOPIFY_CONNECT_APP: 'public' }).app, 'public');
  assert.equal(L.chooseOAuthApp({ ...both, SHOPIFY_CONNECT_APP: '' }).app, 'public', 'empty is unset');
  // A pin to an app with no keys refuses rather than falling back: the
  // fallback would be the exact mistake the pin prevents.
  assert.equal(L.chooseOAuthApp({ ...legacy, SHOPIFY_CONNECT_APP: 'public' }), null);
  // A typo must refuse, not resolve to the default -- the default is public,
  // which is exactly what the pin is there to prevent.
  assert.equal(L.chooseOAuthApp({ ...both, SHOPIFY_CONNECT_APP: 'legcay' }), null, 'a misspelled pin refuses');
  assert.equal(L.chooseOAuthApp({ ...both, SHOPIFY_CONNECT_APP: 'none' }), null);
  assert.equal(L.chooseOAuthApp({ SHOPIFY_PUBLIC_CLIENT_ID: 'P', SHOPIFY_PUBLIC_CLIENT_SECRET: 'Ps', SHOPIFY_CONNECT_APP: 'legacy' }), null);
  assert.equal(L.appCredentials(legacy, null).clientSecret, 'Ls');
  assert.equal(L.appCredentials(legacy, 'public'), null);
  // The public app is read-only except for ONE write, affiliate discount
  // codes (Blake 2026-11-30). A second write scope is a listing-copy change
  // and a new review, so it fails here until someone means it.
  assert.deepEqual(L.PUBLIC_SCOPES.filter((s) => !s.startsWith('read_')), ['write_discounts'],
    'write_discounts is the only write the public app asks for');
  assert.ok(L.PUBLIC_SCOPES.includes('read_customers'),
    'the customer sync and Affiliate Studio need read_customers');
  assert.equal(L.PUBLIC_SCOPES.length, 10);
});

await test('OAuth callback hmac: sorted params, hex, right secret only', async () => {
  const params = new URLSearchParams({ code: 'c0de', shop: 'x.myshopify.com', state: 'n', timestamp: '1' });
  const msg = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join('&');
  params.set('hmac', createHmac('sha256', 'sec').update(msg).digest('hex'));
  assert.equal(await L.verifyOAuthHmac(params, 'sec'), true);
  assert.equal(await L.verifyOAuthHmac(params, 'other'), false);
  params.set('code', 'tampered');
  assert.equal(await L.verifyOAuthHmac(params, 'sec'), false);
});

await test('webhook hmac: base64 over the raw body, and which app signed it', async () => {
  const env = { SHOPIFY_CLIENT_ID: 'L', SHOPIFY_CLIENT_SECRET: 'Ls', SHOPIFY_PUBLIC_CLIENT_ID: 'P', SHOPIFY_PUBLIC_CLIENT_SECRET: 'Ps' };
  const body = new TextEncoder().encode('{"shop_domain":"x.myshopify.com"}');
  const sig = (secret) => createHmac('sha256', secret).update(body).digest('base64');
  assert.equal(await L.webhookSigningApp(body, sig('Ps'), env), 'public');
  assert.equal(await L.webhookSigningApp(body, sig('Ls'), env), 'legacy');
  assert.equal(await L.webhookSigningApp(body, sig('nope'), env), null);
  assert.equal(await L.webhookSigningApp(body, '', env), null);
});

await test('client credentials: the documented request, secret never in an error', async () => {
  let seen = null;
  const ok = await L.mintClientCredentialsToken({
    shop: 'bat-nutz', clientId: 'id', clientSecret: 'SECRET123', now: 0,
    fetchImpl: async (url, init) => { seen = { url, init }; return new Response(JSON.stringify({ access_token: 'tok', scope: 'read_orders,read_products', expires_in: 86399 })); },
  });
  assert.equal(seen.url, 'https://bat-nutz.myshopify.com/admin/oauth/access_token');
  assert.equal(seen.init.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.equal(new URLSearchParams(seen.init.body).get('grant_type'), 'client_credentials');
  assert.equal(ok.accessToken, 'tok');
  assert.equal(ok.expiresAt, new Date(86399 * 1000).toISOString());
  assert.deepEqual(ok.scopes, ['read_orders', 'read_products']);

  let err = null;
  try {
    await L.mintClientCredentialsToken({ shop: 'bat-nutz', clientId: 'id', clientSecret: 'SECRET123',
      fetchImpl: async () => new Response('{"error":"bad SECRET123"}', { status: 400 }) });
  } catch (e) { err = e; }
  assert.ok(err && !err.message.includes('SECRET123'), 'the secret must never reach an error message');
  let sameOrg = null;
  try {
    await L.mintClientCredentialsToken({ shop: 'bat-nutz', clientId: 'id', clientSecret: 's',
      fetchImpl: async () => new Response('{"error_description":"Client credentials cannot be performed on this shop."}', { status: 400 }) });
  } catch (e) { sameOrg = e; }
  assert.equal(sameOrg.sameOrgRefusal, true);
  assert.match(sameOrg.message, /SAME Shopify organization/);
});

function fakeAdmin({ cred = { client_id: 'id', client_secret: 's' }, swapHits = 1, liveRow = null } = {}) {
  const calls = [];
  return {
    calls,
    from(table) {
      const q = { table, filters: [], patch: null };
      Object.assign(q, {
        select() { return q; },
        eq(c, v) { q.filters.push([c, v]); return q; },
        update(p) { q.patch = p; calls.push({ table, op: 'update', patch: p, filters: q.filters }); return q; },
        maybeSingle: async () => ({
          data: table === 'shopify_client_credentials' ? cred : liveRow,
          error: null,
        }),
        // An update returns the rows it actually matched: `swapHits: 0` is a
        // compare-and-swap that lost to another worker.
        then(res) {
          const data = q.patch ? Array.from({ length: swapHits }, () => ({ id: 'c' })) : null;
          return Promise.resolve({ data, error: null }).then(res);
        },
      });
      return q;
    },
  };
}
const NOW = Date.parse('2026-09-28T12:00:00Z');
const minted = async () => new Response(JSON.stringify({ access_token: 'fresh', expires_in: 86399 }));

await test('ensureShopifyAccessToken: OAuth and pasted tokens are left alone', async () => {
  const admin = fakeAdmin();
  for (const auth_method of [null, 'oauth', 'manual_token']) {
    const conn = { id: 'c', shop_domain: 'x.myshopify.com', auth_method, access_token: 'old' };
    assert.equal(await L.ensureShopifyAccessToken(admin, conn, { fetchImpl: minted, now: NOW }), 'old');
  }
  assert.equal(admin.calls.length, 0);
});

await test('ensureShopifyAccessToken: reuses a token with time left, mints one near expiry', async () => {
  const admin = fakeAdmin();
  const fresh = { id: 'c', shop_domain: 'x.myshopify.com', auth_method: 'client_credentials', access_token: 'keep',
    token_expires_at: new Date(NOW + 10 * 3600e3).toISOString() };
  assert.equal(await L.ensureShopifyAccessToken(admin, fresh, { fetchImpl: minted, now: NOW }), 'keep');
  const stale = { ...fresh, access_token: 'old', token_expires_at: new Date(NOW + 30 * 60e3).toISOString() };
  assert.equal(await L.ensureShopifyAccessToken(admin, stale, { fetchImpl: minted, now: NOW }), 'fresh',
    'a token with 30 minutes left would die mid-sync');
  assert.equal(stale.access_token, 'fresh');
  const upd = admin.calls.find((c) => c.table === 'shopify_connections');
  assert.equal(upd.patch.access_token, 'fresh');
  assert.equal(upd.patch.token_expires_at, new Date(NOW + 86399e3).toISOString());
});

const PUB_ENV = { SHOPIFY_PUBLIC_CLIENT_ID: 'pub-id', SHOPIFY_PUBLIC_CLIENT_SECRET: 'pub-secret' };
const refreshed = async (_url, init) => {
  const body = Object.fromEntries(new URLSearchParams(init.body));
  assert.equal(body.grant_type, 'refresh_token');
  assert.equal(body.refresh_token, 'ref-old');
  assert.equal(body.client_id, 'pub-id');
  return new Response(JSON.stringify({
    access_token: 'rotated', refresh_token: 'ref-new', expires_in: 3600, refresh_token_expires_in: 7776000,
  }));
};

await test('exchangeOAuthCode asks for an EXPIRING token and refuses a non-expiring answer', async () => {
  let sent = null;
  const ok = await L.exchangeOAuthCode({
    shop: 'x.myshopify.com', clientId: 'pub-id', clientSecret: 'pub-secret', code: 'c1', now: NOW,
    fetchImpl: async (_u, init) => {
      sent = Object.fromEntries(new URLSearchParams(init.body));
      return new Response(JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_in: 3600, refresh_token_expires_in: 7776000, scope: 'read_orders' }));
    },
  });
  assert.equal(sent.expiring, '1', 'without expiring=1 Shopify mints a token the Admin API refuses');
  assert.equal(ok.refreshToken, 'r');
  assert.equal(ok.expiresAt, new Date(NOW + 3600e3).toISOString());

  // A response with no expires_in IS the failure this whole change exists to
  // prevent: storing it would look like success and break on first use.
  await assert.rejects(L.exchangeOAuthCode({
    shop: 'x.myshopify.com', clientId: 'pub-id', clientSecret: 'pub-secret', code: 'c1', now: NOW,
    fetchImpl: async () => new Response(JSON.stringify({ access_token: 'a', scope: 'read_orders' })),
  }), /non-expiring/);
});

await test('a client secret never reaches an error message', async () => {
  await assert.rejects(
    L.exchangeOAuthCode({
      shop: 'x.myshopify.com', clientId: 'pub-id', clientSecret: 'pub-secret', code: 'c1', now: NOW,
      fetchImpl: async () => new Response('bad pub-secret here', { status: 400 }),
    }),
    (e) => !String(e.message).includes('pub-secret') && /redacted/.test(e.message),
  );
});

await test('ensureShopifyAccessToken: an OAuth connection with a refresh token is refreshed and rotated', async () => {
  const admin = fakeAdmin();
  const conn = {
    id: 'c', shop_domain: 'x.myshopify.com', auth_method: 'oauth', access_token: 'old',
    refresh_token: 'ref-old', token_expires_at: new Date(NOW + 5 * 60e3).toISOString(),
  };
  assert.equal(await L.ensureShopifyAccessToken(admin, conn, { fetchImpl: refreshed, now: NOW, env: PUB_ENV }), 'rotated');
  // Shopify rotates the refresh token on every use; keeping the old one
  // strands the connection at the next refresh.
  assert.equal(conn.refresh_token, 'ref-new');
  const upd = admin.calls.find((c) => c.table === 'shopify_connections');
  assert.equal(upd.patch.refresh_token, 'ref-new');
  assert.equal(upd.patch.token_expires_at, new Date(NOW + 3600e3).toISOString());
});

await test('ensureShopifyAccessToken: an OAuth connection with NO refresh token is still left alone', async () => {
  // Every store connected before expiring tokens. If this ever starts
  // refreshing them, their live syncs break.
  const admin = fakeAdmin();
  const conn = {
    id: 'c', shop_domain: 'x.myshopify.com', auth_method: 'oauth', access_token: 'old',
    token_expires_at: new Date(NOW - 10 * 3600e3).toISOString(),
  };
  assert.equal(await L.ensureShopifyAccessToken(admin, conn, { fetchImpl: refreshed, now: NOW, env: PUB_ENV }), 'old');
  assert.equal(admin.calls.length, 0);
});

await test('a one-hour token is not always "about to expire"', () => {
  // The 2-hour margin is sized for the 24-hour client-credentials token. Used
  // on a 1-hour OAuth token it is always true, so every API call would rotate
  // the refresh token -- spending a 90-day credential in an afternoon.
  const fresh = {
    auth_method: 'oauth', access_token: 'a', refresh_token: 'r',
    token_expires_at: new Date(NOW + 55 * 60e3).toISOString(),
  };
  assert.equal(L.tokenNeedsRefresh(fresh, NOW), false, 'a token minted five minutes ago must be used, not rotated');
  const nearly = { ...fresh, token_expires_at: new Date(NOW + 4 * 60e3).toISOString() };
  assert.equal(L.tokenNeedsRefresh(nearly, NOW), true);
  // The client-credentials margin is unchanged.
  const cc = {
    auth_method: 'client_credentials', access_token: 'a',
    token_expires_at: new Date(NOW + 55 * 60e3).toISOString(),
  };
  assert.equal(L.tokenNeedsRefresh(cc, NOW), true, 'a 24-hour token with under two hours left is still replaced');
});

await test('a slow refresh cannot put a retired token back over a newer one', async () => {
  // Two workers hold the same connection. Ours finishes last; by then another
  // has already rotated and is using the result. Writing by id alone would
  // store our spent pair and break the next refresh for everyone.
  const live = {
    access_token: 'other-worker-token', token_expires_at: new Date(NOW + 3600e3).toISOString(),
    refresh_token: 'ref-newer', refresh_token_expires_at: new Date(NOW + 7776000e3).toISOString(),
  };
  const admin = fakeAdmin({ swapHits: 0, liveRow: live });
  const conn = {
    id: 'c', shop_domain: 'x.myshopify.com', auth_method: 'oauth', access_token: 'old',
    refresh_token: 'ref-old', token_expires_at: new Date(NOW + 60e3).toISOString(),
  };
  assert.equal(
    await L.ensureShopifyAccessToken(admin, conn, { fetchImpl: refreshed, now: NOW, env: PUB_ENV }),
    'other-worker-token',
    'the winner\'s token is adopted rather than overwritten',
  );
  assert.equal(conn.refresh_token, 'ref-newer');
  const upd = admin.calls.find((c) => c.table === 'shopify_connections');
  assert.ok(
    upd.filters.some(([c, v]) => c === 'refresh_token' && v === 'ref-old'),
    'the write is conditional on the token pair it started from',
  );
});

await test('ensureShopifyAccessToken: a refresh with no server credentials names the real problem', async () => {
  const admin = fakeAdmin();
  const conn = {
    id: 'c', shop_domain: 'x.myshopify.com', auth_method: 'oauth', access_token: 'old',
    refresh_token: 'ref-old', token_expires_at: new Date(NOW + 5 * 60e3).toISOString(),
  };
  await assert.rejects(
    L.ensureShopifyAccessToken(admin, conn, { fetchImpl: refreshed, now: NOW, env: {} }),
    /public app credentials are not configured/,
    'sending someone to reconnect a healthy store would be the wrong instruction',
  );
});

await test('ensureShopifyAccessToken: no stored credentials is an error, not a silent pass', async () => {
  const admin = fakeAdmin({ cred: null });
  const conn = { id: 'c', shop_domain: 'x.myshopify.com', auth_method: 'client_credentials', access_token: null };
  await assert.rejects(L.ensureShopifyAccessToken(admin, conn, { fetchImpl: minted, now: NOW }), /no stored app credentials/);
});

await test('privacy webhooks: each topic, and shop/redact keeps data another connection holds', () => {
  assert.equal(L.planCompliance('customers/data_request', { shop_domain: 'x.myshopify.com', customer: { id: 7 } }).action, 'record_only');
  const r = L.planCompliance('customers/redact', { shop_domain: 'x.myshopify.com', customer: { id: 7 }, orders_to_redact: [1, 2, 'x'] });
  assert.deepEqual([r.action, r.customerId, r.orderIds], ['redact_customer', '7', ['1', '2']]);
  assert.equal(L.planCompliance('shop/redact', { shop_domain: 'x.myshopify.com' }).action, 'redact_shop');
  assert.equal(L.planCompliance('orders/create', { shop_domain: 'x.myshopify.com' }).action, 'ignore');
  assert.equal(L.planCompliance('shop/redact', { shop_domain: 'evil.com' }).action, 'ignore');

  const legacyLive = { id: 'L1', auth_method: null, oauth_app: null, is_active: true, access_token: 'tok' };
  const publicTest = { id: 'P1', auth_method: 'oauth', oauth_app: 'public', is_active: true, access_token: 'tok2' };
  const keep = L.planShopRedact([legacyLive, publicTest], 'public');
  assert.deepEqual(keep.closeConnectionIds, ['P1']);
  assert.equal(keep.redactOrders, false, 'Baseballism test-installing the public app must not erase what the legacy connection syncs');
  const gone = L.planShopRedact([publicTest], 'public');
  assert.deepEqual([gone.closeConnectionIds, gone.redactOrders], [['P1'], true]);
  const cc = { id: 'C1', auth_method: 'client_credentials', is_active: true, access_token: 't' };
  assert.equal(L.planShopRedact([cc], 'public').redactOrders, false, 'a client-credentials connection is not the public app\'s to close');
});

await test('wiring: every function and entry point uses the rules in the right order', () => {
  const start = read('supabase/functions/shopify-oauth-start/index.ts');
  assert.match(start, /if \(!mayConnect\(\{ profile, profileError, membership, membershipError, companyId: company_entity_id \}\)\)/);
  assert.match(start, /oauth_app: APP\.app/);
  assert.match(start, /scope: APP\.app === 'public' \? PUBLIC_SCOPES\.join\(','\) : LEGACY_SCOPES/);

  const cb = read('supabase/functions/shopify-oauth-callback/index.ts');
  const iVerify = cb.indexOf('verifyOAuthHmac(params, creds.clientSecret)');
  const iDelete = cb.indexOf(".from('shopify_oauth_states').delete()");
  const iExchange = cb.indexOf('/admin/oauth/access_token');
  assert.ok(iVerify > 0 && iVerify < iDelete && iDelete < iExchange, 'callback: verify the signature before consuming the state or exchanging the code');
  assert.match(cb, /appCredentials\(ENV, stateRow\.oauth_app\)/);

  const dev = read('supabase/functions/shopify-connect-dev-app/index.ts');
  const iAuth = dev.indexOf('if (!mayConnect(');
  const iMint = dev.indexOf('await mintClientCredentialsToken(');
  const iSave = dev.indexOf("admin.rpc('shopify_save_client_credentials_connection'");
  assert.ok(iAuth > 0 && iAuth < iMint && iMint < iSave, 'connect: authorize, then let Shopify accept the pair, then save');
  assert.doesNotMatch(dev, /from\('shopify_(connections|client_credentials)'\)\s*\.(insert|update|upsert|delete)/,
    'token and secret are saved together by one RPC, never by separate writes');

  const hook = read('supabase/functions/shopify-compliance-webhook/index.ts');
  assert.ok(hook.indexOf("return new Response('Unauthorized', { status: 401 })") < hook.indexOf('createClient('),
    'the webhook checks the signature before touching the database');
  assert.match(hook, /admin\.rpc\('shopify_close_connections'/, 'credentials and token are closed in one transaction');
  assert.match(hook, /if \(connErr\) errors\.push/, 'a failed connection lookup is a failure');
  assert.match(hook, /if \(logErr\) errors\.push/, 'a failed log insert is a failure (Shopify retries)');
  assert.match(hook, /status: errors\.length \? 500 : 200/);

  // The in-app "Connect with Shopify" button has its own exchange, separate
  // from the Shopify-initiated install. Once the legacy pin is removed it
  // serves the PUBLIC app, and without this it would mint exactly the
  // non-expiring token the Admin API refuses.
  const cbPublicApp = read('supabase/functions/shopify-oauth-callback/index.ts');
  assert.match(cbPublicApp, /const isPublicApp = creds\.app === 'public';/);
  assert.match(cbPublicApp, /minted = await exchangeOAuthCode\(/);
  assert.match(cbPublicApp, /refresh_token: minted\?\.refreshToken \?\? null,/);
  assert.match(cbPublicApp, /token_expires_at: minted\?\.expiresAt \?\? null,/,
    'a public-app connection must record when its token dies');
  // The legacy app keeps its non-expiring token: that is what every current
  // tenant's connection holds, and a reconnect must not change it.
  assert.match(cbPublicApp, /const tokenRes = await fetch\(`https:\/\/\$\{shop\}\/admin\/oauth\/access_token`/);

  const t = read('supabase/functions/test-shopify-connection/index.ts');
  assert.match(t, /access_token = await ensureShopifyAccessToken\(admin, conn, /);
  assert.match(t, /full_order_history: hasFullOrderHistory\(scopesGranted\)/);

  for (const p of ['scripts/shopify-sync.mjs', 'scripts/shopify-orders-backfill.mjs']) {
    assert.match(read(p), /await ensureShopifyAccessToken\(supabase, connection, \{ env: process\.env \}\);/, p);
  }
  const run = read('supabase/functions/shopify-sync-run/index.ts');
  assert.equal((run.match(/await ensureShopifyAccessToken\(admin, connection, \{ env: \{ SHOPIFY_PUBLIC_CLIENT_ID/g) || []).length, 2, 'both sync-run paths refresh the token, with the public app credentials');

  // access_token is withheld from members by column privilege: no reader
  // acting as the caller may name it or ask for '*'.
  assert.doesNotMatch(t, /supabase\s*\.from\('shopify_connections'\)\s*\.select\('[^']*access_token/, 'test fn reads the token only as service role');
  assert.doesNotMatch(run, /userClient\s*\.from\('shopify_connections'\)\s*\.select\('\*'\)/, 'sync-run reads the full row only as service role');

  const page = read('v2/integrations.html');
  assert.doesNotMatch(page, /from\('shopify_connections'\)\.select\('\*'\)/, "select('*') on shopify_connections is refused for members");
  assert.doesNotMatch(page, /SHOPIFY_CONNECTION_COLUMNS = \[[^\]]*'access_token'/, 'the page never names the token column');
  assert.match(page, /body: JSON\.stringify\(\{ connection_id: conn\.id \}\)/, 'the Test button sends an id, never a token');
  assert.doesNotMatch(page, /\.select\('shop_domain, access_token'\)/, 'the page no longer reads a Shopify token to test it');

});

await test('deploy workflow: the public webhook stays public on EVERY path, "all" included', () => {
  // Runs the workflow's own Deploy script with a fake `supabase` on PATH and
  // records each call, so this tests what the shell does, not what it says.
  const wf = read('.github/workflows/deploy-edge-function.yml');
  const m = /- name: Deploy\n[\s\S]*?run: \|\n([\s\S]*?)\n\n      - name:/.exec(wf);
  assert.ok(m, 'Deploy step not found');
  const script = m[1].split('\n').map((l) => l.replace(/^ {10}/, '')).join('\n');
  const bin = mkdtempSync(join(tmpdir(), 'fake-supabase-'));
  const log = join(bin, 'calls.log');
  writeFileSync(join(bin, 'supabase'), `#!/bin/sh\necho "$*" >> "${log}"\n`, { mode: 0o755 });
  const run = (fn) => {
    writeFileSync(log, '');
    // The job passes the dispatch inputs as FN / PROJECT_REF env (never
    // ${{ }} inside run:), so they are supplied the same way here.
    assert.doesNotMatch(script, /\$\{\{\s*inputs\./, 'inputs must reach the Deploy script through env, not ${{ }}');
    execFileSync('bash', ['-c', script], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SUPABASE_ACCESS_TOKEN: 't', FN: fn, PROJECT_REF: 'ref' } });
    return readFileSync(log, 'utf8').trim().split('\n');
  };
  try {
    const all = run('all');
    assert.ok(all.includes('functions deploy shopify-compliance-webhook --no-verify-jwt --project-ref ref --yes'),
      `"all" must redeploy the compliance webhook without JWT verification; calls were:\n${all.join('\n')}`);
    assert.ok(all.indexOf('functions deploy --project-ref ref --yes') < all.indexOf('functions deploy shopify-compliance-webhook --no-verify-jwt --project-ref ref --yes'),
      'the public redeploy must come AFTER the plain deploy, or the plain deploy re-enables JWT');
    assert.deepEqual(run('shopify-compliance-webhook'), ['functions deploy shopify-compliance-webhook --no-verify-jwt --project-ref ref --yes']);
    assert.deepEqual(run('shopify-connect-dev-app'), ['functions deploy shopify-connect-dev-app --project-ref ref --yes'], 'a JWT function keeps JWT');
  } finally { rmSync(bin, { recursive: true, force: true }); }
});

await test('rollout order: the page and the token readers work before AND after the migration', () => {
  const page = read('v2/integrations.html');
  assert.match(page, /const isPreMigration = \(e\) => !!e && \(e\.code === '42703' \|\| e\.code === 'PGRST204'\)/);
  assert.match(page, /if \(isPreMigration\(error\)\) \(\{ data, error \} = await query\(SHOPIFY_BASE_COLUMNS\.join\(','\)\)\)/,
    'the connection list falls back to the pre-migration columns');
  assert.match(page, /if \(isPreMigration\(error\)\) \{\s*\/\/[^\n]*\n[^\n]*\n\s*const \{ auth_method, \.\.\.legacyRow \} = row;/,
    'the pasted-token insert retries without auth_method before the migration');
  const base = /const SHOPIFY_BASE_COLUMNS = \[([^\]]*)\]/.exec(page)[1];
  for (const col of ['auth_method', 'token_expires_at', 'oauth_app', 'access_token']) {
    assert.ok(!base.includes(`'${col}'`), `${col} must not be a pre-migration base column`);
  }
  const t = read('supabase/functions/test-shopify-connection/index.ts');
  assert.match(t, /await admin\.from\('shopify_connections'\)\s*\.select\('\*'\)/, 'test fn names no post-migration column');
});

console.log(`\n${n} passed`);
