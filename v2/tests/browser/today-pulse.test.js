/* /v2/today.html — live figures (silo_today_pulses), with the real page.
 *
 * Blake, 2026-12-14: "want live sales on canvas", then, of the shot, "Yeah
 * get this canvas dialed and morphing like super silo!". What this suite holds:
 *
 *   1. the band draws the pulse's figures as the query returned them, a
 *      missing figure is a dash (never $0), and the area's node on the loop
 *      carries the first figure, live
 *   2. a first read announces nothing: opening the page is not news
 *   3. a live event in the area reads the pulse again: the figure moves in
 *      place with a +chip, and ONE banner says what moved ("+3 orders ·
 *      +$214 net sales"), not the generic "a sync brought in" one
 *   4. the query is scoped to the company and a workspace row overrides the
 *      shipped one; hostile text is text
 *   5. a re-read that fails keeps the last figures and says so
 *   6. no horizontal overflow at 390
 *   7. a FIRST read that fails still draws the band, saying so (production:
 *      the query hit the 8 s API cancel and the band silently never appeared)
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS.
 */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('today-pulse');

const MUTATIONS = {
  // The pulse query sent with its company placeholder unfilled.
  pulsenoscope: ['/today-canvas.js', '    try { q = fill(def.query); } catch (e) { return null; }', '    try { q = def.query; } catch (e) { return null; }'],
  // The shipped pulse run instead of the workspace's own.
  pulsenooverride: ['/today-canvas.js', '      if (!cur || (r.company_entity_id && !cur.company_entity_id)) S.pulses[r.area_key] = r;',
    '      if (!cur) S.pulses[r.area_key] = r;'],
  // A live event no longer reaches the figures: they go stale all day.
  livenopulse: ['/today-canvas.js', '    Object.keys(areas).forEach(function (a) { if (S.pulses[a]) runPulse(a, true); });', ''],
  // Two banners for one burst of orders.
  doublebanner: ['/today-canvas.js', '      if (S.pulses[b.area]) return;\n', ''],
  // A figure nobody read shown as zero.
  nullzero: ['/today-canvas.js', "    if (n === null) return '—';", "    if (n === null) n = 0;"],
  // A failed re-read wipes the figures.
  failwipe: ['/today-canvas.js', '      d.failed = true;\n      d.pending = false;\n      renderPulse();',
    '      d.failed = true;\n      d.pending = false;\n      d.rows = [];\n      renderPulse();'],
  // A first read that fails draws nothing at all.
  failhide: ['/today-canvas.js', 'return d && (d.rows.length || d.failed); });', 'return d && d.rows.length; });'],
  // The loop's node does not carry the live figure.
  nofigure: ['/today-canvas.js', '      (out[a] || (out[a] = { checks: 0, failed: 0, pending: 0, left: 0 })).figure = f;', ''],
  // A label rendered as markup.
  innerhtmlfig: ['/today-canvas.js', "        f.appendChild(el('div', 'tc-fig-l bcn-mono', r.label));",
    "        var fl = el('div', 'tc-fig-l bcn-mono'); fl.innerHTML = r.label; f.appendChild(fl);"],
  // No tick on the figure that moved.
  notick: ['/today-canvas.js', "          v.appendChild(el('span', 'tc-tick bcn-mono' + (t.charAt(0) === '+' ? '' : ' tc-tick--neg'), t));", ''],
};
const MUT = process.env.TODAY_PULSE_MUTATION || '';
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }
const stale = (name, rel) => {
  console.error(`mutation ${name}: pattern missing in ${rel} -- the mutation is stale, not caught`);
  process.exit(3);
};
const pairs = (spec) => {
  const out = [];
  for (let i = 1; i < spec.length; i += 2) out.push([spec[i], spec[i + 1]]);
  return out;
};
const transform = (rel, source) => {
  if (!MUT) {
    for (const [name, spec] of Object.entries(MUTATIONS)) {
      if (!rel.endsWith(spec[0])) continue;
      for (const [from] of pairs(spec)) if (!source.includes(from)) stale(name, rel);
    }
    return source;
  }
  if (!rel.endsWith(MUTATIONS[MUT][0])) return source;
  let out = source;
  for (const [from, to] of pairs(MUTATIONS[MUT])) {
    if (!out.includes(from)) stale(MUT, rel);
    out = out.split(from).join(to);
  }
  return out;
};

const USER = 'test-user';
const CO = { id: '11111111-1111-1111-1111-111111111111', title: 'Acme', entity_key: 'acme' };
const sq = (m) => `select '${m}' as m from t where company_entity_id = {{company}}`;

