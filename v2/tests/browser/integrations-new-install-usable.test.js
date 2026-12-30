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
 * The second half is the line this must not cross: the TEST is a READ and
 * switches nothing on. Connecting is what starts a store's import, on the
 * server (20261229230000); this page starts the waiting job when it opens,
 * and starts one itself when Sync is switched on for a store that has never
 * imported -- because that switch is what hides "Start first import".
 *
 * Mutations (each must fail at least one assertion):
 *   NEW_INSTALL_MUTATION=no-autotest    a new connection is left untested
 *   NEW_INSTALL_MUTATION=autotest-enrols  the auto-test enrols the store too
 *   NEW_INSTALL_MUTATION=retest-forever   a store that fails is retested on every load
 *   NEW_INSTALL_MUTATION=no-wake-on-open  a waiting import is left for the schedule
 *   NEW_INSTALL_MUTATION=toggle-queues-nothing  switching Sync on imports nothing
 *   NEW_INSTALL_MUTATION=toggle-reimports  switching Sync on re-imports a store that has history
 *   NEW_INSTALL_MUTATION=live-after-reinstall  a reinstalled store reads as live on the webhooks its uninstall removed
 *   NEW_INSTALL_MUTATION=toggle-guesses    a failed history read passes for "never imported"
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
  'no-wake-on-open': [['refreshBootstrapJobs().then(wakeWaitingImports);', 'refreshBootstrapJobs();']],
  'toggle-queues-nothing': [['        await importIfNeverImported(connectionId);', "        setStatus('on');"]],
  'toggle-reimports': [['      if (imported) {', '      if (false) {']],
  'stock-waits': [["try { await syncRun({ action: 'inventory_snapshot', connection_id: job.connection_id }); } catch (_) { /* the queued import brings it */ }", '']],
  'stock-for-paused': [['if (await wakeBootstrap(job, job.integration)) started.push(job);', '{ await wakeBootstrap(job, job.integration); started.push(job); }']],
  'spent-tries-not-woken': [["(j.attempts || 0) <= (j.deferrals || 0)", '!j.attempts']],
  'remedy-nobody-can-do': [['        ? !remedy.text\n', '        ? false\n']],
  'live-after-reinstall': [['Date.parse(row.reopened_at) >= Date.parse(live.webhooks_registered_at)', 'false']],
  'toggle-guesses': [['      if (imported === null) {', '      if (false) {']],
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
    // SILO's own Shopify app cannot read further back, and nobody reading this
    // can change that, so the page says the fact and asks for nothing.
    R.has(whole, 'Order history covers the last 60 days.', 'a store on the public app is told its reach');
    const row60 = await tested.evaluate(() => document.getElementById('shopify-connections-list').textContent);
    R.eq(/SILO support|read_all_orders|Do this before/.test(row60), false,
      'and is not told to move off the app it just installed');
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

    // ── An import the connect queued is started when the page opens.
    const waitingJob = { id: 'job-waiting', company_entity_id: CO, integration: 'shopify', connection_id: CONN,
      status: 'pending', stages: {}, progress: {}, attempts: 3, deferrals: 3, last_error: null, created_at: new Date().toISOString(), finished_at: null };
    const wakes = () => (window.__EDGE_CALLS__ || [])
      .filter((c) => c.name === 'integration-bootstrap-wake').map((c) => c.body && c.body.job_id);
    const live = { ...justInstalled, sync_enabled: true, last_test_status: 'ok', last_tested_at: new Date().toISOString() };
    const wakeOk = { status: 202, body: { requested: true, integration: 'shopify' } };
    const opened = await suite.open('/v2/integrations.html', {
      shopify_connections: [live],
      integration_bootstrap_jobs: [waitingJob, { ...waitingJob, id: 'job-other', integration: 'ga4', connection_id: 'x' },
        { ...waitingJob, id: 'job-cooling', connection_id: 'y', deferrals: 1 }],
    }, { ready, rpc: { is_admin_user: true }, edge: { 'integration-bootstrap-wake': wakeOk, 'shopify-sync-run': { status: 200, body: { ok: true, result: { inventory_rows_upserted: 3 } } } } });
    await opened.waitForTimeout(2500);
    R.eq(JSON.stringify(await opened.evaluate(wakes)), '["job-waiting"]',
      'the waiting Shopify import is started once, when the page opens');
    const stock = await opened.evaluate(() => (window.__EDGE_CALLS__ || [])
      .filter((c) => c.name === 'shopify-sync-run').map((c) => c.body && [c.body.action, c.body.connection_id].join(' ')));
    R.eq(JSON.stringify(stock), JSON.stringify([`inventory_snapshot ${CONN}`]),
      'and its stock comes in without waiting for the worker');
    await opened.close();

    // ── A store the server will not start (paused, or asked a moment ago).
    const refusedPage = await suite.open('/v2/integrations.html', {
      shopify_connections: [{ ...live, sync_enabled: false }], integration_bootstrap_jobs: [waitingJob],
    }, { ready, rpc: { is_admin_user: true }, edge: {
      'integration-bootstrap-wake': { status: 200, body: { requested: false, status: 'already_requested_or_inactive', integration: 'shopify' } },
      'shopify-sync-run': { status: 200, body: { ok: true, result: {} } } } });
    await refusedPage.waitForTimeout(2500);
    R.eq(JSON.stringify(await refusedPage.evaluate(wakes)), '["job-waiting"]', 'the server is asked about a paused store');
    R.eq(await refusedPage.evaluate(() => (window.__EDGE_CALLS__ || []).filter((c) => c.name === 'shopify-sync-run').length), 0,
      'and no stock is pulled for a store it will not start');
    await refusedPage.close();

    // ── Switching Sync on imports a store that never was, and only that one.
    const queued = () => (window.__QUERIES__ || [])
      .filter((q) => q.table === 'integration_bootstrap_jobs' && q._op === 'insert').length;
    const off = { ...live, sync_enabled: false };
    const flip = async (syncJobs, extra = {}) => {
      const p = await suite.open('/v2/integrations.html', { shopify_connections: [off], sync_jobs: syncJobs },
        { ready, rpc: { is_admin_user: true }, edge: { 'integration-bootstrap-wake': wakeOk }, ...extra });
      await p.waitForFunction(() => /silo-dev/i.test(document.body.textContent), null, { timeout: 10000 });
      if (extra.failProbe) {
        await p.evaluate(() => { window.SiloEnrolment.everImported = async () => null; });
      }
      await p.evaluate((id) => toggleSyncEnabled(id, true), CONN);
      await p.waitForTimeout(500);
      const out = { inserts: await p.evaluate(queued), status: await p.evaluate(() => document.getElementById('status').textContent) };
      await p.close();
      return out;
    };
    const job = (job_type, status = 'success') => ({ id: job_type, company_entity_id: CO, connection_id: CONN, job_type, status });
    const fresh = await flip([job('inventory_snapshot'), job('history_import', 'error')]);
    R.eq(fresh.inserts, 1, 'switching Sync on queues the first import of a store whose import failed');
    const had = await flip([job('history_import')]);
    R.eq(had.inserts, 0, 'a store that has been imported is not imported again');
    const unknown = await flip([], { failProbe: true });
    R.eq(unknown.inserts, 0, 'a history read that failed queues nothing');
    R.has(unknown.status, 'could not check', 'and says so');

    // ── Live means the webhooks registered since the store was last reconnected.
    const liveLine = async (registeredAt) => {
      const p = await suite.open('/v2/integrations.html', {
        shopify_connections: [{
          ...justInstalled, last_test_status: 'ok', last_test_success: true, sync_enabled: true,
          last_tested_at: new Date().toISOString(), reopened_at: '2026-12-30T09:06:49Z',
        }],
        shopify_live_freshness_v: [{
          connection_id: CONN, last_webhook_at: '2026-12-30T06:39:38Z', webhooks_registered_at: registeredAt,
        }],
      }, { ready, rpc: { is_admin_user: true }, edge: { 'test-shopify-connection': okTest } });
      await p.waitForFunction(() => /silo-dev/i.test(document.body.textContent), null, { timeout: 10000 });
      const n = await p.evaluate(() => document.querySelectorAll('.int-store-live').length);
      await p.close();
      return n;
    };
    R.eq(await liveLine('2026-12-29T22:27:01Z'), 0, 'a reinstalled store is not called live on its old webhooks');
    R.eq(await liveLine('2026-12-30T09:12:20Z'), 1, 'and is again once they are registered anew');

    R.summary();
    if (R.fail) process.exitCode = 1;
  } finally {
    await suite.close();
  }
})();
