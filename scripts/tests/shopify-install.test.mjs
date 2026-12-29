/* Shopify-initiated install of the public app: the decisions
 * (scripts/lib/shopify-install-lib.mjs), and both edge function handlers
 * EXECUTED with fake Shopify + fake Supabase -- not just read.
 *
 * Proven:
 *   1. Every copy of both libs in the new functions is byte-identical.
 *   2. Launch timestamps: fresh only within the window; request kinds.
 *   3. Claim tokens: shape, hash, and that the redirect carries the token in
 *      the FRAGMENT; error redirects carry only known codes.
 *   4. shopify-app-install: nothing is written for an unsigned request; a
 *      signed launch starts OAuth at once with the public scopes; a stale
 *      launch is refused; the callback consumes its state, refuses another
 *      shop, exchanges the code and parks ONLY the claim's hash.
 *   5. shopify-install-claim: sign-in required; malformed claims refused;
 *      peek lists only workspaces the person may connect, with what each
 *      would do; a claim for a workspace they do not administer never reaches
 *      the database; a good claim calls the RPC with the hash; and `found`
 *      creates a workspace for a merchant who has none, on the SHOPIFY rail,
 *      refuses an unnamed one, passes the RPC's own refusal through, and
 *      never connects a store the founding refused.
 *   6. The page helper reads #claim / #error and refuses a malformed claim.
 *   7. The deploy workflow keeps shopify-app-install public and the claim
 *      function JWT-verified.
 *
 * Mutations (each must make this file FAIL):
 *   SHOPIFY_INSTALL_MUTATION=no-hmac       (the install handler skips the signature)
 *   SHOPIFY_INSTALL_MUTATION=any-claimer   (the claim handler skips mayConnect)
 *   SHOPIFY_INSTALL_MUTATION=stale-ok      (launchIsFresh always true)
 *   SHOPIFY_INSTALL_MUTATION=loose-consume (the callback proceeds without winning the state delete)
 *   SHOPIFY_INSTALL_MUTATION=append-park   (a reinstall adds a second parked token)
 *
 * No network, no database. Run: node scripts/tests/shopify-install.test.mjs */
import assert from 'node:assert/strict';
import { createHmac, createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, copyFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
const MFA_OK = async () => ({ ok: true }); // two-step check passes; its refusals: mfa-gate.test.mjs
const INTEG_OK = () => ({ ok: true }); // first-party caller; the gate's own refusals: integration-gate.test.mjs

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const mutation = process.env.SHOPIFY_INSTALL_MUTATION || '';
assert.ok(['', 'no-hmac', 'any-claimer', 'stale-ok', 'loose-consume', 'append-park', 'found-unnamed', 'found-ignores-refusal', 'no-import-id']
  .includes(mutation), `Unknown mutation ${mutation}`);

// Build each function in a temp dir so a mutation never touches the repo.
const tmp = mkdtempSync(join(tmpdir(), 'shopify-install-'));
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }));
function stage(fn, edits = {}) {
  const dir = join(tmp, fn);
  execFileSync('mkdir', ['-p', dir]);
  for (const f of ['handler.mjs', 'shopify-auth-lib.mjs', 'shopify-install-lib.mjs']) {
    let src = read(`supabase/functions/${fn}/${f}`);
    for (const [from, to] of edits[f] || []) {
      assert.ok(src.includes(from), `mutation anchor missing in ${fn}/${f}: ${from.slice(0, 60)}`);
      src = src.replace(from, to);
    }
    writeFileSync(join(dir, f), src);
  }
  return pathToFileURL(join(dir, 'handler.mjs')).href;
}
const libEdits = mutation === 'stale-ok'
  ? { 'shopify-install-lib.mjs': [['return ageSec <= LAUNCH_MAX_AGE_SEC && ageSec >= -LAUNCH_MAX_FUTURE_SEC;', 'return true;']] } : {};
const installEdits = { ...libEdits };
if (mutation === 'no-hmac') installEdits['handler.mjs'] = [["if (!(await verifyOAuthHmac(params, clientSecret))) return fail('invalid_signature');", '']];
if (mutation === 'loose-consume') installEdits['handler.mjs'] = [[
  "if (consumeErr || !Array.isArray(consumed) || consumed.length !== 1) return fail('invalid_or_expired_state');\n    const stateRow = consumed[0];",
  "const stateRow = consumed?.[0] ?? { shop_domain: shop };"]];
