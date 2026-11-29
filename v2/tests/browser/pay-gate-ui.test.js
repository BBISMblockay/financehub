'use strict';
// The pay gate as it is actually drawn: real page, real chrome, real
// billing-gate.js, with only billing_entitlement() faked.
//
// The gate is three states away from a page that looks broken, so what is
// checked here is the difference between them:
//
//   * a trial draws a banner and never blocks;
//   * its last days add a modal that can be dismissed for the day;
//   * an ended trial walls the page AND marks it inert, so keyboard and
//     screen-reader focus cannot wander behind the wall;
//   * the wall never covers Billing itself -- a lock that hides the way to pay
//     is a lost customer;
//   * a failed RPC leaves the page exactly as it was. A pay wall is a
//     commercial rule, not a permission, so it fails open.
const assert = require('node:assert/strict');
const { startSuite } = require('../lib/harness');
const { tables } = require('../lib/payments-fixtures');

const ent = (over) => ({
  state: 'not_required', locked: false, required: false,
  trial_ends_at: null, days_left: null, subscription_status: null,
  needs_attention: false, ...over,
});

// The fixture reaches the page as SOURCE TEXT (the harness stringifies it), so
// it has to be a function whose body carries the object inlined -- a closure
// over one would arrive as "[object Object]".
const rpcFor = (e) => ({ billing_entitlement: new Function('return ' + JSON.stringify(e)) });

(async () => {
  const suite = await startSuite();
  let passed = 0;
  async function check(name, fn) { await fn(); passed++; console.log('PASS ' + name); }
  try {
    // ── A live trial ────────────────────────────────────────────────────────
    const trialing = await suite.open('/v2/tasks.html', tables(), {
      rpc: rpcFor(ent({ state: 'trialing', required: true, days_left: 6 })),
      ready: () => !!document.querySelector('[data-silo-trial-banner]'),
    });
    await check('a trial shows the days left and the way to subscribe, and blocks nothing', async () => {
      const banner = trialing.locator('[data-silo-trial-banner]');
      assert.equal(await banner.isVisible(), true);
      assert.match(await banner.textContent(), /6 days left in your trial/);
      assert.equal(await trialing.getByRole('link', { name: 'Subscribe' }).isVisible(), true);
      assert.equal(await trialing.locator('[data-silo-billing-lock]').count(), 0);
      assert.equal(await trialing.locator('[data-silo-trial-modal]').count(), 0,
        'a modal six days out would nag for nothing');
      assert.equal(await trialing.locator('#silo-app[inert]').count(), 0);
    });

    // ── Its last days ───────────────────────────────────────────────────────
    const lastDay = await suite.open('/v2/tasks.html', tables(), {
      rpc: rpcFor(ent({ state: 'trialing', required: true, days_left: 1 })),
      ready: () => !!document.querySelector('[data-silo-trial-modal]'),
    });
    await check('the last days add a modal, dismissible for the day, over a page that still works', async () => {
      assert.match(await lastDay.locator('[data-silo-trial-modal]').textContent(),
        /1 day left in your trial/);
      assert.equal(await lastDay.getByRole('link', { name: 'Go to Billing' }).isVisible(), true);
      await lastDay.getByRole('button', { name: 'Not now' }).click();
      assert.equal(await lastDay.locator('[data-silo-trial-modal]').count(), 0);
      // Dismissed, but the banner stays: the nag is the modal, not the notice.
      assert.equal(await lastDay.locator('[data-silo-trial-banner]').isVisible(), true);
      assert.equal(await lastDay.locator('#silo-app[inert]').count(), 0);
    });

    // ── The lock ────────────────────────────────────────────────────────────
    const locked = await suite.open('/v2/tasks.html', tables(), {
      rpc: rpcFor(ent({ state: 'locked', locked: true, required: true, days_left: 0 })),
      ready: () => !!document.querySelector('[data-silo-billing-lock]'),
    });
    await check('an ended trial walls the page and takes focus off what is behind it', async () => {
      const wall = locked.locator('[data-silo-billing-lock]');
      assert.equal(await wall.isVisible(), true);
      assert.match(await wall.textContent(), /Your trial has ended/);
      assert.match(await wall.textContent(), /Nothing has been deleted/);
      assert.equal(await locked.getByRole('link', { name: 'Go to Billing' }).isVisible(), true);
      assert.equal(await locked.getByRole('link', { name: 'Switch workspace' }).isVisible(), true);
      assert.equal(await locked.locator('#silo-app[inert]').count(), 1,
        'the page behind the wall is still reachable by keyboard');
    });

    // ── The way to pay is never walled ──────────────────────────────────────
    const lockedBilling = await suite.open('/v2/billing.html', tables('empty'), {
      rpc: rpcFor(ent({ state: 'locked', locked: true, required: true, days_left: 0 })),
      ready: () => document.querySelector('#current')?.textContent.includes('No subscription'),
    });
    await check('Billing itself is never walled, so a locked workspace can still pay', async () => {
      assert.equal(await lockedBilling.locator('[data-silo-billing-lock]').count(), 0);
      assert.equal(await lockedBilling.locator('#silo-app[inert]').count(), 0);
      assert.equal(
        await lockedBilling.getByRole('button', { name: 'Subscribe', exact: true }).isVisible(), true);
    });

    // ── Paying, and failing to pay ──────────────────────────────────────────
    const subscribed = await suite.open('/v2/tasks.html', tables(), {
      rpc: rpcFor(ent({ state: 'subscribed', required: true, subscription_status: 'active' })),
      ready: () => !!document.querySelector('.silo-utility'),
    });
    await check('a paid workspace sees nothing at all', async () => {
      assert.equal(await subscribed.locator('[data-silo-trial-banner]').count(), 0);
      assert.equal(await subscribed.locator('[data-silo-billing-lock]').count(), 0);
    });

    const pastDue = await suite.open('/v2/tasks.html', tables(), {
      rpc: rpcFor(ent({
        state: 'payment_issue', required: true, subscription_status: 'past_due',
        needs_attention: true,
      })),
      ready: () => !!document.querySelector('[data-silo-trial-banner]'),
    });
    await check('a failing renewal asks for a new card without blocking the workspace', async () => {
      assert.match(await pastDue.locator('[data-silo-trial-banner]').textContent(),
        /A payment did not go through/);
      assert.equal(await pastDue.getByRole('link', { name: 'Update payment' }).isVisible(), true);
      assert.equal(await pastDue.locator('[data-silo-billing-lock]').count(), 0,
        'Stripe is still retrying; walling a paying customer mid-dunning loses them');
    });

    // ── It fails open ───────────────────────────────────────────────────────
    const broken = await suite.open('/v2/tasks.html', tables(), {
      rpc: { billing_entitlement: () => ({ __error: { message: 'boom', code: '42883' } }) },
      ready: () => !!document.querySelector('.silo-utility'),
    });
    await check('an entitlement call that fails leaves the page alone', async () => {
      assert.equal(await broken.locator('[data-silo-billing-lock]').count(), 0);
      assert.equal(await broken.locator('[data-silo-trial-banner]').count(), 0);
      assert.equal(await broken.locator('#silo-app[inert]').count(), 0);
    });

    console.log(`\n${passed} pay gate UI checks passed`);
  } finally {
    await suite.close();
  }
})().catch((err) => { console.error('\nFAILED:', err && err.message || err); process.exit(1); });
