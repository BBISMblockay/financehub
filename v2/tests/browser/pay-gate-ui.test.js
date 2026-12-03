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
//
// Mutations (each must fail at least one assertion):
//   PAY_GATE_MUTATION=shared-inert      clear() releases `inert` without owning it
//   PAY_GATE_MUTATION=own-inert-anyway  it releases its own `inert` even behind
//                                       the chrome's workspace-changed notice
//   PAY_GATE_MUTATION=stale-wall        a failed re-read leaves the old wall up
const assert = require('node:assert/strict');
const { startSuite } = require('../lib/harness');
const { tables } = require('../lib/payments-fixtures');

// Each mutation breaks one guard in the REAL module, served broken to the
// browser. `inert` is shared with the chrome's workspace-changed notice, and
// the gate fails OPEN; both are invisible until the exact sequence happens.
const MUTATIONS = {
  'shared-inert': [
    "  if (appEl?.hasAttribute(OWN_INERT)) {\n    appEl.removeAttribute(OWN_INERT);\n    if (!superseded()) appEl.removeAttribute('inert');\n  }",
    "  appEl?.removeAttribute('inert');",
  ],
  'own-inert-anyway': [
    '    appEl.removeAttribute(OWN_INERT);\n    if (!superseded()) appEl.removeAttribute(\'inert\');',
    "    appEl.removeAttribute(OWN_INERT);\n    appEl.removeAttribute('inert');",
  ],
  'stale-wall': [
    'try { ent = await read(db); } catch (_) { clear(appEl); return; }',
    'try { ent = await read(db); } catch (_) { return; }',
  ],
  // The rail that could not be read used to fall back to Stripe, which drew
  // Stripe Checkout at a Shopify merchant (review finding on #1482).
  'rail-unknown-is-stripe': [
    '    const rail = await readRail();\n    if (rail === null) {\n      renderRailUnknown();\n      return;\n    }\n    _rail = rail;',
    "    _rail = (await readRail()) || 'stripe';",
    'v2/billing.html',
  ],
};
const MUT = process.env.PAY_GATE_MUTATION || '';
assert.ok(!MUT || MUTATIONS[MUT], `Unknown mutation ${MUT}`);
const transform = (rel, source) => {
  const target = (MUTATIONS[MUT] || [])[2] || 'v2/billing-gate.js';
  if (!MUT || !rel.endsWith(target.replace(/^v2/, ''))) return source;
  const [from, to] = MUTATIONS[MUT];
  assert.ok(source.includes(from), `mutation ${MUT}: pattern missing`);
  return source.split(from).join(to);
};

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
  const suite = await startSuite({ transform });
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

    // ── The second rail (20261203030000) ────────────────────────────────────
    // A workspace billed through Shopify App Pricing has no trial of SILO's to
    // end and no Stripe to subscribe in, so the same state has to read
    // differently: Shopify runs the charge, and asking that merchant for a card
    // would be asking for something that does not exist.
    const shopifyLocked = await suite.open('/v2/tasks.html', tables(), {
      rpc: rpcFor(ent({ state: 'locked', locked: true, required: true, source: 'shopify',
        subscription_status: 'none' })),
      ready: () => !!document.querySelector('[data-silo-billing-lock]'),
    });
    await check('a Shopify-billed workspace is walled in Shopify\'s terms, not Stripe\'s', async () => {
      const wall = shopifyLocked.locator('[data-silo-billing-lock]');
      assert.match(await wall.textContent(), /Choose a plan to open this workspace/);
      assert.match(await wall.textContent(), /billed through Shopify/);
      assert.doesNotMatch(await wall.textContent(), /trial has ended/);
      assert.equal(await shopifyLocked.locator('#silo-app[inert]').count(), 1);
    });

    const shopifyTrial = await suite.open('/v2/tasks.html', tables(), {
      rpc: rpcFor(ent({ state: 'trialing', required: true, source: 'shopify', days_left: 1,
        subscription_status: 'ACTIVE' })),
      ready: () => !!document.querySelector('[data-silo-trial-banner]'),
    });
    await check('a Shopify trial says what happens next and never asks for a card', async () => {
      const banner = shopifyTrial.locator('[data-silo-trial-banner]');
      assert.match(await banner.textContent(), /Shopify starts billing your plan when it ends/);
      assert.equal(await shopifyTrial.getByRole('link', { name: 'View plan' }).isVisible(), true);
      // One day left would open the modal on the Stripe rail. Here Shopify is
      // already holding an approved charge, so there is nothing to interrupt
      // anyone for.
      assert.equal(await shopifyTrial.locator('[data-silo-trial-modal]').count(), 0);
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

    // A rail nobody could read is not a Stripe workspace. Showing the plans
    // grid and the top-up buttons on a guess is the off-platform offer Shopify
    // paused the app for (requirement 1.2.1), and the two reads fail together
    // whenever the database is briefly unreachable.
    const railDown = await suite.open('/v2/billing.html', tables(), {
      rpc: {
        billing_source_for_company: () => ({ __error: { message: 'boom', code: '42883' } }),
        billing_entitlement: () => ({ __error: { message: 'boom', code: '42883' } }),
      },
      ready: () => !!document.getElementById('btnRailRetry'),
    });
    await check('an unreadable rail offers no way to pay at all, on either rail', async () => {
      assert.equal(await railDown.locator('#planCard').isVisible(), false);
      assert.equal(await railDown.locator('#invoiceCard').isVisible(), false);
      assert.equal(await railDown.locator('#btnPortal').isVisible(), false);
      assert.equal(await railDown.locator('[data-pack]').count(), 0);
      // innerText, not textContent: the plans card is hidden rather than removed,
      // and what matters is what a reviewer can SEE and click.
      assert.doesNotMatch(await railDown.locator('.silo-main').innerText(), /Secure checkout with Stripe/);
      assert.doesNotMatch(await railDown.locator('.silo-main').innerText(), /Card details stay with Stripe/);
      assert.match(await railDown.locator('#current').textContent(), /could not be read/);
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

    // ── The inert lock is shared with the chrome ────────────────────────────
    // silo-chrome.js sets inert behind its "workspace changed in another tab"
    // notice. Both it and this gate re-read on visibilitychange, so a trial
    // pass firing after that notice must not hand the frozen page back.
    const switched = await suite.open('/v2/tasks.html', tables(), {
      rpc: rpcFor(ent({ state: 'trialing', required: true, days_left: 5 })),
      ready: () => !!document.querySelector('[data-silo-trial-banner]'),
    });
    await check('a workspace switch in another tab keeps the page frozen through a trial pass', async () => {
      // The real path: the server's active company moves on, then the tab is
      // shown again, which wakes BOTH the chrome's reconciliation and this
      // gate's re-read.
      await switched.evaluate(() => {
        window.__FIXTURE_SERVER_COMPANY__ = { id: 'other-company', title: 'Another Workspace' };
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await switched.waitForSelector('.silo-company-changed', { timeout: 5000 });
      // Give the gate's own async pass time to land after the notice.
      await switched.waitForTimeout(400);
      assert.equal(await switched.locator('.silo-company-changed').isVisible(), true);
      assert.equal(await switched.locator('#silo-app[inert]').count(), 1,
        'the trial pass released a lock it does not own, unfreezing a stale workspace');
    });

    // The reverse order: the billing wall set `inert` FIRST, and the chrome's
    // notice then goes up over it. Ownership alone is not enough here — the
    // gate holds the marker, so it must defer to the notice instead.
    const lockedThenSwitched = await suite.open('/v2/tasks.html', tables(), {
      rpc: rpcFor(ent({ state: 'locked', locked: true, required: true, days_left: 0 })),
      ready: () => !!document.querySelector('[data-silo-billing-lock]'),
    });
    await check('a workspace switch over an existing billing wall still freezes the page', async () => {
      assert.equal(await lockedThenSwitched.locator('#silo-app[inert]').count(), 1);
      await lockedThenSwitched.evaluate(() => {
        window.__FIXTURE_SERVER_COMPANY__ = { id: 'other-company', title: 'Another Workspace' };
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await lockedThenSwitched.waitForSelector('.silo-company-changed', { timeout: 5000 });
      // A second wake, now that the notice is definitely up: this is the pass
      // that reaches clear() holding the marker, which is the whole hazard.
      // Without it the gate's first read can land before the notice and the
      // check would pass for the wrong reason.
      await lockedThenSwitched.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await lockedThenSwitched.waitForTimeout(400);
      assert.equal(await lockedThenSwitched.locator('#silo-app[inert]').count(), 1,
        'the billing pass released its own lock while the stale-workspace notice was up');
      // The notice is the one thing left to act on, so it must be the thing a
      // click actually lands on even if the wall is still up for a moment.
      assert.equal(await lockedThenSwitched.locator('.silo-company-changed').isVisible(), true);
      const hit = await lockedThenSwitched.evaluate(() => {
        const btn = document.querySelector('.silo-company-changed [data-silo-action="reload-for-company"]');
        const r = btn.getBoundingClientRect();
        const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!at && !!at.closest('.silo-company-changed');
      });
      assert.equal(hit, true, 'the billing overlay covers the Reload button the notice offers');
    });

    // ── A failed refresh must not leave a paid workspace walled ─────────────
    const recovered = await suite.open('/v2/tasks.html', tables(), {
      rpc: {
        billing_entitlement: new Function(`return window.__ENT_FAIL__
          ? { __error: { message: 'boom', code: '42883' } }
          : { state: 'locked', locked: true, required: true, days_left: 0,
              trial_ends_at: null, subscription_status: null, needs_attention: false }`),
      },
      ready: () => !!document.querySelector('[data-silo-billing-lock]'),
    });
    await check('a wall drawn earlier comes down when the next read fails, rather than stranding a payer', async () => {
      assert.equal(await recovered.locator('[data-silo-billing-lock]').isVisible(), true);
      await recovered.evaluate(() => {
        window.__ENT_FAIL__ = true;
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await recovered.waitForSelector('[data-silo-billing-lock]', { state: 'detached', timeout: 5000 });
      assert.equal(await recovered.locator('#silo-app[inert]').count(), 0,
        'inert survived the wall it belonged to');
    });

    console.log(`\n${passed} pay gate UI checks passed`);
  } finally {
    await suite.close();
  }
})().catch((err) => { console.error('\nFAILED:', err && err.message || err); process.exit(1); });
