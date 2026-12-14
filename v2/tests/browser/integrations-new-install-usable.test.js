/* A store that was just installed lands on a row a person can act on.
 *
 * The fault this pins, measured on production 2026-12-14: a connection made
 * by the Shopify app install arrives with last_test_status null, and every
 * control on its row is gated on that field -- so the row rendered with no
 * sync toggle, no 90d/365d/730d buttons and no "Sync now", only Re-test,
 * and nothing on the page said to press it. Four of the last six installs
 * never got past that state, three of them Shopify's own review stores
 * (Dec 1, Dec 4, Dec 11), each reported to us as "the data didn't sync".
 *
 * Driven through the real /v2/integrations.html, because what broke was the
 * WIRING between an install and the page that is supposed to finish it.
 *
 * The second half is the line this must not cross: testing a store is a
 * READ and runs itself, but ENROLLING it -- switching the nightly on and
 * queueing the first import -- stays the person's press on "Start first
 * import" (v2/integration-enrolment.js on why nothing infers consent).
 *
 * Mutations (each must fail at least one assertion):
 *   NEW_INSTALL_MUTATION=no-autotest    a new connection is left untested
 *   NEW_INSTALL_MUTATION=autotest-enrols  the auto-test enrols the store too
 *   NEW_INSTALL_MUTATION=retest-forever   a store that fails is retested on every load
 */
'use strict';
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');
const assert = require('node:assert/strict');
const R = createReporter('integrations-new-install-usable');

const MUTATIONS = {
  'no-autotest': [['      autoTestNewConnections(data || []);', '']],
  // The auto-test goes back to running the full Re-test, which enrols.
  'autotest-enrols': [['await retest(row.id, { enrol: false });', 'await retest(row.id);']],
  // The guard stops looking at what the test wrote, so an unreachable store
  // is tested again on every redraw.
  'retest-forever': [["&& !row.last_test_status && !row.last_tested_at", '&& !row.last_test_status_never']],
  // The per-load guard goes, so the test the page runs re-enters through
  // retest()'s own loadConnections() and the store is tested over and over.
  'no-dedupe': [['        && !_autoTested.has(row.id));', '));']],
  // The auto-test latches last_test_success, which is what `neverSynced`
  // reads -- so the store's one first connect is spent by a press nobody
  // made and no later Re-test can enrol it.
  'autotest-latches': [["...(enrol ? { last_test_success: true } : {}),", 'last_test_success: true,']],
};
const MUT = process.env.NEW_INSTALL_MUTATION || '';
assert.ok(!MUT || MUTATIONS[MUT], `Unknown mutation ${MUT}`);
const transform = (rel, source) => {
  if (!MUT || !rel.endsWith('/integrations.html')) return source;
  for (const [from, to] of MUTATIONS[MUT]) {
    assert.ok(source.includes(from), `mutation ${MUT}: pattern missing in ${rel}`);
    source = source.split(from).join(to);
  }
  return source;
};

const CO = 'test-company';
const CONN = 'conn-just-installed';
const CONN2 = 'conn-unreachable';

/** Exactly what the app install leaves behind: active, never tested. */
const justInstalled = {
  id: CONN, company_entity_id: CO, shop_domain: 'silo-dev-s2bn17so.myshopify.com',
  shop_name: null, is_active: true, sync_enabled: false, auth_method: 'oauth',
  last_test_status: null, last_tested_at: null, last_test_success: null, last_test_error: null,
  scopes_granted: null, scopes_missing: null, meta: {}, created_at: new Date().toISOString(),
};

const okTest = {
  status: 200,
  body: {
    ok: true,
    shop: { name: 'Silo Dev', domain: 'silo-dev-s2bn17so.myshopify.com', currency: 'USD' },
    scopes_granted: ['read_orders', 'read_products', 'read_inventory', 'read_locations', 'read_customers'],
    scopes_missing: [],
    scopes_ready_for_sync: true,
    missing_by_job: {},
    scopes_error: null,
    scopes_checked_at: new Date().toISOString(),
    full_order_history: false,
  },
};

const rowText = () => {
  const tr = [...document.querySelectorAll('tr')].find((x) => /silo-dev/i.test(x.textContent));
  return tr ? tr.textContent.replace(/\s+/g, ' ').trim() : '';
};
const pageText = () => document.body.textContent.replace(/\s+/g, ' ');
const updates = () => (window.__QUERIES__ || [])
  .filter((q) => q.table === 'shopify_connections' && q._op === 'update')
  .map((q) => q.patch);

