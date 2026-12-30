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
assert.ok(['', 'disabled-admin', 'no-refresh', 'redact-anyway', 'any-domain',
  'always-public-app', 'exchange-not-expiring', 'store-half-pair'].includes(mutation), `Unknown mutation ${mutation}`);

let libSrc = read('scripts/lib/shopify-auth-lib.mjs');
const swap = (from, to) => { assert.ok(libSrc.includes(from), `mutation anchor missing: ${from.slice(0, 60)}`); libSrc = libSrc.replace(from, to); };
if (mutation === 'disabled-admin') swap("if (!profile || profile.is_active !== true) return false;", 'if (!profile) return false;');
if (mutation === 'no-refresh') swap("if (connection?.auth_method !== 'client_credentials') return false;", 'return false;');
if (mutation === 'redact-anyway') swap('redactOrders: stillLive.length === 0', 'redactOrders: true');
if (mutation === 'any-domain') swap("return /^[a-z0-9][a-z0-9-]*\\.myshopify\\.com$/.test(s) ? s : null;", 'return s;');
// Every OAuth connection refreshed as the public app. Shopify refuses a
// refresh presented by an app that did not issue the token, so this is a dead
// store for every legacy tenant the moment one is migrated.
if (mutation === 'always-public-app') swap("const which = connection.oauth_app === 'public' ? 'public' : 'legacy';", "const which = 'public';");
// The migration hands back another non-expiring token: a no-op that reports
// success and permanently retires the token it replaced.
if (mutation === 'exchange-not-expiring') {
  swap("      // Without this the exchange returns ANOTHER non-expiring token, which\n"
    + "      // is the one outcome that makes the whole call pointless.\n"
    + "      expiring: '1',\n", '');
}
// The migration script is mutated the same way, and is pointed at the mutated
// lib rather than the real one, so a mutation of either is visible to both.
let migSrc = read('scripts/shopify-migrate-offline-tokens.mjs')
  .replace("./lib/shopify-auth-lib.mjs", './lib.mjs');
const swapMig = (from, to) => {
  assert.ok(migSrc.includes(from), `mutation anchor missing: ${from.slice(0, 60)}`);
  migSrc = migSrc.replace(from, to);
};
// The exchange's answer is stored even when it carries no refresh token: a
// one-hour token with no renewal path, over a token that still worked, and the
// old one is already retired by the exchange.
if (mutation === 'store-half-pair') {
  swapMig("  if (!minted.refreshToken || !minted.refreshTokenExpiresAt) {", '  if (false) {');
}

