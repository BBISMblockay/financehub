// The two Shopify App Pricing edge handlers, EXECUTED.
//
// Shopify paused SILO's public app on 2026-12-02 (reference 156519) because an
// App Store app may not charge for itself off platform. The answer is Shopify
// App Pricing, where SILO creates no charge at all: the merchant approves a
// plan on Shopify's own page, and these two handlers are the whole of SILO's
// side -- one reads the live subscription, the other listens for changes.
//
// What is checked here is the part that can lose a customer or take money
// wrongly:
//
//   * A FAILED READ NEVER WRITES. If the Partner API cannot be reached, or
//     answers with GraphQL errors, the mirror is left exactly as it was and the
//     caller is told it is stale. Writing 'none' on a failed read would lock a
//     paying merchant out of their own workspace, and the pay gate reads this
//     mirror.
//   * A STRIPE WORKSPACE IS NEVER SENT TO SHOPIFY, and a Shopify workspace
//     never reaches the Stripe handlers (that half is in
//     stripe-handlers.test.mjs).
//   * THE WEBHOOK'S SIGNATURE IS THE WHOLE AUTHORIZATION, so a bad one writes
//     nothing at all.
//   * AN UNINSTALL CLOSES ONLY THE APP THAT WAS UNINSTALLED. SILO's public app
//     being removed says nothing about a store's own custom app, and closing
//     that connection would stop a sync nobody asked to stop.
//
// Mutations (each must make a specific assertion fail):
//   APP_PRICING_MUTATION=write-on-failed-read   (a failed Partner read writes 'none')
//   APP_PRICING_MUTATION=any-rail               (the rail is not checked)
//   APP_PRICING_MUTATION=webhook-trusts-caller  (the HMAC is not checked)
//   APP_PRICING_MUTATION=uninstall-closes-all   (removing any app closes the public one)
//   APP_PRICING_MUTATION=trust-any-shape        (a 200 of the wrong shape is believed)
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHmac } from 'node:crypto';

const MUTATIONS = ['', 'write-on-failed-read', 'any-rail', 'webhook-trusts-caller',
  'uninstall-closes-all', 'trust-any-shape'];
const mutation = process.env.APP_PRICING_MUTATION || '';
assert.ok(MUTATIONS.includes(mutation), `Unknown mutation: ${mutation}`);

const load = async (path, bend) => {
  let src = await readFile(new URL(path, import.meta.url), 'utf8');
  if (bend) src = bend(src);
  return import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
};

const billing = await load('../../supabase/functions/shopify-app-billing/handler.mjs', (src) => {
  if (mutation === 'write-on-failed-read') {
    const from = `    if (answer.error) {`;
    assert.ok(src.includes(from));
    return src.replace(from, '    if (false) {');
  }
  if (mutation === 'any-rail') {
    const from = `    if (rail !== 'shopify') {`;
    assert.ok(src.includes(from));
    return src.replace(from, '    if (false) {');
  }
  if (mutation === 'trust-any-shape') {
    const from = '    if (!shaped) {';
    assert.ok(src.includes(from));
    return src.replace(from, '    if (false) {');
  }
  return src;
});

// The webhook imports the shared Shopify lib by relative path, which a data:
// URL cannot resolve -- so it is loaded from its own directory instead, and the
// mutations are applied to that text.
const WEBHOOK_SRC = new URL('../../supabase/functions/shopify-billing-webhook/handler.mjs',
  import.meta.url);
let webhookSrc = await readFile(WEBHOOK_SRC, 'utf8');
webhookSrc = webhookSrc.replace("from './shopify-auth-lib.mjs'",
  `from '${new URL('../../scripts/lib/shopify-auth-lib.mjs', import.meta.url).href}'`);
if (mutation === 'webhook-trusts-caller') {
  webhookSrc = webhookSrc.replace('if (!app) return json({ error: \'unauthorized\' }, 401);', '');
}
if (mutation === 'uninstall-closes-all') {
  const from = "if (app !== 'public') {";
  assert.ok(webhookSrc.includes(from), 'pattern missing');
  webhookSrc = webhookSrc.replace(from, 'if (false) {');
}
const webhook = await import(
  'data:text/javascript;base64,' + Buffer.from(webhookSrc).toString('base64'));

