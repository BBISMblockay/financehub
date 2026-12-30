'use strict';
// The two places outside Invoicing that offered a Stripe payment path before
// anyone knew who bills the workspace: the Invoices tab in the Accounting strip
// and the Stripe card on Integrations. The tab was drawn before the rail was
// read and never taken away; the card was never gated at all.
//
// A recorder inside the page notes, frame by frame, whether either was EVER
// there, so a check covers the whole load and not where it ended. The browser
// remembers a workspace's rail between pages, so every check uses its own
// company id unless remembering is what it is about.
//
// Mutations (each must fail an assertion):
//   RAIL_SURFACE_MUTATION=unknown-shows-tab    an unread rail offers Invoices
//   RAIL_SURFACE_MUTATION=no-redraw            the strip ignores the answer
//   RAIL_SURFACE_MUTATION=forgets              the last answer is not remembered
//   RAIL_SURFACE_MUTATION=shared-memory        one workspace's answer serves another
//   RAIL_SURFACE_MUTATION=quiet-switch         a switch does not redraw until the read answers
//   RAIL_SURFACE_MUTATION=old-stripe-kept      a Shopify answer leaves an old Stripe one behind
//   RAIL_SURFACE_MUTATION=unknown-keeps-tab    a remembered Stripe outlives a failed read
//   RAIL_SURFACE_MUTATION=cached-shows-card    the tab's cached company decides the card
//   RAIL_SURFACE_MUTATION=card-in-markup       the Stripe card paints before the read
//   RAIL_SURFACE_MUTATION=unknown-shows-card   an unread rail shows the Stripe card
const assert = require('node:assert/strict');
const { startSuite } = require('../lib/harness');
const { tables } = require('../lib/payments-fixtures');

const MUTATIONS = {
  'unknown-shows-tab': ['/nav-config.js', "billingRail() !== 'stripe'", "billingRail() === 'shopify'"],
  'no-redraw': ['/accounting-suite.js', "addEventListener?.('silo:billing-rail'", "addEventListener?.('silo:nothing'"],
  forgets: ['/nav-config.js', 'global.localStorage.setItem(railKey(company.id), keep);', ''],
  'shared-memory': ['/nav-config.js', '`silo:billing-rail:${companyId}`', "'silo:billing-rail'"],
  'quiet-switch': ['/nav-config.js', 'railState = null;\n    announce();', 'railState = null;'],
  'old-stripe-kept': ['/nav-config.js', "own || (rail === 'shopify' ? rail : null)", 'own'],
  'unknown-keeps-tab': ['/nav-config.js', 'if (!rail && railState) return;', 'if (!rail) return;'],
  'cached-shows-card': ['/nav-config.js', "await db.rpc('active_company_id')", '{ data: global.__SILO_CONFIG__.getActiveCompany()?.id }'],
  'card-in-markup': ['/integrations.html', 'id="stripeCard" hidden', 'id="stripeCard"'],
  'unknown-shows-card': ['/integrations.html', "(db) !== 'stripe'", "(db) === 'shopify'"],
};
const mutation = process.env.RAIL_SURFACE_MUTATION || '';
assert.ok(!mutation || MUTATIONS[mutation], `Unknown mutation ${mutation}`);