const dir = mkdtempSync(join(tmpdir(), 'shopify-auth-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
writeFileSync(join(dir, 'lib.mjs'), libSrc);
writeFileSync(join(dir, 'migrate.mjs'), migSrc);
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
    'supabase/functions/shopify-billing-webhook/shopify-auth-lib.mjs',
    'supabase/functions/shopify-order-webhook/shopify-auth-lib.mjs',
    'supabase/functions/shopify-live-refresh/lib/shopify-auth-lib.mjs',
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

function fakeAdmin({ cred = { client_id: 'id', client_secret: 's' }, swapHits = 1, liveRow = null, updateError = null } = {}) {
  const calls = [];
  const self = {
    calls,
    updateError,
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
          if (q.patch && self.updateError) return Promise.resolve({ data: null, error: self.updateError }).then(res);
          const data = q.patch ? Array.from({ length: swapHits }, () => ({ id: 'c' })) : null;
          return Promise.resolve({ data, error: null }).then(res);
        },
      });
      return q;
    },
  };
  return self;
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
const BOTH_ENV = {
  ...PUB_ENV, SHOPIFY_CLIENT_ID: 'legacy-id', SHOPIFY_CLIENT_SECRET: 'legacy-secret',
};
// Records which app signed the refresh, because that is the thing being
// asserted: Shopify refuses a refresh signed by an app that did not issue
// the token.
let refreshedAs = null;
const refreshed = async (_url, init) => {
  const body = Object.fromEntries(new URLSearchParams(init.body));
  assert.equal(body.grant_type, 'refresh_token');
  assert.equal(body.refresh_token, 'ref-old');
  refreshedAs = body.client_id;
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
    id: 'c', shop_domain: 'x.myshopify.com', auth_method: 'oauth', oauth_app: 'public', access_token: 'old',
    refresh_token: 'ref-old', token_expires_at: new Date(NOW + 5 * 60e3).toISOString(),
  };
  assert.equal(await L.ensureShopifyAccessToken(admin, conn, { fetchImpl: refreshed, now: NOW, env: BOTH_ENV }), 'rotated');
  assert.equal(refreshedAs, 'pub-id', 'a public-app token is refreshed by the public app');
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
  assert.equal(await L.ensureShopifyAccessToken(admin, conn, { fetchImpl: refreshed, now: NOW, env: BOTH_ENV }), 'old');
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
    id: 'c', shop_domain: 'x.myshopify.com', auth_method: 'oauth', oauth_app: 'public', access_token: 'old',
    refresh_token: 'ref-old', token_expires_at: new Date(NOW + 60e3).toISOString(),
  };
  assert.equal(
    await L.ensureShopifyAccessToken(admin, conn, { fetchImpl: refreshed, now: NOW, env: BOTH_ENV }),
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

await test('a store reopened while a sync held its old token uses the pair the reopen stored', async () => {
  const held = () => ({
    id: 'c', shop_domain: 'x.myshopify.com', auth_method: 'oauth', oauth_app: 'public', access_token: 'old',
    refresh_token: 'ref-old', token_expires_at: new Date(NOW - 60e3).toISOString(),
  });
  // Shopify retires every earlier token of the app when a new one is issued.
  const sent = [], keys = [];
  const retired = async (_url, init) => {
    const { refresh_token: used, client_id: key } = Object.fromEntries(new URLSearchParams(init.body));
    sent.push(used); keys.push(key);
    if (used === 'ref-old') return new Response(JSON.stringify({ error: 'This request requires an active refresh_token' }), { status: 401 });
    return new Response(JSON.stringify({ access_token: 'renewed', refresh_token: 'ref-next', expires_in: 3600 }));
  };
  const row = (minutes) => ({ access_token: 'reopened', refresh_token: 'ref-live',
    token_expires_at: new Date(NOW + minutes * 60e3).toISOString(), refresh_token_expires_at: null });
  const go = (liveRow) => L.ensureShopifyAccessToken(fakeAdmin({ liveRow }), held(), { fetchImpl: retired, now: NOW, env: BOTH_ENV });

  assert.equal(await go(row(55)), 'reopened', 'a live stored token is used as it is');
  assert.deepEqual(sent.splice(0), ['ref-old']);
  assert.equal(await go(row(2)), 'renewed', 'one about to expire is renewed from the stored pair');
  assert.deepEqual(sent.splice(0), ['ref-old', 'ref-live']);
  // Reconnected through the other app: its token never expires, or is renewed with ITS keys.
  assert.equal(await go({ ...row(55), oauth_app: 'legacy', refresh_token: null, token_expires_at: null }), 'reopened');
  sent.length = 0; keys.length = 0;
  assert.equal(await go({ ...row(2), oauth_app: 'legacy' }), 'renewed');
  assert.deepEqual(keys, ['pub-id', L.appCredentials(BOTH_ENV, 'legacy').clientId]);
  sent.length = 0;
  // Nothing newer stored: the refusal is real, and is not retried.
  await assert.rejects(go({ ...row(55), access_token: 'old', refresh_token: 'ref-old' }), /active refresh_token/);
  await assert.rejects(go(null), /active refresh_token/);
  // The stored pair is refused too: one more try, never a loop.
  await assert.rejects(go({ ...row(2), refresh_token: 'ref-old' }), /active refresh_token/);
  assert.deepEqual(sent, ['ref-old', 'ref-old', 'ref-old', 'ref-old']);
});

await test('ensureShopifyAccessToken: a refresh with no server credentials names the real problem', async () => {
  const conn = (app) => ({
    id: 'c', shop_domain: 'x.myshopify.com', auth_method: 'oauth', oauth_app: app, access_token: 'old',
    refresh_token: 'ref-old', token_expires_at: new Date(NOW + 5 * 60e3).toISOString(),
  });
  await assert.rejects(
    L.ensureShopifyAccessToken(fakeAdmin(), conn('public'), { fetchImpl: refreshed, now: NOW, env: {} }),
    /public app's credentials are not configured.*SHOPIFY_PUBLIC_CLIENT_ID/s,
    'sending someone to reconnect a healthy store would be the wrong instruction',
  );
  // And it must name the RIGHT secret. "Add the public app's credentials" sent
  // after a legacy store failed is an hour of looking in the wrong place.
  await assert.rejects(
    L.ensureShopifyAccessToken(fakeAdmin(), conn('legacy'), { fetchImpl: refreshed, now: NOW, env: PUB_ENV }),
    /legacy app's credentials are not configured.*SHOPIFY_CLIENT_ID/s,
  );
});

await test('a refresh is signed by the app that ISSUED the token, not always the public one', async () => {
  // Shopify refuses a refresh presented by a different app, so a legacy
  // connection refreshed with the public app's secret is a dead store. The
  // column is new, and a connection from before it has none: that is legacy.
  for (const [app, expected] of [['public', 'pub-id'], ['legacy', 'legacy-id'], [undefined, 'legacy-id']]) {
    refreshedAs = null;
    const conn = {
      id: 'c', shop_domain: 'x.myshopify.com', auth_method: 'oauth', oauth_app: app, access_token: 'old',
      refresh_token: 'ref-old', token_expires_at: new Date(NOW + 60e3).toISOString(),
    };
    assert.equal(
      await L.ensureShopifyAccessToken(fakeAdmin(), conn, { fetchImpl: refreshed, now: NOW, env: BOTH_ENV }),
      'rotated');
    assert.equal(refreshedAs, expected, `oauth_app ${String(app)} must refresh as ${expected}`);
  }
});

await test('exchangeNonExpiringOfflineToken sends Shopify\'s migration grant, and asks for an expiring result', async () => {
  // The one-call migration of a token already issued: no merchant, no
  // reinstall. Every parameter here is required by Shopify, and `expiring`
  // most of all -- without it the exchange hands back ANOTHER non-expiring
  // token and the whole exercise is a no-op that looks like a success.
  let sent = null;
  const out = await L.exchangeNonExpiringOfflineToken({
    shop: 'x.myshopify.com', clientId: 'legacy-id', clientSecret: 'legacy-secret', token: 'shpat_old', now: NOW,
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://x.myshopify.com/admin/oauth/access_token');
      sent = Object.fromEntries(new URLSearchParams(init.body));
      return new Response(JSON.stringify({
        access_token: 'new-a', refresh_token: 'new-r', expires_in: 3600, refresh_token_expires_in: 7776000,
      }));
    },
  });
  assert.equal(sent.grant_type, 'urn:ietf:params:oauth:grant-type:token-exchange');
  assert.equal(sent.subject_token, 'shpat_old');
  assert.equal(sent.subject_token_type, 'urn:shopify:params:oauth:token-type:offline-access-token');
  assert.equal(sent.requested_token_type, 'urn:shopify:params:oauth:token-type:offline-access-token');
  assert.equal(sent.expiring, '1');
  assert.equal(out.accessToken, 'new-a');
  assert.equal(out.refreshToken, 'new-r');
  assert.equal(out.expiresAt, new Date(NOW + 3600e3).toISOString());

  // A response with no expiry would be a non-expiring token wearing the new
  // call's clothes. Storing it would mean reporting a migration that did not
  // happen, which is worse than failing.
  await assert.rejects(L.exchangeNonExpiringOfflineToken({
    shop: 'x.myshopify.com', clientId: 'legacy-id', clientSecret: 'legacy-secret', token: 'shpat_old', now: NOW,
    fetchImpl: async () => new Response(JSON.stringify({ access_token: 'a' })),
  }), /non-expiring/);

  // And the secret stays out of the error, like every other call here.
  await assert.rejects(L.exchangeNonExpiringOfflineToken({
    shop: 'x.myshopify.com', clientId: 'legacy-id', clientSecret: 'legacy-secret', token: 'shpat_old', now: NOW,
    fetchImpl: async () => new Response('invalid_subject_token legacy-secret', { status: 400 }),
  }), (e) => !String(e.message).includes('legacy-secret'));
});

