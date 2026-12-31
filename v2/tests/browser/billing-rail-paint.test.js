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
//   BILLING_PAINT_MUTATION=return-before-rail   a Stripe return address speaks before the read
//   BILLING_PAINT_MUTATION=return-lost-on-recovery  a Stripe return is never synced
//   BILLING_PAINT_MUTATION=forced-failure-hidden    a failed forced read says "Up to date"
//   BILLING_PAINT_MUTATION=refused-sync-skips-load  a refused sync leaves the unread page up
//   BILLING_PAINT_MUTATION=refresh-overlaps         two Refreshes run at once
//   BILLING_PAINT_MUTATION=refresh-trusts-old-rail    Refresh asks whoever billed it last
//   BILLING_PAINT_MUTATION=switch-keeps-stripe-cards  moving to Shopify leaves them until the plan loads
//   BILLING_PAINT_MUTATION=unread-keeps-stripe-cards  an unread Refresh leaves them up
//   BILLING_PAINT_MUTATION=failed-plan-is-no-plan     a failed Shopify read says "no plan"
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
  'return-before-rail': ['/billing.html', "    if (rail === 'stripe') {\n      if (back", "    if (true) {\n      if (back"],
  'return-lost-on-recovery': ['/billing.html', '    await finishStripeReturn(rail);\n', ''],
  'forced-failure-hidden': ['/billing.html', '!asked || ', ''],
  'refused-sync-skips-load': ['/billing.html', 'catch (e) { refused = e; }', 'catch (e) { throw e; }'],
  'refresh-overlaps': ['/billing.html', "el('btnSync').disabled = true;", ''],
  'refresh-trusts-old-rail': ['/billing.html', '        _rail = await readRail();\n        if', '        if'],
  'switch-keeps-stripe-cards': ['/billing.html', "      el('invUsageCard').hidden = true;\n    }\n    hideStripeCards();", '    }'],
  'unread-keeps-stripe-cards': ['/billing.html', '    _rail = null;\n    hideStripeCards();', '    _rail = null;'],
  'failed-plan-is-no-plan': ['/billing.html', "_shopify = { ok: false, error: 'read_failed' };", '_shopify = null;'],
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
        assert.doesNotMatch(await page.locator('#current').innerText(), /no plan|not configured/i,
          'a read that failed was reported as a merchant without a plan');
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

    // Everything said or labelled, not only the page's text.
    const names = (page) => page.evaluate(() => [...document.querySelectorAll('.silo-main [title], .silo-main [aria-label]')]
      .filter((n) => n.offsetParent).map((n) => n.title + ' ' + n.getAttribute('aria-label')).join(' | '));
    const calls = (page) => page.evaluate(() => window.__EDGE_CALLS__.map((c) => c.name));
    const both = { ...answers(200, PLAN, 900), 'stripe-billing': { status: 200, body: {} } };

    await check('a Stripe return address says and syncs nothing on a Shopify workspace', async () => {
      for (const q of ['checkout=done', 'checkout=cancelled', 'topup=done', 'topup=cancelled']) {
        const page = await open(slow, settledShopify, { path: '/v2/billing.html?' + q, edge: both });
        await settle(page);
        const seen = await page.evaluate(() => window.__SEEN__.join(' '));
        assert.doesNotMatch(seen, /stripe|cancelled|Subscription active|Payment received/i, q);
        assert.ok(!(await calls(page)).includes('stripe-billing'), q);
        assert.equal(await page.evaluate(() => location.search), '', q);
        await page.close();
      }
    });

    await check('the same address still thanks and syncs a Stripe workspace', async () => {
      const page = await open({ billing_source_for_company: () => 'stripe' }, settledStripe,
        { path: '/v2/billing.html?topup=done', edge: both });
      assert.match(await page.locator('#status').innerText(), /Payment received by Stripe/);
      assert.deepEqual(await calls(page), ['stripe-billing']);
      assert.equal(await page.evaluate(() => location.search), '');
    });

    await check('a Stripe return whose first read failed is synced once, before the page is drawn, or kept', async () => {
      const first = await open({ billing_source_for_company: () => ({ __error: 'network' }), billing_entitlement: () => {
        window.__ASKED__ = (window.__ASKED__ || 0) + 1;
        return window.__ASKED__ > 1 ? { source: 'stripe', state: 'subscribed' } : {};
      } }, () => window.__EDGE_CALLS__.length || /could not be read/.test(document.getElementById('current').innerText),
      { path: '/v2/billing.html?checkout=done', edge: both });
      await settle(first);
      // Either nobody answered (Try again, address kept) or it was finished:
      // never a drawn Stripe page with the return still outstanding.
      const state = await first.evaluate(() => ({ unread: /could not be read/.test(document.getElementById('current').innerText),
        search: location.search, calls: window.__EDGE_CALLS__.length }));
      assert.deepEqual(state, { unread: true, search: '?checkout=done', calls: 0 });
      assert.equal(await first.locator('#btnRailRetry').isVisible(), true);
      const again = await open({ billing_source_for_company: () => ({ __error: 'network' }),
        billing_entitlement: () => ({ source: 'stripe', state: 'subscribed' }) }, settledStripe,
      { path: '/v2/billing.html?checkout=done', edge: both });
      assert.deepEqual(await calls(again), ['stripe-billing']);
      assert.match(await again.locator('#status').innerText(), /Subscription active/);
    });

    // The rail answer changes under an open page.
    const CREDIT = () => ({ state: 'active', account_exists: true, available_micros: 5000000, included_micros: 5000000,
      purchased_micros: 0, pending_micros: 0, is_admin: true, can_top_up: true, packs_configured: false,
      used_this_period_micros: 1000000, usage_by_feature: [{ feature: 'ask_silo', charged_micros: 1000000, succeeded: 3 }] });
    const moving = { ai_credit_summary: CREDIT, billing_source_for_company: () => window.__RAIL__ || 'stripe',
      billing_entitlement: () => (window.__RAIL__ === 'down' ? {} : { source: window.__RAIL__ || 'stripe', state: 'subscribed' }) };
    const openStripe = async (edge) => {
      const page = await open(moving, settledStripe, { edge });
      assert.equal(await page.locator('#usageCard').isVisible(), true);
      return page;
    };
    const refresh = (page, rail) => page.evaluate((to) => {
      window.__RAIL__ = to; window.__SEEN__.length = 0; document.getElementById('btnSync').click();
    }, rail);

    await check('Refresh after a move to Shopify drops every Stripe card at once and asks only Shopify', async () => {
      const page = await openStripe(both);
      await refresh(page, 'shopify');
      await page.waitForFunction(() => /Asking Shopify/.test(document.getElementById('status').textContent));
      await page.waitForTimeout(100);
      assert.doesNotMatch(await page.locator('.silo-main').innerText(), STRIPE_ONLY, 'while the plan is still loading');
      assert.doesNotMatch(await names(page), /stripe/i);
      await page.waitForFunction(settledShopify);
      await settle(page);
      assert.doesNotMatch(await page.locator('.silo-main').innerText(), STRIPE_ONLY);
      assert.ok(!(await calls(page)).includes('stripe-billing'));
      const broken = await openStripe({ ...answers(500, { error: 'upstream' }), 'stripe-billing': { status: 200, body: {} } });
      await refresh(broken, 'shopify');
      await broken.waitForFunction(settledShopify);
      await broken.waitForFunction(() => /could not be read/.test(document.getElementById('status').textContent));
      assert.doesNotMatch(await broken.locator('.silo-main').innerText(), STRIPE_ONLY);
    });

    await check('Refresh when nobody answers takes the Stripe page down and does not say it worked', async () => {
      const page = await openStripe(both);
      await refresh(page, 'down');
      await page.waitForFunction(unknown);
      await settle(page);
      assert.doesNotMatch(await page.locator('.silo-main').innerText(), STRIPE_ONLY);
      assert.doesNotMatch(await names(page), /stripe/i);
      assert.match(await page.locator('#status').innerText(), /could not be read/);
    });

    await check('Refresh runs once at a time and reports what was refused, on the page it redrew', async () => {
      const page = await openStripe({ ...both, 'stripe-billing': { status: 403, body: { error: 'Owner or admin only' }, delay: 400 } });
      await refresh(page, 'down');
      await page.waitForFunction(unknown);
      await page.waitForFunction(() => !document.getElementById('btnSync').disabled);
      await refresh(page, 'stripe');
      await page.waitForFunction(() => /Asking/.test(document.getElementById('status').textContent));
      await page.evaluate(() => document.getElementById('btnSync').click());
      await page.waitForFunction(settledStripe);
      await page.waitForFunction(() => /Owner or admin only/.test(document.getElementById('status').textContent));
      assert.deepEqual(await calls(page), ['stripe-billing']);

      const cached = await open(shopify, settledShopify, { edge: both });
      await cached.evaluate(() => {
        const real = window.fetch;
        window.fetch = (url, init) => (/"force":true/.test(String(init?.body || ''))
          ? Promise.resolve(new Response('{"error":"upstream"}', { status: 500 })) : real(url, init));
        document.getElementById('btnSync').click();
      });
      await cached.waitForFunction(() => !document.getElementById('btnSync').disabled);
      assert.match(await cached.locator('#status').innerText(), /could not be read/);
    });

    await check('Refresh on a Stripe workspace, and after a move to Stripe, gives the whole page', async () => {
      const page = await openStripe(both);
      await refresh(page, 'stripe');
      await page.waitForFunction(() => /Up to date/.test(document.getElementById('status').textContent));
      assert.equal(await page.evaluate(settledStripe), true);
      await refresh(page, 'shopify');
      await page.waitForFunction(() => /Up to date/.test(document.getElementById('status').textContent));
      await refresh(page, 'stripe');
      await page.waitForFunction(settledStripe);
      await page.waitForFunction(() => /Up to date/.test(document.getElementById('status').textContent));
      const text = await page.locator('.silo-main').textContent();
      assert.doesNotMatch(text.replace(/Shopify journal/g, ''), /your Shopify bill|handled by Shopify/);
      assert.equal(await page.locator('#creditCard').isVisible(), true);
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