let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log(`PASS ${name}`); };

const CO = '11111111-2222-3333-4444-555555555555';
const USER = { id: 'user-1' };
const SHOP = 'cool-shop.myshopify.com';
const SECRET = 'public-app-secret';
const ENV = {
  SHOPIFY_APP_HANDLE: 'silo-ops',
  SHOPIFY_APP_GID: 'gid://shopify/App/42',
  SHOPIFY_PARTNER_ORG_ID: '7777',
  SHOPIFY_PARTNER_API_TOKEN: 'partner-token',
};

// ── Doubles ─────────────────────────────────────────────────────────────────
/** The slice of PostgREST these handlers use: select/eq/limit/maybeSingle and
 *  update(...).eq(...).select(). Rows are returned as given. */
function table(rows, { updateErr = null } = {}) {
  const calls = [];
  const api = {
    rows, calls,
    select() { return api; },
    eq(col, val) { calls.push(['eq', col, val]); return api; },
    limit() { return api; },
    async maybeSingle() { return { data: rows[0] ?? null, error: null }; },
    update(patch) {
      calls.push(['update', patch]);
      return {
        eq(col, val) { calls.push(['eq', col, val]); return this; },
        async select() {
          if (updateErr) return { data: null, error: { message: updateErr } };
          return { data: rows, error: null };
        },
      };
    },
  };
  return api;
}

function makeDb({ rail = 'shopify', connections, mirror = [], upsert = null } = {}) {
  const tables = {
    shopify_connections: table(connections === undefined
      ? [{ id: 'conn-1', shop_domain: SHOP, access_token: 'shpat_x', oauth_app: 'public', is_active: true }]
      : connections),
    shopify_app_subscriptions: table(mirror),
  };
  const rpcs = [];
  return {
    tables, rpcs,
    from: (name) => tables[name] ?? table([]),
    rpc: async (name, args) => {
      rpcs.push({ name, args });
      if (name === 'billing_source_for_company') return { data: rail, error: null };
      if (name === 'shopify_app_subscription_upsert') {
        return upsert ?? { data: { applied: true, company_entity_id: CO }, error: null };
      }
      if (name === 'shopify_app_uninstalled') return { data: { applied: true, closed: 1 }, error: null };
      throw new Error(`unexpected rpc ${name}`);
    },
  };
}

const makeCaller = ({ user = USER, ownerAdmin = true, gateErr = null } = {}) => ({
  auth: { getUser: async () => ({ data: { user }, error: user ? null : { message: 'no' } }) },
  rpc: async () => (gateErr ? { data: null, error: { message: gateErr } }
    : { data: ownerAdmin, error: null }),
  from: () => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { active_company_id: CO }, error: null }) }) }),
  }),
});

const PARTNER = 'https://partners.shopify.com/7777/api/2026-07/graphql.json';
const SUB = {
  billingPeriod: 'EVERY_30_DAYS',
  cancelAtEndOfCycle: false,
  trialEndsAt: '2026-12-10T00:00:00Z',
  currentBillingCycle: { startTime: '2026-12-03T00:00:00Z', endTime: '2027-01-02T00:00:00Z' },
  items: [{ handle: 'silo-299', description: 'SILO', price: { __typename: 'FlatRatePrice', currency: 'USD', amount: '299.0' } }],
};

function makeFetch({ partner = { data: { activeSubscription: SUB } }, partnerOk = true, shopId = 'gid://shopify/Shop/99' } = {}) {
  const urls = [];
  return {
    urls,
    impl: async (url) => {
      urls.push(String(url));
      if (String(url) === PARTNER) {
        if (!partnerOk) return { ok: false, status: 502 };
        return { ok: true, status: 200, json: async () => partner };
      }
      if (String(url).includes('/admin/api/')) {
        return { ok: true, status: 200, json: async () => ({ data: { shop: { id: shopId } } }) };
      }
      throw new Error(`unexpected url ${url}`);
    },
  };
}

