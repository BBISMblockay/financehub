'use strict';
// What happens AFTER a Shopify store is attached to a workspace, on the real
// /v2/shopify-install.html.
//
// The page used to stop at "your store is connected" with a link. For a
// Shopify App Store reviewer that reads as the end of the road: they have
// installed the app, and nothing has told them to pick a plan. So the page now
// carries on by itself -- to Billing when Shopify bills this workspace (a plan
// is the next thing it needs), and to Integrations for everyone else (sync
// is). The rail is READ, never assumed, and the link stays on the page so a
// blocked redirect is still a way forward.
//
// Mutations (each must fail an assertion):
//   SHOPIFY_CONTINUE_MUTATION=always-integrations  the rail is ignored
//   SHOPIFY_CONTINUE_MUTATION=always-billing       everyone is sent to Billing
//   SHOPIFY_CONTINUE_MUTATION=no-redirect          the page stops, as before
//   SHOPIFY_CONTINUE_MUTATION=no-link              the redirect is the only way on
const assert = require('node:assert/strict');
const { startSuite } = require('../lib/harness');

const MUTATIONS = {
  'always-integrations': ["return rail === 'shopify' ? '/v2/billing.html' : '/v2/integrations.html';",
    "return '/v2/integrations.html';"],
  'always-billing': ["return rail === 'shopify' ? '/v2/billing.html' : '/v2/integrations.html';",
    "return '/v2/billing.html';"],
  'no-redirect': ['function goOn(href) { setTimeout(() => { location.href = href; }, 1600); }',
    'function goOn(href) { void href; }'],
  'no-link': ["? 'Taking you to Billing to choose your plan. <a href=\"/v2/billing.html\">Go now</a>.'",
    "? 'Taking you to Billing to choose your plan.'"],
};
const mutation = process.env.SHOPIFY_CONTINUE_MUTATION || '';
assert.ok(!mutation || mutation in MUTATIONS, `Unknown mutation ${mutation}`);
const transform = (rel, source) => {
  if (!mutation || !rel.endsWith('/shopify-install.js')) return source;
  const [from, to] = MUTATIONS[mutation];
  assert.ok(source.includes(from), `mutation ${mutation}: pattern missing`);
  return source.split(from).join(to);
};

const CLAIM = 'c'.repeat(43);
const CO = '11111111-1111-1111-1111-111111111111';
const PEEK = {
  shop_domain: 'silo-dev.myshopify.com', shop_name: 'Silo Dev', shop_currency: 'USD',
  expires_at: '2099-01-01T00:00:00Z',
  workspaces: [{ company_entity_id: CO, title: 'Shopify App Review', plan: 'connect' }],
};

(async () => {
  const suite = await startSuite({ transform });
  let passed = 0;
  const check = async (name, fn) => { await fn(); passed += 1; console.log('PASS ' + name); };

  // The rail is the only thing that differs between the two runs.
  const open = (rail) => suite.open(`/v2/shopify-install.html#claim=${CLAIM}`, {}, {
    rpc: {
      billing_source_for_company: new Function(`return () => ${JSON.stringify(rail)}`)(),
      set_active_company: () => null,
    },
    edge: {
      'shopify-install-claim': [
        { status: 200, body: PEEK },
        { status: 200, body: { outcome: 'connected', connection_id: 'c1', shop_domain: PEEK.shop_domain } },
      ],
    },
    ready: () => !document.getElementById('siActions').hidden,
  });

  // Connect the store and wait for the page to say so. The redirect it then
  // starts is a REAL navigation, so each test waits for the URL itself --
  // nothing about where the page goes is faked.
  async function connect(page) {
    await page.locator('#siConnect').click();
    await page.waitForFunction(() => /is connected/.test(document.getElementById('siSub').textContent));
  }

  try {
    const shopify = await open('shopify');
    await connect(shopify);
    await check('a Shopify-billed workspace is taken to Billing, where the plan is', async () => {
      const sub = await shopify.locator('#siSub').textContent();
      assert.match(sub, /Billing to choose your plan/, `said: ${sub}`);
      assert.equal(await shopify.locator('#siSub a[href="/v2/billing.html"]').count(), 1,
        'no link, so a blocked redirect would be a dead end');
      await shopify.waitForURL('**/v2/billing.html', { timeout: 8000 });
    });

    const stripe = await open('stripe');
    await connect(stripe);
    await check('every other workspace is taken to Integrations, to turn sync on', async () => {
      const sub = await stripe.locator('#siSub').textContent();
      assert.match(sub, /Integrations/, `said: ${sub}`);
      assert.doesNotMatch(sub, /plan/i, 'a Stripe workspace has no Shopify plan to choose');
      await stripe.waitForURL('**/v2/integrations.html', { timeout: 8000 });
    });

    console.log(`\n${passed} passed`);
  } finally {
    await suite.close();
  }
})().catch((e) => { console.error(e && e.message ? e.message : e); process.exit(1); });
