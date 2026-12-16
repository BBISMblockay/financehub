/* /v2/today.html — watch an area, or stop watching it.
 *
 * Blake, 2026-12-15: "v4 if not watching a section or item -- what is play?
 * can we toggle "not watched" vs "watched"", then "go" on
 * https://claude.ai/artifact/KGYKgNAR4EXxW2qrYJ9bDF. What this suite holds:
 *
 *   1. an unwatched area with an offer shows SILO's rule, tested on history
 *      before anyone turns it on; an area with no offer offers nothing
 *   2. Watch sends the OFFER'S KEY only (never SQL), the checks are read
 *      again and the area is watched; a refusal says who can
 *   3. a watched area's menu: pause 30 days / stop just for me (own rows);
 *      stop for the workspace only for a watch started on Today
 *   4. a paused check is not run for that person, says until when, and
 *      comes back on a press; an expired pause mutes nothing
 *   5. "Show unwatched" off takes the dashed areas off the ring, and stays
 *      off on the next visit
 *   6. a test that cannot be read says so
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS.
 */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('today-watch');

const MUTATIONS = {
  // The page sends a query with the press, so the database could be told what to run.
  sendquery: ['/today-canvas.js', "S.db.rpc('silo_today_watch_start', { p_offer: o.offer_key })", "S.db.rpc('silo_today_watch_start', { p_offer: o.offer_key, p_query: o.backtest_query })"],
  // A pause that ran out still mutes.
  noexpiry: ['/today-canvas.js', "return m && m.check_key && muteEnd(m) > Date.now(); });", "return m && m.check_key; });"],
  noinfinity: ['/today-canvas.js', "if (typeof u === 'string' && /^\\+?infinity$/i.test(u.trim())) return Infinity;", ""],
  // A paused area offers no way back.
  noresume: ['/today-canvas.js', "      row.appendChild(primary('Watch ' + name + ' again', function () { unmute(paused); }));\n", ''],
  // The switch changes its label but not the ring.
  ringignores: ['/today-canvas.js', '    if (!showBlind() && kept.length >= 2) areas = kept;', ''],
  // Stop for the workspace offered on a shipped check, which it can never stop.
  stopshipped: ['/today-canvas.js', "    var started = mineOn.filter(function (c) { return c.origin === 'person'; });", '    var started = mineOn;'],
  // Watch offered without the test on history.
  notest: ['/today-canvas.js', "      box.appendChild(backtestSheet(o, st));\n      return;", '      return;'],
  // A started watch not read back: the area stays dashed until a reload.
  // An area without its data still offers a watcher that could only be wrong.
  noready: ['/today-canvas.js', "      if (o.ready_query && st.ready === undefined) { st.ready = 'checking'; ready(o); }", ''],
  // The step that brings the data is not offered.
  noconnect: ['/today-canvas.js', "        if (hrefOk(o.connect_href)) need.appendChild(ghost('Open ' + pageName(o.connect_href) + ' →', null, o.connect_href));", ''],
  // A reading of today called a test on weeks of history.
  nownotweeks: ['/today-canvas.js', '    var now = rows.length === 1;', '    var now = false;'],
  // A drop labelled as a rise.
  pctsign: ['/today-canvas.js', "(pct > 0 ? '+' : '') + pct + '%'", "'+' + pct + '%'"],
  // The baseline named as last year when it is not.
  baselabel: ['/today-canvas.js', "if (rows.some(function (r) { return num(r.last_year) !== null; })) lg.appendChild(el('span', 'tc-legend-ly', base));", "if (rows.some(function (r) { return num(r.last_year) !== null; })) lg.appendChild(el('span', 'tc-legend-ly', 'same week last year'));"],
  // A cold first read that times out is reported as unreadable.
  noretry: ['/today-canvas.js', "    if (r.error && /statement timeout/i.test(r.error.message || '')) r = await S.db.rpc('chat_run_readonly_query', { query: query, p_offset: 0 });\n", ''],
  // Day to day: stake alone decides the lead again.
  nonovelty: ['/today-canvas.js', "    return typeof n === 'number' && isFinite(n) ? n : 1;", '    return 1;'],
  // A story that already led unchanged keeps leading.
  noledhalving: ['/today-loop.js', '    return 0.3 * Math.pow(0.5, led);', '    return 0.3;'],
  // Leading today counts against it at once, so the lead flips on a re-read.
  leadflip: ['/today-loop.js', "    var led = Math.max(0, cur.l - (cur.ld === today() ? 1 : 0));", '    var led = cur.l;'],
  // What moved before this visit is not shown.
  nosince: ['/today-canvas.js', '    if (since) foot.appendChild(since);\n', ''],
  // An unchanged story does not say since when.
  nounchanged: ['/today-canvas.js', '        c.appendChild(u);\n', ''],
  noreload: ['/today-canvas.js', "    status(areaLabel(o.area_key) + ' is watched now.', 'success');\n    await reload();", "    status(areaLabel(o.area_key) + ' is watched now.', 'success');"],
};
const MUT = process.env.TODAY_WATCH_MUTATION || '';
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }
const stale = (name, rel) => { console.error(`mutation ${name}: pattern missing in ${rel} -- the mutation is stale, not caught`); process.exit(3); };
const transform = (rel, source) => {
  if (!MUT) {
    for (const [name, spec] of Object.entries(MUTATIONS)) if (rel.endsWith(spec[0]) && !source.includes(spec[1])) stale(name, rel);
    return source;
  }
  const [file, from, to] = MUTATIONS[MUT];
  if (!rel.endsWith(file)) return source;
  if (!source.includes(from)) stale(MUT, rel);
  return source.split(from).join(to);
};