// ── The one-call migration of tokens already issued ─────────────────────────
// scripts/shopify-migrate-offline-tokens.mjs, from the mutated copy written
// above; the Supabase client it would use is loaded inside main(), which
// nothing here calls.
const M = await import(pathToFileURL(join(dir, 'migrate.mjs')).href);

await test('the migration picks exactly the connections that hold a non-expiring token', () => {
  // An OAuth connection with no refresh token beside it IS a non-expiring one:
  // Shopify only issues a refresh token for an expiring grant.
  assert.equal(M.needsMigration({ auth_method: 'oauth', access_token: 'a' }), true);
  assert.equal(M.needsMigration({ auth_method: 'oauth', access_token: 'a', refresh_token: 'r' }), false,
    'a connection already migrated must not be exchanged again -- the old token is gone');
  assert.equal(M.needsMigration({ auth_method: 'oauth' }), false, 'nothing to exchange');
  assert.equal(M.needsMigration({ auth_method: 'client_credentials', access_token: 'a' }), false,
    'a client-credentials token already lives 24 hours and has no subject to exchange');
  assert.equal(M.needsMigration({ access_token: 'shpat_x' }), false,
    "a merchant's own pasted token belongs to the merchant's app, not to ours");
  assert.equal(M.appOf({ oauth_app: 'public' }), 'public');
  assert.equal(M.appOf({}), 'legacy', 'a connection from before the column is a legacy-app one');
});