const TABLES = {
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }],
  silo_today_checks: [
    { check_key: 'stock.runway', area_key: 'stock', title: 'Stock', slot: 10, origin: 'shipped', active: true, query: sq('RUNWAY') },
  ],
  silo_record_types: [],
  silo_action_capabilities: [],
  silo_today_marks: [],
  silo_board_areas: [
    { area_key: 'stock', label: 'Stock and inventory', slot: 20, open_href: '/v2/inventory-overview.html', active: true },
    { area_key: 'sales', label: 'Sales and orders', slot: 40, open_href: '/v2/sales.html', active: true },
    { area_key: 'returns', label: 'Returns', slot: 80, open_href: '/v2/returns-overview.html', active: true },
  ],
  silo_today_event_sources: [
    { table_name: 'shopify_orders', area_key: 'sales', noun: 'order', nouns: 'orders', active: true },
  ],
  silo_area_loops: [],
  silo_today_pulses: [
    { area_key: 'sales', company_entity_id: null, slot: 10, query: sq('SHIPPED_PULSE'), active: true },
    { area_key: 'sales', company_entity_id: CO.id, slot: 10, query: sq('SALES_PULSE'), active: true },
  ],
};

// SERIALISED into the page: closes over nothing.
const ANSWERS = (args) => {
  const s = String((args && args.query) || '');
  const step = window.__SALE__ || 0;
  if (s.includes('RUNWAY')) {
    return [{ headline: 'Taylor Backpack runs out in 3 days.', watch: '43', stake_usd: 80000, stake_label: '$80,000',
      records: [], as_of: null, open_href: null, forecast: null }];
  }
  if (s.includes('SHIPPED_PULSE')) return [{ sort: 1, label: 'WRONG PULSE', value: 1, format: 'count', note: null, at: null, banner_word: null }];
  if (s.includes('SALES_PULSE')) {
    if (step === 2 || window.__FAILFIRST__) return { __error: { message: 'canceling statement due to statement timeout' } };
    const net = step ? 131183.28 : 130969.28;
    return [
      { sort: 1, label: 'Net sales today', value: net, format: 'usd', note: '15% past all of the same day last year', at: new Date().toISOString(), banner_word: 'net sales' },
      { sort: 2, label: 'Orders', value: step ? 2159 : 2156, format: 'count', note: null, at: new Date().toISOString(), banner_word: 'orders' },
      { sort: 3, label: 'Same day last year', value: 113912.91, format: 'usd', note: 'Sun Dec 14, 2025 · whole day', at: null, banner_word: null },
      { sort: 4, label: '<img src=x onerror="window.__PWNED__=1">', value: null, format: 'usd', note: 'Sat Dec 12 · whole day', at: null, banner_word: null },
    ];
  }
  return [];
};

const READY = () => {
  const c = document.querySelector('[data-clock]');
  return !!c && /^Read /.test(c.textContent) && !document.querySelector('.tc-live--busy')
    && !!document.querySelector('.tc-pulse');
};
const queries = (page) => page.evaluate(() => (window.__QUERIES__ || [])
  .filter((x) => x.table === 'rpc:chat_run_readonly_query').map((x) => x.args.query));