const USER = 'test-user';
const CO = { id: '11111111-1111-1111-1111-111111111111', title: 'Acme', entity_key: 'acme' };
const BASE = () => ({
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }],
  silo_today_checks: [
    { check_key: 'stock.runway', area_key: 'stock', title: 'Runway', slot: 10, origin: 'shipped', active: true,
      query: "select 'STOCKCHK' as m from t where company_entity_id = {{company}}" },
    { check_key: 'sales.pace', area_key: 'sales', title: 'Pace', slot: 20, origin: 'shipped', active: true,
      query: "select 'SALESCHK' as m from t where company_entity_id = {{company}}" },
  ],
  silo_board_areas: [
    { area_key: 'stock', label: 'Stock', slot: 30, open_href: '/v2/inventory.html', active: true },
    { area_key: 'sales', label: 'Sales', slot: 70, open_href: '/v2/sales.html', active: true },
    { area_key: 'customers', label: 'Customers', slot: 90, open_href: '/v2/customers.html', active: true },
    { area_key: 'returns', label: 'Returns', slot: 100, open_href: '/v2/returns-overview.html', active: true },
  ],
  silo_today_watch_offers: [
    { offer_key: 'returns.vs_last_year', company_entity_id: null, area_key: 'returns', active: true,
      rule: 'Tell me when returns run 25% above the same week last year.', cadence: 'every week', check_title: 'Returns above last year',
      backtest_query: "select 'BACKTEST' as m from t where company_entity_id = {{company}}" },
  ],
  silo_today_watch_mutes: [],
  company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  silo_today_kept: [],
});

