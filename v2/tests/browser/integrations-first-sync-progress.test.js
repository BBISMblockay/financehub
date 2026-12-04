/* A first sync starts NOW, and the page draws a real bar for it.
 *
 * Driven through the real /v2/integrations.html with only Supabase and the
 * edge function faked, because the thing that broke was the WIRING: the page
 * called integration-bootstrap-wake for Meta and nothing else, so a company
 * that connected Amazon Ads waited 2h14m for the quarter-hour cron (measured on
 * production 2026-12-04, job 6cfe5f97). The pure percentage maths has its own
 * unit coverage in scripts/tests/integration-bootstrap.test.mjs; what is
 * asserted here is what somebody actually sees, and what the page actually
 * sends.
 *
 * Mutations (each must fail at least one assertion):
 *   FIRST_SYNC_MUTATION=meta-only     the dispatch goes back to Meta alone
 *   FIRST_SYNC_MUTATION=no-bar        the band stops drawing a bar
 *   FIRST_SYNC_MUTATION=fake-percent  an unmeasured stage is given a number anyway
 *   FIRST_SYNC_MUTATION=slow-poll     a running import redraws every 15s, not 3s
 */
'use strict';
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');
const assert = require('node:assert/strict');
const R = createReporter('integrations-first-sync-progress');

const MUTATIONS = {
  // The page before this change: only Meta asked the server to start now.
  'meta-only': [['      if (!res.error) {\n        const job = await SiloBootstrap.latest',
    "      if (integration === 'meta_ads' && !res.error) {\n        const job = await SiloBootstrap.latest"]],
  'no-bar': [['${escHtml(d.text)}${bootstrapProgressHtml(j)}', '${escHtml(d.text)}']],
  'slow-poll': [['(open ? 3000 : 15000)', '15000']],
  // The connection whose first import was skipped for a missing server
  // credential can never ask for that import again.
  'no-requeue': [['        requeueAfterSkip: true,\n        // ad-platform-sync-run is deployed', '        // ad-platform-sync-run is deployed']],
};
const JS_MUTATIONS = {
  // "I cannot say how much is left" turned into a measured zero -- the exact
  // shape of a fake progress bar.
  'fake-percent': [['const measured = !!running && live.stage === runningKey\n      && Number.isFinite(total) && total > 0 && Number.isFinite(done);',
    'const measured = !!running && live.stage === runningKey;']],
};
const MUT = process.env.FIRST_SYNC_MUTATION || '';
assert.ok(!MUT || MUTATIONS[MUT] || JS_MUTATIONS[MUT], `Unknown mutation ${MUT}`);
const transform = (rel, source) => {
  const set = (rel.endsWith('/integrations.html') && MUTATIONS[MUT])
    || (rel.endsWith('/integration-bootstrap.js') && JS_MUTATIONS[MUT]);
  if (!MUT || !set) return source;
  for (const [from, to] of set) {
    assert.ok(source.includes(from), `mutation ${MUT}: pattern missing in ${rel}`);
    source = source.split(from).join(to);
  }
  return source;
};

const CO = 'test-company';
const AD_CONN = 'ad-conn-amazon';

/** One running Amazon import, measured: step 1 of 1, 2 of 8 date ranges. */
const measuredJob = {
  id: 'job-amz', company_entity_id: CO, integration: 'amazon_ads', connection_id: AD_CONN,
  status: 'running', attempts: 1, last_error: null, created_at: new Date().toISOString(),
  stages: { kpis: { status: 'running' } },
  progress: {
    stage: 'kpis', stage_index: 1, stage_count: 1, done: 2, total: 8, unit: 'date ranges',
    note: '1,204 daily rows imported', started_at: new Date().toISOString(), at: new Date().toISOString(),
  },
};

const tables = (jobs) => ({
  ad_platform_connections: [{
    id: AD_CONN, company_entity_id: CO, platform: 'amazon_ads', display_name: 'Amazon Ads',
    is_active: true, sync_enabled: true, last_test_success: true,
    last_tested_at: new Date().toISOString(), amazon_profile_id: '457706160290163', amazon_region: 'NA',
    meta: {},
  }],
  integration_bootstrap_jobs: jobs,
});

const band = () => document.getElementById('int-bootstrap-band')?.textContent || '';
const barWidth = () => {
  const el = document.querySelector('#int-bootstrap-band .int-progress-bar > span');
  return el ? el.style.width : null;
};