(async () => {
  const suite = await startSuite({ transform });
  try {
    const ready = () => !!document.getElementById('shopify-connections-list');

    // ── A freshly installed store tests itself and becomes operable.
    const page = await suite.open('/v2/integrations.html', {
      shopify_connections: [justInstalled],
    }, {
      ready,
      rpc: { is_admin_user: true },
      edge: { 'test-shopify-connection': okTest },
    });

    await page.waitForFunction(
      () => (window.__EDGE_CALLS__ || []).some((c) => c.name === 'test-shopify-connection'),
      null, { timeout: 15000 },
    ).catch(() => {});

    // The store itself was asked, by this connection's id -- nobody pressed
    // anything. (The fake database does not carry writes back into its
    // fixtures, so what the row then RENDERS is asserted further down against
    // the state this leaves behind.)
    const called = await page.evaluate(
      () => (window.__EDGE_CALLS__ || []).filter((c) => c.name === 'test-shopify-connection'),
    );
    // EXACTLY one: retest() ends by calling loadConnections(), which runs the
    // auto-test again, so without the per-load guard this is a loop.
    R.eq(called.length, 1,
      `a store that was just installed tests itself, once (${called.length} calls to test-shopify-connection)`);
    R.eq(called[0] && called[0].body && called[0].body.connection_id, CONN,
      'and it tests the connection that was just made');

    const saved = await page.evaluate(updates);
    const statusWritten = saved.some((p) => p && p.last_test_status === 'ok');
    R.eq(statusWritten, true,
      `the result is saved, so the row is operable on every later load (writes: ${JSON.stringify(saved)})`);

    // ── and it is NOT enrolled by that: sync stays off until a person says so.
    const enabledSync = saved.some((p) => p && p.sync_enabled === true);
    R.eq(enabledSync, false,
      `the auto-test does not switch the nightly sync on (writes: ${JSON.stringify(saved)})`);
    // last_test_success LATCHES and is what marks a store's first connect as
    // spent. The auto-test must leave it alone, or a person's later Re-test
    // can no longer enrol the store.
    const latched = saved.some((p) => p && 'last_test_success' in p);
    R.eq(latched, false,
      `and does not spend the store's first connect (writes: ${JSON.stringify(saved)})`);
    const kicked = await page.evaluate(
      () => (window.__EDGE_CALLS__ || []).filter((c) => /sync-run|bootstrap-wake/.test(c.name)).map((c) => c.name),
    );
    R.eq(kicked.length, 0, `and queues no import behind the person (called: ${kicked.join(', ')})`);

    await page.close();

    // ── The row that state produces: operable, and asking to be started.
    const tested = await suite.open('/v2/integrations.html', {
      shopify_connections: [{
        ...justInstalled, last_test_status: 'ok', last_test_success: true,
        last_tested_at: new Date().toISOString(), shop_name: 'Silo Dev',
        scopes_granted: okTest.body.scopes_granted, scopes_missing: [],
      }],
    }, { ready, rpc: { is_admin_user: true }, edge: { 'test-shopify-connection': okTest } });
    await tested.waitForFunction(() => /silo-dev/i.test(document.body.textContent), null, { timeout: 10000 })
      .catch(() => {});
    const text = await tested.evaluate(rowText);
    const whole = await tested.evaluate(pageText);
    R.has(text, 'Sync now', 'the tested row offers Sync now');
    R.has(text, '90d', 'and the history buttons');
    R.has(whole, 'Start first import',
      'and the one button that enrols a store is on screen, which is what nobody could reach before');
    // A store that already tested is not tested again behind the person.
    const again = await tested.evaluate(async () => {
      await new Promise((r) => setTimeout(r, 3000));
      return (window.__EDGE_CALLS__ || []).filter((c) => c.name === 'test-shopify-connection').length;
    });
    R.eq(again, 0, 'a store that already tested is not tested again behind the person');
    await tested.close();

    // ── A store that cannot be reached is tested ONCE, not on every redraw.
    const failing = { status: 200, body: { ok: false, error: 'Invalid API key or access token' } };
    const unreachable = await suite.open('/v2/integrations.html', {
      shopify_connections: [{ ...justInstalled, id: CONN2 }],
    }, { ready, rpc: { is_admin_user: true }, edge: { 'test-shopify-connection': failing } });
    const tries = await unreachable.evaluate(async () => {
      await new Promise((r) => setTimeout(r, 4000));
      return (window.__EDGE_CALLS__ || []).filter((c) => c.name === 'test-shopify-connection').length;
    });
    R.eq(tries, 1, `a store that cannot be reached is tested once, not on every redraw (${tries} calls)`);
    const failWrites = await unreachable.evaluate(updates);
    R.eq(failWrites.some((p) => p && p.last_test_status === 'error'), true,
      `the failure is recorded, so the next load does not test it again (writes: ${JSON.stringify(failWrites)})`);
    R.eq(failWrites.some((p) => p && p.sync_enabled === true), false,
      'and a failed test enrols nothing');
    await unreachable.close();

    R.summary();
    if (R.fail) process.exitCode = 1;
  } finally {
    await suite.close();
  }
})();