// Serialised into the page: closes over nothing.
const ANSWERS = (args) => {
  const s = String((args && args.query) || '');
  if (s.includes('BACKTEST')) {
    return [['Sep 21', 130, 164], ['Sep 28', 178, 182], ['Oct 5', 171, 219], ['Oct 12', 208, 214], ['Oct 19', 149, 203], ['Oct 26', 102, 209],
      ['Nov 2', 137, 155], ['Nov 9', 175, 167], ['Nov 16', 360, 202], ['Nov 23', 522, 469], ['Nov 30', 689, 691], ['Dec 7', 835, 666]]
      .map((r) => ({ label: r[0], value: r[1], last_year: r[2], fired: r[1] >= 1.25 * r[2] && r[2] >= 20 }));
  }
  if (s.includes('READYOK')) return [{ ok: 1 }];
  if (s.includes('NOWTEST')) return [{ label: 'Now', value: 60, fired: true, note: '60% costed' }];
  if (s.includes('DOWNTEST')) {
    return [['Nov 23', 104, 100], ['Nov 30', 98, 101], ['Dec 7', 70, 100]]
      .map((r) => ({ label: r[0], value: r[1], last_year: r[2], base_label: '4-week average', fired: r[1] <= 0.8 * r[2] }));
  }
  if (s.includes('BIGSTORY')) {
    return [{ headline: 'Big story.', stake_usd: 100000, stake_label: '$100,000', watch: 'w-big', open_href: '/v2/inventory.html', day: '2026-12-07', value: 1, last_year: 1 }];
  }
  if (s.includes('SMALLSTORY')) {
    return [{ headline: 'Smaller story.', stake_usd: 60000, stake_label: '$60,000', watch: 'w-small', open_href: '/v2/sales.html', day: '2026-12-07', value: 1, last_year: 1 }];
  }
  if (s.includes('COLDTEST')) {
    window.__cold = (window.__cold || 0) + 1;
    if (window.__cold === 1) return { __error: { message: 'canceling statement due to statement timeout' } };
    return [{ label: 'Now', value: 3, fired: false }];
  }
  if (s.includes('BADTEST')) return { __error: { message: 'canceling statement due to statement timeout' } };
  if (s.includes('STOCKCHK')) return [];
  if (s.includes('RETFIRED')) {
    return [{ headline: 'Returns ran 835 last week, 25% over the same week last year.', stake_usd: 26509, stake_label: '$26,509 refunded',
      watch: '2026-12-07|835', open_href: '/v2/returns-overview.html', day: '2026-12-07', value: 835, last_year: 666 }];
  }
  return [];
};
const START = () => {
  window.__FIXTURE_TABLES__.silo_today_checks.push({ check_key: 'returns.vs_last_year.w111111111111', area_key: 'returns',
    title: 'Returns above last year', slot: 500, origin: 'person', active: true,
    query: "select 'RETFIRED' as m from t where company_entity_id = {{company}}" });
  return 'returns.vs_last_year.w111111111111';
};
const RPC = { chat_run_readonly_query: ANSWERS, silo_today_watch_start: START, silo_today_watch_stop: () => null };

const READY = () => {
  const c = document.querySelector('[data-clock]');
  return !!c && /^Read /.test(c.textContent) && !document.querySelector('.tc-live--busy');
};
const text = (page, sel) => page.$eval(sel, (e) => e.textContent.trim());
const press = (page, sel) => page.evaluate((s) => document.querySelector(s).dispatchEvent(new MouseEvent('click', { bubbles: true })), sel);
const until = (page, fn, arg, ms) => page.waitForFunction(fn, arg, { timeout: ms || 6000 });
const queries = (page, table, op) => page.evaluate(([t, o]) => (window.__QUERIES__ || []).filter((q) => q.table === t && (!o || q._op === o)).map((q) => ({ args: q.args, rows: q.rows, filters: q.filters })), [table, op]);
const shot = async (page, name) => { if (process.env.TODAY_WATCH_SHOTS) {
  await page.waitForTimeout(1200);
  await page.screenshot({ path: require('path').join(process.env.TODAY_WATCH_SHOTS, `watch-${name}.png`) }); } };
