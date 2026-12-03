/* The billing webhooks are registered PER STORE at install, not declared in
 * shopify.app.toml.
 *
 * Why this file exists: Shopify refused the whole app version on 2026-12-03
 * with "App-specific webhook subscriptions are not supported when
 * use_legacy_install_flow is enabled". Legacy install is not optional for
 * SILO (it is not embedded), so the two billing topics moved into the install
 * handler as shop-specific subscriptions. Nothing in CI would notice them
 * drifting back into the TOML, or the registration quietly failing every
 * install, so these checks do.
 *
 * Proven:
 *   1. The TOML declares the three compliance topics and NO app-specific
 *      `topics = [...]` subscription, which is what Shopify refuses.
 *   2. Both billing topics are registered, each at the webhook function's URL,
 *      with the store's own token.
 *   3. Shopify saying the address is already taken counts as registered, not
 *      as a failure: a reinstall must not report a problem that is not one.
 *   4. An install still succeeds when every registration fails -- the pay gate
 *      reads the live subscription, so a missing webhook costs promptness and
 *      nothing else.
 *   5. The delivery URL is derived from the install function's own URL, so the
 *      two cannot point at different projects, and SHOPIFY_BILLING_WEBHOOK_URL
 *      overrides it -- including through the deployed index.ts.
 *   6. A registration that NEVER ANSWERS still returns the claim link. The
 *      callback has already consumed its single-use state row by then, so a
 *      request that dies waiting cannot be retried: the merchant would have to
 *      start the install over, for a webhook nothing depends on.
 *   7. The token is parked BEFORE any registration is started, for the same
 *      reason.
 *
 * Mutations (each must make this file FAIL):
 *   SHOPIFY_HOOKS_MUTATION=hooks-fatal   (a registration failure fails the install)
 *   SHOPIFY_HOOKS_MUTATION=taken-is-fail ("already taken" counts as a failure)
 *   SHOPIFY_HOOKS_MUTATION=one-topic     (only the first topic is registered)
 *   SHOPIFY_HOOKS_MUTATION=await-hooks   (the redirect waits for registration)
 *   SHOPIFY_HOOKS_MUTATION=hooks-first   (registration runs before the token is parked)
 *
 * No network, no database. Run: node scripts/tests/shopify-billing-webhooks-install.test.mjs */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const mutation = process.env.SHOPIFY_HOOKS_MUTATION || '';
assert.ok(['', 'hooks-fatal', 'taken-is-fail', 'one-topic', 'await-hooks', 'hooks-first'].includes(mutation), `Unknown mutation ${mutation}`);

const EDITS = {
  'hooks-fatal': [[
    "        console.log('billing webhooks', shop, JSON.stringify(result));",
    "        if (Object.values(result).some((v) => v !== 'created' && v !== 'already')) return fail('save_failed');",
  ]],
  'taken-is-fail': [[
    "      out[topic] = errs.some((e) => /already been taken|already exists/i.test(e?.message || ''))\n        ? 'already' : 'refused';",
    "      out[topic] = 'refused';",
  ]],
  'one-topic': [[
    '  for (const topic of BILLING_WEBHOOK_TOPICS) {',
    '  for (const topic of BILLING_WEBHOOK_TOPICS.slice(0, 1)) {',
  ]],
  'await-hooks': [[
    '      waitUntil(registerBillingWebhooks({',
    '      await (registerBillingWebhooks({',
  ]],
  'hooks-first': [[
    '    const claim = newClaimToken();',
    "    await registerBillingWebhooks({ shop, accessToken, apiVersion, "
    + "callbackUrl: billingWebhookUrl(selfUrl, env.SHOPIFY_BILLING_WEBHOOK_URL), fetchImpl });\n"
    + '    const claim = newClaimToken();',
  ]],
};

