/* A tile whose query cannot finish inside a signed-in read.
 *
 * Blake, 2026-12-14: "this query timeout on dashboards happens daily, its
 * gotta stop and be better". A saved report that reads 861,000 orders takes
 * ~15 s; `authenticated` is cancelled at 8 s, so that board showed five red
 * tiles and a paragraph of advice on every open, for ever.
 *
 * What this suite holds to:
 *   1  a timeout is not drawn as an error, and the long explanation is gone
 *   2  a result computed earlier is drawn, with the time it was computed
 *   3  it is drawn WITHOUT waiting out the live read behind it
 *   4  the query is recorded, once, so the refresh job picks it up
 *   5  tiles sharing one report share one query rather than racing it
 *   6  a real failure (bad SQL) still reads as a failure, with Retry
 *   7  a successful read keeps a held result current, and a report that was
 *      never held does not join the refresh list
 *
 * The real dashboard.html runs the real dashboard-renderer.js; only the RPCs
 * are stubbed (fixtures/fake-supabase.js + __FAKE_RPC_HANDLERS__). */
'use strict';
const { startSuite } = require('../lib/harness');

let fails = 0, checks = 0;
const ok = (n, c, extra) => { checks++; if (c) console.log('  ok   ' + n); else { console.log('  FAIL ' + n + (extra ? '\n        ' + extra : '')); fails++; } };

