/* Integrations never says "no stores" before it has read the stores.
 *
 * Measured 2026-12-30 by going Billing -> Integrations with a connected store
 * and slow reads: the page's MARKUP said "0 connected", "No stores connected",
 * "Add a Shopify store below" until the read answered -- and for good when it
 * failed -- with the manual Shop domain / Client ID / Client secret form one
 * press away. That form has exactly one opener, a press on "Add Shopify store"
 * (a setup guide presses it too), so while the stores are unknown that press
 * has nothing to press.
 *
 * Every frame between the click on the tab and the store row is recorded, not
 * one moment sampled: a wrong state that lasts 100ms is the fault itself.
 *
 * Mutations (each must fail at least one assertion):
 *   STORE_LOADING_MUTATION=<name in MUTATIONS below>
 */
'use strict';
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');
const assert = require('node:assert/strict');
const R = createReporter('integrations-store-loading');

const MUTATIONS = {
  'empty-in-markup': [['<tr style="display:none"><td colspan="8"><div class="empty-state" id="shopify-empty">', '<tr><td colspan="8"><div class="empty-state" id="shopify-empty">']],
  'add-in-markup': [['id="shopify-add-card-wrap" style="display:none"', 'id="shopify-add-card-wrap"']],
  'zero-in-markup': [['id="sum-connected">–<', 'id="sum-connected">0<']],
  'zero-from-others': [['if (!_storesRead) return;\n      const s', 'const s']],
  'guide-opens-early': [["if (!_storesRead) { reveal(document.getElementById('shopify-pending')); return; }", '']],
  'failure-says-nothing': [["if (!_storesRead) setStoresState('failed');", '']],
  'retry-dead': [["setStoresState('loading'); loadConnections();\n      });", '});']],
  'failed-refresh-hides-rows': [["if (!_storesRead) setStoresState('failed');", "renderConnections([]); setStoresState('failed');"]],
  'refused-waits': [["setStoresState(adminError ? 'failed' : 'refused');", '']],
  'failure-stays': [['      clearStoresError();\n', '']],
  'clears-any-message': [['_storesError && line.textContent === _storesError', '_storesError']],
  'boot-failure-waits': [['if (!_storesAsked) storesFailed(e);', '']],
  'unconnected-cannot-add': [["style.display = state === 'ready' ? '' : 'none';", "style.display = 'none';"]],
};
const MUT = process.env.STORE_LOADING_MUTATION || '';
assert.ok(!MUT || MUTATIONS[MUT], `Unknown mutation ${MUT}`);
const transform = (rel, source) => {
  if (!MUT || !rel.endsWith('/integrations.html')) return source;
  for (const [from, to] of MUTATIONS[MUT]) {
    assert.ok(source.includes(from), `mutation ${MUT}: pattern missing in ${rel}`);
    source = source.split(from).join(to);
  }
  return source;
};

const now = new Date().toISOString();
const store = {
  id: 'conn-1', company_entity_id: 'test-company', shop_domain: 'demo-store.myshopify.com', shop_name: 'Demo Store',
  is_active: true, sync_enabled: true, auth_method: 'oauth', oauth_app: 'public', last_test_status: 'ok',
  last_test_success: true, last_tested_at: now, scopes_granted: ['read_orders'], scopes_missing: [], created_at: now,
  meta: { history_backfill: { status: 'running', cursor: '2026-12-01', days: 90 } },
};
const TAB = '[data-workspace-settings] a[href$="integrations.html"]';
const profiles = [{ id: 'test-user', role: 'admin', email: 'test@example.com', active_company_id: 'test-company' }];

/* Runs in the page before its own scripts. `delay` holds a table's reads;
 * `fail` makes them reject outright (a dropped connection). */