const post = (handler, body, auth = 'Bearer jwt') => handler(new Request(
  'https://silo.test/shopify-app-billing',
  { method: 'POST', headers: auth ? { authorization: auth } : {}, body: JSON.stringify(body) }));

// ── shopify-app-billing ─────────────────────────────────────────────────────
await test('billing: only an owner-admin, and only with a token', async () => {
  const build = (caller) => billing.createHandler({
    createDb: () => makeDb(), createCaller: () => caller, env: ENV, fetchImpl: makeFetch().impl });

  assert.equal((await post(build(makeCaller()), { action: 'status' }, null)).status, 401);
  assert.equal((await post(build(makeCaller({ user: null })), { action: 'status' })).status, 401);
  assert.equal((await post(build(makeCaller({ gateErr: 'integration_revoked' })), { action: 'status' })).status, 401);
  assert.equal((await post(build(makeCaller({ ownerAdmin: false })), { action: 'status' })).status, 403);
  assert.equal((await post(build(makeCaller()), { action: 'nonsense' })).status, 400);
});

await test('billing: a Stripe-billed workspace is refused, and Shopify is never asked', async () => {
  const f = makeFetch();
  const handler = billing.createHandler({
    createDb: () => makeDb({ rail: 'stripe' }), createCaller: () => makeCaller(),
    env: ENV, fetchImpl: f.impl });
  const res = await post(handler, { action: 'status' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'not_a_shopify_billed_workspace');
  assert.equal(f.urls.length, 0, 'a Stripe workspace must not be looked up in Shopify');
});

await test('billing: status reads the live subscription and writes the mirror', async () => {
  const db = makeDb();
  const f = makeFetch();
  const handler = billing.createHandler({
    createDb: () => db, createCaller: () => makeCaller(), env: ENV, fetchImpl: f.impl });
  const res = await post(handler, { action: 'status' });
  assert.equal(res.status, 200);
  const up = db.rpcs.find((c) => c.name === 'shopify_app_subscription_upsert');
  assert.ok(up, 'the mirror is written');
  assert.equal(up.args.p_status, 'ACTIVE', 'an object means ACTIVE; activeSubscription carries no status');
  assert.equal(up.args.p_plan_handle, 'silo-299');
  assert.equal(Number(up.args.p_price_amount), 299);
  assert.equal(up.args.p_trial_ends_at, '2026-12-10T00:00:00Z');
  assert.equal(up.args.p_cycle_end_at, '2027-01-02T00:00:00Z');
  assert.equal(up.args.p_shop_gid, 'gid://shopify/Shop/99', 'the shop id is learned and kept');
  const body = await res.json();
  assert.equal(body.plan_url,
    'https://admin.shopify.com/store/cool-shop/charges/silo-ops/pricing_plans',
    'the only place a charge is approved');
});

await test('billing: no subscription is recorded as none, which is what locks the workspace', async () => {
  const db = makeDb();
  const handler = billing.createHandler({
    createDb: () => db, createCaller: () => makeCaller(), env: ENV,
    fetchImpl: makeFetch({ partner: { data: { activeSubscription: null } } }).impl });
  assert.equal((await post(handler, { action: 'status' })).status, 200);
  assert.equal(db.rpcs.find((c) => c.name === 'shopify_app_subscription_upsert').args.p_status, 'none');
});

await test('billing: a FAILED read writes nothing at all', async () => {
  for (const f of [makeFetch({ partnerOk: false }),
    makeFetch({ partner: { errors: [{ message: 'throttled' }] } })]) {
    const db = makeDb({ mirror: [{ company_entity_id: CO, shop_domain: SHOP, shop_gid: 'gid://shopify/Shop/99', status: 'ACTIVE', synced_at: '2026-11-01T00:00:00Z' }] });
    const handler = billing.createHandler({
      createDb: () => db, createCaller: () => makeCaller(), env: ENV, fetchImpl: f.impl });
    const res = await post(handler, { action: 'status' });
    const body = await res.json();
    assert.equal(body.stale, true);
    assert.equal(body.status, 'ACTIVE', 'the mirror stands');
    assert.equal(db.rpcs.some((c) => c.name === 'shopify_app_subscription_upsert'), false,
      'writing on a failed read is how a paying merchant gets locked out');
  }
});

await test('billing: a 200 that is not the answer we asked for is a failed read', async () => {
  // Review finding on #1482 (cycle 1, P1). Each of these is a 200 with no
  // GraphQL error, so the only thing separating it from "this merchant has no
  // subscription" is the SHAPE. Treating it as the latter writes 'none' and
  // locks a paying merchant out of their own workspace.
  for (const partner of [{ data: null }, {}, { data: {} },
    { data: { activeSubscription: 'yes' } }, { data: { somethingElse: 1 } }]) {
    const db = makeDb({ mirror: [{ company_entity_id: CO, shop_domain: SHOP,
      shop_gid: 'gid://shopify/Shop/99', status: 'ACTIVE', synced_at: '2026-11-01T00:00:00Z' }] });
    const handler = billing.createHandler({
      createDb: () => db, createCaller: () => makeCaller(), env: ENV,
      fetchImpl: makeFetch({ partner }).impl });
    const res = await post(handler, { action: 'status' });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.stale, true, JSON.stringify(partner));
    assert.equal(body.status, 'ACTIVE', 'the mirror stands');
    assert.equal(db.rpcs.some((c) => c.name === 'shopify_app_subscription_upsert'), false,
      `a malformed 200 must not be written down: ${JSON.stringify(partner)}`);
  }
  // And the one shape that DOES mean no subscription is still believed.
  const db = makeDb();
  const handler = billing.createHandler({
    createDb: () => db, createCaller: () => makeCaller(), env: ENV,
    fetchImpl: makeFetch({ partner: { data: { activeSubscription: null } } }).impl });
  await post(handler, { action: 'status' });
  assert.equal(db.rpcs.find((c) => c.name === 'shopify_app_subscription_upsert').args.p_status,
    'none', 'an explicit null is the merchant having no charge, and must still lock');
});

