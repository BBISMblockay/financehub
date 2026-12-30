'use strict';
// What /v2/invoicing.html shows BEFORE it knows who bills the workspace.
//
// An App Store workspace may not be offered a payment path outside Shopify
// (requirements 1.1.2, 1.1.7). The page always replaced itself with a notice
// for one, but only after the rail read answered: until then its markup was on
// screen, so every load flashed "Stripe customers", "Payments settle to your
// Stripe account" and New invoice. And a read that FAILED was taken as Stripe,
// which left all of that up for good.
//
// A recorder is served inside the page, ahead of everything else, and keeps
// every distinct text the page body ever showed, frame by frame. So these
// checks are about what was painted at any moment, not where the page ended.
//
// Mutations (each must fail an assertion):
//   INVOICING_RAIL_MUTATION=shell-in-markup      the surface paints before the read
//   INVOICING_RAIL_MUTATION=unknown-is-stripe    a failed read draws Stripe
//   INVOICING_RAIL_MUTATION=no-second-source     one failed read blocks a Stripe workspace
//   INVOICING_RAIL_MUTATION=null-is-stripe       the rail of no company is taken as Stripe
//   INVOICING_RAIL_MUTATION=cached-is-trusted    the rail of the tab's cached company is used
//   INVOICING_RAIL_MUTATION=no-company-is-stripe the entitlement's no-company answer is used
//   INVOICING_RAIL_MUTATION=shopify-gets-shell   the surface is shown on either rail
const assert = require('node:assert/strict');
const { startSuite } = require('../lib/harness');
const { tables } = require('../lib/payments-fixtures');

const MUTATIONS = {
  'shell-in-markup': [['<template data-invoicing>', '<div data-invoicing>'], ['</template>', '</div>']],
  'unknown-is-stripe': [['readBillingRail?.(sb);', "readBillingRail?.(sb) || 'stripe';"]],
  'no-second-source': [["await db.rpc('billing_entitlement')", '{ data: null, error: true }']],
  'null-is-stripe': [["error || typeof data !== 'string' ? null : ", '']],
  'cached-is-trusted': [["await db.rpc('active_company_id')", '{ data: global.__SILO_CONFIG__.getActiveCompany()?.id }']],
  'no-company-is-stripe': [["ent.source === 'stripe' && ent.state === 'unknown' ? null : ", '']],
  'shopify-gets-shell': [["    if (rail === 'shopify') {", "    showInvoicing();\n    if (rail === 'shopify') {"]],
};
const mutation = process.env.INVOICING_RAIL_MUTATION || '';
assert.ok(!mutation || MUTATIONS[mutation], `Unknown mutation ${mutation}`);

const RECORDER = `<script>
  window.__SEEN__ = [];
  (function look() {
    var t = document.body ? document.body.innerText : '';
    if (window.__SEEN__[window.__SEEN__.length - 1] !== t) window.__SEEN__.push(t);
    requestAnimationFrame(look);
  })();
</script>`;
const IN_NAV = ['no-second-source', 'null-is-stripe', 'cached-is-trusted', 'no-company-is-stripe'];
const transform = (rel, source) => {
  const page = rel.endsWith('/invoicing.html');
  let out = source;
  if (rel.endsWith(IN_NAV.includes(mutation) ? '/nav-config.js' : '/invoicing.html')) {
    for (const [from, to] of MUTATIONS[mutation] || []) {
      assert.ok(out.includes(from), `mutation ${mutation}: pattern missing`);
      out = out.split(from).join(to);
    }
  }
  return page ? out.replace('<head>', '<head>' + RECORDER) : out;
};

const OFFER = /stripe|new invoice|new customer|invoice workspace/i;
const offered = async (page) => (await page.evaluate(() => window.__SEEN__)).filter((t) => OFFER.test(t));
const failed = () => ({ __error: { message: 'canceling statement due to statement timeout', code: '57014' } });
const blocked = () => document.body.innerText.includes('Invoicing is not available in this workspace');
const loaded = () => document.querySelector('#invoiceCount')?.textContent === '4 of 4';