if (mutation === 'append-park') installEdits['handler.mjs'] = [
  ["db.from('shopify_pending_installs').upsert({", "db.from('shopify_pending_installs').insert({"],
  ["}, { onConflict: 'shop_domain' });", "});"]];
const claimEdits = {};
if (mutation === 'any-claimer') claimEdits['handler.mjs'] = [['if (!mayConnect({ profile, profileError, membership, membershipError, companyId: company })) {', 'if (false) {']];
if (mutation === 'no-import-id') claimEdits['handler.mjs'] = [[".eq('connection_id', connectionId).eq('status', 'pending')", '']];
if (mutation === 'found-unnamed') claimEdits['handler.mjs'] = [["if (!name) return json({ error: 'Name your workspace' }, 400);", '']];
if (mutation === 'found-ignores-refusal') claimEdits['handler.mjs'] = [
  ["if (foundErr) return json({ error: foundErr.message || 'Could not create the workspace' }, 400);", '']];
const { createInstallHandler } = await import(stage('shopify-app-install', installEdits));
const { createClaimHandler } = await import(stage('shopify-install-claim', claimEdits));
const L = await import(pathToFileURL(join(tmp, 'shopify-app-install', 'shopify-install-lib.mjs')).href);
const A = await import(pathToFileURL(join(tmp, 'shopify-app-install', 'shopify-auth-lib.mjs')).href);

let n = 0;
const test = async (name, fn) => { await fn(); n += 1; console.log(`ok ${n} - ${name}`); };

// ── A tiny fake of the supabase-js query builder ─────────────────────────────
function fakeDb(tables = {}, rpcs = {}, { failDelete = false } = {}) {
  const log = [];
  const db = {
    log, tables,
    rpc: async (name, args) => { log.push(['rpc', name, args]); return rpcs[name] ? rpcs[name](args) : { data: null, error: null }; },
    auth: { getUser: async (jwt) => ({ data: { user: db.users?.[jwt] ?? null } }) },
    from(table) {
      const rows = (tables[table] ||= []);
      const filters = [];
      let op = 'select', payload = null, conflict = null;
      const match = (r) => filters.every(([k, v, kind]) => {
        const val = k.includes('.') ? k.split('.').reduce((o, p) => o?.[p], r) : r[k];
        if (kind === 'in') return v.includes(val);
        if (kind === 'gt') return String(val) > String(v);
        return val === v;
      });
      const run = () => {
        if (op === 'insert') { rows.push(payload); log.push(['insert', table, payload]); return { data: null, error: null }; }
        if (op === 'upsert') {
          const i = rows.findIndex((r) => r[conflict] === payload[conflict]);
          if (i >= 0) rows[i] = { ...rows[i], ...payload }; else rows.push(payload);
          log.push(['upsert', table, payload, conflict]); return { data: null, error: null };
        }
        if (op === 'delete') {
          if (failDelete) { log.push(['delete-failed', table]); return { data: null, error: { message: 'timeout' } }; }
          const gone = [];
          for (let i = rows.length - 1; i >= 0; i -= 1) if (match(rows[i])) gone.push(...rows.splice(i, 1));
          log.push(['delete', table, filters]); return { data: gone, error: null };
        }
        return { data: rows.filter(match), error: null };
      };
      const b = {
        select() { return b; },
        insert(p) { op = 'insert'; payload = p; return b; },
        upsert(p, o) { op = 'upsert'; payload = p; conflict = o?.onConflict; return b; },
        delete() { op = 'delete'; return b; },
        eq(k, v) { filters.push([k, v, 'eq']); return b; },
        in(k, v) { filters.push([k, v, 'in']); return b; },
        gt(k, v) { filters.push([k, v, 'gt']); return b; },
        maybeSingle() { const r = run(); return Promise.resolve({ data: r.data?.[0] ?? null, error: null }); },
        then(res, rej) { return Promise.resolve(run()).then(res, rej); },
      };
      return b;
    },
  };
  return db;
}