(async () => {
  const suite = await startSuite({ transform });
  try {
    const ready = () => !!document.getElementById('int-bootstrap-band');

    // ── A measured stage: a real bar, a real count, a real percentage.
    const page = await suite.open('/v2/integrations.html', tables([measuredJob]), {
      ready, rpc: { is_admin_user: true },
    });
    await page.waitForFunction(
      () => !!document.querySelector('#int-bootstrap-band .int-progress-bar > span'),
      null, { timeout: 10000 },
    ).catch(() => {});

    const text = await page.evaluate(band);
    const width = await page.evaluate(barWidth);
    R.has(text, 'step 1 of 1', 'the band says which step is running');
    R.has(text, '2 of 8 date ranges', 'the count is the server number, not a guess');
    R.has(text, '1,204 daily rows imported', "the provider's own note reaches the screen");
    R.has(text, '25%');
    R.eq(width, '25%', 'the bar is drawn at the measured fraction');

    // Shown to a person, not just present in the DOM.
    const visible = await page.evaluate(() => {
      const el = document.querySelector('#int-bootstrap-band .int-progress-bar');
      const box = el.getBoundingClientRect();
      return { w: Math.round(box.width), h: Math.round(box.height), hidden: document.getElementById('int-bootstrap-band').hidden };
    });
    R.eq(visible.hidden, false);
    R.ok('the bar has real size on screen', visible.w > 40 && visible.h >= 4,
      `track measured ${visible.w}x${visible.h}`);

    // A screenshot of what a person sees, for the PR.
    await page.screenshot({ path: process.env.FIRST_SYNC_SHOT || '/tmp/first-sync-progress.png' })
      .catch(() => {});
    await page.close();

    // ── A stage that cannot say how much is left: a count, and NO percentage.
    const vague = await suite.open('/v2/integrations.html', tables([{
      ...measuredJob,
      progress: { ...measuredJob.progress, done: 3, total: undefined, note: null },
    }]), { ready, rpc: { is_admin_user: true } });
    await vague.waitForFunction(() => !!document.querySelector('#int-bootstrap-band .int-firstsync-meta'),
      null, { timeout: 10000 }).catch(() => {});
    const vagueText = await vague.evaluate(band);
    R.has(vagueText, '3 date ranges', 'the count still shows');
    R.not(vagueText, '%', 'no percentage may be invented for progress nobody measured');
    R.eq(await vague.evaluate(barWidth), '0%', 'the bar sits at the stage floor instead of animating');
    await vague.close();

    // ── A queued job redraws often enough to look alive.
    const polling = await suite.open('/v2/integrations.html', tables([measuredJob]), {
      ready, rpc: { is_admin_user: true },
    });
    await polling.waitForFunction(() => !!document.querySelector('#int-bootstrap-band .int-progress-bar > span'),
      null, { timeout: 10000 }).catch(() => {});
    const reads = await polling.evaluate(async () => {
      const seen = () => (window.__QUERIES__ || []).filter((q) => q.table === 'integration_bootstrap_jobs').length;
      const before = seen();
      await new Promise((r) => setTimeout(r, 7000));
      return seen() - before;
    });
    R.ok('a running import is re-read every few seconds', reads >= 2,
      `${reads} re-reads in 7s -- a bar that redraws every 15s reads as frozen`);
    await polling.close();

    // ── Connecting a NON-Meta provider asks the server to start it now.
    //
    // The real path, not a hook: Choose… opens the account picker, which asks
    // test-ad-platform-connection what the sign-in can reach, and picking the
    // account is what saves it, switches the nightly on and queues the first
    // import. Before this change that last step told the server to start now
    // for Meta only, and Amazon waited for the cron.
    const connect = await suite.open('/v2/integrations.html', {
      ...tables([]),
      ad_platform_connections: [{
        ...tables([]).ad_platform_connections[0],
        amazon_profile_id: null, sync_enabled: false,
      }],
    }, {
      ready,
      rpc: { is_admin_user: true },
      edge: {
        // The card is revealed either way once a connection exists; the probe
        // is stubbed so the page behaves as it does on a configured
        // deployment.
        // The harness hands `body` straight to res.json(), so these are
        // objects rather than JSON text.
        'amazon-oauth-start': { status: 200, body: { configured: true } },
        'test-ad-platform-connection': {
          status: 200,
          body: {
            ok: true,
            amazon_profiles: [{
              profile_id: '457706160290163', region: 'NA', country_code: 'US', account_type: 'seller',
              account_name: 'Amazon seller account',
            }],
          },
        },
        'integration-bootstrap-wake': {
          status: 202,
          body: { requested: true, status: 'dispatch_requested', integration: 'amazon_ads' },
        },
      },
    });
    await connect.waitForFunction(
      () => !!document.querySelector('#amazon_ads-connections-list button'), null, { timeout: 10000 },
    ).catch(() => {});
    // Every status line the page shows from here on: the connect flow goes on
    // to test the connection, so the message naming the started import is
    // replaced within a second and cannot be read after the fact.
    await connect.evaluate(() => {
      window.__STATUS_LINES__ = [];
      const el = document.getElementById('status');
      new MutationObserver(() => {
        const t = (el.textContent || '').trim();
        if (t) window.__STATUS_LINES__.push(t);
      }).observe(el, { childList: true, characterData: true, subtree: true });
    });
    // Choose… -> the picker -> the one account Amazon reports.
    await connect.evaluate(() => {
      const btn = [...document.querySelectorAll('#amazon_ads-connections-list button')]
        .find((b) => /Choose|Change/.test(b.textContent));
      if (!btn) throw new Error('no account picker button on the Amazon row');
      btn.click();
    });
    await connect.waitForFunction(() => !!document.querySelector('.int-picker-opt'), null, { timeout: 10000 })
      .catch(async () => {
        const why = await connect.evaluate(() => ({
          note: document.getElementById('acct-picker-note')?.textContent,
          list: document.getElementById('acct-picker-list')?.innerHTML?.slice(0, 200),
          calls: (window.__EDGE_CALLS__ || []).map((c) => c.name),
        }));
        throw new Error('picker never listed an account: ' + JSON.stringify(why));
      });
    await connect.evaluate(() => document.querySelector('.int-picker-opt').click());
    await connect.waitForFunction(
      () => (window.__EDGE_CALLS__ || []).some((c) => c.url.includes('integration-bootstrap-wake')),
      null, { timeout: 10000 },
    ).catch(() => {});
    const sent = await connect.evaluate(() => {
      const calls = (window.__EDGE_CALLS__ || []).filter((c) => c.url.includes('integration-bootstrap-wake'));
      const queued = (window.__QUERIES__ || [])
        .filter((q) => q.table === 'integration_bootstrap_jobs' && q._op === 'insert');
      return {
        count: calls.length,
        bodies: calls.map((c) => c.body || null),
        authorized: calls.every((c) => /^Bearer .+/i.test(
          (c.headers && (c.headers.authorization || c.headers.Authorization)) || '',
        )),
        queuedIntegrations: queued.map((q) => (Array.isArray(q.rows) ? q.rows[0] : q.rows)?.integration),
        statuses: window.__STATUS_LINES__ || [],
      };
    });
    R.eq(sent.queuedIntegrations, ['amazon_ads'], 'the first import is queued on the server');
    R.eq(sent.count, 1, 'an Amazon connect must ask the server to START that import now');
    R.eq(sent.authorized, true, "the caller's own token goes with it");
    R.ok('the page says which provider it just started',
      sent.statuses.some((t) => t.includes('Amazon Ads') && /starting now/.test(t)),
      JSON.stringify(sent.statuses));
    await connect.close();

    // ── The import that was skipped for a missing credential can be asked for
    // again. Amazon's first run exited having imported nothing because the
    // workflow had no AMAZON_ADS_CLIENT_ID; once that is set, choosing the
    // account again is how somebody asks for the full history. Without a
    // requeue the job stays terminal for ever and the nightly's trailing
    // window is all that connection ever gets.
    const skipped = await suite.open('/v2/integrations.html', {
      ...tables([{
        id: 'job-old', company_entity_id: CO, integration: 'amazon_ads', connection_id: AD_CONN,
        status: 'done', attempts: 1, last_error: null, created_at: new Date(Date.now() - 86400000).toISOString(),
        finished_at: new Date(Date.now() - 86400000).toISOString(),
        stages: { kpis: { status: 'skipped', detail: 'nothing was imported — this provider is not configured on the server' } },
        progress: {},
      }]),
      ad_platform_connections: [{
        ...tables([]).ad_platform_connections[0], amazon_profile_id: null, sync_enabled: false,
      }],
    }, {
      ready,
      rpc: { is_admin_user: true },
      edge: {
        'amazon-oauth-start': { status: 200, body: { configured: true } },
        'test-ad-platform-connection': {
          status: 200,
          body: {
            ok: true,
            amazon_profiles: [{
              profile_id: '457706160290163', region: 'NA', country_code: 'US', account_type: 'seller',
              account_name: 'Amazon seller account',
            }],
          },
        },
        'integration-bootstrap-wake': {
          status: 202, body: { requested: true, status: 'dispatch_requested', integration: 'amazon_ads' },
        },
      },
    });
    await skipped.waitForFunction(
      () => !!document.querySelector('#amazon_ads-connections-list button'), null, { timeout: 10000 },
    ).catch(() => {});
    // The band must not be advertising an import: the old job is terminal.
    R.not(await skipped.evaluate(band), 'importing', 'a finished job does not claim to be running');
    await skipped.evaluate(() => {
      const btn = [...document.querySelectorAll('#amazon_ads-connections-list button')]
        .find((b) => /Choose|Change/.test(b.textContent));
      btn.click();
    });
    await skipped.waitForFunction(() => !!document.querySelector('.int-picker-opt'), null, { timeout: 10000 });
    await skipped.evaluate(() => document.querySelector('.int-picker-opt').click());
    await skipped.waitForFunction(
      () => (window.__QUERIES__ || []).some((q) => q.table === 'integration_bootstrap_jobs' && q._op === 'insert'),
      null, { timeout: 10000 },
    ).catch(() => {});
    const again = await skipped.evaluate(() => ({
      queued: (window.__QUERIES__ || [])
        .filter((q) => q.table === 'integration_bootstrap_jobs' && q._op === 'insert').length,
      woken: (window.__EDGE_CALLS__ || []).filter((c) => c.url.includes('integration-bootstrap-wake')).length,
    }));
    R.eq(again.queued, 1, 'a skipped first import is queued again when the account is chosen again');
    R.eq(again.woken, 1, 'and it starts now, like any other connect');
    await skipped.close();
  } finally {
    await suite.close();
    if (R.summary().fail) process.exitCode = 1;
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