const RECORDER = `<script>
  window.__EVER__ = { tab: false, card: false, strip: false };
  (function look() {
    var card = document.getElementById('stripeCard');
    if (document.querySelector('[data-accounting-suite]')) __EVER__.strip = true;
    if (document.querySelector('[data-accounting-suite] a[href="/v2/invoicing.html"]')) __EVER__.tab = true;
    if (card && card.offsetParent) __EVER__.card = true;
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
  return rel.endsWith('.html') ? out.replace('<head>', '<head>' + RECORDER) : out;
};

const BOOKS = '/v2/silo-books.html';
const SETTINGS = '/v2/integrations.html';
const failed = () => ({ __error: { message: 'canceling statement due to statement timeout', code: '57014' } });
const down = { billing_source_for_company: failed, billing_entitlement: failed };
// No answer, but late: long enough on screen to see what was painted meanwhile.
const late = () => ({ __delay: 500, rows: [] });
const slowDown = { billing_source_for_company: late, billing_entitlement: late };
const stripDrawn = () => !!document.querySelector('[data-accounting-suite]');
const tabShown = () => !!document.querySelector('[data-accounting-suite] a[href="/v2/invoicing.html"]');
const cardShown = () => !!document.getElementById('stripeCard')?.offsetParent;

(async () => {
  const suite = await startSuite({ transform });
  let passed = 0;
  async function check(name, fn) { await fn(); passed++; console.log('PASS ' + name); }
  const open = (path, company, rpc, ready, more = {}) => suite.open(path, tables(),
    { rpc: { is_admin_user: true, ...rpc }, ready, cachedCompany: { id: company }, ...more });
  const ever = (page) => page.evaluate(() => window.__EVER__);
  const settle = (page) => page.waitForTimeout(400);
  try {
    // ── The Invoices tab
    await check('Shopify, slow read: the strip never has Invoices, before or after', async () => {
      const page = await open(BOOKS, 'shop-slow',
        { billing_source_for_company: () => ({ __delay: 1200, rows: 'shopify' }) }, stripDrawn);
      await page.waitForFunction(() => window.SiloNav.billingRail() === 'shopify');
      await settle(page);
      assert.deepEqual(await ever(page), { tab: false, card: false, strip: true });
      await page.reload();
      await page.waitForFunction(stripDrawn);
      await settle(page);
      assert.equal((await ever(page)).tab, false, 'a reload offered Invoices');
    });

    await check('Shopify, one read failed: the entitlement answers and Invoices stays out', async () => {
      const page = await open(BOOKS, 'shop-half', { billing_source_for_company: failed,
        billing_entitlement: () => ({ source: 'shopify' }) }, () => window.SiloNav?.billingRail() === 'shopify');
      await settle(page);
      assert.equal((await ever(page)).tab, false);
    });

    await check('nobody answers and nothing is remembered: no Invoices, every other tab', async () => {
      const page = await open(BOOKS, 'unknown', down, stripDrawn);
      await settle(page);
      assert.equal((await ever(page)).tab, false);
      assert.equal(await page.locator('[data-accounting-suite] a').count(), 11);
    });

    await check('Stripe, slow read: Invoices arrives in its place and the current tab holds', async () => {
      const page = await open(BOOKS, 'stripe-slow',
        { billing_source_for_company: () => ({ __delay: 800, rows: 'stripe' }) }, stripDrawn);
      await page.waitForFunction(tabShown);
      const labels = await page.locator('.accounting-suite-links a').evaluateAll((l) => l.map((a) => a.dataset.label));
      assert.deepEqual(labels, ['Overview', 'Bank activity', 'Invoices', 'Financial reports', 'Month-end', 'Margin']);
      assert.equal(await page.locator('[data-accounting-suite]').count(), 1);
      assert.equal(await page.locator('[data-accounting-suite] a').count(), 12);
      assert.equal(await page.locator('[data-accounting-suite] [aria-current="page"]').count(), 1);
    });

    await check('Stripe, next page: Invoices is there from first paint, and one failed read does not take it', async () => {
      const page = await open(BOOKS, 'stripe-slow', { billing_source_for_company: () => ({ __delay: 800, rows: 'stripe' }) }, stripDrawn);
      assert.equal(await page.evaluate(tabShown), true, 'the remembered rail was not used');
      const half = await open(BOOKS, 'stripe-slow', { billing_source_for_company: failed,
        billing_entitlement: () => ({ source: 'stripe', state: 'subscribed' }) }, stripDrawn);
      await settle(half);
      assert.equal(await half.evaluate(tabShown), true);
      await settle(page);
      assert.equal(await page.evaluate(tabShown), true, 'a failed read took Invoices away');
    });

    await check('one workspace’s answer never serves another', async () => {
      const page = await open(BOOKS, 'other-company', slowDown, stripDrawn);
      await settle(page);
      assert.equal((await ever(page)).tab, false);
    });

    await check('switching workspace takes Invoices away at once, even if the new read fails', async () => {
      const page = await open(BOOKS, 'stripe-slow', { billing_source_for_company: () => 'stripe' }, tabShown);
      await settle(page);
      const switchTo = (id, rail) => page.evaluate(([company, answer]) => {
        window.__FIXTURE_CACHED_COMPANY__ = { id: company };
        const rows = { select: () => ({ eq: async () => ({ data: [], error: null }) }) };
        window.SiloNav.loadModuleVisibility({ from: () => rows,
          rpc: async () => {
            if (answer) return { data: answer };
            await new Promise((ok) => setTimeout(ok, 500));
            return { error: { message: 'offline' } };
          } }, { id: company });
      }, [id, rail]);
      await switchTo('switched-shop', null);
      assert.equal(await page.evaluate(tabShown), false);
      await switchTo('switched-stripe', 'stripe');
      await page.waitForFunction(tabShown);
      await switchTo('switched-shop', 'shopify');
      await settle(page);
      assert.equal(await page.evaluate(tabShown), false);
    });

    await check('a workspace that moves from Stripe to Shopify loses Invoices when the read answers', async () => {
      const page = await open(BOOKS, 'stripe-slow', { billing_source_for_company: () => 'shopify' },
        () => window.SiloNav?.billingRail() === 'shopify');
      await settle(page);
      assert.equal(await page.evaluate(tabShown), false);
      await page.reload();
      await page.waitForFunction(stripDrawn);
      await settle(page);
      assert.equal((await ever(page)).tab, false, 'the old answer was remembered');
    });

    await check('Stripe to Shopify with only the entitlement answering: gone, and gone next load', async () => {
      await (await open(BOOKS, 'moved', { billing_source_for_company: () => 'stripe' }, tabShown)).close();
      let page = await open(BOOKS, 'moved', { billing_source_for_company: failed,
        billing_entitlement: () => ({ source: 'shopify', state: 'subscribed' }) },
      () => window.SiloNav?.billingRail() === 'shopify');
      await settle(page);
      assert.equal(await page.evaluate(tabShown), false);
      page = await open(BOOKS, 'moved', slowDown, stripDrawn);
      await settle(page);
      assert.equal((await ever(page)).tab, false, 'the old Stripe answer came back');
    });

    await check('a remembered Stripe answer does not outlive a load nobody answered', async () => {
      await (await open(BOOKS, 'fading', { billing_source_for_company: () => 'stripe' }, tabShown)).close();
      const page = await open(BOOKS, 'fading', down, stripDrawn);
      await page.waitForFunction(() => window.SiloNav.billingRail() === null);
      await settle(page);
      assert.equal(await page.evaluate(tabShown), false);
    });

    // ── The Stripe card
    const listed = () => !!document.querySelector('#klaviyo-connections-list')?.children.length;
    const card = async (name, company, rpc, want, more) => check(name, async () => {
      const page = await open(SETTINGS, company, rpc, listed, more);
      if (want) await page.waitForFunction(cardShown);
      await page.waitForTimeout(want ? 0 : 1400);
      assert.equal((await ever(page)).card, want);
      const asksStripe = await page.evaluate(() => window.__QUERIES__.some((q) => /^stripe_/.test(q._table || q.table || '')));
      assert.equal(asksStripe, want, 'Stripe records read for the wrong rail');
      if (!want) {
        await page.reload();
        await page.waitForFunction(listed);
        await page.waitForTimeout(1400);
        assert.equal((await ever(page)).card, false, 'a reload showed the card');
        return;
      }
      await page.waitForFunction(() => !/Loading/.test(document.querySelector('#stripe-rows').textContent));
      assert.match(await page.locator('#stripeCard').innerText(), /Stripe/);
    });
    await card('Shopify, slow read: the Stripe card is never on Integrations', 'int-shop',
      { billing_source_for_company: () => ({ __delay: 900, rows: 'shopify' }) }, false);
    await card('Shopify, one read failed: still no Stripe card', 'int-half',
      { billing_source_for_company: failed, billing_entitlement: () => ({ source: 'shopify' }) }, false);
    await card('nobody answers: no Stripe card', 'int-unknown', down, false);
    await card('company not resolved, Shopify on the server: no Stripe card', 'int-none',
      { billing_source_for_company: () => 'stripe', billing_entitlement: () => ({ source: 'shopify' }) }, false,
      { cachedCompany: null, noCompany: true });
    await card('another tab switched to Shopify and the profile read failed: no Stripe card', 'int-old',
      { billing_source_for_company: (args) => (args.p_company === 'int-old' ? 'stripe' : 'shopify'),
        billing_entitlement: failed, active_company_id: () => 'shop' }, false);
    await card('Stripe: the card and its status load as before', 'int-stripe',
      { billing_source_for_company: () => 'stripe' }, true);
    await card('Stripe, one read failed: the card still loads', 'int-stripe-half',
      { billing_source_for_company: failed, billing_entitlement: () => ({ source: 'stripe' }) }, true);
  } finally { await suite.close(); }
  console.log(`${passed} billing rail surface checks passed`);
})().catch((error) => { console.error(error); process.exitCode = 1; });