(async () => {
  const suite = await startSuite({ transform });
  let passed = 0;
  async function check(name, fn) { await fn(); passed++; console.log('PASS ' + name); }
  const open = (rpc, ready, path = '/v2/invoicing.html', more = {}) => suite.open(path, tables(), { rpc, ready, ...more });
  const loading = () => document.querySelector('#invoicingGate')?.innerText === 'Loading…';
  try {
    await check('a slow Shopify read shows Loading, then the notice, and never the Stripe surface', async () => {
      const page = await open(
        { billing_source_for_company: () => ({ __delay: 1500, rows: 'shopify' }) }, loading);
      assert.equal(await page.locator('#btnNewInvoice, #tblCustomers, dialog').count(), 0);
      await page.waitForFunction(blocked);
      assert.deepEqual(await offered(page), []);
      assert.equal(await page.locator('#dlgInvoice, #dlgCustomer').count(), 0);
    });

    await check('a fast Shopify read, and a reload of it, never show the Stripe surface', async () => {
      const page = await open({ billing_source_for_company: () => 'shopify' }, blocked);
      assert.deepEqual(await offered(page), []);
      await page.reload();
      await page.waitForFunction(blocked);
      assert.deepEqual(await offered(page), []);
    });

    await check('returning from onboarding on a Shopify workspace is refused the same way', async () => {
      const page = await open({ billing_source_for_company: () => 'shopify' }, blocked,
        '/v2/invoicing.html?stripe=return');
      assert.deepEqual(await offered(page), []);
    });

    await check('a failed rail read on a Shopify workspace falls to the entitlement', async () => {
      const page = await open({ billing_source_for_company: failed,
        billing_entitlement: () => ({ source: 'shopify', state: 'active' }) }, blocked);
      assert.deepEqual(await offered(page), []);
    });

    await check('when no read answers, the page offers a retry and nothing else', async () => {
      const page = await open({ billing_source_for_company: failed, billing_entitlement: failed },
        () => !!document.querySelector('#btnRailRetry'));
      assert.equal(await page.getByRole('button', { name: 'Try again' }).isVisible(), true);
      assert.deepEqual(await offered(page), []);
      await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Try again' }).click()]);
    });

    // The database function answers 'stripe' for an id it has no row for, null
    // included, and the entitlement says unknown/stripe with no active company.
    const byId = (args) => (args && args.p_company === 'shop' ? 'shopify' : 'stripe');
    const retry = () => !!document.querySelector('#btnRailRetry');
    const page1 = '/v2/invoicing.html';

    await check('a company that could not be resolved is not taken as Stripe', async () => {
      const none = { cachedCompany: null, noCompany: true };
      let page = await open({ billing_source_for_company: byId,
        billing_entitlement: () => ({ source: 'shopify', state: 'active' }) }, blocked, page1, none);
      assert.deepEqual(await offered(page), []);
      page = await open({ billing_source_for_company: byId, billing_entitlement: failed, active_company_id: failed }, retry, page1, none);
      assert.deepEqual(await offered(page), []);
      page = await open({ billing_source_for_company: byId,
        billing_entitlement: () => ({ source: 'stripe', state: 'unknown' }), active_company_id: () => null }, retry, page1, none);
      assert.deepEqual(await offered(page), []);
    });

    await check('a cached Stripe company does not stand in for the Shopify one the server has', async () => {
      // Another tab switched to 'shop'; the profile read failed, so this tab
      // still holds 'old', and nothing about it says so.
      const stale = { cachedCompany: { id: 'old' } };
      let page = await open({ billing_source_for_company: byId,
        billing_entitlement: () => ({ source: 'shopify', state: 'active' }) }, blocked, page1, stale);
      assert.deepEqual(await offered(page), []);
      page = await open({ billing_source_for_company: byId, billing_entitlement: failed,
        active_company_id: () => 'shop' }, blocked, page1, stale);
      assert.deepEqual(await offered(page), []);
      page = await open({ billing_source_for_company: byId, billing_entitlement: failed, active_company_id: failed }, retry, page1, stale);
      assert.deepEqual(await offered(page), []);
    });

    await check('a Stripe workspace keeps its page when only its company read failed', async () => {
      const page = await open({ billing_source_for_company: byId,
        billing_entitlement: () => ({ source: 'stripe', state: 'subscribed' }) }, loaded, page1,
      { cachedCompany: null, noCompany: true });
      assert.equal(await page.getByRole('button', { name: 'New invoice', exact: true }).isVisible(), true);
    });

    await check('a Stripe workspace on a slow read loads its invoices, customers and actions', async () => {
      const page = await open(
        { billing_source_for_company: () => ({ __delay: 1000, rows: 'stripe' }) }, loading);
      assert.deepEqual(await offered(page), []);
      await page.waitForFunction(loaded);
      assert.equal(await page.locator('#invoicingGate').isVisible(), false);
      assert.match(await page.locator('body').innerText(), /Payments settle to your Stripe account/);
      assert.equal(await page.locator('[data-pay-icon]:empty').count(), 0, 'an icon was never drawn');
      await page.getByRole('button', { name: 'New invoice', exact: true }).click();
      assert.equal(await page.locator('#dlgInvoice').isVisible(), true);
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'New customer', exact: true }).click();
      assert.equal(await page.locator('#dlgCustomer').isVisible(), true);
    });

    await check('one failed read does not take the page away from a Stripe workspace', async () => {
      const page = await open({ billing_source_for_company: failed,
        billing_entitlement: () => ({ source: 'stripe', state: 'active' }) }, loaded);
      assert.equal(await page.getByRole('button', { name: 'New invoice', exact: true }).isVisible(), true);
      const other = await open({ billing_source_for_company: () => 'stripe', billing_entitlement: failed }, loaded);
      assert.equal(await other.getByRole('button', { name: 'New invoice', exact: true }).isVisible(), true);
    });
  } finally { await suite.close(); }
  console.log(`${passed} invoicing rail checks passed`);
})().catch((error) => { console.error(error); process.exitCode = 1; });
