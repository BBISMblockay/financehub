'use strict';
// What /v2/billing.html shows BEFORE it knows who bills the workspace.
//
// Invoice history and the AI credit balance belong to the Stripe rail alone.
// Both sat in the markup, so every load of a Shopify-billed workspace painted
// "Invoice history / Loading…" and "AI credit / Workspace balance" and then took
// them away (seen live on a reload, 2026-12-30). Shopify's reviewer has paused
// the app over exactly what this page says before the rail is known.
//
// A recorder inside the page keeps every distinct text it ever showed, frame by
// frame, so the checks are about any moment of a load and not where it ended.
//
// Mutations (each must fail an assertion):
//   BILLING_PAINT_MUTATION=invoices-in-markup   Invoice history paints before the read
//   BILLING_PAINT_MUTATION=credit-in-markup     the credit balance paints before the read
//   BILLING_PAINT_MUTATION=unknown-is-stripe    a failed read draws the Stripe page
//   BILLING_PAINT_MUTATION=cached-is-trusted    the tab's cached company decides the rail
//   BILLING_PAINT_MUTATION=stripe-loses-invoices  Stripe workspaces never get the card
//   BILLING_PAINT_MUTATION=stripe-loses-credit    Stripe workspaces never get the balance
const assert = require('node:assert/strict');
const { startSuite } = require('../lib/harness');
const { tables } = require('../lib/payments-fixtures');

const MUTATIONS = {
  'invoices-in-markup': ['/billing.html', 'id="invoiceCard" hidden>', 'id="invoiceCard">'],
  'credit-in-markup': ['/billing.html', 'aria-labelledby="creditTitle" hidden>', 'aria-labelledby="creditTitle">'],
  'unknown-is-stripe': ['/billing.html', 'readBillingRail?.(sb) || null', "readBillingRail?.(sb) || 'stripe'"],
  'cached-is-trusted': ['/nav-config.js', "await ask('active_company_id')", 'global.__SILO_CONFIG__.getActiveCompany()?.id'],
  'stripe-loses-invoices': ['/billing.html', "el('invoiceCard').hidden = false;", ''],
  'stripe-loses-credit': ['/billing.html', "el('creditCard').hidden = false;", ''],
};
const mutation = process.env.BILLING_PAINT_MUTATION || '';
assert.ok(!mutation || MUTATIONS[mutation], `Unknown mutation ${mutation}`);

const RECORDER = `<script>
  window.__SEEN__ = [];
  (function look() {
    var main = document.querySelector('.silo-main');
    var t = main ? main.innerText : '';
    if (window.__SEEN__[window.__SEEN__.length - 1] !== t) window.__SEEN__.push(t);
    requestAnimationFrame(look);
  })();
</script>`;
const transform = (rel, source) => {
  let out = source;
  const [file, from, to] = MUTATIONS[mutation] || [];
  if (file && rel.endsWith(file)) {
    assert.ok(out.includes(from), `mutation ${mutation}: pattern missing`);
    out = out.split(from).join(to);
  }
  return rel.endsWith('/billing.html') ? out.replace('<head>', '<head>' + RECORDER) : out;
};

const STRIPE_ONLY = /stripe|invoice history|workspace balance|ai credit|top.?up|subscribe/i;
const offered = async (page) => (await page.evaluate(() => window.__SEEN__)).filter((t) => STRIPE_ONLY.test(t));
const failed = () => ({ __error: { message: 'canceling statement due to statement timeout', code: '57014' } });
const settledShopify = () => /Billed through Shopify/i.test(document.querySelector('#current').innerText);
const loading = () => /Loading…/.test(document.querySelector('#current')?.innerText || '')
  && !!document.querySelector('.silo-utility');
const unknown = () => !!document.querySelector('#btnRailRetry');
const settledStripe = () => !document.querySelector('#invoiceCard').hidden
  && /most recent/.test(document.querySelector('#invCount').textContent);

const PLAN = { ok: true, status: 'ACTIVE', plan_name: 'SILO', price_amount: 0,
  plan_url: 'https://example.test/plan', shop_domain: 'demo.myshopify.com' };
const answers = (status, body, delay) => ({ 'shopify-app-billing': { status, body, delay } });
const shopify = { billing_source_for_company: () => 'shopify',
  billing_entitlement: () => ({ source: 'shopify', state: 'subscribed' }) };
const slow = { ...shopify, billing_source_for_company: () => ({ __delay: 1200, rows: 'shopify' }) };