await test('billing: a mirror read minutes ago is reused, to spare the Partner API', async () => {
  const db = makeDb({ mirror: [{ company_entity_id: CO, shop_domain: SHOP, status: 'ACTIVE',
    shop_gid: 'gid://shopify/Shop/99', synced_at: new Date().toISOString() }] });
  const f = makeFetch();
  const handler = billing.createHandler({
    createDb: () => db, createCaller: () => makeCaller(), env: ENV, fetchImpl: f.impl });
  const body = await (await post(handler, { action: 'status' })).json();
  assert.equal(body.cached, true);
  assert.equal(f.urls.length, 0, 'four requests a second is the whole budget');

  // force is what the refresh button sends: a person pressing it means now.
  const forced = await (await post(handler, { action: 'status', force: true })).json();
  assert.equal(forced.cached, false);
  assert.ok(f.urls.includes(PARTNER));
});

await test('billing: plan_url needs the app handle, and says so rather than guessing', async () => {
  const handler = billing.createHandler({
    createDb: () => makeDb(), createCaller: () => makeCaller(),
    env: { ...ENV, SHOPIFY_APP_HANDLE: '' }, fetchImpl: makeFetch().impl });
  const res = await post(handler, { action: 'plan_url' });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, 'shopify_app_handle_not_configured');
});

await test('billing: a workspace with no public-app connection is a 409, not a crash', async () => {
  const handler = billing.createHandler({
    createDb: () => makeDb({ connections: [] }), createCaller: () => makeCaller(),
    env: ENV, fetchImpl: makeFetch().impl });
  assert.equal((await post(handler, { action: 'status' })).status, 409);
});