const instrument = ({ delay = {}, reject = [], ensureReject = false, companyDelay = 0 }) => {
  if (!/integrations\.html/.test(location.pathname)) return;
  window.__HOLD_READ__ = (q) => {
    if (reject.includes(q.table) && q._op === 'select' && !window.__REACHABLE__) return Promise.reject(new Error('network down'));
    return delay[q.table] ? new Promise((r) => setTimeout(r, delay[q.table])) : null;
  };
  if (ensureReject) window.__FIXTURE_ENSURE_GATE__ = Promise.reject(new Error('network down'));
  if (companyDelay) window.__FIXTURE_ENSURE_GATE__ = new Promise((r) => setTimeout(r, companyDelay));
  window.__SEEN__ = [];
  const shown = (el) => !!el && el.getClientRects().length > 0;
  window.__STATE__ = () => {
    const list = document.getElementById('shopify-connections-list');
    if (!list) return null;
    const by = (id) => document.getElementById(id);
    return {
      row: [...list.querySelectorAll('.int-store-tr')].some(shown),
      empty: shown(by('shopify-empty')),
      add: shown(by('btn-add-shopify')),
      form: ['shop-domain', 'shop-client-id', 'shop-client-secret'].some((id) => shown(by(id))),
      connected: by('sum-connected')?.textContent ?? null,
      pending: shown(by('shopify-pending')) ? by('shopify-pending-text').textContent : '',
      banner: shown(by('backfill-banner')),
    };
  };
  let last = '';
  const tick = () => {
    const s = window.__STATE__(); const k = JSON.stringify(s);
    if (s && k !== last) { last = k; window.__SEEN__.push(s); }
  };
  const loop = () => { tick(); requestAnimationFrame(loop); };
  loop();
  new MutationObserver(tick).observe(document, { childList: true, subtree: true, attributes: true });
};
const state = (page) => page.evaluate(() => window.__STATE__());
const wrongFrames = (page) => page.evaluate(() => window.__SEEN__.filter((s) => !s.row && (s.empty || s.add || s.form || s.connected === '0')));
const seen = (page) => page.evaluate(() => window.__SEEN__.length);