const figs = (page) => page.$$eval('.tc-fig', (ns) => ns.map((n) => n.querySelector('.tc-fig-v').firstChild.textContent.trim()));
const banners = (page) => page.$$eval('.tc-banner', (ns) => ns.map((n) => n.textContent));
const emit = (page) => page.evaluate((co) => window.__EMIT__('silo_today_events', { company_entity_id: co, table_name: 'shopify_orders',
  area_key: 'sales', op: 'insert', row_count: 3, by_person: false }), CO.id);

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform });
  try {
    const page = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS } });

    // ── 1: the band, and the node ──────────────────────────────────────
    R.test('the band draws the figures the pulse returned', async () => {});
    R.eq((await figs(page)).join('|'), '$130,969|2,156|$113,913|—', "the workspace's own pulse, formatted; a missing figure is a dash");
    R.ok('a hostile label renders as text', await page.evaluate(() => !window.__PWNED__ && !document.querySelector('.tc-fig img')));
    const notes = await page.$$eval('.tc-fig-n', (ns) => ns.map((n) => n.textContent));
    R.eq(notes[0], '15% past all of the same day last year', 'the note as the query wrote it');
    R.eq(notes[1], 'updated just now', 'a moving figure with no note says how fresh it is');
    await page.waitForFunction(() => !!document.querySelector('.tr-ring [data-area="sales"] .tr-v'), null, { timeout: 6000 });
    R.eq(await page.$eval('.tr-ring [data-area="sales"] .tr-v', (e) => e.textContent), '$130,969', 'the Sales node carries the live figure');
    R.eq(await page.getAttribute('.tr-ring [data-area="sales"]', 'data-kind'), 'live', 'and reads as watched, not "not watched yet"');

    // ── 2: first read is not news ──────────────────────────────────────
    R.test('opening the page announces nothing', async () => {});
    R.eq(await page.locator('.tc-tick').count(), 0, 'no tick on a first read');
    R.ok('no figure banner on a first read', !(await banners(page)).some((t) => /net sales/.test(t)));

    // ── 3: a live event moves the figures ──────────────────────────────
    R.test('a live order event moves the figures in place, with one banner', async () => {});
    await page.evaluate(() => { window.__SALE__ = 1; });
    await emit(page);
    await page.waitForFunction(() => !!document.querySelector('.tc-tick'), null, { timeout: 8000 });
    R.eq((await figs(page)).slice(0, 2).join('|'), '$131,183|2,159', 'the figures moved where they stand');
    R.eq((await page.$$eval('.tc-tick', (ns) => ns.map((n) => n.textContent))).join('|'), '+$214|+3', 'each moved figure ticks by its own change');
    R.eq((await page.$$eval('.tc-fig-n', (ns) => ns.map((n) => n.textContent)))[0], '15% past all of the same day last year',
      'the comparison note stays beside a tick');
    await page.waitForFunction(() => /\+\$214 net sales/.test(document.body.textContent), null, { timeout: 4000 });
    const bs = await banners(page);
    R.ok('one banner says what moved', bs.some((t) => t.includes('+$214 net sales · +3 orders')), bs.join(' || '));
    R.ok('not the generic sync banner as well', !bs.some((t) => /A sync brought in/.test(t)), bs.join(' || '));
    R.eq(await page.$eval('.tr-ring [data-area="sales"] .tr-v', (e) => e.textContent), '$131,183', 'the node moved with it');

    // ── 4: scope ───────────────────────────────────────────────────────
    R.test('pulse queries are scoped to the company', async () => {});
    const pq = (await queries(page)).filter((q) => /_PULSE/.test(q));
    R.ok('every pulse query names the active company', pq.length >= 2
      && pq.every((q) => q.includes(`'${CO.id}'::uuid`) && !q.includes('{{company}}')));
    R.ok('the shipped row a workspace overrides is never run', !pq.some((q) => q.includes('SHIPPED_PULSE')));

    // ── 5: a failed re-read ────────────────────────────────────────────
    R.test('a re-read that fails keeps the last figures and says so', async () => {});
    await page.evaluate(() => { window.__SALE__ = 2; });
    await emit(page);
    await page.waitForFunction(() => !!document.querySelector('.tc-pulse--stale'), null, { timeout: 8000 });
    R.eq((await figs(page)).slice(0, 2).join('|'), '$131,183|2,159', 'the last figures stay');
    R.has(await page.$eval('.tc-pulse', (e) => e.textContent), 'Could not be read just now');

    // ── 6: phones ──────────────────────────────────────────────────────
    R.test('nothing overflows on a phone', async () => {});
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    R.ok('no horizontal overflow at 390px', over <= 1, String(over));

    // ── 7: a first read that fails ─────────────────────────────────────
    R.test('a first read that fails still draws the band and says so', async () => {});
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => { window.__SALE__ = 0; window.__FAILFIRST__ = 1; });
    await page.addInitScript(() => { window.__FAILFIRST__ = 1; });
    await page.reload();
    await page.waitForFunction(() => { const c = document.querySelector('[data-clock]'); return !!c && /^Read /.test(c.textContent); }, null, { timeout: 15000 });
    await page.waitForTimeout(400);
    const band = await page.$('.tc-pulse--stale');
    R.ok('the band is there, marked stale', !!band);
    R.eq(band ? (await band.textContent()).trim() : '', 'Could not be read just now.', 'no figures, and no claim of last figures');
    R.test('the opt-in canvas keeps live figures with the full ring closed', () => {});
    const preview = await suite.open('/v2/today.html?canvas=beacon', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS } });
    R.eq((await figs(preview)).join('|'), '$130,969|2,156|$113,913|—');
    R.ok('overlay starts closed', await preview.evaluate(() => !document.querySelector('#tc-beacon-map').open));
    await preview.evaluate(() => { window.__SALE__ = 1; });
    await emit(preview);
    await preview.waitForFunction(() => document.querySelector('[data-pulse]').textContent.includes('$131,183'));
    R.eq((await figs(preview)).join('|'), '$131,183|2,159|$113,913|—', 'same subscribed totals, live in the preview');
    await preview.close();
  } catch (err) {
    R.ok('suite ran without throwing', false, err && err.stack);
  } finally {
    await suite.close();
  }
  const out = R.summary();
  process.exit(out.fail ? 1 : 0);
})();
