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
const fs = require('node:fs');
const path = require('node:path');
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
  // The whole point of the Shopify card: a balance, a meter and an
  // included/top-up split are three numbers that cannot exist on this rail.
  'credit-on-shopify': ["if (_rail === 'shopify') {\n      el('creditCard').hidden = true;\n      el('usageCard').hidden = true;\n      return;\n    }", ''],
  'swallow-detail': ['${sh.detail ? ` <span class="bcn-mono">${esc(sh.detail)}</span>` : \'\'}', ''],
  // The markup paints before readRail() answers, so anything it NAMES is on
  // screen for every workspace -- including a Shopify-billed one. Shopify's
  // reviewer quoted both of these back at us on 2026-12-11 (requirement
  // 1.2.1); they had been moved out of the markup's reach, and these two
  // mutations put them back.
  'markup-names-stripe': ['<div class="bil-sub" id="planCardSub"></div>',
    '<div class="bil-sub" id="planCardSub">Secure checkout with Stripe.</div>'],
  'plan-card-paints': ['<div class="bcn-card bil-card" id="planCard" hidden>',
    '<div class="bcn-card bil-card" id="planCard">'],
  // The Shopify rail must SAY Shopify where the Stripe rail says Stripe; the
  // reviewer read this very line.
  // An unknown rail is not a Stripe one. The page drew no Stripe surfaces for
  // it, but Refresh still said "Asking Stripe…" and called the Stripe
  // function -- at a merchant whose rail we had simply failed to read.
  'unknown-rail-asks-stripe': ['  let _rail = null;', "  let _rail = 'stripe';"],
  'shopify-rail-keeps-stripe-words': [
    "      foot.innerHTML = '<span data-pay-icon=\"lock\"></span> Payment is handled by Shopify, on your Shopify bill.';",
    "      foot.innerHTML = '<span data-pay-icon=\"lock\"></span> Card details stay with Stripe.';"],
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
      // Every word Refresh puts on screen, not whichever one survived the
      // round trip: the Stripe line is the FIRST one, and it is gone in a blink.
      await refresh.evaluate(() => {
        window.__SEEN__ = [];
        new MutationObserver(() => window.__SEEN__.push(document.getElementById('status').textContent))
          .observe(document.getElementById('status'), { childList: true, characterData: true, subtree: true });
      });
      await refresh.locator('#btnSync').click();
      await refresh.waitForFunction(() => (window.__SEEN__ || []).length > 0);
      const seen = (await refresh.evaluate(() => window.__SEEN__)).join(' | ');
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

    // ── The Shopify rail shows one bill, not two billing systems ───────────
    const CREDIT = {
      state: 'active', account_exists: true, available_micros: 64800000,
      included_micros: 14800000, purchased_micros: 50000000, pending_micros: 0,
      is_admin: true, can_top_up: true, packs_configured: true,
      period: { start: '2026-11-10T12:00:00Z', end: '2026-12-10T12:00:00Z', source: 'subscription' },
      used_this_period_micros: 15200000,
      usage_by_feature: [{ feature: 'ask_silo', charged_micros: 15200000, succeeded: 84, free_failures: 0, pending: 0 }],
      on_deck: { enabled: true, cap_state: 'within', attempts_this_month: 12 },
    };
    const USAGE = {
      ok: true, enabled: true, can_edit: true,
      period_start: '2026-11-10T12:00:00Z', period_end: '2026-12-10T12:00:00Z',
      billed_cents: { ai: 412 }, unbilled_micros: { affiliate_studio: 900000 },
      monthly_ceiling_micros: 50000000, held_micros: 0,
    };
    const shopPage = await suite.open('/v2/billing.html', { profiles: [{ id: 'test-user', role: 'owner' }] }, {
      rpc: { ...rpc,
        ai_credit_summary: Function('return () => (' + JSON.stringify(CREDIT) + ')')(),
        billing_usage_summary: Function('return () => (' + JSON.stringify(USAGE) + ')')(),
        is_exec_or_owner: () => true },
      edge: { 'shopify-app-billing': { status: 200, body: SHOPIFY_STATUS } },
      ready: () => !!document.getElementById('invUsage')
        && !!document.getElementById('invUsage').textContent.trim(),
    });
    await check('no credit balance, meter or top-up split on the Shopify rail', async () => {
      // The fixture is a FULL credit summary: without the rail guard every one
      // of these draws, which is the "two billing systems" the card looked like.
      assert.equal(await shopPage.locator('#creditCard').isVisible(), false,
        'the AI credit balance card is a Stripe-rail surface');
      assert.equal(await shopPage.locator('#usageCard').isVisible(), false,
        'credit usage is counted against a balance this rail does not have');
      const page = (await shopPage.locator('.bil-page').textContent()).replace(/\s+/g, ' ');
      assert.doesNotMatch(page, /Top-up credit left/);
      assert.doesNotMatch(page, /Included credit left/);
      assert.doesNotMatch(page, /Top up /);
    });
    await check('the spend controls stay -- they decide what reaches the Shopify bill', async () => {
      const usage = (await shopPage.locator('#invUsageCard').textContent()).replace(/\s+/g, ' ');
      assert.match(usage, /Usage on your Shopify bill/, 'one usage surface, named for the right bill');
      assert.match(usage, /Charge AI usage on my Shopify bill/);
      assert.doesNotMatch(usage, /monthly subscription/, 'that is the Stripe rail\'s sentence');
      assert.equal(await shopPage.locator('#iuCeiling').isVisible(), true,
        'the monthly ceiling is a spend control, not Stripe noise');
      assert.equal(await shopPage.locator('#iuOn').isVisible(), true);
    });
    await check('the footer stops promising a credit balance that can run out', async () => {
      const disc = (await shopPage.locator('.pay-disclosure').textContent()).replace(/\s+/g, ' ');
      assert.doesNotMatch(disc, /AI credit runs out/,
        'nothing runs out on this rail; the caps are what bound spend');
      assert.match(disc, /Shopify bill/);
    });

    // ── Nothing names a payment processor before the rail is known ─────────
    // The page's own markup, as it is served. Everything in it is on screen
    // from first paint, for every workspace, whichever rail bills it -- and
    // two round trips happen before JS can take a word of it back.
    await check('the Billing markup names no payment processor at all', async () => {
      const file = path.join(__dirname, '..', '..', 'billing.html');
      const html = transform('/billing.html', fs.readFileSync(file, 'utf8'));
      const markup = html.slice(0, html.indexOf('<script>'))
        .replace(/<!--[\s\S]*?-->/g, '');     // comments are not painted
      assert.doesNotMatch(markup, /Stripe/i,
        'a Shopify-billed workspace would see this before readRail() answers');
      assert.match(markup, /id="planCard" hidden/,
        'the plans card must not paint before the rail is known');
    });

    await check('and on the Shopify rail the whole page never says Stripe', async () => {
      const page = await shopPage.locator('.silo-main').innerText();
      assert.doesNotMatch(page, /Stripe/i, `the page said: ${page.replace(/\s+/g, ' ').slice(0, 400)}`);
    });

    // The same strings DO belong on the Stripe rail: taking them out of the
    // markup must not take them out of the product.
    const stripePage = await suite.open('/v2/billing.html', { profiles: [{ id: 'test-user', role: 'owner' }] }, {
      rpc: { billing_source_for_company: () => 'stripe',
        billing_entitlement: () => [{ source: 'stripe', state: 'trialing', required: true, locked: false }],
        is_exec_or_owner: () => true },
      ready: () => !!document.getElementById('payFootnote')
        && !!document.getElementById('payFootnote').textContent.trim(),
    });
    await check('a Stripe-billed workspace is still told who takes the card', async () => {
      const page = (await stripePage.locator('.bil-page').textContent()).replace(/\s+/g, ' ');
      assert.match(page, /Card details stay with Stripe/);
      const disc = (await stripePage.locator('.pay-disclosure').textContent()).replace(/\s+/g, ' ');
      assert.match(disc, /Manage cards, plan changes and cancellation in Stripe/);
    });

    // ── A rail nobody could read names nobody ───────────────────────────────
    const railDown = await suite.open('/v2/billing.html', { profiles: [{ id: 'test-user', role: 'owner' }] }, {
      rpc: {
        billing_source_for_company: () => ({ __error: { message: 'boom', code: '42883' } }),
        billing_entitlement: () => ({ __error: { message: 'boom', code: '42883' } }),
      },
      // Stubbed so that a call would be RECORDED rather than escaping to the
      // network -- the assertion below is that neither is called at all.
      edge: { 'stripe-billing': { status: 200, body: {} },
        'shopify-app-billing': { status: 200, body: SHOPIFY_STATUS } },
      ready: () => !!document.getElementById('btnRailRetry'),
    });
    await check('Refresh on an unreadable rail names nobody and calls nobody', async () => {
      await railDown.evaluate(() => {
        window.__SEEN__ = [];
        new MutationObserver(() => window.__SEEN__.push(document.getElementById('status').textContent))
          .observe(document.getElementById('status'), { childList: true, characterData: true, subtree: true });
      });
      await railDown.locator('#btnSync').click();
      await railDown.waitForFunction(() => (window.__SEEN__ || []).length > 0);
      const seen = (await railDown.evaluate(() => window.__SEEN__)).join(' | ');
      assert.doesNotMatch(seen, /Stripe/i, `Refresh said: ${seen}`);
      assert.match(seen, /could not be read/, `Refresh said: ${seen}`);
      const calls = await railDown.evaluate(() => (window.__EDGE_CALLS__ || []).map((c) => c.name));
      assert.deepEqual(calls, [], 'it asked a billing system we have no reason to think bills them');
    });

    console.log(`\n${passed} passed`);
  } finally {
    await suite.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
