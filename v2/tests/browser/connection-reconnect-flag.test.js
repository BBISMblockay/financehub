/* The reconnect flag on /v2/integrations.html, and the platform-admin list on
 * /v2/platform-admin.html, against fixture rows of silo_connection_expiry_v.
 *
 * What it proves:
 *   - nothing is shown when no grant is inside thirty days (the good day looks
 *     like the page always did)
 *   - a due grant names the provider, the account and the days left
 *   - an expired one says so, with no countdown, and colours the card
 *   - the page asks only for due and expired rows, so an `ok` row it is handed
 *     anyway cannot reach the banner
 *   - the platform list shows a workspace title per row
 *
 * Mutations: RECONNECT_MUTATION=show-when-empty | expired-counts-days
 */
'use strict';
const assert = require('node:assert/strict');
const { startSuite } = require('../lib/harness');

const MUT = process.env.RECONNECT_MUTATION || '';
const transform = !MUT ? undefined : (rel, text) => {
  if (MUT === 'show-when-empty' && rel.endsWith('/v2/integrations.html')) {
    return text.replace("if (error || !data || !data.length) { card.hidden = true; return; }",
      'if (error) { card.hidden = true; return; }');
  }
  if (MUT === 'expired-counts-days' && rel.endsWith('/v2/integrations.html')) {
    return text.replace("when.textContent = r.state === 'expired'\n          ? `expired ${fmt(r.reconnect_at)}`\n          : ",
      'when.textContent = ');
  }
  return text;
};

const iso = (days) => new Date(Date.now() + days * 86400000).toISOString();

(async () => {
  const suite = await startSuite(transform ? { transform } : {});
  try {
    // 1. A good day: the banner is not there at all.
    let page = await suite.open('/v2/integrations.html', {
      silo_connection_expiry_v: [
        { connection_id: 'c-ok', provider_label: 'Shopify', account_label: 'a.myshopify.com',
          reconnect_at: iso(200), days_left: 200, state: 'ok' },
      ],
    }, { rpc: { is_admin_user: () => true }, ready: () => !!document.getElementById('reconnectCard') });
    await page.waitForTimeout(400);
    assert.equal(await page.locator('#reconnectCard').isVisible(), false,
      'a grant that is months away is not a flag');
    await page.close();

    // 2. Two grants that need a person, one of them already dead.
    page = await suite.open('/v2/integrations.html', {
      silo_connection_expiry_v: [
        { connection_id: 'c-meta', provider_label: 'Meta ads', account_label: null,
          reconnect_at: iso(2), days_left: 2, state: 'due' },
        { connection_id: 'c-qbo', provider_label: 'QuickBooks', account_label: '91-QBO',
          reconnect_at: iso(-3), days_left: 0, state: 'expired' },
      ],
    }, { rpc: { is_admin_user: () => true },
         ready: () => !document.getElementById('reconnectCard').hidden });
    assert.match(await page.locator('#reconnectTitle').innerText(), /2 connections need you to sign in again/);
    const body = await page.locator('#reconnectList').innerText();
    assert.match(body, /Meta ads/);
    assert.match(body, /2 days left/);
    assert.match(body, /QuickBooks · 91-QBO/, 'the account is named, so an admin with two knows which');
    assert.match(body, /expired/);
    assert.ok(!/0 days left/.test(body), 'a dead grant is not given a countdown of nothing');
    assert.ok(await page.locator('#reconnectCard.int-reconnect--expired').count() > 0,
      'one already dead colours the card');
    await page.close();

    // 3. The platform list, across workspaces.
    page = await suite.open('/v2/platform-admin.html', {
      silo_connection_expiry_all_v: [
        { connection_id: 'c-1', company_title: 'Co A', provider: 'quickbooks', account_label: '91-A',
          reconnect_at: iso(9), days_left: 9, state: 'due' },
        { connection_id: 'c-2', company_title: 'Co B', provider: 'meta_ads', account_label: null,
          reconnect_at: iso(-1), days_left: 0, state: 'expired' },
      ],
    }, { rpc: { is_platform_admin: () => true },
         ready: () => !document.getElementById('cardExpiring').hidden });
    assert.match(await page.locator('#expiringCount').innerText(), /2 inside 30 days/);
    const list = await page.locator('#tblExpiring').innerText();
    assert.match(list, /Co A/);
    assert.match(list, /Co B/);
    assert.match(list, /quickbooks · 91-A/);
    await page.close();

    console.log('ok - reconnect flag: hidden on a good day, named and dated when it is not');
  } finally {
    await suite.close();
  }
})();