const SECRET = 'shpss_test_secret';
const ENV = {
  SHOPIFY_PUBLIC_CLIENT_ID: 'pub-id', SHOPIFY_PUBLIC_CLIENT_SECRET: SECRET,
  SILO_APP_URL: 'https://get-silo.com', SHOPIFY_INSTALL_CALLBACK_URL: 'https://x.supabase.co/functions/v1/shopify-app-install',
};
function signed(params, secret = SECRET) {
  const p = new URLSearchParams(params);
  const msg = [...p.entries()].map(([k, v]) => `${k}=${v}`).sort().join('&');
  p.set('hmac', createHmac('sha256', secret).update(msg).digest('hex'));
  return `https://x.supabase.co/functions/v1/shopify-app-install?${p}`;
}
const NOW = 1_800_000_000_000;
const ts = String(Math.floor(NOW / 1000));
const get = (url) => new Request(url, { method: 'GET' });
const locationOf = (res) => res.headers.get('Location');

// ── 1. copies ────────────────────────────────────────────────────────────────
await test('every copy of both libs is identical', () => {
  for (const fn of ['shopify-app-install', 'shopify-install-claim']) {
    assert.equal(read(`supabase/functions/${fn}/shopify-auth-lib.mjs`), read('scripts/lib/shopify-auth-lib.mjs'), `${fn} auth lib drifted`);
    assert.equal(read(`supabase/functions/${fn}/shopify-install-lib.mjs`), read('scripts/lib/shopify-install-lib.mjs'), `${fn} install lib drifted`);
  }
});

// ── 2-3. decisions ───────────────────────────────────────────────────────────
await test('launch freshness and request kinds', () => {
  assert.equal(L.launchIsFresh(ts, NOW), true);
  assert.equal(L.launchIsFresh(String(Number(ts) - 301), NOW), false, 'older than 5 minutes');
  assert.equal(L.launchIsFresh(String(Number(ts) + 120), NOW), false, 'too far in the future');
  assert.equal(L.launchIsFresh('abc', NOW), false);
  const k = (o) => L.installRequestKind(new URLSearchParams(o));
  assert.equal(k({ shop: 's', hmac: 'h', timestamp: '1' }), 'launch');
  assert.equal(k({ shop: 's', hmac: 'h', code: 'c', state: 'n' }), 'callback');
  assert.equal(k({ shop: 's', hmac: 'h', code: 'c' }), 'invalid', 'code without state');
  assert.equal(k({ shop: 's', timestamp: '1' }), 'invalid', 'no signature');
});

await test('claim tokens: shape, hash, fragment-only redirect, known error codes only', async () => {
  const t = L.newClaimToken();
  assert.ok(L.isClaimToken(t));
  assert.notEqual(L.newClaimToken(), t);
  assert.equal(await L.hashClaim(t), createHash('sha256').update(t).digest('hex'));
  assert.equal(L.claimRedirect('https://a', t), `https://a/v2/shopify-install.html#claim=${t}`);
  assert.equal(L.errorRedirect('https://a', 'shop_mismatch'), 'https://a/v2/shopify-install.html#error=shop_mismatch');
  assert.equal(L.errorRedirect('https://a', '<script>'), 'https://a/v2/shopify-install.html#error=invalid_request');
  assert.equal(L.claimPlan(null), 'connect');
  assert.equal(L.claimPlan({ is_active: false, auth_method: 'client_credentials' }), 'connect');
  assert.equal(L.claimPlan({ is_active: true, auth_method: 'oauth', oauth_app: 'public' }), 'refresh');
  assert.equal(L.claimPlan({ is_active: true, auth_method: 'oauth', oauth_app: 'legacy' }), 'refuse');
  assert.equal(L.claimPlan({ is_active: true, auth_method: 'client_credentials' }), 'refuse');
});