(async () => {
  const suite = await startSuite({ transform });
  let passed = 0;
  async function check(name, fn) { await fn(); passed++; console.log('PASS ' + name); }
  const open = (rpc, ready, more = {}) => suite.open(more.path || '/v2/billing.html', tables(),
    { rpc, ready, edge: answers(200, PLAN), ...more });
  // The last cards are drawn after the plan, so give them time to be wrong.
  const settle = (page) => page.waitForTimeout(400);
  try {
    await check('Shopify, slow read: only the plan card loads, on opening and on reload', async () => {
      const page = await open(slow, loading);
      for (const how of ['opening', 'reload']) {
        if (how === 'reload') { await page.reload(); await page.waitForFunction(loading); }
        assert.equal(await page.locator('.silo-main .bcn-card:visible').count(), 1, how);
        await page.waitForFunction(settledShopify);
        await settle(page);
        assert.deepEqual(await offered(page), [], how);
      }
    });

    await check('Shopify, fast read: opening, reload, and arriving from another page', async () => {
      const page = await open(shopify, settledShopify);
      await settle(page);
      assert.deepEqual(await offered(page), []);
      await page.reload();
      await page.waitForFunction(settledShopify);
      await settle(page);
      assert.deepEqual(await offered(page), []);
      const from = await open(shopify, () => !!document.querySelector('a[href*="billing.html"]'),
        { path: '/v2/settings-company.html' });
      await from.locator('a[href*="billing.html"]').first().click();
      await from.waitForURL(/billing\.html/);
      await from.waitForFunction(settledShopify);
      await settle(from);
      assert.deepEqual(await offered(from), []);
    });

    await check('Shopify, the first read failed: the second one answers', async () => {
      const page = await open({ ...shopify, billing_source_for_company: failed }, settledShopify);
      await settle(page);
      assert.deepEqual(await offered(page), []);
    });

    await check('nobody answers: Try again, and nothing else', async () => {
      const page = await open({ billing_source_for_company: failed, billing_entitlement: failed }, unknown);
      await settle(page);
      assert.deepEqual(await offered(page), []);
      assert.equal(await page.locator('.silo-main .bcn-card:visible').count(), 1);
      assert.equal(await page.getByRole('button', { name: 'Try again' }).isVisible(), true);
    });

    await check('Shopify’s own plan read slow, refused or failed: said as Shopify, no Stripe card', async () => {
      const late = await open(shopify, loading, { edge: answers(200, PLAN, 900) });
      await late.waitForFunction(() => /handled by Shopify/.test(document.querySelector('#payFootnote').innerText));
      assert.equal(await late.evaluate(loading), true, 'the rail was known and the plan still on its way');
      await late.waitForFunction(settledShopify);
      await settle(late);
      assert.deepEqual(await offered(late), []);
      for (const edge of [answers(500, { error: 'upstream' }),
        answers(200, { ok: false, error: 'shopify_partner_api_errors' })]) {
        const page = await open(shopify, settledShopify, { edge });
        await settle(page);
        assert.deepEqual(await offered(page), []);
      }
    });

    await check('a company this tab got wrong, or could not read, does not decide the page', async () => {
      const rpc = { active_company_id: () => 'shop', billing_entitlement: failed,
        billing_source_for_company: (args) => (args.p_company === 'shop' ? 'shopify' : 'stripe') };
      for (const more of [{ cachedCompany: { id: 'old' } }, { cachedCompany: null, noCompany: true }]) {
        const page = await open(rpc, settledShopify, more);
        await settle(page);
        assert.deepEqual(await offered(page), []);
      }
    });

    await check('Stripe: balance, plan and invoices load as before, on a slow read and a reload', async () => {
      const page = await open({ billing_source_for_company: () => ({ __delay: 800, rows: 'stripe' }) }, loading);
      for (const how of ['opening', 'reload']) {
        if (how === 'reload') await page.reload();
        await page.waitForFunction(settledStripe);
        const text = await page.locator('.silo-main').innerText();
        for (const want of [/AI credit/i, /Growth/, /Invoice history/, /Card details stay with Stripe/]) {
          assert.match(text, want, how);
        }
        assert.equal(await page.locator('#creditCard').isVisible(), true, how);
        assert.equal(await page.locator('#btnPortal').isVisible(), true, how);
        assert.doesNotMatch(await page.locator('#credit').innerText(), /Loading/, how);
      }
    });

    await check('Stripe, one read failed: the page still loads', async () => {
      const page = await open({ billing_source_for_company: failed,
        billing_entitlement: () => ({ source: 'stripe', state: 'subscribed' }) }, settledStripe);
      assert.equal(await page.locator('#creditCard').isVisible(), true);
    });
  } finally { await suite.close(); }
  console.log(`${passed} billing paint checks passed`);
})().catch((error) => { console.error(error); process.exitCode = 1; });