(async () => {
  const suite = await startSuite({ transform });
  const integrations = async (stores, setup = {}, opts = {}) => {
    // Start on Billing, as the person did, and press the real tab.
    const page = await suite.open('/v2/billing.html', { shopify_connections: stores, profiles, ...(opts.tables || {}) }, {
      ready: () => !!document.querySelector('[data-workspace-settings] a[href$="integrations.html"]'),
      rpc: { is_admin_user: opts.member ? () => false : () => true, billing_source_for_company: () => 'shopify' },
      failOnce: opts.failOnce,
    });
    await page.addInitScript(instrument, setup);
    await Promise.all([page.waitForURL(/integrations\.html/, { waitUntil: 'commit' }), page.click(TAB)]);
    await page.waitForFunction(() => window.__STATE__ && window.__STATE__() !== null);
    return page;
  };
  const statusShown = (page) => page.evaluate(() => { const l = document.getElementById('status'); return l.hidden ? '' : l.textContent; });
  const rowShown = (page) => page.waitForFunction(() => window.__STATE__()?.row, null, { timeout: 15000 });

  try {
    // ── A connected store, whichever read is the slow one.
    for (const table of ['shopify_connections', 'shopify_live_freshness_v', 'active company']) {
      const page = await integrations([store], table === 'active company' ? { companyDelay: 1200 } : { delay: { [table]: 1200 } });
      const during = await state(page);
      R.eq(during.pending, 'Loading stores…', `${table} slow: the list says it is loading`);
      R.eq(during.connected, '–', `${table} slow: no connected total is claimed`);
      await rowShown(page);
      R.eq(JSON.stringify(await wrongFrames(page)), '[]', `${table} slow: no frame says there is no store, or offers credentials`);
      R.eq((await seen(page)) >= 2, true, `${table} slow: the frames before the row were recorded`);
      const after = await state(page);
      R.eq([after.pending, after.connected, after.add, after.form, after.banner].join('|'), '|1|true|false|true',
        `${table} slow: then the row, the total, the import banner and Add, with the form still closed`);

      if (table === 'shopify_connections') {
        // ── Reload goes through the same states.
        await page.reload({ waitUntil: 'commit' });
        await page.waitForFunction(() => window.__STATE__ && window.__STATE__() !== null);
        await rowShown(page);
        R.eq(JSON.stringify(await wrongFrames(page)), '[]', 'reload: no frame says there is no store');
        // ── A later refresh that fails keeps the row that is on screen.
        await page.evaluate(() => { window.__FIXTURE_BROKEN__ = ['shopify_connections']; return loadConnections(); });
        const kept = await state(page);
        R.eq([kept.row, kept.pending, kept.empty].join('|'), 'true||false', 'a failed refresh leaves the store on screen');
        R.has(await page.textContent('#status'), 'Failed to load connections', 'and says the refresh failed');
      }
      await page.close();
    }

    // ── A setup guide presses Add for the person; not before the stores are known.
    const guide = await integrations([store], { delay: { shopify_connections: 1500 } });
    await guide.evaluate(() => goToGuideTarget('shopify_form'));
    await rowShown(guide);
    R.eq((await state(guide)).form, false, 'a guide opened while loading does not open the credentials form');
    await guide.evaluate(() => goToGuideTarget('shopify_form'));
    R.eq((await state(guide)).form, true, 'and opens it once the stores are known');
    await guide.close();

    // ── The read fails: said, and retried in place.
    const failed = await integrations([store], {}, { failOnce: { shopify_connections: 'canceling statement due to statement timeout' } });
    await failed.waitForFunction(() => /could not be loaded/.test(window.__STATE__().pending), null, { timeout: 5000 }).catch(() => {});
    const f = await state(failed);
    R.has(f.pending, 'Stores could not be loaded', 'a failed read says so');
    R.eq([f.empty, f.add, f.form, f.connected].join('|'), 'false|false|false|–', 'and claims no empty workspace');
    await failed.click('#btn-retry-stores', { timeout: 3000 }).catch(() => {});
    await rowShown(failed).catch(() => {});
    R.eq((await state(failed)).row, true, 'Try again brings the store in');
    R.eq(JSON.stringify(await wrongFrames(failed)), '[]', 'with no wrong frame on the way');
    R.eq(await statusShown(failed), '', 'and the failure message goes with it');
    // A later refresh fails and the next one recovers: same, but a line some
    // other action wrote in between is not this read's to take down.
    const refresh = (broken) => failed.evaluate((b) => { window.__FIXTURE_BROKEN__ = b; return loadConnections(); }, broken);
    await refresh(['shopify_connections']);
    R.has(await statusShown(failed), 'Failed to load connections', 'a refresh that fails says so');
    await refresh([]);
    R.eq(await statusShown(failed), '', 'and the next good one clears it');
    await refresh(['shopify_connections']);
    await failed.evaluate(() => setStatus('Klaviyo key refused', 'neg'));
    await refresh([]);
    R.eq(await statusShown(failed), 'Klaviyo key refused', 'another action\'s message is left alone');
    await failed.close();

    // ── The connection drops, before or during the read.
    for (const [name, setup] of [['during the store read', { reject: ['shopify_connections'] }], ['before it is asked', { ensureReject: true }]]) {
      const page = await integrations([store], setup);
      await page.waitForFunction(() => /could not be loaded/.test(window.__STATE__().pending), null, { timeout: 5000 }).catch(() => {});
      const s = await state(page);
      R.has(s.pending, 'Stores could not be loaded', `connection lost ${name}: said, not left loading`);
      R.eq([s.empty, s.add].join('|'), 'false|false', `connection lost ${name}: claims no empty workspace`);
      await page.close();
    }

    // ── Someone without access is told so, not that there are no stores.
    const member = await integrations([store], {}, { member: true });
    await member.waitForFunction(() => /Admin/.test(window.__STATE__().pending), null, { timeout: 5000 }).catch(() => {});
    const m = await state(member);
    R.eq([m.pending, m.empty, m.add].join('|'), 'Admin access required|false|false', 'a member sees neither "no stores" nor Add');
    await member.close();

    // ── Really unconnected: exactly what it always offered.
    const none = await integrations([], { delay: { shopify_connections: 600 } });
    R.eq((await state(none)).pending, 'Loading stores…', 'an unconnected workspace loads the same way');
    await none.waitForFunction(() => window.__STATE__().empty, null, { timeout: 5000 }).catch(() => {});
    const n = await state(none);
    R.eq([n.empty, n.add, n.connected, n.pending, n.form].join('|'), 'true|true|0||false', 'then says no stores are connected and offers Add');
    await none.click('#btn-add-shopify', { timeout: 3000 }).catch(() => {});
    R.eq((await state(none)).form, true, 'pressing Add opens the form');
    await none.click('#btn-cancel-add', { timeout: 3000 }).catch(() => {});
    const c = await state(none);
    R.eq([c.form, c.add].join('|'), 'false|true', 'and Cancel closes it');
    await none.close();
  } finally {
    await suite.close();
  }
  R.summary();
  if (R.fail) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exit(1); });