// ── 4. shopify-app-install, executed ─────────────────────────────────────────
await test('install: not configured and unsigned requests write nothing', async () => {
  const db = fakeDb();
  const off = createInstallHandler({ env: {}, db, fetchImpl: () => { throw new Error('no network'); }, now: () => NOW });
  assert.match(locationOf(await off(get(signed({ shop: 'bat-nutz.myshopify.com', timestamp: ts })))), /#error=not_configured$/);
  const h = createInstallHandler({ env: ENV, db, fetchImpl: () => { throw new Error('no network'); }, now: () => NOW });
  const forged = await h(get(signed({ shop: 'bat-nutz.myshopify.com', timestamp: ts }, 'wrong-secret')));
  assert.match(locationOf(forged), /#error=invalid_signature$/);
  assert.equal(db.log.length, 0, 'nothing was written or purged for an unsigned request');
  assert.match(locationOf(await h(get('https://x/functions/v1/shopify-app-install?shop=evil.com&hmac=1&timestamp=1'))), /#error=invalid_request$/);
});

await test('install: a signed launch starts OAuth at once with the public scopes; a stale one is refused', async () => {
  const db = fakeDb();
  const h = createInstallHandler({ env: ENV, db, fetchImpl: () => { throw new Error('no network'); }, now: () => NOW });
  const res = await h(get(signed({ shop: 'bat-nutz.myshopify.com', timestamp: ts, host: 'abc' })));
  assert.equal(res.status, 302);
  const u = new URL(locationOf(res));
  assert.equal(u.origin + u.pathname, 'https://bat-nutz.myshopify.com/admin/oauth/authorize');
  assert.equal(u.searchParams.get('client_id'), 'pub-id');
  assert.equal(u.searchParams.get('scope'), A.PUBLIC_SCOPES.join(','));
  assert.equal(u.searchParams.get('redirect_uri'), ENV.SHOPIFY_INSTALL_CALLBACK_URL);
  const state = db.tables.shopify_install_states[0];
  assert.equal(u.searchParams.get('state'), state.nonce);
  assert.equal(state.shop_domain, 'bat-nutz.myshopify.com');
  const stale = await h(get(signed({ shop: 'bat-nutz.myshopify.com', timestamp: String(Number(ts) - 3600) })));
  assert.match(locationOf(stale), /#error=stale_launch$/);
  assert.equal(db.tables.shopify_install_states.length, 1, 'the stale launch stored no state');
});

await test('install: the callback consumes its state, exchanges the code and parks only the hash', async () => {
  const future = new Date(NOW + 60_000).toISOString();
  const db = fakeDb({ shopify_install_states: [
    { nonce: 'n1', shop_domain: 'bat-nutz.myshopify.com', expires_at: future },
    { nonce: 'n2', shop_domain: 'other.myshopify.com', expires_at: future },
  ] });
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push([url, init]);
    if (url.endsWith('/admin/oauth/access_token')) return new Response(JSON.stringify({ access_token: 'shpat_new', refresh_token: 'shprt_new', expires_in: 3600, refresh_token_expires_in: 7776000, scope: 'read_orders,read_products' }));
    return new Response(JSON.stringify({ shop: { name: 'Bat Nutz', currency: 'USD' } }));
  };
  const h = createInstallHandler({ env: ENV, db, fetchImpl, now: () => NOW });

  const mismatch = await h(get(signed({ shop: 'bat-nutz.myshopify.com', code: 'c', state: 'n2', timestamp: ts })));
  assert.match(locationOf(mismatch), /#error=shop_mismatch$/);
  assert.equal(calls.length, 0, 'no exchange for another store\'s state');
  assert.equal(db.tables.shopify_install_states.some((s) => s.nonce === 'n2'), false, 'the state was still consumed');

  const ok = await h(get(signed({ shop: 'bat-nutz.myshopify.com', code: 'the-code', state: 'n1', timestamp: ts })));
  const loc = locationOf(ok);
  assert.match(loc, /^https:\/\/get-silo\.com\/v2\/shopify-install\.html#claim=[A-Za-z0-9_-]{43}$/);
  const token = loc.split('#claim=')[1];
  // expiring=1 is the difference between a token the Admin API accepts and
  // one it refuses outright; form-encoded, as Shopify's token endpoint wants.
  assert.deepEqual(
    Object.fromEntries(new URLSearchParams(calls[0][1].body)),
    { client_id: 'pub-id', client_secret: SECRET, code: 'the-code', expiring: '1' },
  );
  const parked = db.tables.shopify_pending_installs[0];
  assert.equal(parked.claim_hash, createHash('sha256').update(token).digest('hex'));
  assert.ok(!JSON.stringify(parked).includes(token), 'the claim token itself is never stored');
  assert.equal(parked.access_token, 'shpat_new');
  // The refresh token is what keeps the connection alive past the first hour;
  // parking the access token alone would strand it (20261130200000).
  assert.equal(parked.refresh_token, 'shprt_new');
  assert.ok(Date.parse(parked.token_expires_at) > Date.now(), 'the parked install records when the access token dies');
  assert.ok(Date.parse(parked.refresh_token_expires_at) > Date.parse(parked.token_expires_at));
  assert.deepEqual(parked.scopes_granted, ['read_orders', 'read_products']);
  assert.equal(parked.shop_name, 'Bat Nutz');
  assert.equal(db.tables.shopify_install_states.length, 0, 'single-use state');

  const replay = await h(get(signed({ shop: 'bat-nutz.myshopify.com', code: 'the-code', state: 'n1', timestamp: ts })));
  assert.match(locationOf(replay), /#error=invalid_or_expired_state$/);
});

await test('install: the state is consumed atomically; a failed consume exchanges nothing', async () => {
  const future = new Date(NOW + 60_000).toISOString();
  const db = fakeDb({ shopify_install_states: [{ nonce: 'n1', shop_domain: 'bat-nutz.myshopify.com', expires_at: future }] },
    {}, { failDelete: true });
  const calls = [];
  const h = createInstallHandler({ env: ENV, db, fetchImpl: async (u) => { calls.push(u); return new Response('{}'); }, now: () => NOW });
  const res = await h(get(signed({ shop: 'bat-nutz.myshopify.com', code: 'c', state: 'n1', timestamp: ts })));
  assert.match(locationOf(res), /#error=invalid_or_expired_state$/);
  assert.equal(calls.length, 0, 'no code exchange when this request did not win the consume');
  const expiredDb = fakeDb({ shopify_install_states: [{ nonce: 'n1', shop_domain: 'bat-nutz.myshopify.com', expires_at: new Date(NOW - 1).toISOString() }] });
  const h2 = createInstallHandler({ env: ENV, db: expiredDb, fetchImpl: async (u) => { calls.push(u); return new Response('{}'); }, now: () => NOW });
  assert.match(locationOf(await h2(get(signed({ shop: 'bat-nutz.myshopify.com', code: 'c', state: 'n1', timestamp: ts })))), /invalid_or_expired_state/);
  assert.equal(calls.length, 0, 'an expired state exchanges nothing');
});

await test('install: a reinstall replaces the earlier parked token (newest wins per store)', async () => {
  const future = new Date(NOW + 60_000).toISOString();
  const db = fakeDb({ shopify_install_states: [
    { nonce: 'a', shop_domain: 'bat-nutz.myshopify.com', expires_at: future },
    { nonce: 'b', shop_domain: 'bat-nutz.myshopify.com', expires_at: future },
  ] });
  let n = 0;
  const fetchImpl = async (url) => url.endsWith('/admin/oauth/access_token')
    ? new Response(JSON.stringify({ access_token: `tok-${++n}`, refresh_token: `ref-${n}`, expires_in: 3600, refresh_token_expires_in: 7776000, scope: 'read_orders' }))
    : new Response('{}');
  const h = createInstallHandler({ env: ENV, db, fetchImpl, now: () => NOW });
  const first = locationOf(await h(get(signed({ shop: 'bat-nutz.myshopify.com', code: 'c1', state: 'a', timestamp: ts }))));
  const second = locationOf(await h(get(signed({ shop: 'bat-nutz.myshopify.com', code: 'c2', state: 'b', timestamp: ts }))));
  const rows = db.tables.shopify_pending_installs;
  assert.equal(rows.length, 1, 'one parked token per store');
  assert.equal(rows[0].access_token, 'tok-2');
  assert.equal(rows[0].claim_hash, createHash('sha256').update(second.split('#claim=')[1]).digest('hex'));
  assert.notEqual(rows[0].claim_hash, createHash('sha256').update(first.split('#claim=')[1]).digest('hex'),
    'the earlier claim link no longer matches anything');
  assert.equal(db.log.find((e) => e[0] === 'upsert')[3], 'shop_domain');
});

// ── 5. shopify-install-claim, executed ───────────────────────────────────────
const coA = '11111111-1111-1111-1111-111111111111', coB = '22222222-2222-2222-2222-222222222222';
const CLAIM = L.newClaimToken();
function claimDb() {
  const db = fakeDb({
    shopify_pending_installs: [{ claim_hash: createHash('sha256').update(CLAIM).digest('hex'), shop_domain: 'bat-nutz.myshopify.com',
      shop_name: 'Bat Nutz', expires_at: new Date(Date.now() + 3_600_000).toISOString() }],
    profiles: [{ id: 'u1', role: 'user', active_company_id: coA, is_active: true }],
    entity_memberships: [
      { user_id: 'u1', entity_id: coA, role: 'admin', entity: { title: 'Bat Nutz', entity_type: 'company' } },
      { user_id: 'u1', entity_id: coB, role: 'member', entity: { title: 'Other Co', entity_type: 'company' } },
    ],
    shopify_connections: [],
  }, { shopify_claim_pending_install: () => ({ data: [{ outcome: 'connected', connection_id: 'c1', shop_domain: 'bat-nutz.myshopify.com' }], error: null }) });
  db.users = { jwt1: { id: 'u1' } };
  return db;
}
const post = (body, jwt = 'jwt1') => new Request('https://x/functions/v1/shopify-install-claim', {
  method: 'POST', headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

await test('claim: sign-in required, malformed claims refused, unknown claims expired', async () => {
  const h = createClaimHandler({ checkMfa: MFA_OK, checkIntegration: INTEG_OK, admin: claimDb() });
  assert.equal((await h(post({ action: 'peek', claim: CLAIM }, 'nobody'))).status, 401);
  assert.equal((await h(post({ action: 'peek', claim: 'short' }))).status, 400);
  assert.equal((await h(post({ action: 'drop', claim: CLAIM }))).status, 400);
  assert.equal((await h(post({ action: 'peek', claim: L.newClaimToken() }))).status, 410);
});

await test('claim: peek lists only workspaces this person may connect, with the plan for each', async () => {
  const h = createClaimHandler({ checkMfa: MFA_OK, checkIntegration: INTEG_OK, admin: claimDb() });
  const res = await h(post({ action: 'peek', claim: CLAIM }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.shop_domain, 'bat-nutz.myshopify.com');
  assert.deepEqual(body.workspaces, [{ company_entity_id: coA, title: 'Bat Nutz', plan: 'connect' }], 'a member-only workspace is not offered');
});

await test('claim: a workspace the person does not administer never reaches the database', async () => {
  const db = claimDb();
  const h = createClaimHandler({ checkMfa: MFA_OK, checkIntegration: INTEG_OK, admin: db });
  const res = await h(post({ action: 'claim', claim: CLAIM, company_entity_id: coB }));
  assert.equal(res.status, 403);
  assert.equal(db.log.some((e) => e[0] === 'rpc'), false, 'the claim RPC was not called');
});

await test('claim: a good claim calls the RPC with the hash, never the token', async () => {
  const db = claimDb();
  const h = createClaimHandler({ checkMfa: MFA_OK, checkIntegration: INTEG_OK, admin: db });
  const res = await h(post({ action: 'claim', claim: CLAIM, company_entity_id: coA }));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).outcome, 'connected');
  const [, name, args] = db.log.find((e) => e[0] === 'rpc');
  assert.equal(name, 'shopify_claim_pending_install');
  assert.deepEqual(args, { p_claim_hash: createHash('sha256').update(CLAIM).digest('hex'), p_company: coA, p_user: 'u1' });
});

await test('claim and found: the page is told which import to start, and only this store\'s waiting one', async () => {
  const rows = [
    { id: 'job-other-store', company_entity_id: coA, integration: 'shopify', connection_id: 'c2', status: 'pending' },
    { id: 'job-finished', company_entity_id: coA, integration: 'shopify', connection_id: 'c1', status: 'done' },
    { id: 'job-now', company_entity_id: coA, integration: 'shopify', connection_id: 'c1', status: 'pending' },
  ];
  for (const [db, body] of [
    [claimDb(), { action: 'claim', claim: CLAIM, company_entity_id: coA }],
    [foundDb(), { action: 'found', claim: CLAIM, company: 'Bat Nutz', timezone: 'America/Los_Angeles', currency: 'USD' }],
  ]) {
    db.tables.integration_bootstrap_jobs = rows;
    const h = createClaimHandler({ checkMfa: MFA_OK, checkIntegration: INTEG_OK, admin: db });
    assert.equal((await (await h(post(body))).json()).import_job_id, 'job-now', body.action);
  }
  const none = createClaimHandler({ checkMfa: MFA_OK, checkIntegration: INTEG_OK, admin: claimDb() });
  const out = await (await none(post({ action: 'claim', claim: CLAIM, company_entity_id: coA }))).json();
  assert.equal(out.import_job_id, null);
  assert.equal(out.outcome, 'connected', 'nothing to start is not a failed connect');
});

await test('in-app connect: a new or reopened store starts its import through the same function', async () => {
  const src = readFileSync(new URL('../../supabase/functions/shopify-oauth-callback/index.ts', import.meta.url), 'utf8');
  assert.match(src, /rpc\('shopify_start_first_import', \{\s*p_connection: saved\.id,\s*p_user: stateRow\.user_id,\s*p_reopened: !!existing && existing\.is_active !== true/);
  assert.match(src, /select\('id, is_active'\)/, 'reopened is judged from the row as it was before this connect');
});

// ── 5b. `found`: the App Store merchant who has no workspace at all ──────────
// Before this action, peek returned an empty list and the page said "you are
// not an admin of a SILO workspace" -- an App Store install could not become a
// customer. The install claim is the authorization: it exists only because
// this browser finished an OAuth install of this store.
function foundDb({ foundErr = null, claimErr = null } = {}) {
  const db = fakeDb({
    shopify_pending_installs: [{ claim_hash: createHash('sha256').update(CLAIM).digest('hex'),
      shop_domain: 'bat-nutz.myshopify.com', shop_name: 'Bat Nutz', shop_currency: 'CAD',
      expires_at: new Date(Date.now() + 3_600_000).toISOString() }],
    profiles: [{ id: 'u1', role: 'user', active_company_id: null, is_active: true }],
    entity_memberships: [],
    shopify_connections: [],
  }, {
    shopify_found_company_from_install: () => (foundErr
      ? { data: null, error: { message: foundErr } }
      : { data: { ok: true, entity_id: coA, company: 'Bat Nutz', billing_source: 'shopify' }, error: null }),
    shopify_claim_pending_install: () => (claimErr
      ? { data: null, error: { message: claimErr } }
      : { data: [{ outcome: 'connected', connection_id: 'c1', shop_domain: 'bat-nutz.myshopify.com' }], error: null }),
  });
  db.users = { jwt1: { id: 'u1' } };
  return db;
}

await test('found: a merchant with no workspace is never a dead end -- peek says so, found fixes it', async () => {
  const db = foundDb();
  const h = createClaimHandler({ checkMfa: MFA_OK, checkIntegration: INTEG_OK, admin: db });
  const peek = await (await h(post({ action: 'peek', claim: CLAIM }))).json();
  assert.deepEqual(peek.workspaces, [], 'this is the state the page used to dead-end on');
  assert.equal(peek.shop_currency, 'CAD', 'the page defaults the currency from Shopify, not from a guess');

  const res = await h(post({ action: 'found', claim: CLAIM, company: '  Bat Nutz  ', timezone: 'America/Los_Angeles', currency: 'usd' }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.outcome, 'connected');
  assert.equal(body.company_entity_id, coA);

  const calls = db.log.filter((e) => e[0] === 'rpc').map((e) => [e[1], e[2]]);
  const found = calls.find((c) => c[0] === 'shopify_found_company_from_install');
  assert.ok(found, 'the founding RPC was not called');
  assert.equal(found[1].p_claim_hash, createHash('sha256').update(CLAIM).digest('hex'),
    'the claim token itself must never leave the browser');
  assert.equal(found[1].p_company, 'Bat Nutz', 'the typed name is trimmed before it becomes a company');
  assert.equal(found[1].p_user, 'u1', 'the workspace is founded for the signed-in person, not for a body field');
  // Founding and connecting are two statements; the store is attached to the
  // company that was just created, never to one named by the caller.
  const claimed = calls.find((c) => c[0] === 'shopify_claim_pending_install');
  assert.deepEqual(claimed[1], { p_claim_hash: found[1].p_claim_hash, p_company: coA, p_user: 'u1' });
});

await test('found: an unnamed or over-long workspace is refused before the database', async () => {
  const db = foundDb();
  const h = createClaimHandler({ checkMfa: MFA_OK, checkIntegration: INTEG_OK, admin: db });
  for (const company of ['', '   ', 42, null, 'x'.repeat(121)]) {
    const res = await h(post({ action: 'found', claim: CLAIM, company, timezone: 'America/Los_Angeles', currency: 'USD' }));
    assert.equal(res.status, 400, `${JSON.stringify(company)} was accepted as a workspace name`);
  }
  assert.equal(db.log.some((e) => e[0] === 'rpc'), false, 'nothing reached the database');
});

await test("found: the RPC's own refusal is what the merchant reads, and nothing is connected", async () => {
  const db = foundDb({ foundErr: 'SILO cannot anchor daily reporting to that timezone' });
  const h = createClaimHandler({ checkMfa: MFA_OK, checkIntegration: INTEG_OK, admin: db });
  const res = await h(post({ action: 'found', claim: CLAIM, company: 'Bat Nutz', timezone: 'Mars/Olympus', currency: 'USD' }));
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /anchor daily reporting/);
  assert.equal(db.log.filter((e) => e[0] === 'rpc' && e[1] === 'shopify_claim_pending_install').length, 0,
    'a store was connected to a workspace that was never created');
});

await test('found: a workspace that is created but not connected says so, and keeps the claim usable', async () => {
  const db = foundDb({ claimErr: 'timeout' });
  const h = createClaimHandler({ checkMfa: MFA_OK, checkIntegration: INTEG_OK, admin: db });
  const res = await h(post({ action: 'found', claim: CLAIM, company: 'Bat Nutz', timezone: 'America/Los_Angeles', currency: 'USD' }));
  // 200, not an error: the workspace exists and the person is in it. Telling
  // them it failed would send them round to found a second one.
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.outcome, 'founded_not_connected');
  assert.equal(body.company_entity_id, coA);
  assert.match(body.error, /connect/i);
});

await test('found: the page names the workspace after the store, and the form exists to type it in', () => {
  const ctx = { window: {}, URLSearchParams, encodeURIComponent };
  vm.runInNewContext(read('v2/shopify-install.js'), ctx);
  const P = ctx.window.SiloShopifyInstall;
  assert.equal(P.defaultWorkspaceName('Bat Nutz', 'bat-nutz.myshopify.com'), 'Bat Nutz');
  // No shop name from Shopify: the subdomain, opened out -- never the raw
  // myshopify.com domain, which reads as a URL rather than a business.
  assert.equal(P.defaultWorkspaceName('', 'bat-nutz.myshopify.com'), 'Bat Nutz');
  assert.equal(P.defaultWorkspaceName(null, 'state_forty_eight.myshopify.com'), 'State Forty Eight');
  assert.equal(P.defaultWorkspaceName(null, null), '');
  const html = read('v2/shopify-install.html');
  for (const id of ['siNew', 'siName', 'siTz', 'siCur', 'siCreate']) {
    assert.ok(html.includes(`id="${id}"`), `the founding form has no ${id}`);
  }
  // Every flex container the page hides with .hidden needs its own [hidden]
  // rule, or the class's display wins over the browser's built-in one and the
  // form, the workspace list and the Connect button all stay on screen under
  // "your store is connected" (beacon.css says so at its own [hidden] rules).
  for (const sel of ['.si-list[hidden]', '.si-actions[hidden]', '.si-new[hidden]']) {
    assert.ok(html.includes(sel), `${sel} has no display:none rule, so hiding it does nothing`);
  }
  const js = read('v2/shopify-install.js');
  assert.match(js, /action: 'found'/, 'the page never calls the found action');
  assert.ok(!/not an admin of a SILO workspace/.test(js) || /openFounding/.test(js),
    'the page still dead-ends instead of offering to create a workspace');
});

// ── 6. page helper ───────────────────────────────────────────────────────────
await test('the page reads #claim / #error and refuses a malformed claim', () => {
  const ctx = { window: {}, URLSearchParams, encodeURIComponent };
  vm.runInNewContext(read('v2/shopify-install.js'), ctx);
  const P = ctx.window.SiloShopifyInstall;
  assert.equal(P.parseFragment(`#claim=${CLAIM}`).claim, CLAIM);
  assert.equal(P.parseFragment('#claim=short').claim, null);
  assert.equal(P.parseFragment('#error=stale_launch').error, 'stale_launch');
  assert.match(P.errorText('stale_launch'), /expired/);
  assert.equal(P.errorText('<b>'), P.errorText('invalid_request'), 'unknown codes get the generic text');
  assert.equal(P.loginUrl(), '/pages/login.html?next=%2Fv2%2Fshopify-install.html');
  for (const code of L.INSTALL_ERRORS) assert.ok(P.errorText(code), `page has words for ${code}`);
});

// ── 7. deploy workflow ───────────────────────────────────────────────────────
await test('deploy: shopify-app-install is public on every path; the claim function keeps JWT', () => {
  const wf = read('.github/workflows/deploy-edge-function.yml');
  const m = /NO_JWT_FUNCTIONS="([^"]*)"/.exec(wf);
  assert.ok(m, 'NO_JWT_FUNCTIONS not found');
  const list = m[1].split(/\s+/);
  assert.ok(list.includes('shopify-app-install'), 'Shopify presents no Supabase JWT to the App URL');
  assert.ok(!list.includes('shopify-install-claim'), 'the claim function must verify the caller');
});

console.log(`\n${n} passed`);