// Build the function in a temp dir so a mutation never touches the repo.
const tmp = mkdtempSync(join(tmpdir(), 'shopify-hooks-'));
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }));
const dir = join(tmp, 'shopify-app-install');
execFileSync('mkdir', ['-p', dir]);
for (const f of ['handler.mjs', 'shopify-auth-lib.mjs', 'shopify-install-lib.mjs']) {
  let src = read(`supabase/functions/shopify-app-install/${f}`);
  for (const [from, to] of (f === 'handler.mjs' ? (EDITS[mutation] || []) : [])) {
    assert.ok(src.includes(from), `mutation anchor missing: ${from.slice(0, 60)}`);
    src = src.replace(from, to);
  }
  writeFileSync(join(dir, f), src);
}
const mod = await import(pathToFileURL(join(dir, 'handler.mjs')).href);
const lib = await import(pathToFileURL(join(dir, 'shopify-install-lib.mjs')).href);

const SECRET = 'test-secret';
const SHOP = 'silo-dev-s2bn17so.myshopify.com';
const SELF = 'https://proj.supabase.co/functions/v1/shopify-app-install';
const HOOK = 'https://proj.supabase.co/functions/v1/shopify-billing-webhook';

let failures = 0;
function check(name, fn) {
  try { fn(); console.log(`ok   ${name}`); } catch (e) { failures++; console.log(`FAIL ${name}\n     ${e.message}`); }
}
async function checkAsync(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failures++; console.log(`FAIL ${name}\n     ${e.message}`); }
}

// 1. The TOML must not carry an app-specific subscription.
check('the app config declares no app-specific webhook topics', () => {
  const toml = read('shopify.app.toml');
  const lines = toml.split('\n').filter((l) => /^\s*topics\s*=/.test(l));
  assert.deepEqual(lines, [],
    'shopify.app.toml declares `topics = [...]`; Shopify refuses that while use_legacy_install_flow is on');
  for (const t of ['customers/data_request', 'customers/redact', 'shop/redact']) {
    assert.ok(toml.includes(`"${t}"`), `compliance_topics is missing ${t}`);
  }
});

// 5. The delivery URL rides on the install function's own URL.
check('the webhook URL is derived from the install callback URL', () => {
  assert.equal(lib.billingWebhookUrl(SELF), HOOK);
  assert.equal(lib.billingWebhookUrl(SELF, 'https://elsewhere/x'), 'https://elsewhere/x');
  assert.equal(lib.billingWebhookUrl(null), null);
});