await test('migrating a store stores the new pair under the OLD token, and skips an app it has no keys for', async () => {
  const conn = { id: 'c1', shop_domain: 'x.myshopify.com', auth_method: 'oauth', access_token: 'shpat_old' };

  // No credentials for the issuing app: report it, exchange nothing. Calling
  // Shopify first would burn the old token and leave the store with a pair
  // this process cannot store.
  const r0 = await M.migrateConnection(fakeAdmin(), conn, {
    env: PUB_ENV, fetchImpl: async () => { throw new Error('must not call Shopify'); }, now: NOW });
  assert.equal(r0.outcome, 'skipped');
  assert.match(r0.reason, /legacy app's credentials/);

  const admin = fakeAdmin();
  const r = await M.migrateConnection(admin, conn, {
    env: BOTH_ENV,
    now: NOW,
    fetchImpl: async (_u, init) => {
      const body = Object.fromEntries(new URLSearchParams(init.body));
      assert.equal(body.client_id, 'legacy-id', 'the exchange is signed by the app that issued the token');
      assert.equal(body.subject_token, 'shpat_old');
      return new Response(JSON.stringify({
        access_token: 'new-a', refresh_token: 'new-r', expires_in: 3600, refresh_token_expires_in: 7776000,
      }));
    },
  });
  assert.equal(r.outcome, 'migrated');
  const upd = admin.calls.find((c) => c.table === 'shopify_connections');
  assert.equal(upd.patch.access_token, 'new-a');
  assert.equal(upd.patch.refresh_token, 'new-r');
  assert.equal(upd.patch.token_expires_at, new Date(NOW + 3600e3).toISOString(),
    'without an expiry nothing would ever refresh it and the store dies in an hour');
  // Matched on the old token: two runs against the same store must not both
  // write, because only one of them holds the pair Shopify actually issued.
  assert.ok(upd.filters.some(([c, v]) => c === 'access_token' && v === 'shpat_old'),
    'the swap is conditional on the token it started from');
});

await test('an expiring token with no refresh token is refused, not stored', async () => {
  // Half a pair is worse than the token we started from: it dies in an hour,
  // `tokenNeedsRefresh` reads the absent refresh token as "nothing to
  // refresh", and the old token is already invalidated by the exchange.
  const admin = fakeAdmin();
  await assert.rejects(
    M.migrateConnection(admin, { id: 'c1', shop_domain: 'x.myshopify.com', auth_method: 'oauth', access_token: 'shpat_old' }, {
      env: BOTH_ENV,
      now: NOW,
      fetchImpl: async () => new Response(JSON.stringify({ access_token: 'new-a', expires_in: 3600 })),
    }),
    /no refresh token/,
  );
  assert.equal(admin.calls.filter((c) => c.table === 'shopify_connections' && c.patch).length, 0,
    'nothing is written, so the seven-day repeat of the exchange is still the way back');
});

await test('a lost write is reported with the seven-day recovery, not swallowed', async () => {
  const admin = fakeAdmin();
  admin.updateError = { message: 'connection reset' };
  await assert.rejects(
    M.migrateConnection(admin, { id: 'c1', shop_domain: 'x.myshopify.com', auth_method: 'oauth', access_token: 'shpat_old' }, {
      env: BOTH_ENV,
      now: NOW,
      fetchImpl: async () => new Response(JSON.stringify({
        access_token: 'new-a', refresh_token: 'new-r', expires_in: 3600, refresh_token_expires_in: 7776000,
      })),
    }),
    /seven days/,
    'Shopify has already retired the old token by now; the operator has to be told the way back',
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
  assert.equal((run.match(/await ensureShopifyAccessToken\(admin, connection, \{ env: shopifyAppEnv\(\) \}\)/g) || []).length, 2,
    'both sync-run paths refresh the token');
  // Every consumer has to hand over BOTH apps' credentials. Passing only the
  // public pair is what would leave a migrated legacy store unable to renew
  // its hour-long token.
  for (const p of ['supabase/functions/shopify-sync-run/index.ts', 'supabase/functions/test-shopify-connection/index.ts']) {
    const src = read(p);
    for (const key of ['SHOPIFY_PUBLIC_CLIENT_ID', 'SHOPIFY_PUBLIC_CLIENT_SECRET', 'SHOPIFY_CLIENT_ID', 'SHOPIFY_CLIENT_SECRET']) {
      assert.ok(src.includes(key), `${p} must pass ${key}`);
    }
  }
  const invite = read('supabase/functions/affiliate-invite/index.ts');
  for (const key of ['SHOPIFY_CLIENT_ID', 'SHOPIFY_CLIENT_SECRET']) {
    assert.ok(invite.includes(key), `affiliate-invite must pass ${key}`);
  }
  // And so must every workflow that runs a sync script, or the nightly run is
  // the thing that discovers the gap.
  for (const wf of ['shopify-sync', 'shopify-orders-backfill', 'shopify-attribution',
    'shopify-attribution-coverage', 'sales-freshness-check',
    // The first import. It spawns shopify-sync.mjs with its own environment,
    // and was the one left off this list: every retry past the token's hour
    // failed on "credentials are not configured".
    'integration-bootstrap']) {
    const src = read(`.github/workflows/${wf}.yml`);
    for (const key of ['SHOPIFY_CLIENT_ID', 'SHOPIFY_CLIENT_SECRET', 'SHOPIFY_PUBLIC_CLIENT_ID', 'SHOPIFY_PUBLIC_CLIENT_SECRET']) {
      assert.match(src, new RegExp(`^      ${key}: \\$\\{\\{ secrets\\.${key} \\}\\}$`, 'm'), `${wf}.yml must pass ${key}`);
    }
  }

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