const ringArea = (k) => `.tr-ring [data-area="${k}"]`;

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform });
  try {
    // ── 1: an unwatched area, SILO's watcher, tested on history ─────────
    const page = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC });
    R.test('an unwatched area offers SILO\'s rule, tested on history first', async () => {});
    R.eq(await page.getAttribute(ringArea('returns'), 'data-kind'), 'blind', 'Returns starts unwatched');
    await press(page, ringArea('returns'));
    await until(page, () => !!document.querySelector('[data-backtest] svg'));
    R.eq(await text(page, '[data-offer] b'), 'Tell me when returns run 25% above the same week last year.');
    R.has(await text(page, '[data-backtest] .tc-chips'), 'would have told you 2 times');
    R.eq(await page.locator('[data-backtest] .tc-bt-bar--fired').count(), 2, 'the two weeks it would have spoken, marked');
    R.has(await text(page, '[data-backtest]'), '+78%');
    R.eq(await text(page, '[data-watch]'), 'Watch Returns');
    await shot(page, 'offer');

    R.test('an area with no offer offers nothing to press', async () => {});
    await press(page, '[data-area-focus] .tc-back');
    await press(page, ringArea('customers'));
    await until(page, () => !!document.querySelector('[data-area-focus="customers"]'));
    R.eq(await page.locator('[data-area-focus="customers"] [data-watch]').count(), 0);
    R.eq(await text(page, '[data-area-focus="customers"] .tc-headline'), 'Nothing watches Customers yet.');

    // ── 2: Watch ───────────────────────────────────────────────────────
    R.test('Watch sends only the offer\'s key, reads the checks again, and the area is watched', async () => {});
    await press(page, '[data-area-focus] .tc-back');
    await press(page, ringArea('returns'));
    await until(page, () => !!document.querySelector('[data-watch]'));
    const before = (await queries(page, 'silo_today_checks')).length;
    await press(page, '[data-watch]');
    await until(page, () => document.querySelector('.tr-ring [data-area="returns"]').getAttribute('data-kind') !== 'blind', null, 8000).catch(() => {});
    const calls = await queries(page, 'rpc:silo_today_watch_start');
    R.eq(calls.length, 1, 'one press, one start');
    R.eq(JSON.stringify(calls[0].args), JSON.stringify({ p_offer: 'returns.vs_last_year' }), 'the key and nothing else');
    R.ok('the checks were read again', (await queries(page, 'silo_today_checks')).length > before);
    R.ok('Returns is watched now', await page.getAttribute(ringArea('returns'), 'data-kind') !== 'blind');
    const ran = await page.evaluate(() => (window.__QUERIES__ || []).some((q) => q.table === 'rpc:chat_run_readonly_query' && String(q.args.query).includes('RETFIRED')));
    R.ok('and its check ran at once', ran);

    // ── 3: the menu on a watched area ─────────────────────────────────
    R.test('a watch started on Today can be stopped for the workspace', async () => {});
    await page.evaluate(() => { const b = document.querySelector('.tc-back'); if (b) b.click(); });
    await press(page, ringArea('returns'));
    await until(page, () => !!document.querySelector('[data-watching]'), null, 8000).catch(() => {});
    if (await page.locator('[data-watching]').count() === 0) {
      // A story in focus: open the area itself.
      await page.evaluate(() => { window.SiloToday && 0; });
    }
    await page.evaluate(() => { const el = document.querySelector('[data-watching="returns"]'); if (el) el.click(); });
    await until(page, () => !!document.querySelector('[data-watch-menu]'), null, 4000).catch(() => {});
    R.eq(await page.locator('[data-watch-menu] [data-stopall]').count(), 1, 'offered');
    await press(page, '[data-watch-menu] [data-stopall]');
    await until(page, () => (window.__QUERIES__ || []).some((q) => q.table === 'rpc:silo_today_watch_stop'));
    const stops = await queries(page, 'rpc:silo_today_watch_stop');
    R.eq(stops[0].args.p_check, 'returns.vs_last_year.w111111111111', 'by its key');
    await page.close();

    R.test('a shipped check is paused or muted per person, never stopped for everyone', async () => {});
    const p2 = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC });
    await press(p2, ringArea('stock'));
    await until(p2, () => !!document.querySelector('[data-watching="stock"]'));
    await press(p2, '[data-watching="stock"]');
    await until(p2, () => !!document.querySelector('[data-watch-menu]'));
    R.eq(await p2.locator('[data-watch-menu] [data-stopall]').count(), 0, 'no stop for the workspace');
    R.eq(await p2.locator('[data-watch-menu] [data-pause]').count(), 1);
    await press(p2, '[data-watch-menu] [data-pause]');
    await until(p2, () => (window.__QUERIES__ || []).some((q) => q.table === 'silo_today_watch_mutes' && q._op === 'insert'));
    const ins = await queries(p2, 'silo_today_watch_mutes', 'insert');
    const row = Array.isArray(ins[0].rows) ? ins[0].rows[0] : ins[0].rows;
    R.eq(row.check_key, 'stock.runway');
    R.eq(row.company_entity_id, CO.id);
    const days = (new Date(row.until) - Date.now()) / 864e5;
    R.ok('paused for 30 days', days > 29.9 && days < 30.1, String(days));
    await p2.close();

    // ── 4: paused ─────────────────────────────────────────────────────
    R.test('a paused check is not run, says until when, and comes back on a press', async () => {});
    const t4 = BASE();
    t4.silo_today_watch_mutes = [{ id: 'm1', check_key: 'stock.runway', until: new Date(Date.now() + 10 * 864e5).toISOString() }];
    const p4 = await suite.open('/v2/today.html', t4, { cachedCompany: CO, ready: READY, rpc: RPC });
    const stockRan = await p4.evaluate(() => (window.__QUERIES__ || []).some((q) => q.table === 'rpc:chat_run_readonly_query' && String(q.args.query).includes('STOCKCHK')));
    R.ok('not run for this person', !stockRan);
    await press(p4, ringArea('stock'));
    await until(p4, () => !!document.querySelector('[data-paused="stock"]'));
    R.has(await text(p4, '[data-paused="stock"]'), 'Paused for you until');
    await press(p4, '[data-paused="stock"] [data-primary]');
    await until(p4, () => (window.__QUERIES__ || []).some((q) => q.table === 'silo_today_watch_mutes' && q._op === 'delete'));
    R.ok('its pause removed', true);
    await p4.close();

    R.test('a stop "just for me" (Postgres infinity) holds after a reload, and comes back on a press', async () => {});
    const t4b = BASE();
    t4b.silo_today_watch_mutes = [{ id: 'm2', check_key: 'stock.runway', until: 'infinity' }];
    const p4b = await suite.open('/v2/today.html', t4b, { cachedCompany: CO, ready: READY, rpc: RPC });
    const stockRanB = await p4b.evaluate(() => (window.__QUERIES__ || []).some((q) => q.table === 'rpc:chat_run_readonly_query' && String(q.args.query).includes('STOCKCHK')));
    R.ok('stopped check not run', !stockRanB);
    await press(p4b, ringArea('stock'));
    await until(p4b, () => !!document.querySelector('[data-paused="stock"]'));
    R.has(await text(p4b, '[data-paused="stock"]'), 'Stopped for you');
    await press(p4b, '[data-paused="stock"] [data-primary]');
    await until(p4b, () => (window.__QUERIES__ || []).some((q) => q.table === 'silo_today_watch_mutes' && q._op === 'delete'));
    R.ok('its stop removed', true);
    await p4b.close();

    R.test('an expired pause mutes nothing', async () => {});
    const t5 = BASE();
    t5.silo_today_watch_mutes = [{ id: 'm1', check_key: 'stock.runway', until: new Date(Date.now() - 864e5).toISOString() }];
    const p5 = await suite.open('/v2/today.html', t5, { cachedCompany: CO, ready: READY, rpc: RPC });
    R.ok('run again', await p5.evaluate(() => (window.__QUERIES__ || []).some((q) => q.table === 'rpc:chat_run_readonly_query' && String(q.args.query).includes('STOCKCHK'))));
    await p5.close();

    // ── 5: the switch ─────────────────────────────────────────────────
    R.test('"Show unwatched" off takes the dashed areas off the ring, and stays off', async () => {});
    const p6 = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC });
    R.eq(await p6.locator('.tr-ring [data-area]').count(), 4, 'all four to start');
    await press(p6, '[data-blind-toggle]');
    await until(p6, () => document.querySelectorAll('.tr-ring [data-area]').length === 2, null, 4000).catch(() => {});
    R.eq(await p6.locator('.tr-ring [data-area]').count(), 2, 'only the watched areas are drawn');
    R.has(await text(p6, '[data-blind-toggle]'), '2 unwatched hidden');
    await shot(p6, 'hidden');
    await p6.reload();
    await until(p6, () => !!document.querySelector('[data-clock]') && /^Read /.test(document.querySelector('[data-clock]').textContent), null, 8000);
    await until(p6, () => document.querySelectorAll('.tr-ring [data-area]').length > 0, null, 4000).catch(() => {});
    R.eq(await p6.locator('.tr-ring [data-area]').count(), 2, 'still off on the next visit');
    await press(p6, '[data-blind-toggle]');
    await until(p6, () => document.querySelectorAll('.tr-ring [data-area]').length === 4, null, 4000).catch(() => {});
    R.eq(await p6.locator('.tr-ring [data-area]').count(), 4, 'and back on');
    await p6.close();

    // ── 6: a test that cannot be read ─────────────────────────────────
    R.test('a test that cannot be read says so', async () => {});
    const t7 = BASE();
    t7.silo_today_watch_offers[0].backtest_query = "select 'BADTEST' as m from t where company_entity_id = {{company}}";
    const p7 = await suite.open('/v2/today.html', t7, { cachedCompany: CO, ready: READY, rpc: RPC });
    await press(p7, ringArea('returns'));
    await until(p7, () => /could not be read/.test((document.querySelector('[data-backtest]') || {}).textContent || ''));
    R.ok('said so', true);
    const tries = await p7.evaluate(() => (window.__QUERIES__ || []).filter((q) => q.table === 'rpc:chat_run_readonly_query' && String(q.args.query).includes('BADTEST')).length);
    R.eq(tries, 2, 'a timeout is tried once more, never looped');
    await p7.close();

    R.test('a read that times out cold is tried once more and answers', async () => {});
    const t7c = BASE();
    t7c.silo_today_watch_offers[0].backtest_query = "select 'COLDTEST' as m from t where company_entity_id = {{company}}";
    const p7c = await suite.open('/v2/today.html', t7c, { cachedCompany: CO, ready: READY, rpc: RPC });
    await press(p7c, ringArea('returns'));
    await until(p7c, () => !!document.querySelector('[data-backtest] .tc-chips') && !/Testing/.test(document.querySelector('[data-backtest]').textContent));
    R.has(await text(p7c, '[data-backtest]'), 'quiet now');
    await p7c.close();

    // ── 7: every area watchable ───────────────────────────────────────
    R.test('an area whose data is not here offers the step that brings it, and no watcher', async () => {});
    const t8 = BASE();
    t8.silo_board_areas.push(
      { area_key: 'seo', label: 'Search', slot: 40, open_href: '/v2/seo-overview.html', active: true },
      { area_key: 'cash', label: 'Cash', slot: 110, open_href: '/v2/cash.html', active: true },
      { area_key: 'cost', label: 'Product cost', slot: 120, open_href: '/v2/product-margin.html', active: true });
    t8.silo_today_watch_offers.push(
      { offer_key: 'cash.below_bills', company_entity_id: null, area_key: 'cash', active: true, rule: 'Tell me when the bank holds less than the bills due in 14 days.',
        cadence: 'every day', check_title: 'Bank below bills', backtest_query: "select 'NOWTEST' as m from t where company_entity_id = {{company}}",
        ready_query: "select 'NOTREADY' as m from t where company_entity_id = {{company}}", connect_label: 'Needs a bank account you can see', connect_href: '/v2/transactions.html' },
      { offer_key: 'cost.costed_share', company_entity_id: null, area_key: 'cost', active: true, rule: 'Tell me when SILO has a cost for under 80% of last week\'s sales.',
        cadence: 'every week', check_title: 'Sales without a cost', backtest_query: "select 'NOWTEST' as m from t where company_entity_id = {{company}}",
        ready_query: "select 'READYOK' as m from t where company_entity_id = {{company}}", connect_label: 'Needs products in SILO', connect_href: '/v2/products.html' },
      { offer_key: 'seo.clicks_drop', company_entity_id: null, area_key: 'seo', active: true, rule: 'Tell me when search clicks fall 20% under their 4-week average.',
        cadence: 'every week', check_title: 'Search clicks down', backtest_query: "select 'DOWNTEST' as m from t where company_entity_id = {{company}}" });
    const p8 = await suite.open('/v2/today.html', t8, { cachedCompany: CO, ready: READY, rpc: RPC });
    R.has(await p8.evaluate(() => document.body.textContent), 'Watching 2 of 7 areas');
    await press(p8, ringArea('cash'));
    await until(p8, () => !!document.querySelector('[data-needs="cash.below_bills"]'));
    R.has(await text(p8, '[data-needs="cash.below_bills"]'), 'Needs a bank account you can see');
    R.eq(await p8.getAttribute('[data-needs="cash.below_bills"] a', 'href'), '/v2/transactions.html', 'the page that brings it');
    R.eq(await p8.locator('[data-watch="cash.below_bills"]').count(), 0, 'no Watch on data that is not here');
    R.ok('its test on history never ran', !(await p8.evaluate(() => (window.__QUERIES__ || []).some((q) => q.table === 'rpc:chat_run_readonly_query' && String(q.args.query).includes('NOWTEST')))));
    await shot(p8, 'needs');

    R.test('a rule over today\'s state is read on the data now, not dressed up as weeks of history', async () => {});
    await press(p8, '[data-area-focus] .tc-back');
    await press(p8, ringArea('cost'));
    await until(p8, () => !!document.querySelector('[data-backtest="cost.costed_share"] svg'));
    const nowChips = await text(p8, '[data-backtest="cost.costed_share"] .tc-chips');
    R.has(nowChips, 'Read on your data now');
    R.has(nowChips, 'would tell you now');
    R.has(nowChips, '60% costed');
    R.ok('no weeks claimed', !/weeks|would have told/.test(nowChips), nowChips);
    R.eq(await p8.locator('[data-watch="cost.costed_share"]').count(), 1, 'its data is here, so it is offered');
    await shot(p8, 'now');

    R.test('a rule that watches for a drop shows the drop against its own baseline', async () => {});
    await press(p8, '[data-area-focus] .tc-back');
    await press(p8, ringArea('seo'));
    await until(p8, () => !!document.querySelector('[data-backtest="seo.clicks_drop"] svg'));
    const seo = await text(p8, '[data-backtest="seo.clicks_drop"]');
    R.has(seo, 'Tested on the last 3 weeks');
    R.has(seo, 'would have told you once');
    R.has(seo, '-30%');
    R.ok('never "+-"', !seo.includes('+-'), seo);
    R.has(await text(p8, '[data-backtest="seo.clicks_drop"] .tc-legend'), '4-week average');
    await p8.close();

    // ── 8: day to day ─────────────────────────────────────────────────
    const lead = (page) => page.evaluate(() => { const n = document.querySelector('[data-head] [data-check]'); return n ? n.getAttribute('data-check') : null; });
    const T9 = () => {
      const t = BASE();
      t.silo_today_checks[0].query = "select 'BIGSTORY' as m from t where company_entity_id = {{company}}";
      t.silo_today_checks[1].query = "select 'SMALLSTORY' as m from t where company_entity_id = {{company}}";
      return t;
    };
    // What this person saw before: per check, the value (as its digest), hours ago, days it led and when it last led.
    const visit = async (tables, seen) => {
      const p = await suite.open('/v2/today.html', tables, { cachedCompany: CO, ready: READY, rpc: RPC });
      if (seen) {
        await p.evaluate(([co, seen]) => {
          const day = (n) => { const d = new Date(Date.now() - n * 864e5); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };
          const m = {};
          Object.entries(seen).forEach(([k, v]) => { m[k] = { d: window.SiloTodayLoop._digest(v.w), t: Date.now() - v.h * 3600e3, l: v.l || 0, ld: v.ld === undefined ? '' : day(v.ld) }; });
          localStorage.setItem('silo.today.canvas.seen.v1', JSON.stringify({ [co]: m }));
        }, [CO.id, seen]);
        await p.reload();
        await until(p, () => !!document.querySelector('[data-clock]') && /^Read /.test(document.querySelector('[data-clock]').textContent), null, 8000);
      }
      await until(p, () => !!document.querySelector('[data-head] [data-check]'), null, 8000);
      return p;
    };

    R.test('first visit: the biggest stake leads', async () => {});
    const d1 = await visit(T9(), null);
    R.eq(await lead(d1), 'stock.runway');
    await d1.close();

    R.test('seen yesterday and unchanged: says since when, and the bigger stake still leads', async () => {});
    const d2 = await visit(T9(), { 'stock.runway': { w: 'w-big', h: 30 }, 'sales.pace': { w: 'w-small', h: 30 } });
    R.eq(await lead(d2), 'stock.runway');
    R.has(await text(d2, '[data-head] [data-unchanged]'), 'Unchanged since');
    R.test('the story it led with stays the lead for the rest of the visit', async () => {});
    await d2.evaluate(() => window.SiloToday.refresh());
    await d2.waitForTimeout(300);
    R.eq(await lead(d2), 'stock.runway', 'no flip on a re-read');
    await d2.close();

    R.test('a story that already led unchanged hands the lead on', async () => {});
    const d3 = await visit(T9(), { 'stock.runway': { w: 'w-big', h: 30, l: 1, ld: 1 }, 'sales.pace': { w: 'w-small', h: 30 } });
    R.eq(await lead(d3), 'sales.pace', '100,000 x 0.15 under 60,000 x 0.3');
    await d3.close();

    R.test('what moved since the last visit leads, and is one press away', async () => {});
    const d4 = await visit(T9(), { 'stock.runway': { w: 'w-big', h: 30 }, 'sales.pace': { w: 'w-small-old', h: 30 } });
    R.eq(await lead(d4), 'sales.pace', 'moved beats a bigger story already seen');
    R.has(await text(d4, '[data-since]'), 'Sales moved');
    await shot(d4, 'since');
    R.eq(await d4.locator('[data-head] [data-unchanged]').count(), 0, 'a moved story never says unchanged');
    await press(d4, '[data-head] .tc-nav [aria-label="Next"]');
    await until(d4, () => document.querySelector('[data-head] [data-check]').getAttribute('data-check') === 'stock.runway');
    await press(d4, '[data-since-key="sales.pace"]');
    await until(d4, () => document.querySelector('[data-head] [data-check]').getAttribute('data-check') === 'sales.pace');
    R.ok('the chip brings it back to the centre', true);
    await d4.close();

    R.test('a story new since the last visit, and one gone quiet, are named', async () => {});
    const t9g = T9();
    t9g.silo_today_checks[0].query = "select 'STOCKCHK' as m from t where company_entity_id = {{company}}";
    const d5 = await visit(t9g, { 'stock.runway': { w: 'w-big', h: 30 } });
    const since = await text(d5, '[data-since]');
    R.has(since, 'Sales fired');
    R.has(since, 'Stock went quiet');
    await d5.close();
  } catch (e) {
    R.ok('suite ran without throwing', false, String((e && e.stack) || e));
  } finally {
    await suite.close();
  }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
