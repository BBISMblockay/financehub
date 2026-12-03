'use strict';
// Coming back from Shopify's plan selection page, on the real /v2/billing.html.
//
// Shopify hosts plan selection and sends the merchant back to the app's
// Redirect URL with `plan_handle` appended. Billing caches the Shopify status
// answer for five minutes to protect the Partner API's budget, and that cache
// is exactly wrong on this one arrival: the merchant would be shown the plan
// they had BEFORE approving, seconds after approving. So that arrival, and
// only that arrival, forces a fresh read.
//
// What is checked:
//   1. Arriving with ?plan_handle forces the read (force: true on the wire)
//      and says, in words, that the plan is set.
//   2. The parameter is dropped afterwards, so a reload is an ordinary load
//      and does not force a second read of a budgeted API.
//   3. An ordinary visit does NOT force -- the cache is there for a reason.
//   4. Refresh says "Asking Shopify", never "Asking Stripe". A Shopify App
//      Store reviewer must never see Stripe named in SILO; that is what the
//      app was paused over, and this line ran before the rail branch.
//   5. A read SILO could not complete says so. The function answers 200 with
//      ok:false so that a failed read never locks anybody, and with no mirror
//      yet that is indistinguishable from "no subscription" unless the page
//      looks -- so it used to tell a merchant who may be paying that they
//      have no plan and are locked.
//
// Mutations (each must fail an assertion):
//   SHOPIFY_RETURN_MUTATION=never-force   the arrival reads the cache
//   SHOPIFY_RETURN_MUTATION=always-force  every visit forces a fresh read
//   SHOPIFY_RETURN_MUTATION=keep-param    the parameter survives the arrival
const assert = require('node:assert/strict');
const { startSuite } = require('../lib/harness');

const MUTATIONS = {
  'never-force': ["new URLSearchParams(location.search).has('plan_handle')", 'false'],
  'always-force': ["new URLSearchParams(location.search).has('plan_handle')", 'true'],
  'keep-param': ["history.replaceState(null, '', location.pathname + location.hash);", ''],
  'stripe-word': ["setStatus(_rail === 'shopify' ? 'Asking Shopify…' : 'Asking Stripe…', 'info');",
    "setStatus('Asking Stripe…', 'info');"],
  'unread-is-no-plan': ['const unreadable = sh.ok === false;', 'const unreadable = false;'],
  // The error CODE alone does not say which of Shopify's three refusals it was
  // ("Only public apps...", "Shop not found", feature not enabled). Shopify's
  // own sentence is the only thing that tells whoever has to fix it apart.
  'swallow-detail': ['${sh.detail ? ` <span class="bcn-mono">${esc(sh.detail)}</span>` : \'\'}', ''],
};
const mutation = process.env.SHOPIFY_RETURN_MUTATION || '';
assert.ok(!mutation || mutation in MUTATIONS, `Unknown mutation ${mutation}`);
// Each mutation breaks one guard in the REAL page, served broken to the browser.
const transform = (rel, source) => {
  if (!mutation || !rel.endsWith('/billing.html')) return source;
  const [from, to] = MUTATIONS[mutation];
  assert.ok(source.includes(from), `mutation ${mutation}: pattern missing`);
  return source.split(from).join(to);
};

const SHOPIFY_STATUS = {
  ok: true, status: 'ACTIVE', plan_name: 'SILO', plan_handle: 'siloplan',
  plan_url: 'https://admin.shopify.com/store/demo/charges/getsilo/pricing_plans',
  shop_domain: 'demo.myshopify.com', synced_at: '2026-12-03T20:00:00Z',
};

// Only the rail and the entitlement are faked; everything else is the page.
const rpc = {
  billing_source_for_company: () => 'shopify',
  billing_entitlement: () => [{ source: 'shopify', state: 'active', required: true, locked: false }],
};