/** A fake Shopify that records every webhook registration it is asked for. */
function shopifyStub({ reply }) {
  const seen = [];
  const fetchImpl = async (url, opts = {}) => {
    if (url.includes('/graphql.json')) {
      const body = JSON.parse(opts.body);
      seen.push({ topic: body.variables.topic, callbackUrl: body.variables.sub.callbackUrl,
        token: opts.headers['X-Shopify-Access-Token'] });
      return reply(body.variables.topic);
    }
    if (url.includes('/admin/oauth/access_token')) {
      const body = JSON.stringify({ access_token: 'tok-live', expires_in: 3600,
        refresh_token: 'ref', refresh_token_expires_in: 7776000, scope: 'read_orders' });
      return { ok: true, status: 200, text: async () => body, json: async () => JSON.parse(body) };
    }
    if (url.includes('/shop.json')) return { ok: true, json: async () => ({ shop: { name: 'S', currency: 'USD' } }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { seen, fetchImpl };
}
const ok = () => ({ ok: true, json: async () => ({ data: { webhookSubscriptionCreate: {
  webhookSubscription: { id: 'gid://shopify/WebhookSubscription/1' }, userErrors: [] } } }) });
const taken = () => ({ ok: true, json: async () => ({ data: { webhookSubscriptionCreate: {
  webhookSubscription: null, userErrors: [{ field: ['callbackUrl'],
    message: 'Address for this topic has already been taken' }] } } }) });
const dead = () => ({ ok: false, status: 500, json: async () => ({}) });

// 2 & 3. registerBillingWebhooks itself.
await checkAsync('both topics are registered, at the webhook function, with the store token', async () => {
  const { seen, fetchImpl } = shopifyStub({ reply: ok });
  const out = await mod.registerBillingWebhooks({
    shop: SHOP, accessToken: 'tok-live', apiVersion: '2025-01', callbackUrl: HOOK, fetchImpl });
  assert.deepEqual(seen.map((s) => s.topic), ['APP_SUBSCRIPTIONS_UPDATE', 'APP_UNINSTALLED']);
  for (const s of seen) {
    assert.equal(s.callbackUrl, HOOK);
    assert.equal(s.token, 'tok-live', 'the store token must authorize the registration');
  }
  assert.deepEqual(out, { APP_SUBSCRIPTIONS_UPDATE: 'created', APP_UNINSTALLED: 'created' });
});

await checkAsync('a topic already registered at that address is not a failure', async () => {
  const { fetchImpl } = shopifyStub({ reply: taken });
  const out = await mod.registerBillingWebhooks({
    shop: SHOP, accessToken: 'tok-live', apiVersion: '2025-01', callbackUrl: HOOK, fetchImpl });
  assert.deepEqual(out, { APP_SUBSCRIPTIONS_UPDATE: 'already', APP_UNINSTALLED: 'already' });
});

// 4. A whole install, end to end, with Shopify refusing every registration.
function fakeDb(state) {
  return {
    rpc: async () => ({ data: null, error: null }),
    from(table) {
      const q = {
        insert: async () => ({ error: null }),
        upsert: async (row) => { state.parked = row; return { error: null }; },
        delete() { return q; },
        eq() { return q; },
        gt() { return q; },
        select: async () => ({ data: [{ nonce: 'n1', shop_domain: SHOP }], error: null }),
      };
      void table;
      return q;
    },
  };
}
/** Collects the work the handler hands off, so a test can await what
 *  production deliberately does not. */
function collector() {
  const pending = [];
  return { pending, waitUntil: (p) => { pending.push(p); } };
}

function signed(params) {
  const q = new URLSearchParams(params);
  q.delete('hmac');
  const msg = [...q.entries()].map(([k, v]) => `${k}=${v}`).sort().join('&');
  return `${SELF}?${msg}&hmac=${createHmac('sha256', SECRET).update(msg).digest('hex')}`;
}

await checkAsync('an install still succeeds when every webhook registration fails', async () => {
  const state = {};
  const { seen, fetchImpl } = shopifyStub({ reply: dead });
  const bg = collector();
  const handle = mod.createInstallHandler({
    env: { SHOPIFY_PUBLIC_CLIENT_ID: 'cid', SHOPIFY_PUBLIC_CLIENT_SECRET: SECRET,
      SHOPIFY_INSTALL_CALLBACK_URL: SELF, SILO_APP_URL: 'https://app' },
    db: fakeDb(state), fetchImpl, now: () => Date.now(), waitUntil: bg.waitUntil,
  });
  const res = await handle(new Request(signed({ code: 'c', state: 'n1', shop: SHOP, timestamp: '1' })));
  assert.equal(res.status, 302);
  const loc = res.headers.get('Location');
  assert.ok(loc.includes('#claim='), `install did not park a claim: ${loc}`);
  assert.equal(state.parked?.access_token, 'tok-live', 'the token must still be parked');
  await Promise.all(bg.pending);
  assert.equal(seen.length, 2, 'both topics must still have been attempted');
});

await checkAsync('a registration that never answers still returns the claim link', async () => {
  // The callback has already consumed its one-use state row, so an install
  // that dies waiting here cannot be retried at all.
  const state = {};
  let started = 0;
  const base = shopifyStub({ reply: ok });
  const fetchImpl = async (url, opts) => {
    if (url.includes('/graphql.json')) { started++; return new Promise(() => {}); }
    return base.fetchImpl(url, opts);
  };
  const bg = collector();
  const handle = mod.createInstallHandler({
    env: { SHOPIFY_PUBLIC_CLIENT_ID: 'cid', SHOPIFY_PUBLIC_CLIENT_SECRET: SECRET,
      SHOPIFY_INSTALL_CALLBACK_URL: SELF, SILO_APP_URL: 'https://app' },
    db: fakeDb(state), fetchImpl, now: () => Date.now(), waitUntil: bg.waitUntil,
  });
  const res = await Promise.race([
    handle(new Request(signed({ code: 'c', state: 'n1', shop: SHOP, timestamp: '1' }))),
    new Promise((r) => setTimeout(() => r('HUNG'), 1500)),
  ]);
  assert.notEqual(res, 'HUNG', 'the handler waited on a registration that never answers');
  assert.ok(res.headers.get('Location').includes('#claim='));
  assert.equal(state.parked?.access_token, 'tok-live');
  assert.equal(started, 1, 'registration must have been started, just not awaited');
});

await checkAsync('the token is parked before any registration starts', async () => {
  const state = {};
  const order = [];
  const base = shopifyStub({ reply: ok });
  const fetchImpl = async (url, opts) => {
    if (url.includes('/graphql.json')) order.push('register');
    return base.fetchImpl(url, opts);
  };
  const db = fakeDb(state);
  const from = db.from.bind(db);
  db.from = (t) => {
    const q = from(t);
    const upsert = q.upsert;
    q.upsert = async (row) => { order.push('park'); return upsert(row); };
    return q;
  };
  const bg = collector();
  const handle = mod.createInstallHandler({
    env: { SHOPIFY_PUBLIC_CLIENT_ID: 'cid', SHOPIFY_PUBLIC_CLIENT_SECRET: SECRET,
      SHOPIFY_INSTALL_CALLBACK_URL: SELF, SILO_APP_URL: 'https://app' },
    db, fetchImpl, now: () => Date.now(), waitUntil: bg.waitUntil,
  });
  await handle(new Request(signed({ code: 'c', state: 'n1', shop: SHOP, timestamp: '1' })));
  await Promise.all(bg.pending);
  assert.equal(order[0], 'park', `registration ran before the token was parked: ${order.join(' -> ')}`);
});

await checkAsync('a successful install registers both topics at the derived URL', async () => {
  const state = {};
  const { seen, fetchImpl } = shopifyStub({ reply: ok });
  const bg = collector();
  const handle = mod.createInstallHandler({
    env: { SHOPIFY_PUBLIC_CLIENT_ID: 'cid', SHOPIFY_PUBLIC_CLIENT_SECRET: SECRET,
      SHOPIFY_INSTALL_CALLBACK_URL: SELF, SILO_APP_URL: 'https://app' },
    db: fakeDb(state), fetchImpl, now: () => Date.now(), waitUntil: bg.waitUntil,
  });
  const res = await handle(new Request(signed({ code: 'c', state: 'n1', shop: SHOP, timestamp: '1' })));
  assert.ok(res.headers.get('Location').includes('#claim='));
  await Promise.all(bg.pending);
  assert.deepEqual(seen.map((s) => s.topic), ['APP_SUBSCRIPTIONS_UPDATE', 'APP_UNINSTALLED']);
  assert.deepEqual([...new Set(seen.map((s) => s.callbackUrl))], [HOOK]);
});

await checkAsync('the override reaches the handler from the deployed entrypoint', async () => {
  const index = read('supabase/functions/shopify-app-install/index.ts');
  assert.match(index, /SHOPIFY_BILLING_WEBHOOK_URL:\s*Deno\.env\.get\('SHOPIFY_BILLING_WEBHOOK_URL'\)/,
    'index.ts must pass SHOPIFY_BILLING_WEBHOOK_URL through, or the override is documented but dead');
  const state = {};
  const { seen, fetchImpl } = shopifyStub({ reply: ok });
  const bg = collector();
  const handle = mod.createInstallHandler({
    env: { SHOPIFY_PUBLIC_CLIENT_ID: 'cid', SHOPIFY_PUBLIC_CLIENT_SECRET: SECRET,
      SHOPIFY_INSTALL_CALLBACK_URL: SELF, SILO_APP_URL: 'https://app',
      SHOPIFY_BILLING_WEBHOOK_URL: 'https://moved/hook' },
    db: fakeDb(state), fetchImpl, now: () => Date.now(), waitUntil: bg.waitUntil,
  });
  await handle(new Request(signed({ code: 'c', state: 'n1', shop: SHOP, timestamp: '1' })));
  await Promise.all(bg.pending);
  assert.deepEqual([...new Set(seen.map((s) => s.callbackUrl))], ['https://moved/hook']);
});

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