const TIMEOUT = 'canceling statement due to statement timeout';
const SLOW_SQL = 'select product_title, net_sales, units from sales';   // R1's SQL

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 } });
  const { BASE } = suite;
  const { page, errors } = await suite.newPage();

  await page.addInitScript(() => {
    try { sessionStorage.setItem('__PERSIST_FAKE_DB__', '1'); } catch {}
  });

  const seed = (fn) => page.evaluate((body) => {
    // eslint-disable-next-line no-new-func
    new Function('db', body)(window.__FAKE_DB__);
    sessionStorage.setItem('__FAKE_DB_STATE__', JSON.stringify({
      dashboards: window.__FAKE_DB__.dashboards,
      dashboard_widgets: window.__FAKE_DB__.dashboard_widgets,
      silo_chat_saved_reports: window.__FAKE_DB__.silo_chat_saved_reports,
    }));
  }, fn);

  /**
   * Install the stubbed database behaviour for one case.
   *
   * held      what silo_report_result_get answers with (null = nothing held)
   * slowMs    how long the live read takes before it is cancelled
   * failWith  a non-timeout error for the live read
   */
  const install = (opts) => page.addInitScript((o) => {
    window.__SILO_CASE__ = o;
    window.__SILO_SEEN__ = [];
    window.__FAKE_RPC_HANDLERS__ = {
      chat_run_readonly_query: async (args) => {
        window.__SILO_SEEN__.push('run:' + args.query);
        if (o.failWith) return { data: null, error: { message: o.failWith } };
        if (!o.slow) return undefined;              // the fixture's own rows
        await new Promise((r) => setTimeout(r, o.slowMs || 300));
        return { data: null, error: { message: 'canceling statement due to statement timeout' } };
      },
      silo_report_result_get: async (args) => {
        window.__SILO_SEEN__.push('get:' + args.p_sql);
        return { data: window.__SILO_HELD__ || { state: 'none' }, error: null };
      },
      silo_report_result_note_timeout: async (args) => {
        window.__SILO_SEEN__.push('note:' + args.p_sql + '|' + args.p_error);
        return { data: window.__SILO_HELD__ || { state: 'wanted', rows: null, computed_at: null }, error: null };
      },
      silo_report_result_save: async (args) => {
        window.__SILO_SEEN__.push('save:' + args.p_sql + '|' + (args.p_rows || []).length);
        return { data: null, error: null };
      },
    };
    // Init scripts stack, so the case has to CLEAR what the last one held
    // rather than only setting what it holds.
    window.__SILO_HELD__ = o.held || null;
  }, opts);

  const board = (extra = '') => seed(`db.dashboard_widgets.length = 0;
    db.dashboard_widgets.push(
      { id: 'W1', dashboard_id: 'D1', report_id: 'R1', query_index: 0, title: 'Wholesale Tracking',
        visual_type: 'table', visual_config: {}, layout: { x: 0, y: 0, w: 6, h: 4 }, sort_order: 0 },
      { id: 'W2', dashboard_id: 'D1', report_id: 'R1', query_index: 0, title: 'Total Outstanding',
        visual_type: 'table', visual_config: {}, layout: { x: 6, y: 0, w: 6, h: 4 }, sort_order: 1 });
    ${extra}`);

  const tileText = (id) => page.textContent(`[data-widget-id="${id}"] [data-role="body"]`);
  const seen = () => page.evaluate(() => window.__SILO_SEEN__.slice());

  // ── Nothing held yet: the tile says it is being prepared ─────────────
  await page.goto(`${BASE}/v3/dashboard.html?id=D1`);
  await page.waitForFunction(() => window.__siloDashboard, { timeout: 10000 });
  await board();
  await install({ slow: true, slowMs: 200 });
  await page.reload();
  await page.waitForFunction(() => window.__siloDashboard, { timeout: 10000 });
  await page.waitForFunction(
    () => /Preparing/.test(document.querySelector('[data-widget-id="W1"] [data-role="body"]').textContent),
    null, { timeout: 10000 });

  let body = await tileText('W1');
  ok('1  a timeout is not drawn as an error', !/ran out of time|Query failed/i.test(body), body);
  ok('1  the paragraph about narrowing the date range is gone',
    !/Narrowing the date range|daily rollup|8 seconds/i.test(body), body);
  ok('1  and there is no Retry on something a retry cannot fix',
    (await page.locator('[data-widget-id="W1"] .dw-retry').count()) === 0);

  let calls = await seen();
  const notes = calls.filter((c) => c.startsWith('note:'));
  ok('4  the query was recorded for the refresh, with the error',
    notes.length === 1 && notes[0].includes(TIMEOUT), JSON.stringify(notes));
  ok('5  two tiles on one report ran the slow query ONCE, not twice',
    calls.filter((c) => c.startsWith('run:')).length === 1, JSON.stringify(calls));

  // ── A result computed earlier: drawn, with its age ───────────────────
  const COMPUTED_AT = '2026-12-14T09:12:00.000Z';
  await install({ slow: true, slowMs: 2500, held: {
    state: 'ok', rows: [{ product_title: 'Dugout Tee', net_sales: 1234.5, units: 7 }],
    row_count: 1, computed_at: COMPUTED_AT, error: null,
  } });
  await page.reload();
  await page.waitForFunction(() => window.__siloDashboard, { timeout: 10000 });
  const t0 = Date.now();
  await page.waitForFunction(
    () => /Dugout Tee/.test(document.querySelector('[data-widget-id="W1"] [data-role="body"]').textContent),
    null, { timeout: 10000 });
  const drewAfter = Date.now() - t0;

  ok('2  the rows computed earlier are drawn', /Dugout Tee/.test(await tileText('W1')));
  ok('3  without waiting out the 2.5 s live read behind them', drewAfter < 2000, drewAfter + 'ms');
  await page.waitForFunction(
    () => /Computed/.test(document.querySelector('[data-widget-id="W1"] [data-role="foot"]').textContent),
    null, { timeout: 10000 });
  const foot = await page.textContent('[data-widget-id="W1"] [data-role="foot"]');
  ok('2  and they say when they were computed', /Computed .*Dec 14/.test(foot), foot);
  ok('2  a number with no age is never shown as current',
    !/^\s*$/.test(foot) && /Computed/.test(foot), foot);

  // ── A real failure still reads as one ────────────────────────────────
  await install({ failWith: 'column "no_such" does not exist' });
  await page.reload();
  await page.waitForFunction(() => window.__siloDashboard, { timeout: 10000 });
  await page.waitForFunction(
    () => /Query failed/.test(document.querySelector('[data-widget-id="W1"] [data-role="body"]').textContent),
    null, { timeout: 10000 });
  body = await tileText('W1');
  ok('6  a broken report still says so, with the database\'s own words',
    /Query failed/.test(body) && /no_such/.test(body), body);
  ok('6  and offers Retry', (await page.locator('[data-widget-id="W1"] .dw-retry').count()) === 1);
  calls = await seen();
  ok('6  a failure that is not a timeout is never put on the refresh list',
    !calls.some((c) => c.startsWith('note:')), JSON.stringify(calls));

  // ── A read that works keeps a held result current ────────────────────
  await install({ held: {
    state: 'ok', rows: [{ product_title: 'stale' }], row_count: 1, computed_at: COMPUTED_AT, error: null,
  } });
  await page.reload();
  await page.waitForFunction(() => window.__siloDashboard, { timeout: 10000 });
  await page.waitForFunction(
    () => (window.__SILO_SEEN__ || []).some((c) => c.startsWith('save:')), null, { timeout: 10000 });
  calls = await seen();
  ok('7  a successful read stores its rows against the held entry',
    calls.filter((c) => c.startsWith('save:')).length === 1, JSON.stringify(calls));

  await install({});          // nothing held, and the read works
  await page.reload();
  await page.waitForFunction(() => window.__siloDashboard, { timeout: 10000 });
  await page.waitForTimeout(800);
  calls = await seen();
  ok('7  a report that has always been fast never joins the refresh list',
    !calls.some((c) => c.startsWith('save:') || c.startsWith('note:')), JSON.stringify(calls));

  // ── A held result of zero rows is an ANSWER, not "still preparing" ──
  await install({ slow: true, slowMs: 200, held: {
    state: 'ok', rows: [], row_count: 0, computed_at: COMPUTED_AT, error: null,
  } });
  await page.reload();
  await page.waitForFunction(() => window.__siloDashboard, { timeout: 10000 });
  await page.waitForFunction(
    () => /No rows matched|Preparing/.test(document.querySelector('[data-widget-id="W1"] [data-role="body"]').textContent),
    null, { timeout: 10000 });
  body = await tileText('W1');
  ok('8  a slow report that honestly returns nothing says so, not "Preparing" for ever',
    /No rows matched/.test(body), body);

  // ── A refresh that could not run reaches the reader ──────────────────
  await install({ slow: true, slowMs: 200, held: {
    state: 'failed', rows: null, row_count: null, computed_at: null,
    error: 'column "no_such" does not exist',
  } });
  await page.reload();
  await page.waitForFunction(() => window.__siloDashboard, { timeout: 10000 });
  await page.waitForFunction(
    () => /Query failed|Preparing/.test(document.querySelector('[data-widget-id="W1"] [data-role="body"]').textContent),
    null, { timeout: 10000 });
  body = await tileText('W1');
  ok('9  a report the refresh could not run says why, instead of preparing for ever',
    /Query failed/.test(body) && /no_such/.test(body), body);

  // ── Even the refresh could not finish it ─────────────────────────────
  await install({ slow: true, slowMs: 200, held: {
    state: 'failed', rows: null, row_count: null, computed_at: null,
    error: 'canceling statement due to statement timeout',
  } });
  await page.reload();
  await page.waitForFunction(() => window.__siloDashboard, { timeout: 10000 });
  await page.waitForFunction(
    () => /Too slow|Preparing/.test(document.querySelector('[data-widget-id="W1"] [data-role="body"]').textContent),
    null, { timeout: 10000 });
  body = await tileText('W1');
  ok('10 a report even the refresh cannot finish says so, not the database\'s cancel message',
    /Too slow to finish/.test(body) && !/canceling statement/.test(body), body);

  // ── The poll asks the STORE, never the slow query again ──────────────
  // Re-running a query known to be cancelled at 8 s every twelve seconds is
  // what would keep a broken report in the refresh queue for as long as the
  // board is open: each run re-records the timeout, which resets the
  // refresh's own give-up count.
  await install({ slow: true, slowMs: 150 });
  await page.addInitScript(() => { window.__WARM_POLL_MS__ = 150; });
  await page.reload();
  await page.waitForFunction(() => window.__siloDashboard, { timeout: 10000 });
  await page.waitForFunction(
    () => /Preparing/.test(document.querySelector('[data-widget-id="W1"] [data-role="body"]').textContent),
    null, { timeout: 10000 });
  const runsBefore = (await seen()).filter((c) => c.startsWith('run:')).length;
  const notesBefore = (await seen()).filter((c) => c.startsWith('note:')).length;
  await page.waitForFunction(
    (n) => (window.__SILO_SEEN__ || []).filter((c) => c.startsWith('get:')).length > n,
    (await seen()).filter((c) => c.startsWith('get:')).length, { timeout: 10000 });
  await page.waitForTimeout(400);
  calls = await seen();
  ok('11 a poll re-reads the store',
    calls.filter((c) => c.startsWith('get:')).length > 1, JSON.stringify(calls.slice(-6)));
  ok('11 and never re-runs the query that cannot finish',
    calls.filter((c) => c.startsWith('run:')).length === runsBefore
    && calls.filter((c) => c.startsWith('note:')).length === notesBefore, JSON.stringify(calls.slice(-6)));

  const pageErrors = errors.filter((e) => !/favicon/i.test(String(e)));
  ok('no page errors', pageErrors.length === 0, JSON.stringify(pageErrors));

  console.log(`\n${checks - fails}/${checks} checks passed`);
  await suite.close();
  process.exit(fails ? 1 : 0);
})();