(async () => {
  const suite = await startSuite({ transform });
  let passed = 0;
  const check = async (name, fn) => { await fn(); passed += 1; console.log('PASS ' + name); };

  const open = (path) => suite.open(path, { profiles: [{ id: 'test-user', role: 'owner' }] }, {
    rpc,
    edge: { 'shopify-app-billing': { status: 200, body: SHOPIFY_STATUS } },
    ready: () => !!window.__EDGE_CALLS__
      && window.__EDGE_CALLS__.some((c) => c.name === 'shopify-app-billing'),
  });

  try {
    const back = await open('/v2/billing.html?plan_handle=siloplan');
    await check('coming back from Shopify forces a fresh read, not the five-minute cache', async () => {
      const calls = await back.evaluate(() => window.__EDGE_CALLS__
        .filter((c) => c.name === 'shopify-app-billing').map((c) => c.body));
      assert.ok(calls.length, 'the page never asked Shopify for the status');
      assert.equal(calls[0].action, 'status');
      assert.equal(calls[0].force, true,
        'the merchant would be shown the plan they had before approving');
    });

    await check('and the merchant is told, in their words, that the plan is set', async () => {
      const text = await back.locator('#status').textContent();
      assert.match(text, /plan is set/i);
      assert.match(text, /Shopify/, 'it must be clear which rail bills them');
    });

    await check('the parameter is dropped, so a reload is not a second forced read', async () => {
      const url = await back.evaluate(() => location.search);
      assert.equal(url, '', `the plan_handle parameter is still in the URL: ${url}`);
    });

    const plain = await open('/v2/billing.html');
    await check('an ordinary visit uses the cache -- the Partner API has a budget', async () => {
      const calls = await plain.evaluate(() => window.__EDGE_CALLS__
        .filter((c) => c.name === 'shopify-app-billing').map((c) => c.body));
      assert.ok(calls.length, 'the page never asked Shopify for the status');
      assert.notEqual(calls[0].force, true, 'every page load would force a fresh Partner API read');
    });

    // ── The two a reviewer would have hit ────────────────────────────────────
    const refresh = await open('/v2/billing.html');
    await check('Refresh says Shopify, never Stripe', async () => {
      await refresh.locator('#btnSync').click();
      const seen = await refresh.locator('#status').textContent();
      assert.match(seen, /Shopify/, `Refresh said: ${seen}`);
      assert.doesNotMatch(seen, /Stripe/i,
        'a Shopify App Store reviewer must never see Stripe named in SILO');
    });

    const unread = await suite.open('/v2/billing.html', { profiles: [{ id: 'test-user', role: 'owner' }] }, {
      rpc,
      // What the function really answers when it cannot reach the Partner API:
      // 200, ok:false, stale, and a mirror that is empty because none exists.
      edge: { 'shopify-app-billing': { status: 200,
        body: { ok: false, error: 'shopify_partner_api_not_configured', stale: true,
          status: 'none', plan_url: SHOPIFY_STATUS.plan_url } } },
      ready: () => !!window.__EDGE_CALLS__
        && window.__EDGE_CALLS__.some((c) => c.name === 'shopify-app-billing'),
    });
    await check('a plan SILO could not read never reads as "no plan, you are locked"', async () => {
      const card = (await unread.locator('#current').textContent()).replace(/\s+/g, ' ');
      assert.doesNotMatch(card, /locked until a plan is chosen/,
        'a merchant who may be paying was told they have no plan');
      assert.match(card, /not read/, 'the pill must not claim a plan state SILO does not know');
      assert.match(card, /Partner credentials are not set/, 'it must say what actually went wrong');
      assert.match(card, /shopify_partner_api_not_configured/, 'and name it, so someone can fix it');
    });

    const refused = await suite.open('/v2/billing.html', { profiles: [{ id: 'test-user', role: 'owner' }] }, {
      rpc,
      // A GraphQL error from the Partner API. The code is the same for all
      // three of Shopify's refusals, so the sentence Shopify sent is the only
      // thing that says which one happened.
      edge: { 'shopify-app-billing': { status: 200,
        body: { ok: false, error: 'shopify_partner_api_errors',
          detail: 'Only public apps can access active subscription', stale: true,
          status: 'none', plan_url: SHOPIFY_STATUS.plan_url } } },
      ready: () => !!window.__EDGE_CALLS__
        && window.__EDGE_CALLS__.some((c) => c.name === 'shopify-app-billing'),
    });
    await check('when Shopify refuses the read, its own reason is on the page', async () => {
      const card = (await refused.locator('#current').textContent()).replace(/\s+/g, ' ');
      assert.doesNotMatch(card, /locked until a plan is chosen/);
      assert.match(card, /not read/);
      assert.match(card, /shopify_partner_api_errors/, 'the code must be named');
      assert.match(card, /Only public apps can access active subscription/,
        'without Shopify\'s own sentence nobody can tell which refusal it was');
    });

    console.log(`\n${passed} passed`);
  } finally {
    await suite.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