// ── shopify-billing-webhook ─────────────────────────────────────────────────
const sign = (raw, secret = SECRET) => createHmac('sha256', secret).update(raw).digest('base64');
const hook = (db, { topic, shop = SHOP, payload = {}, secret = SECRET } = {}) => {
  const raw = JSON.stringify(payload);
  const handler = webhook.createHandler({
    createDb: () => db,
    env: { SHOPIFY_PUBLIC_CLIENT_ID: 'pub', SHOPIFY_PUBLIC_CLIENT_SECRET: SECRET,
      SHOPIFY_CLIENT_ID: 'legacy', SHOPIFY_CLIENT_SECRET: 'legacy-secret' },
  });
  return handler(new Request('https://silo.test/shopify-billing-webhook', {
    method: 'POST',
    headers: {
      'X-Shopify-Topic': topic,
      'X-Shopify-Shop-Domain': shop,
      'X-Shopify-Hmac-Sha256': sign(raw, secret),
    },
    body: raw,
  }));
};

await test('webhook: a bad signature writes nothing', async () => {
  const db = makeDb();
  const res = await hook(db, { topic: 'app_subscriptions/update', secret: 'not-our-secret',
    payload: { app_subscription: { status: 'CANCELLED' } } });
  assert.equal(res.status, 401);
  assert.equal(db.rpcs.length, 0);
});

await test('webhook: a status change is mirrored in Shopify\'s own words', async () => {
  const db = makeDb();
  const res = await hook(db, { topic: 'app_subscriptions/update', payload: {
    app_subscription: { admin_graphql_api_id: 'gid://shopify/AppSubscription/5',
      name: 'SILO', status: 'FROZEN', currency: 'USD',
      admin_graphql_api_shop_id: 'gid://shopify/Shop/99' } } });
  assert.equal(res.status, 200);
  const up = db.rpcs.find((c) => c.name === 'shopify_app_subscription_upsert');
  assert.equal(up.args.p_status, 'FROZEN');
  assert.equal(up.args.p_subscription_gid, 'gid://shopify/AppSubscription/5');
  assert.equal(up.args.p_shop_gid, 'gid://shopify/Shop/99');
});

// What the database then does with it, on time and late, is run for real in
// shopify-privacy-webhook.test.mjs.
await test('webhook: an uninstall hands the shop and the time to the database, in one call when Shopify gave no time', async () => {
  const db = makeDb();
  const res = await hook(db, { topic: 'app/uninstalled', payload: { domain: SHOP } });
  assert.equal(res.status, 200);
  assert.deepEqual(db.rpcs.map((c) => c.name), ['shopify_app_uninstalled']);
  assert.equal(db.rpcs[0].args.p_shop, SHOP);
  assert.ok(Number.isFinite(Date.parse(db.rpcs[0].args.p_uninstalled_at)));
  const other = makeDb();
  await hook(other, { topic: 'app/uninstalled', secret: 'legacy-secret' });
  assert.equal(other.rpcs.length, 0, "removing another app touches neither this app's plan nor its connection");
});

await test('webhook: a topic it is not for is a 200 that says so', async () => {
  const db = makeDb();
  const body = await (await hook(db, { topic: 'orders/create', payload: {} })).json();
  assert.equal(body.handled, false);
  assert.equal(body.reason, 'topic_not_handled');
  assert.equal(db.rpcs.length, 0);
});

await test('webhook: a payload for a shop nobody claims is reported, not guessed at', async () => {
  const db = makeDb({ upsert: { data: { applied: false, reason: 'no_public_app_connection' }, error: null } });
  const body = await (await hook(db, { topic: 'app_subscriptions/update',
    payload: { app_subscription: { status: 'ACTIVE' } } })).json();
  assert.equal(body.handled, false);
  assert.equal(body.reason, 'no_public_app_connection');
});

console.log(`\n${passed} App Pricing checks passed`);

if (mutation) {
  console.error(`\nFAILED: mutation ${mutation} did not break the suite -- `
    + 'the property it removes is untested');
  process.exit(1);
}
