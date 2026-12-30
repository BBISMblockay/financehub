/* /v2/today.html — a question typed on Today is answered ON Today.
 *
 * Blake, 2026-12-15: "ask silo needs to generate answer and canvas reporting
 * here not go to ask silo"; "It's not about linking to it, it's about bringing
 * generative and actions and data to this page"; "if can't post to meta in
 * user toolings don't offer something maybe offer to send to someone or make
 * report to save". Mockup: https://claude.ai/artifact/TrXe3oJE974cvrxFNAFQy6
 *
 * What this suite holds:
 *   1. the question goes to Ask SILO's own engine (silo-chat, async, this
 *      company) and the answer is drawn HERE: its first sentence leads, the
 *      areas it read light up, and nothing navigates
 *   2. the picture is the last statement that RAN CLEAN, re-run as the reader;
 *      a statement that failed is never drawn
 *   3. with no card from the engine there is no Approve: the answer can be
 *      kept, emailed every Monday, pinned, or sent to someone
 *   4. Keep saves ONE private saved report and one kept row filed under the
 *      area it read; Pin and Every Monday reuse that report; Monday mails
 *      the asker at 7:00
 *   5. a card the engine drafted is shown in full and runs only on a press,
 *      by its id
 *   6. a refusal says the engine's own words, and offers Ask again only when
 *      asking again can work
 *   7. a long answer collected by its request id (202 pending)
 *   8. a question about an open list narrows THAT list to the records its
 *      answer names, never on a guess, and clears with ×
 *   9. ⌘K lists what Today can act on and works it here; typed words with no
 *      match ask SILO
 *  10. a kept answer comes back on the next visit: re-read as the reader,
 *      marked on its area, opened in place, and can be taken off
 *  11. at 390px nothing overflows and the press spans the screen
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS.
 */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('today-ask');

const MUTATIONS = {
  billkept: ['/today-canvas.js', 'if (S.nativeWork.root) void S.nativeWork.root.beaconFill(draft.values, draft.correction === true);', 'if (false) {}'],
  billmixed: ['/payment-request2.js', 'if (!correction && !takesNewBill(draft.fields))', 'if (false)'],
  billsplit: ['/payment-request2.js', 'if (!correction && !takesNewBill(draft.fields))', 'if (!takesNewBill(draft.fields))'],
  mapescape: ['/today-canvas.js', "      if ((mapDialog && mapDialog.open) || (beaconTools && beaconTools.dialog.open) || document.querySelector('#tc-workflows-dialog[open], .tc-tracker-dialog[open], .tc-phone-sheet[open]')) return;", "      if ((beaconTools && beaconTools.dialog.open) || document.querySelector('#tc-workflows-dialog[open], .tc-tracker-dialog[open], .tc-phone-sheet[open]')) return;"],
  // The open story put after the hand-offs, where the cap can cut it.
  openlast: ['/today-canvas.js', "    if (!out.length) return '';", "    out.push(out.shift());\n    if (!out.length) return '';"],
  // The question sent bare, without what Today shows.
  noscreen: ['/today-canvas.js', "if (!d && !revision) { var sc = onScreen(); if (sc) asked = q + '\\n\\n' + sc; }", ''],
  // The picture drawn from the last statement whether it ran or not.
  trustall: ['/today-ask.js', "        var q = res.queries[res.good[i]];", "        var q = res.queries[res.queries.length - 1];"],
  // The question sent without asking for deferred delivery.
  noasync: ['/today-ask.js', "body: JSON.stringify({ history: history, request_id: requestId, async: true,", "body: JSON.stringify({ history: history, request_id: requestId,"],
  // A kept answer saved where the whole company reads it.
  // The answer pushed under the chart, leaving the left half of the split empty.
  answerunder: ['/today-canvas.css', "    grid-row: auto;\n    border-top: 0; border-inline-start", "    border-top: 0; border-inline-start"],
  keepshared: ['/today-canvas.js', "      visibility: 'private', source: 'ask_silo'", "      visibility: 'company', source: 'ask_silo'"],
  // Each press saves the report again.
  savetwice: ['/today-canvas.js', "    if (a.saved.reportId) return a.saved.reportId;\n", ''],
  // A kept answer filed under no area.
  noarea: ['/today-canvas.js', "    var area = a.lit[0] || (", "    var area = null || ("],
  // Every Monday mailed to every admin instead of the asker.
  monadmins: ['/today-canvas.js', "recipients: [{ kind: 'profile', id: S.userId }]", "recipients: [{ kind: 'workspace_admins' }]"],
  // A list narrowed when only SOME of the answer's values are its records.
  narrowguess: ['/today-canvas.js', "vals.every(function (v) { return ids[String(v)]; })", "vals.some(function (v) { return ids[String(v)]; })"],
  // An action offered with no card behind it.
  fakeapprove: ['/today-canvas.js', "    acts.slice(0, 1).forEach(function (act) {", "    (acts.length ? acts : [{ id: 'none', title: 'Publish' }]).slice(0, 1).forEach(function (act) {"],
  // Ask again offered when asking again cannot work.
  retryalways: ['/today-ask.js', "      retryable: !ok && data.retryable !== false && !data.credit_exhausted", "      retryable: !ok"],
  // The pending answer never collected.
  nocollect: ['/today-ask.js', "    if (res.status === 202 && data && data.pending) {", "    if (false) {"],
  // Kept answers not read back on a visit.
  nokept: ['/today-canvas.js', "      try { await loadKept(); } catch (e) { S.kept = []; }", ''],
  // The ring never says an answer is kept there.
  nomark: ['/today-ring.js', "      if (a.kept) tx.appendChild(sv('tspan', { 'class': 'tr-kept', dx: '6' }, '◆'));", ''],
  // A 25th keep written, then never shown.
  nocapcheck: ['/today-canvas.js', "    if (S.kept.length >= KEPT_MAX) throw", "    if (false) throw"],
  // A kept row whose report holds no query hidden, so it can never come off.
  // Only the newest 24 loaded, so a row past the cap (a two-tab race) can never come off.
  loadcap: ['/today-canvas.js', ".order('created_at', { ascending: false }); // every own row", ".order('created_at', { ascending: false }).limit(KEPT_MAX); // every own row"],
  // sqlOf holds an entry for every report row that comes back, including one whose
  // queries_run is empty, so filtering on the entry alone hides nothing. The fault is
  // dropping the rows with no runnable query -- that is what this removes.
  hidebare: ['/today-canvas.js', "    S.kept = r.data.map(function (k) {", "    S.kept = r.data.filter(function (k) { return (sqlOf[k.report_id] || {}).sql; }).map(function (k) {"],
  // A check dropped from the page while it reads again, so every refresh draws
  // a list that shrinks to one story and grows back -- and the attention row
  // that had focus goes with it.
  emptyonreread: ['/today-canvas.js', "      .filter(function (e) { return e && !e.failed && !e.broken && e.rows.length; });",
    "      .filter(function (e) { return e && !e.pending && !e.failed && !e.broken && e.rows.length; });"],
  // The last answer thrown away before the new one arrives, which is the same
  // hole reached from the other side.
  wipeonreread: ['/today-canvas.js', "      var entry = { check: check, rows: (prev && prev.rows) || [], pending: true, failed: false, broken: false,\n        shape: (prev && prev.shape) || null };",
    "      var entry = { check: check, rows: [], pending: true, failed: false, broken: false, shape: null };"],
  // The composer's grid column sized by its min-content again, so it reaches
  // past the right edge of a phone.
  cmdoverflow: ['/today-canvas.css', ".tc-bottom { position: relative; flex: none; display: grid; grid-template-columns: minmax(0, 1fr); justify-items: center;",
    ".tc-bottom { position: relative; flex: none; display: grid; justify-items: center;"],
};
const MUT = process.env.TODAY_ASK_MUTATION || '';
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }
const stale = (name, rel) => {
  console.error(`mutation ${name}: pattern missing in ${rel} -- the mutation is stale, not caught`);
  process.exit(3);
};
const transform = (rel, source) => {
  if (!MUT) {
    for (const [name, spec] of Object.entries(MUTATIONS)) {
      if (rel.endsWith(spec[0]) && !source.includes(spec[1])) stale(name, rel);
    }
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
    { check_key: 'money.bills_due', area_key: 'ap', title: 'Bills falling due', slot: 50, origin: 'shipped', active: true,
      query: `select 'BILLDAYS' as m from t where company_entity_id = {{company}}`,
      drill_by: 'day', drill_query: `select 'DRILL' as m, {{key}} as k from t where company_entity_id = {{company}}` },
  ],
  silo_board_areas: [
    { area_key: 'sales', label: 'Sales', slot: 70, open_href: '/v2/sales.html', active: true },
    { area_key: 'marketing', label: 'Marketing', slot: 50, open_href: '/v2/ads.html', active: true },
    { area_key: 'ap', label: 'Money owed', slot: 110, open_href: '/v2/request_manager.html', active: true },
  ],
  silo_today_event_sources: [
    { table_name: 'shopify_orders', area_key: 'sales', noun: 'order', nouns: 'orders', active: true },
    { table_name: 'payment_requests', area_key: 'ap', noun: 'payment request', nouns: 'payment requests', active: true },
  ],
  company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  silo_area_handoffs: [{ from_area: 'sales', to_area: 'marketing', company_entity_id: null, active: true,
    query: `select 'HOBREAKX' as m from t where company_entity_id = {{company}}` }],
  silo_today_kept: [],
  silo_chat_saved_reports: [],
  silo_chat_responses: [],
  report_email_schedules: [],
  supported_business_timezones: [],
});

// Serialised into the page: closes over nothing.
const ANSWERS = (args) => {
  const s = String((args && args.query) || '');
  if (s.includes('BILLDAYS')) {
    return ['2026-12-15', '2026-12-16'].map((d, i) => ({ headline: '$144,256 of bills fall due in the next two weeks.', stake_usd: 144256,
      stake_label: '$144,256 in 14 days', forecast: null, as_of: new Date().toISOString(), records: [], watch: 'w',
      open_href: '/v2/request_manager.html', day: d, amount: [50000, 94256][i] }));
  }
  if (s.includes('DRILL')) {
    const row = (id, inv, amt) => ({ record_id: id, label: 'MTAR LLC', detail: inv, day: '2026-12-16', amount: amt,
      status: 'not confirmed', status_tone: 'un', status_at: null, can: [], batch: [], noun: 'bills', noun_one: 'bill' });
    return [row('b1', '19523700', 1000), row('b2', '19523709', 39684.32), row('b3', '19523744', 22902.39),
      row('b4', '19523742', 21923.79), row('b5', '19523748', 9745.63)];
  }
  if (s.includes('WEEKSALES') && s.includes("sales_channel = 'online'")) {
    return [670, 590, 610, 720, 860, 600, 450].map((v, i) =>
      ({ day: '2026-12-' + String(i + 8).padStart(2, '0'), net_sales: v, net_sales_ly: 600 }));
  }
  if (s.includes('WEEKSALES')) {
    return [['2026-12-08', 73327, 82859], ['2026-12-09', 64796, 96481], ['2026-12-10', 79289, 84850], ['2026-12-11', 70173, 86260],
      ['2026-12-12', 120291, 96970], ['2026-12-13', 137634, 107004], ['2026-12-14', 50705, 92359]]
      .map((r) => ({ day: r[0], net_sales: r[1], net_sales_ly: r[2] }));
  }
  if (s.includes('SALES_PULSE')) {
    return [
      { sort: 1, label: 'Net sales today', value: 11389.12, format: 'usd', note: '15% past all of the same day last year', at: new Date().toISOString(), banner_word: 'net sales' },
      { sort: 2, label: 'Orders', value: 205, format: 'count', note: null, at: new Date().toISOString(), banner_word: 'orders' },
      { sort: 3, label: 'Same day last year', value: 29606.44, format: 'usd', note: 'Sun Dec 21, 2025 · whole day', at: null, banner_word: null },
      { sort: 4, label: 'Yesterday', value: 39448.01, format: 'usd', note: 'Sat Dec 20 · whole day', at: null, banner_word: null },
    ];
  }
  if (s.includes('HOBREAKX')) return [{ state: 'break', label: '4 in 14 days, nothing linked', n: 4, open_href: null,
    headline: '4 launches in the next 14 days have nothing linked.' }];
  if (s.includes('SCHEDULED')) return [{ record_id: 'b2' }, { record_id: 'b4' }];
  if (s.includes('HALFMATCH')) return [{ record_id: 'b2' }, { record_id: 'zz-not-in-list' }];
  if (s.includes('UNLABELEDEVIDENCE')) return [{ '0': 2, '1': 0, '2': 2, '3': 6 }];
  if (s.includes('SPENDBYPLATFORM')) return [{ platform: 'TikTok Ads', spend: 123 }, { platform: 'Meta Ads', spend: 580 }];
  if (s.includes('LABELEDSPENDTOTAL')) return [{ total_spend: 703 }];
  if (s.includes('FEEDHEALTH')) return [
    { feed: 'inventory', integration: 'shopify', connection: 'online-store.example.test',
      state: 'stale', severity: 'action', detail: 'Last sync Dec 14. ' + 'LongUnbrokenDetail'.repeat(12) + ' Full reason remains visible.' },
    { feed: 'sales', integration: 'shopify', connection: 'retail.example.test',
      state: 'ok', severity: 'ok', detail: 'Last sync Dec 17.' },
    { feed: 'catalog', integration: 'shopify', connection: 'other.example.test',
      state: 'unknown', severity: 'unknown', detail: 'Not measured.' }
  ];
  if (s.includes('OTHERSTATE')) return [{ name: 'Vendor review', state: 'stale', severity: 'action', detail: 'Internal milestone.' }];
  if (s.includes('MONDAYTOTAL')) return [{ orders: 925, net_sales: 50705, orders_ly: 1304 }];
  return [];
};

const RPC = { chat_run_readonly_query: ANSWERS, silo_operation_on_for_me: true, silo_business_timezone: () => 'America/Los_Angeles' };

const SALES_ANSWER = {
  answer: 'Sales were $596,215 this week, 8% under last year. The weekend beat it; Monday fell to $50,705.\n\n'
    + '| day | net |\n|---|---|\n| Mon | 50705 |\n\nFive of seven days were **below** last year.',
  queries_run: ['select day, net_sales, net_sales_ly from public.shopify_orders where WEEKSALES',
    'select broken from public.shopify_orders where BROKEN'],
  successful_query_indices: [0],
};

const READY = () => {
  const c = document.querySelector('[data-clock]');
  return !!c && /^Read /.test(c.textContent) && !document.querySelector('.tc-live--busy');
};
const text = (page, sel) => page.$eval(sel, (e) => e.textContent.trim());
const press = (page, sel) => page.evaluate((s) => document.querySelector(s).dispatchEvent(new MouseEvent('click', { bubbles: true })), sel);
const until = (page, fn, arg, ms) => page.waitForFunction(fn, arg, { timeout: ms || 6000 });
const inserts = (page, table) => page.evaluate((t) => (window.__QUERIES__ || []).filter((q) => q.table === t && q._op === 'insert').map((q) => q.rows), table);
const askIt = async (page, q) => {
  await page.focus('.tc-cmd input');
  await page.fill('.tc-cmd input', q);
  await page.keyboard.press('Enter');
};
const shot = async (page, name) => { if (process.env.TODAY_ASK_SHOTS) {
  // let a View Transition and the phone drawer settle, so the shot is the state, not the morph
  await page.evaluate(() => document.getElementById('silo-app')?.classList.remove('silo-nav-open')).catch(() => {});
  await page.waitForTimeout(1600);
  await page.screenshot({ path: require('path').join(process.env.TODAY_ASK_SHOTS, `ask-${name}.png`) }); } };

(async () => {
  // Served from loopback, like every other Ask SILO suite: Beacon's private
  // builds mint their draft id with crypto.randomUUID(), which exists only in
  // a secure context, and on the neutral host the tracker threw and the whole
  // answer vanished. today.html has no demo-host guard, so the host is free.
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform, secureContext: true });
  try {
    // ── 1-4: an answer drawn here, and kept ───────────────────────────
    const page = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC,
      edge: { 'silo-chat': { body: SALES_ANSWER } } });
    const navs = [];
    page.on('request', (r) => { if (r.isNavigationRequest() && r.frame() === page.mainFrame()) navs.push(r.url()); });
    await askIt(page, 'how did sales do this week vs last year?');
    await until(page, () => !!document.querySelector('[data-ask="done"] svg.tc-viz'));

    R.test('the question goes to Ask SILO\'s own engine, and the answer is drawn here', async () => {});
    const call = await page.evaluate(() => window.__EDGE_CALLS__.filter((c) => c.name === 'silo-chat')[0]);
    const sent0 = call.body.history[call.body.history.length - 1].content;
    R.ok('the whole question leads', sent0.startsWith('how did sales do this week vs last year?\n\n'), sent0);
    // "the 2 breaks in the loop" must mean the breaks on this screen (Blake 2026-12-15).
    R.has(sent0, 'BREAK Sales -> Marketing: 4 in 14 days, nothing linked (4 launches in the next 14 days have nothing linked.)');
    R.has(sent0, 'Money owed: $144,256 in 14 days');
    R.has(sent0, 'visible monitoring results only; not a list of SILO features, data, or integrations');
    R.ok('unmonitored ring nodes are not sent as source evidence', !sent0.includes('Nothing watches yet:'), sent0);
    // The block is capped: the open story leads it, so it is never what is cut.
    R.ok('the open story leads the context', sent0.indexOf('Open now: ') > 0 && sent0.indexOf('Open now: ') < sent0.indexOf('BREAK '), sent0);
    R.eq(call.body.async, true, 'deferred delivery, like Ask SILO');
    R.eq(call.body.company_entity_id, CO.id, 'for this company');
    R.ok('with the asker\'s own token', /^Bearer /.test(String(call.headers.Authorization || '')));
    R.eq(navs.length, 0, 'nothing navigates');
    R.eq(await page.$eval('[data-ask] .tc-headline', (e) => e.firstChild.textContent), 'Sales were $596,215 this week, 8% under last year.', 'the first sentence leads');
    R.has(await text(page, '[data-ask] .tc-scope'), 'Sales', 'the area it read is named');
    R.has(await text(page, '[data-ask] .tc-more'), 'Five of seven days were below last year.', 'the rest is there, as plain words');
    R.ok('never as HTML: no markdown table, no bold tag', await page.evaluate(() => !document.querySelector('[data-ask] table:not(.tc-drill-t), [data-ask] strong')));

    R.test('the picture is the last statement that ran clean, re-run as the reader', async () => {});
    const reads = await page.evaluate(() => (window.__QUERIES__ || []).filter((q) => q.table === 'rpc:chat_run_readonly_query').map((q) => q.args.query));
    R.ok('the clean one was re-run', reads.some((q) => q.includes('WEEKSALES')));
    R.ok('the one that failed was never run here', !reads.some((q) => q.includes('BROKEN')));
    R.eq(await page.locator('[data-ask] svg.tc-viz rect.tc-shadow').count(), 7, 'last year drawn as the shadow of each day');
    R.eq(await page.locator('[data-ask] svg.tc-viz rect.tc-pos').count(), 2, 'the two days above last year');
    R.eq(await page.locator('[data-ask] svg.tc-viz rect.tc-neg').count(), 5, 'the five below it');
    await shot(page, 'report');

    R.test('with no card from the engine, no Approve: keep it, Monday, pin, send', async () => {});
    R.eq(await page.locator('[data-ask] .tc-sheet--draft').count(), 0, 'no draft');
    R.eq(await text(page, '[data-ask] [data-primary]'), 'Keep on Today', 'keeping is the press');
    R.ok('Every Monday, Pin and Send beside it', await page.locator('[data-ask] [data-monday]').count() === 1
      && await page.locator('[data-ask] [data-pin]').count() === 1 && await page.locator('[data-ask] [data-send]').count() === 1);
    R.ok('and nothing claims to publish', !/Approve|Publish/.test(await text(page, '[data-ask] .tc-row')));

    R.test('Keep saves one private report and a kept row under the area it read', async () => {});
    await press(page, '[data-ask] [data-keep]');
    await until(page, () => /On Today/.test(document.querySelector('[data-ask] [data-keep]').textContent));
    let reps = await inserts(page, 'silo_chat_saved_reports');
    R.eq(reps.length, 1, 'one report');
    R.eq(reps[0].visibility, 'private', 'private to the asker');
    R.eq(reps[0].source, 'ask_silo');
    R.eq(JSON.stringify(reps[0].queries_run), JSON.stringify([SALES_ANSWER.queries_run[0]]), 'the statement the picture is drawn from');
    const kept = await inserts(page, 'silo_today_kept');
    R.eq(kept.length, 1, 'one kept row');
    R.eq(kept[0].area_key, 'sales', 'filed under the area it read');
    R.eq(kept[0].report_id, 'fixture-inserted-id', 'pointing at that report');
    R.ok('the ring marks Sales ◆', await page.waitForFunction(() => !!document.querySelector('[data-area="sales"] .tr-kept'), null, { timeout: 3000 }).then(() => true, () => false));

    R.test('Pin and Every Monday reuse that report; Monday mails the asker at 7', async () => {});
    await press(page, '[data-ask] [data-pin]');
    await until(page, () => /In Reports/.test(document.querySelector('[data-ask] [data-pin]').textContent));
    await press(page, '[data-ask] [data-monday]');
    await until(page, () => /✓ Every Monday/.test(document.querySelector('[data-ask] [data-monday]').textContent));
    reps = await inserts(page, 'silo_chat_saved_reports');
    R.eq(reps.length, 1, 'still one report');
    const sch = await inserts(page, 'report_email_schedules');
    R.eq(sch.length, 1, 'one schedule');
    R.eq(sch[0].cadence_preset, 'monday_0700');
    R.eq(sch[0].target_kind, 'report');
    R.eq(sch[0].report_id, 'fixture-inserted-id');
    R.eq(JSON.stringify(sch[0].recipients), JSON.stringify([{ kind: 'profile', id: USER }]), 'to the asker only');
    R.eq(sch[0].created_by, USER);

    R.test('Send to someone puts the ask in the bar, not a page', async () => {});
    await press(page, '[data-ask] [data-send]');
    R.eq(await page.$eval('.tc-cmd input', (e) => e.value), 'Email this answer to ');

    // ── 9: ⌘K ─────────────────────────────────────────────────────────
    R.test('⌘K lists what Today can act on, and works it here', async () => {});
    await page.keyboard.press('Escape');
    await page.evaluate(() => { document.activeElement && document.activeElement.blur(); });
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
    await until(page, () => !document.querySelector('[data-pal]').hidden);
    const tags = await page.$$eval('[data-pal] .tc-pal-k', (ns) => ns.map((n) => n.textContent));
    R.ok('the story that needs you', tags.includes('needs you'), JSON.stringify(tags));
    R.ok('and what was kept', tags.includes('kept'), JSON.stringify(tags));
    await shot(page, 'palette');
    await page.keyboard.type('bills');
    await page.keyboard.press('Enter');
    await until(page, () => document.querySelector('[data-pal]').hidden && !!document.querySelector('[data-head] [data-check="money.bills_due"]'));
    R.ok('choosing the story opens it here', true);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
    await page.keyboard.type('zebra question');
    R.eq(await page.$eval('[data-pal] .tc-pal-i:last-child .tc-pal-k', (e) => e.textContent), 'answer', 'words that match nothing are a question');
    await page.close();

    // ── 5: a card the engine drafted ───────────────────────────────────
    R.test('a card the engine drafted is shown in full, and runs only on a press', async () => {});
    const cardP = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC, edge: {
      'silo-chat': { body: { answer: 'I drafted the email to Brett. It goes from your Gmail when you press send.',
        queries_run: [], successful_query_indices: [],
        proposed_actions: [{ id: 'act-7', title: 'Email the report', to: 'brett@example.com', subject: 'Sales this week',
          body: 'Hi Brett,\n\nSales were $596,215.', via: 'Gmail · ops' }] } },
      'silo-action-run': { body: { ok: true, status: 'done', message: 'Sent' } } } });
    await askIt(cardP, 'email this to brett');
    await until(cardP, () => !!document.querySelector('[data-ask="done"] .tc-sheet--draft'));
    R.has(await text(cardP, '[data-ask] .tc-sheet--draft'), 'brett@example.com', 'to whom, in full');
    R.eq((await text(cardP, '[data-ask] [data-primary]')).replace('↵', ''), 'Send from Gmail · ops', 'the press says what it does');
    R.eq(await cardP.evaluate(() => window.__EDGE_CALLS__.filter((c) => c.name === 'silo-action-run').length), 0, 'nothing ran yet');
    R.eq(await cardP.locator('[data-ask] [data-keep]').count(), 0, 'an answer with no picture offers nothing to keep');
    await press(cardP, '[data-ask] [data-primary]');
    await until(cardP, () => /✓ Sent/.test((document.querySelector('[data-ask] .tc-done-state') || {}).textContent || ''));
    const run = await cardP.evaluate(() => window.__EDGE_CALLS__.filter((c) => c.name === 'silo-action-run'));
    R.eq(run.length, 1, 'one run');
    R.eq(run[0].body.action_id, 'act-7', 'that card, by its id');
    await cardP.close();

    // ── 6: refusals ────────────────────────────────────────────────────
    R.test('a refusal says why, and offers Ask again only when it can work', async () => {});
    const broke = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC, edge: {
      'silo-chat': [{ status: 402, body: { error: 'Your workspace is out of AI credit.', credit_exhausted: true } },
        { status: 503, body: { error: 'The AI service is busy.', provider_busy: true } }] } });
    await askIt(broke, 'anything');
    await until(broke, () => !!document.querySelector('[data-ask="failed"]'));
    R.has(await text(broke, '[data-ask] .tc-headline'), 'Your workspace is out of AI credit.', 'in the engine\'s words');
    R.eq(await broke.locator('[data-ask] [data-primary]').count(), 0, 'no Ask again: credit has to be added first');
    await askIt(broke, 'anything');
    await until(broke, () => /busy/.test((document.querySelector('[data-ask="failed"] .tc-headline') || {}).textContent || ''));
    R.eq(await text(broke, '[data-ask] [data-primary]'), 'Ask again', 'busy can be asked again');
    await broke.close();

    // ── 7: a long answer, collected ────────────────────────────────────
    R.test('a long answer is collected by its request id', async () => {});
    const slow = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC,
      edge: { 'silo-chat': { status: 202, body: { pending: true } } } });
    await askIt(slow, 'how was monday?');
    await until(slow, () => !!document.querySelector('[data-ask="reading"]'));
    R.has(await text(slow, '[data-ask] .tc-headline'), 'SILO is reading the business', 'reading, said');
    const rid = await slow.evaluate(() => window.__EDGE_CALLS__[0].body.request_id);
    await slow.evaluate((id) => {
      window.__FIXTURE_TABLES__.silo_chat_responses.push({ request_id: id, http_status: 200, response: {
        answer: 'Monday was $50,705 from 925 orders. Last year it was 1,304.',
        queries_run: ['select 1 from public.shopify_orders where MONDAYTOTAL'], successful_query_indices: [0] } });
    }, rid);
    await until(slow, () => !!document.querySelector('[data-ask="done"]'), null, 9000);
    R.eq(await slow.$eval('[data-ask] .tc-headline', (e) => e.firstChild.textContent), 'Monday was $50,705 from 925 orders.', 'the collected answer');
    R.eq(await slow.locator('[data-ask] .tc-fig-tile').count(), 3, 'one row of numbers is drawn as figures');
    R.has(await text(slow, '[data-ask] .tc-figs'), '$50,705', 'money reads as money');
    await slow.close();

    // ── 8: a question about an open list narrows it ────────────────────
    R.test('a question about an open list narrows that list, never on a guess', async () => {});
    const dr = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC, edge: {
      'silo-chat': [
        { body: { answer: 'Two of the five are already scheduled.', queries_run: ['select record_id from public.payment_requests where SCHEDULED'], successful_query_indices: [0] } },
        { body: { answer: 'One of them is.', queries_run: ['select record_id from public.payment_requests where HALFMATCH'], successful_query_indices: [0] } },
      ] } });
    await until(dr, () => !!document.querySelector('[data-head] svg.tc-viz rect.tc-part'));
    await press(dr, '[data-head] rect.tc-part[data-part="2026-12-16"]');
    await until(dr, () => document.querySelectorAll('[data-drill] tbody tr').length === 5);
    await askIt(dr, 'which are already scheduled?');
    await until(dr, () => document.querySelectorAll('[data-drill] tbody tr').length === 2);
    const sent = await dr.evaluate(() => window.__EDGE_CALLS__[0].body.history.slice(-1)[0].content);
    R.ok('the question carries the list it is about', /About: .*id b2/.test(sent), sent);
    R.has(await text(dr, '[data-drill] .tc-asked'), 'Two of the five are already scheduled.', 'the answer sits on the list');
    R.has(await text(dr, '[data-drill] .tc-asked'), 'showing the 2 it names');
    R.eq((await dr.$$eval('[data-drill] tbody tr', (ns) => ns.map((n) => n.getAttribute('data-record')))).join(','), 'b2,b4', 'exactly those');
    await shot(dr, 'narrow');
    await press(dr, '[data-asked-clear]');
    await until(dr, () => document.querySelectorAll('[data-drill] tbody tr').length === 5);
    R.ok('× gives the whole list back', true);
    await askIt(dr, 'which one?');
    await until(dr, () => /One of them is/.test((document.querySelector('[data-drill] .tc-asked') || {}).textContent || ''));
    R.eq(await dr.locator('[data-drill] tbody tr').count(), 5, 'an answer naming something not on the list narrows nothing');
    await dr.close();

    // ── 10: kept, on the next visit ────────────────────────────────────
    R.test('a kept answer comes back: re-read as the reader, marked, opened here, taken off', async () => {});
    const t2 = BASE();
    t2.silo_today_kept = [{ id: 'k1', report_id: 'r1', area_key: 'sales', title: 'Sales this week vs last year', created_at: '2026-12-15T09:00:00Z', created_by: USER, company_entity_id: CO.id }];
    t2.silo_chat_saved_reports = [{ id: 'r1', queries_run: ['select day, net_sales, net_sales_ly from public.shopify_orders where WEEKSALES'] }];
    const back = await suite.open('/v2/today.html', t2, { cachedCompany: CO, ready: READY, rpc: RPC });
    await until(back, () => !!document.querySelector('[data-area="sales"] .tr-kept'));
    R.ok('the ring marks its area', true);
    const reread = await back.evaluate(() => (window.__QUERIES__ || []).some((q) => q.table === 'rpc:chat_run_readonly_query' && String(q.args.query).includes('WEEKSALES')));
    R.ok('its statement re-read as the reader', reread);
    await back.evaluate(() => document.querySelector('[data-area="sales"]').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await until(back, () => !!document.querySelector('[data-open-kept="k1"]'));
    await press(back, '[data-open-kept="k1"]');
    await until(back, () => !!document.querySelector('[data-kept="k1"] svg.tc-viz'));
    R.has(await text(back, '[data-kept] .tc-headline'), 'Sales this week vs last year');
    await press(back, '[data-unkeep]');
    await until(back, () => !document.querySelector('[data-area="sales"] .tr-kept'));
    const del = await back.evaluate(() => (window.__QUERIES__ || []).filter((q) => q.table === 'silo_today_kept' && q._op === 'delete').length);
    R.eq(del, 1, 'taken off with one delete');
    await back.close();

    // ── 10b: the 24 cap, and a kept row with nothing to re-read ────────
    R.test('a full Today shows all it holds (two tabs can race past 24), refuses another keep plainly; a row with no query still shows and comes off', async () => {});
    const t3 = BASE();
    // f0's report holds no query; f1's report is gone from saved_reports altogether.
    // Both must still be listed, because taking one off is the only way out.
    t3.silo_today_kept = Array.from({ length: 25 }, (_, i) => ({ id: 'f' + i, report_id: i === 0 ? 'rnone' : i === 1 ? 'rgone' : 'r1', area_key: 'sales',
      title: 'Kept ' + i, created_at: i === 24 ? '2026-12-01T00:00:00Z' : '2026-12-15T0' + (i % 10) + ':00:00Z', created_by: USER, company_entity_id: CO.id }));
    t3.silo_chat_saved_reports = [{ id: 'r1', queries_run: ['select day, net_sales, net_sales_ly from public.shopify_orders where WEEKSALES'] },
      { id: 'rnone', queries_run: [] }];
    const full = await suite.open('/v2/today.html', t3, { cachedCompany: CO, ready: READY, rpc: RPC,
      edge: { 'silo-chat': { body: SALES_ANSWER } } });
    await until(full, () => !!document.querySelector('[data-area="sales"] .tr-kept'));
    await full.evaluate(() => document.querySelector('[data-area="sales"]').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await until(full, () => !!document.querySelector('[data-open-kept="f0"]'));
    R.ok('the row whose report holds no query is listed', await full.evaluate(() => !!document.querySelector('[data-open-kept="f0"]')));
    R.ok('the row whose report is gone is listed', await full.evaluate(() => !!document.querySelector('[data-open-kept="f1"]')));
    R.ok('a row past the cap is listed too', await full.evaluate(() => !!document.querySelector('[data-open-kept="f24"]')));
    await askIt(full, 'how did sales do this week vs last year?');
    await until(full, () => !!document.querySelector('[data-ask="done"] [data-keep]'));
    await press(full, '[data-ask] [data-keep]');
    await until(full, () => /Take one off first/.test((document.getElementById('status') || {}).textContent || ''));
    const ins = await full.evaluate(() => (window.__QUERIES__ || []).filter((q) => (q.table === 'silo_today_kept' || q.table === 'silo_chat_saved_reports') && q._op === 'insert').length);
    R.eq(ins, 0, 'refused before anything is written');
    await full.close();

    // Feature-opt-in exercises the actual page, not a separate mockup.
    R.test('Beacon preview ring closes without resetting an Ask chart or draft', () => {});
    const beaconBase = () => Object.assign({}, BASE(), {
      silo_today_pulses: [{ area_key: 'sales', company_entity_id: CO.id, slot: 10,
        query: "select 'SALES_PULSE' as m from t where company_entity_id = {{company}}", active: true }],
    });
    const preview = await suite.open('/v2/today.html?canvas=beacon', beaconBase(), {
      cachedCompany: CO, ready: READY, rpc: RPC, edge: { 'silo-chat': { body: SALES_ANSWER } }
    });
    await until(preview, READY);
    R.ok('Beacon Today reaches ready state with the business map available', await preview.evaluate(() =>
      !!document.querySelector('header.tc-bar-top')
      && !!document.querySelector('[data-canvas-map]')
      && !!document.querySelector('#tc-beacon-map [data-map-read-note]')));
    R.eq(await text(preview, '[data-canvas-greeting]'), 'Hello, Jenny', 'use the signed-in profile name');
    await preview.setViewportSize({ width: 1440, height: 900 });
    R.eq(await preview.locator('header.tc-bar-top [data-pulse]').count(), 1, 'the live feed lives in the Today header');
    R.ok('Shopify sales strip uses the integration mark instead of row labels', await preview.locator('header .tc-pulse--shopify .tc-pulse-mark').count() === 1);
    R.ok('Shopify strip keeps LY and prior-day hints with comparison notes', await preview.evaluate(() => {
      const band = document.querySelector('header .tc-pulse--shopify');
      if (!band) return false;
      const hints = [...band.querySelectorAll('.tc-fig-hint')].map((n) => n.textContent.trim());
      const notes = [...band.querySelectorAll('.tc-fig-compare')].map((n) => n.textContent.trim());
      return hints.includes('Today') && hints.includes('LY') && hints.includes('Prior day')
        && notes.some((t) => /vs LY/.test(t))
        && notes.some((t) => /^Dec \d/.test(t));
    }));
    await preview.click('[data-canvas-map]');
    await until(preview, () => document.querySelector('#tc-beacon-map').open);
    R.eq(await text(preview, '#tc-beacon-map [data-bg-toggle]'), 'Working', 'short background control label');
    R.eq(await text(preview, '#tc-beacon-map [data-blind-toggle]'), 'Watched only', 'short visibility control label');
    await preview.keyboard.press('Escape');
    await until(preview, () => !document.querySelector('#tc-beacon-map').open);
    R.eq(await preview.getByRole('button', { name: 'Workflows', exact: true }).evaluate(e => getComputedStyle(e).borderTopWidth), '0px', 'header buttons are unboxed');
    R.eq(await preview.locator('[data-done] .tc-done-n').evaluate(e => getComputedStyle(e).borderRadius), '50%', 'completion icon stays circled');
    await preview.getByRole('button', { name: 'Workflows', exact: true }).click();
    const workflows = preview.getByRole('dialog', { name: 'Workflows' });
    R.ok('Workflows separates reports, boards, and suggestions', await workflows.getByRole('button', {name:'Saved reports'}).isVisible()
      && await workflows.getByRole('button', {name: 'Boards', exact: true}).isVisible()
      && await workflows.getByRole('button', {name:'Suggested'}).isVisible());
    await workflows.getByRole('button', { name: 'Close' }).click();
    await preview.fill('.tc-cmd input', 'how did sales do this week vs last year?');
    await preview.click('.tc-canvas-submit');
    await until(preview, () => !!document.querySelector('[data-ask="done"] svg.tc-viz'));
    R.eq(await preview.locator('[data-ask].tc-ask-split').evaluate(e => getComputedStyle(e).display), 'grid', 'chart opens a wider desktop canvas');
    R.ok('the answer sits beside the chart, not under it', await preview.evaluate(() => {
      const main = document.querySelector('[data-ask] > .tc-answer-main').getBoundingClientRect();
      const sheet = document.querySelector('[data-ask] > .tc-sheet').getBoundingClientRect();
      return main.right <= sheet.left + 1 && main.top < sheet.bottom && Math.abs(main.top - sheet.top) < 40;
    }));
    // The slim header keeps the greeting (one copy, in the header) but does
    // not show it off the landing view; the landing intro is where it reads.
    R.ok('greeting moves into the header when the canvas morphs, one copy, out of the slim bar', await preview.evaluate(() => {
      const all = document.querySelectorAll('[data-canvas-greeting]');
      const g = document.querySelector('header [data-canvas-greeting]');
      return all.length === 1 && !!g && getComputedStyle(g).display === 'none';
    }));
    R.ok('a canvas answer is kept one way, as a build: Save and Schedule, no Keep/Every Monday/Save report',
      await preview.locator('[data-ask] [data-build-from-answer]').count() === 1 && await preview.locator('[data-ask] [data-build-schedule-answer]').count() === 1
      && await preview.locator('[data-ask] [data-keep], [data-ask] [data-monday], [data-ask] [data-pin]').count() === 0);
    const heading = await text(preview, '[data-ask] .tc-headline');
    const points = await preview.locator('[data-ask] svg.tc-viz rect').count();
    await preview.fill('.tc-cmd input', 'Narrow this to Oregon');
    await preview.evaluate(() => { window.__beforeRing = document.querySelector('[data-ask] svg.tc-viz'); });
    await preview.click('[data-canvas-map]');
    await until(preview, () => document.querySelector('#tc-beacon-map').open);
    R.eq(await preview.locator('[data-canvas-map]').getAttribute('aria-expanded'), 'true');
    R.ok('the real business ring is visible in the modal', await preview.locator('#tc-beacon-map svg.tr-ring').isVisible());
    await preview.keyboard.press('Escape');
    await until(preview, () => !document.querySelector('#tc-beacon-map').open
      && document.activeElement === document.querySelector('[data-canvas-map]'));
    R.eq(await text(preview, '[data-ask] .tc-headline'), heading, 'Escape does not return to Today');
    R.eq(await preview.locator('[data-ask] svg.tc-viz rect').count(), points);
    R.eq(await preview.locator('.tc-cmd input').inputValue(), 'Narrow this to Oregon', 'the unsent input survives Escape');
    R.ok('same chart DOM; not a fresh investigation', await preview.evaluate(() =>
      window.__beforeRing === document.querySelector('[data-ask] svg.tc-viz')
      && window.__EDGE_CALLS__.filter((c) => c.name === 'silo-chat').length === 1));
    await preview.setViewportSize({ width: 390, height: 844 });
    // Resizing draws the answer again, so each look finds it afresh.
    R.ok('mobile stacks the same work', await until(preview, () => {
      const e = document.querySelector('[data-ask].tc-ask-split');
      return !!e && getComputedStyle(e).display === 'flex';
    }).then(() => true, () => false));
    R.ok('workspace fits mobile without sideways page scroll', await preview.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await preview.click('[data-canvas-map]');
    await until(preview, () => document.querySelector('#tc-beacon-map').open);
    R.ok('the original list is reachable on phone', await preview.locator('#tc-beacon-map .tr-list [data-area]').first().isVisible());
    await preview.locator('#tc-beacon-map .tr-list [data-area="ap"]').click();
    await until(preview, () => !document.querySelector('#tc-beacon-map').open && !document.querySelector('[data-ask]'));
    R.ok('only deliberate node selection changes the work', true);
    await preview.close();

    R.test('Beacon retains its composer, chart and approval flow with formatted replies', () => {});
    // The shared harness does not load remote CDNs. These tiny stubs pin the
    // formatter wiring; a developer can use real bundles for visual testing.
    var bundles = process.env.SILO_TEST_MARKDOWN_BUNDLES;
    var fs = require('fs');
    await suite.context.route('**/marked@12/marked.min.js', route => route.fulfill({ contentType: 'text/javascript',
      body: bundles ? fs.readFileSync(bundles + '/marked/lib/marked.umd.js', 'utf8')
        : 'window.marked={use(){},parse(t){return "<p><strong>"+t.slice(0,100).replace(/[<>&]/g,"")+"</strong></p><table><tbody><tr><td>Online</td></tr></tbody></table>"}};' }));
    await suite.context.route('**/dompurify@3/dist/purify.min.js', route => route.fulfill({ contentType: 'text/javascript',
      body: bundles ? fs.readFileSync(bundles + '/dompurify/dist/purify.min.js', 'utf8')
        : 'window.DOMPurify={sanitize(t,o){window.__ASK_PURIFY__=o;return t}};' }));
    const inline = await suite.open('/v2/today.html?canvas=beacon&ask=shared&panel=ask', BASE(), {
      cachedCompany: CO, ready: READY, rpc: RPC,
      edge: { 'silo-chat': { byQuestion: {
        'sales for Dec 8–14 vs prior year': { body: { ...SALES_ANSWER,
          answer: SALES_ANSWER.answer + '\n\n<img src="https://fixture.invalid/never-load" onerror="alert(1)">',
          silo_reports_used: [{ title: 'Sales by Channel', status: 'ok' }],
          sources: [{ title: 'Example reference', url: 'https://example.test/sales' },
            { title: 'Do not make this a link', url: 'javascript:alert(1)' }],
          ai_credit: { status: 'charged', charged_micros: 1234567 },
        } },
        'just show online': { body: { ...SALES_ANSWER,
          answer: '**Online only · Dec 8–14.** Net sales were $4,500.\n\n| Channel | Net sales |\n|---|---:|\n| Online | $4,500 |',
          queries_run: [SALES_ANSWER.queries_run[0] + " and sales_channel = 'online'"] } },
        'send this to my email': { body: { answer: 'Review your Gmail draft before sending.',
          proposed_actions: [{ id: 'beacon-send', kind: 'tool_call', tool: 'send_message', title: 'Send the answer',
            via: 'Gmail', to: 'summary-only@example.com', subject: 'Different summary title',
            arguments: { to: ['buyer@example.com'], cc: [], bcc: ['review@example.com'], subject: 'Sales summary',
              body: 'Online sales were $4,500.\n\n- First line\n- Second line', attachments: [] } }] } },
        'preview the alternate email': { body: { answer: 'Review the alternate email.',
          proposed_actions: [{ id: 'beacon-html', kind: 'tool_call', tool: 'send_message', title: 'Send HTML',
            via: 'Gmail', arguments: { to: ['buyer@example.com'], subject: 'HTML draft',
              body: 'Plain alternative\n\nSecond paragraph.', htmlBody: '<p>Different HTML body</p>' } }] } },
      } }, 'silo-action-run': { body: { ok: true, status: 'done', message: 'Sent from Gmail' } } }
    });
    await until(inline, () => !!(window.marked && window.DOMPurify));
    R.ok('original composer is immediately available even at old opt-in URL', await inline.locator('.tc-cmd input').isVisible());
    R.eq(await inline.locator('.tc-ask-dock, .silo-ask-dock-body').count(), 0, 'no separate Ask page');
    await askIt(inline, 'sales for Dec 8–14 vs prior year');
    await until(inline, () => !!document.querySelector('[data-ask="done"] .tc-beacon-answer:not(.tc-prior-answer) table'));
    await inline.locator('[data-ask="done"] svg.tc-viz').waitFor();
    R.ok('formatted reply and chart keep the same focus area', await inline.locator('[data-ask="done"] svg.tc-viz').isVisible());
    if (!bundles) R.ok('the shared Markdown safety policy is applied', await inline.evaluate(() =>
      window.__ASK_PURIFY__.FORBID_TAGS.includes('img') && window.__ASK_PURIFY__.FORBID_ATTR.includes('style')));
    R.eq(await inline.locator('[data-ask] .ac-credit-note, #creditPill').count(), 0, 'no answer cost or balance');
    R.eq(await inline.locator('.tc-beacon-answer img, .tc-beacon-answer [onerror]').count(), 0, 'untrusted model markup cannot load an image');
    await inline.locator('.tc-ask-work > summary').click();
    R.ok('Sources checked names reports actually used', (await text(inline, '.tc-ask-work')).includes('Sales by Channel'));
    R.eq(await inline.locator('.tc-ask-work a').count(), 1, 'only the safe source is a link');
    R.eq(await inline.locator('.tc-ask-work pre').count(), 0, 'never the statement itself');
    R.eq(await inline.getByRole('button', { name: 'Save', exact: true }).count(), 1);
    R.eq(await inline.getByRole('button', { name: 'Save report', exact: true }).count(), 0);
    R.ok('primary and secondary ask actions are readable', await inline.evaluate(() => {
      function channels(s) { return (s.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map(Number); }
      function lum(c) { return c.map(v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055)**2.4; })
        .reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0); }
      return ['.tc-canvas-submit', '[data-build-from-answer]', '[data-build-schedule-answer]', '[data-send]'].every(sel => {
        const style = getComputedStyle(document.querySelector(sel));
        const fg = lum(channels(style.color)), bg = lum(channels(style.backgroundColor));
        return (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05) >= 4.5;
      });
    }));
    const originalId = await inline.evaluate(() => window.__EDGE_CALLS__.find(c => c.name === 'silo-chat')?.body.conversation_id);
    await inline.reload();
    await until(inline, READY);
    R.ok('reload shows the previous answer directly on Beacon', await inline.locator('[data-ask="done"] .tc-ask-restored').isVisible());
    R.has(await text(inline, '[data-ask="done"] .tc-ctx'), 'sales for Dec 8–14 vs prior year');
    R.eq(await inline.locator('[data-ask] [data-primary], [data-ask] [data-send], [data-ask] .tc-ask-work').count(), 0, 'restored text has no runnable action or raw evidence');
    R.eq(await inline.evaluate(() => window.__EDGE_CALLS__.filter(c => ['silo-chat', 'silo-action-run'].includes(c.name)).length), 0);
    await askIt(inline, 'just show online');
    // The restored answer can remain visible during a view transition. Wait
    // for the new answer, not just for the already-mounted response shell.
    await until(inline, () => !!document.querySelector('.tc-ask-thread')
      && !!document.querySelector('[data-ask="done"] .tc-beacon-answer:not(.tc-prior-answer)')?.textContent.includes('Online only'));
    const resumed = await inline.evaluate(() => window.__EDGE_CALLS__.find(c => c.name === 'silo-chat')?.body);
    R.ok('tab reload restored the same conversation id and original user question',
      !!originalId && resumed?.conversation_id === originalId && resumed.history?.[0]?.content === 'sales for Dec 8–14 vs prior year');
    const turn = inline.locator('.tc-ask-thread .tc-ask-turn').first();
    R.eq(await turn.locator('h3').innerText(), 'sales for Dec 8–14 vs prior year');
    R.eq(await turn.locator('.tc-prior-author').innerText(), 'SILO');
    R.eq(await turn.locator('.tc-prior-mark').getAttribute('src'), '/assets/silo-icon.png');
    R.ok('previous answer is formatted and visible without opening anything', await turn.locator('.tc-prior-answer table').isVisible());
    R.eq(await turn.locator('.tc-prior-answer img, .tc-prior-answer [onerror], details, button').count(), 0);
    R.ok('the previous turn is above the current question', await inline.evaluate(() =>
      !!(document.querySelector('.tc-ask-turn').compareDocumentPosition(document.querySelector('[data-current-question]')) & Node.DOCUMENT_POSITION_FOLLOWING)));
    R.eq(new URL(inline.url()).pathname, '/v2/today.html');
    R.eq(inline.frames().length, 1);
    // The response is keyed to the exact follow-up, independent of reload.
    R.has(await text(inline, '[data-ask="done"] .tc-beacon-answer:not(.tc-prior-answer)'), 'Online only');
    R.eq(await inline.evaluate(() => window.__EDGE_CALLS__.filter(c => c.name === 'silo-chat').length),
      1, 'one follow-up after reload');
    await shot(inline, 'beacon-inline');
    await askIt(inline, 'send this to my email');
    await until(inline, () => !!document.querySelector('[data-ask="done"] .tc-sheet--draft'));
    const mail = inline.getByRole('region', { name: 'Gmail email preview' });
    R.ok('exact recipient, subject and blind copy are shown before approval',
      (await mail.innerText()).includes('buyer@example.com') && (await mail.innerText()).includes('Sales summary')
      && (await mail.innerText()).includes('review@example.com') && !(await mail.innerText()).includes('summary-only@example.com'));
    const body = mail.locator('.tc-email-body');
    R.has(await body.textContent(), '\n\n- First line\n- Second line', 'email body keeps the exact line breaks');
    // The answer is drawn again just after it lands, so a style is read in the
    // same step as the element: one already replaced has none.
    R.eq(await inline.evaluate(() => getComputedStyle(document.querySelector('[data-ask] .tc-email-body')).whiteSpace), 'pre-wrap');
    R.eq(await mail.getByRole('button', { name: /Send from Gmail/ }).count(), 1, 'approval belongs with the exact preview');
    R.eq(await inline.locator('[data-ask] [data-send]').count(), 0, 'no competing send button');
    await shot(inline, 'beacon-gmail-preview');
    R.eq(await inline.evaluate(() => window.__EDGE_CALLS__.filter(c => c.name === 'silo-action-run').length), 0);
    await inline.getByRole('button', { name: /Send from Gmail/ }).click();
    await until(inline, () => (document.querySelector('[data-ask] .tc-done-state')?.textContent || '').includes('Sent from Gmail'));
    const sentInline = await inline.evaluate(() => window.__EDGE_CALLS__.filter(c => c.name === 'silo-action-run'));
    R.eq(sentInline.map(c => c.body.action_id), ['beacon-send'], 'the one explicit approval sent the exact card');
    await inline.setViewportSize({ width: 390, height: 844 });
    R.ok('Send stays inside the phone viewport', await inline.evaluate(() => {
      const r = document.querySelector('.tc-canvas-submit').getBoundingClientRect();
      return r.width > 0 && r.right <= window.innerWidth && r.left >= 0;
    }));
    await askIt(inline, 'preview the alternate email');
    await until(inline, () => (document.querySelector('[data-ask] .tc-sheet--draft')?.textContent || '').includes('Different HTML body'));
    R.eq(await inline.getByRole('region', { name: 'Gmail email preview' }).count(), 0, 'HTML draft is not the plain preview');
    const fallbackMail = inline.getByRole('region', { name: 'Review email fields' });
    R.ok('alternate payload stays inside a readable email card', await fallbackMail.isVisible());
    R.eq(await fallbackMail.locator('.tc-email-payload .tc-email-body').first().textContent(), 'Plain alternative\n\nSecond paragraph.');
    R.eq(await inline.evaluate(() => getComputedStyle(document.querySelector('[data-ask] .tc-email-payload .tc-email-body')).textAlign), 'left');
    R.eq(await fallbackMail.locator('.tc-email-payload .tc-email-body').last().textContent(), '<p>Different HTML body</p>');
    R.eq(await fallbackMail.locator('.tc-email-payload .tc-email-body p').count(), 0, 'HTML alternative is literal source');
    R.eq(await fallbackMail.getByRole('button', { name: /Send from Gmail/ }).count(), 1, 'exact send is reviewed in its field card');
    R.ok('fallback wraps within the phone viewport', await inline.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    R.eq(await inline.evaluate(() => window.__EDGE_CALLS__.filter(c => c.name === 'silo-action-run').length), 1, 'never send the fallback without a press');
    await inline.getByRole('button', { name: '← Today', exact: true }).click();
    await inline.reload();
    await until(inline, READY);
    R.eq(await inline.locator('[data-ask]').count(), 0, 'explicit return to Today survives reload');
    await inline.evaluate(() => {
      const key = Object.keys(sessionStorage).find(k => k.startsWith('silo_beacon_thread_v1:'));
      const old = JSON.parse(sessionStorage.getItem(key));
      sessionStorage.setItem(key, JSON.stringify({ ...old, user: 'other-user', company: 'other-workspace', showAnswer: true }));
    });
    await inline.reload();
    await until(inline, READY);
    R.eq(await inline.locator('[data-ask]').count(), 0, 'mismatched user or workspace does not restore');
    await inline.close();

    R.test('Beacon scrollback survives reload beyond what the model is sent', () => {});
    const longer = await suite.open('/v2/today.html?canvas=beacon', BASE(), {
      cachedCompany: CO, ready: READY, rpc: RPC,
      edge: { 'silo-chat': { body: { answer: 'New reply.', queries_run: [] } } }
    });
    await askIt(longer, 'Initial question');
    await longer.locator('[data-ask="done"] .tc-beacon-answer:not(.tc-prior-answer)').waitFor();
    await longer.evaluate(() => {
      const key = Object.keys(sessionStorage).find(k => k.startsWith('silo_beacon_thread_v1:'));
      const saved = JSON.parse(sessionStorage.getItem(key));
      saved.history = Array.from({ length: 8 }, (_, i) => ({ role:i % 2 ? 'assistant' : 'user', content:(i % 2 ? 'Old reply ' : 'Old question ') + Math.floor(i / 2) }));
      sessionStorage.setItem(key, JSON.stringify(saved));
    });
    await longer.reload();
    await until(longer, READY);
    R.eq(await longer.locator('.tc-ask-thread .tc-ask-turn').count(), 3, 'all four stored exchanges restore, counting the latest separately');
    R.eq(await longer.locator('.tc-ask-prior-question').first().textContent(), 'Old question 0');
    await askIt(longer, 'Another question');
    await longer.getByText('New reply.', { exact: true }).waitFor();
    const recent = await longer.evaluate(() => window.__EDGE_CALLS__.find(c => c.name === 'silo-chat').body.history);
    R.eq(recent[0].content, 'Old question 1', 'oldest display-only turn was not sent to the model');
    R.eq(await longer.locator('.tc-ask-thread .tc-ask-turn').count(), 4);
    await longer.close();

    R.test('Beacon shows the finished answer while its evidence is loading', () => {});
    const progressive = await suite.open('/v2/today.html?canvas=beacon', BASE(), {
      cachedCompany: CO, ready: READY, rpc: RPC, edge: { 'silo-chat': { body: SALES_ANSWER } }
    });
    await progressive.evaluate(() => {
      const chart = window.__FIXTURE_RPC__.chat_run_readonly_query;
      window.__FIXTURE_RPC__.chat_run_readonly_query = (args) => String(args?.query || '').includes('WEEKSALES')
        ? { __delay: 2400, rows: chart(args) } : chart(args);
    });
    await askIt(progressive, 'Show sales');
    await progressive.locator('[data-ask="done"] .tc-beacon-answer:not(.tc-prior-answer)').waitFor();
    R.eq(await progressive.getByText('Loading the evidence…', { exact: true }).count(), 1, 'answer is visible before the delayed chart');
    R.eq(await progressive.locator('[data-ask] svg.tc-viz').count(), 0, 'no pretend or stale chart');
    await progressive.locator('[data-ask] svg.tc-viz').waitFor();
    R.eq(await progressive.getByText('Loading the evidence…', { exact: true }).count(), 0, 'evidence finishes underneath');
    await progressive.close();

    R.test('Beacon saves an answer as a build whose window rolls forward with the company day', () => {});
    const dated = await suite.open('/v2/today.html?canvas=beacon', BASE(), {
      cachedCompany: CO, ready: READY, rpc: RPC, edge: { 'silo-chat': { body: {
        ...SALES_ANSWER, queries_run: ["select day, net_sales, net_sales_ly from public.shopify_orders where WEEKSALES and day between date '2026-12-11' and date '2026-12-17'"],
      } } }
    });
    await askIt(dated, 'Sales for the past 7 days');
    await dated.locator('[data-ask] [data-build-from-answer]').click();
    await until(dated, () => /Saved/.test(document.querySelector('[data-build-save]')?.textContent || ''));
    const payload = (await inserts(dated, 'silo_builds'))[0];
    const sql = payload.spec.sources[0].sql;
    R.ok('the window is the company day, not the dates asked about', /between \(\(select public\.silo_business_today\(\)\) - 7\) and \(\(select public\.silo_business_today\(\)\) - 1\)/.test(sql) && !/2026-12-1/.test(sql), sql);
    R.eq(await inserts(dated, 'silo_chat_saved_reports').then(r => r.length), 0, 'no separate report save');
    await dated.close();

    R.test('Beacon only charts named metrics', () => {});
    const spend = await suite.open('/v2/today.html?canvas=beacon', BASE(), {
      cachedCompany: CO, ready: READY, rpc: RPC,
      edge: { 'silo-chat': [
        { body: { answer: 'Ad spend was $703.', queries_run: ['select UNLABELEDEVIDENCE from t'], successful_query_indices: [0] } },
        { body: { answer: 'Here is spend by platform.', queries_run: ['select SPENDBYPLATFORM from t'], successful_query_indices: [0] } },
        { body: { answer: 'Ad spend totaled $703.', queries_run: ['select LABELEDSPENDTOTAL from t'], successful_query_indices: [0] } },
      ] },
    });
    await askIt(spend, 'ad spend last 30 days');
    await spend.getByText('No labeled fields to visualize.', { exact: true }).waitFor();
    R.eq(await spend.locator('[data-ask] .tc-fig-tile').count(), 0, 'numeric positions are not KPIs');
    R.eq(await spend.locator('[data-ask] .tc-ask-work').textContent().then((t) => /UNLABELEDEVIDENCE/.test(t)), false, 'no statement under the answer');
    await askIt(spend, 'show spend by platform');
    await spend.locator('.tc-spend-chart').waitFor();
    R.has(await text(spend, '.tc-spend-chart li:first-child'), 'Meta Ads');
    R.has(await text(spend, '.tc-spend-chart li:first-child'), '$580');
    await shot(spend, 'beacon-platform-spend');
    await spend.setViewportSize({ width: 390, height: 844 });
    R.ok('spend chart fits on mobile', await spend.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await askIt(spend, 'just give me the total spend');
    await spend.locator('[data-ask] .tc-fig-tile').waitFor();
    R.eq(await text(spend, '[data-ask] .tc-fig-tile b'), '$703');
    const height = await spend.locator('[data-ask] .tc-fig-tile').evaluate(e => e.getBoundingClientRect().height);
    R.ok('the named KPI is compact', height < 55, String(height));
    await spend.close();

    R.test('Beacon feed-health evidence makes stale and action distinct, with uncut details', () => {});
    const health = await suite.open('/v2/today.html?canvas=beacon', BASE(), {
      cachedCompany: CO, ready: READY, rpc: RPC,
      edge: { 'silo-chat': [
        { body: { answer: 'Online inventory is stale.', queries_run: ['select FEEDHEALTH from t'], successful_query_indices: [0] } },
        { body: { answer: 'Here is vendor status.', queries_run: ['select OTHERSTATE from t'], successful_query_indices: [0] } },
      ] },
    });
    await askIt(health, 'is online inventory delayed?');
    const healthTable = health.getByRole('region', { name: 'Integration feed health' });
    await healthTable.waitFor();
    R.eq(await healthTable.locator('.tc-health-badge--warn').innerText(), 'Stale');
    R.eq(await healthTable.locator('.tc-health-badge--action').innerText(), 'Action');
    R.eq(await healthTable.locator('.tc-health-badge--ok').count(), 2);
    R.eq(await healthTable.locator('tbody tr').last().locator('.tc-health-badge').count(), 0, 'unknown states get no misleading status treatment');
    const detail = healthTable.locator('tbody .tc-health-detail').first();
    R.has(await detail.innerText(), 'Full reason remains visible.');
    R.eq(await detail.evaluate(e => getComputedStyle(e).whiteSpace), 'normal', 'details wrap instead of truncating');
    await shot(health, 'beacon-feed-health');
    await health.setViewportSize({ width: 390, height: 844 });
    R.ok('health table scrolls inside its region without expanding the page', await until(health, () => {
      const e = document.querySelector('[aria-label="Integration feed health"]');
      return !!e && e.scrollWidth > e.clientWidth && document.documentElement.scrollWidth <= window.innerWidth + 1;
    }).then(() => true, () => false));
    await askIt(health, 'show vendor status');
    await health.getByText('Internal milestone.', { exact: true }).waitFor();
    R.eq(await health.locator('.tc-health-badge').count(), 0, 'ordinary evidence tables keep their original rendering');
    await health.close();

    R.test('Beacon opens the shared MCP directory without leaving the canvas', () => {});
    const connect = await suite.open('/v2/today.html?canvas=beacon', BASE(), {
      cachedCompany: CO, ready: READY, rpc: { ...RPC, silo_actions_enabled: true },
      edge: { 'silo-chat': { body: { answer: 'Connect an app in Tools.', queries_run: [] } } }
    });
    await askIt(connect, 'Help me connect an MCP server');
    await connect.getByRole('button', { name: 'Connect a tool' }).click();
    const tools = connect.getByRole('dialog', { name: 'Tools SILO can use' });
    await tools.getByRole('searchbox', { name: 'Search servers' }).waitFor();
    R.ok('shared custom server form is available', await tools.getByRole('button', { name: 'Add a server by URL' }).isVisible());
    await tools.getByRole('button', { name: 'Close', exact: true }).click();
    R.eq(new URL(connect.url()).pathname, '/v2/today.html');
    R.ok('same question is still visible', await connect.getByText('Connect an app in Tools.', { exact: true }).isVisible());
    R.eq(await connect.evaluate(() => window.__EDGE_CALLS__.filter(c => /^silo-mcp/.test(c.name)).length), 0);
    await connect.close();

    R.test('A generated tracker is editable before an explicit private save', () => {});
    const tracker = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), beacon_private_trackers: [] }, {
      cachedCompany: CO, ready: READY, rpc: RPC,
      edge: { 'silo-chat': { body: { answer:'Here is a tracker draft.', queries_run:[],
        canvas_tracker_draft:{title:'Vendor follow-up',items:[{item:'Review sample status',status:'Not started',notes:''}]}
      } } }
    });
    await askIt(tracker,'Make a vendor follow-up tracker');
    const editor=tracker.getByRole('region',{name:'Private canvas tracker'});
    await editor.waitFor();
    R.eq(await tracker.locator('dialog[open]').count(),0,'the generated build opens in the canvas');
    R.eq((await inserts(tracker,'beacon_private_trackers')).length,0,'model draft does not save');
    await editor.getByRole('textbox',{name:'Item',exact:true}).fill('Confirm sample date');
    await editor.getByRole('button',{name:'Save privately'}).click();
    await until(tracker, () => window.__QUERIES__.some(q => q.table==='beacon_private_trackers' && q._op==='insert'));
    const row=(await inserts(tracker,'beacon_private_trackers'))[0];
    R.eq(row.items[0].item,'Confirm sample date');
    R.eq(row.company_entity_id,CO.id);
    await editor.getByText('Saved privately. Reopen it anytime from Workflows.').waitFor();
    await tracker.close();

    // A tracker saved before builds opens as a build (the migration copied
    // it into silo_builds): its rows, its three columns, editable in place.
    const migrated = { id:'b-old', title:'Vendor follow-up', company_entity_id:CO.id, created_by:USER, version:3, shared:false,
      updated_at:'2026-12-18T03:20:00Z', schedule:null, spec:{ kind:'tracker', sources:[], blocks:[{ type:'grid', title:'Vendor follow-up',
        columns:[{name:'Item',type:'text'},{name:'Status',type:'choice',options:['Not started','In progress','Done']},{name:'Notes',type:'text'}] }] },
      rows:[{ _key:'r1', _manual:true, Item:'Confirm sample date', Status:'Not started', Notes:'' }] };
    const reopen = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), silo_builds:[migrated] }, {cachedCompany:CO, ready:READY, rpc:RPC});
    await reopen.getByRole('button',{name:'Workflows',exact:true}).click();
    await reopen.getByRole('button',{name: 'Boards',exact:true}).click();
    await reopen.getByRole('button',{name:'Vendor follow-up',exact:true}).click();
    const reopened = reopen.locator('[data-silo-build="b-old"]');
    await reopened.waitFor();
    R.eq(await reopened.getByRole('textbox',{name:'Item',exact:true}).inputValue(),'Confirm sample date');
    R.eq(await reopen.locator('dialog[open]').count(),0,'reopened on canvas');
    await reopened.getByRole('combobox',{name:'Status',exact:true}).selectOption('Done');
    // Nothing is pressed: a saved build keeps what is changed in it.
    await until(reopen, () => window.__QUERIES__.some(q => q.table==='silo_builds' && q._op==='update'));
    const upd = await reopen.evaluate(() => window.__QUERIES__.find(q => q.table==='silo_builds' && q._op==='update'));
    R.eq(upd.patch.rows[0].Status, 'Done', 'the edit is saved on the same build');
    R.ok('saved only over the version it opened', upd.filters.some(f => f.col==='version' && f.val===3) && upd.filters.some(f => f.col==='id' && f.val==='b-old'));
    R.eq(Object.keys(upd.patch).sort().join(','), 'rows,schedule,spec,title', 'writes only what a person may change');
    await reopen.close();

    // ── 11: phone ──────────────────────────────────────────────────────
    R.test('at 390px: the answer fits, the press spans the screen', async () => {});
    const ph = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC,
      edge: { 'silo-chat': { body: SALES_ANSWER } } });
    await ph.setViewportSize({ width: 390, height: 844 });
    await askIt(ph, 'how did sales do this week vs last year?');
    await until(ph, () => !!document.querySelector('[data-ask="done"] svg.tc-viz'));
    R.ok('no horizontal overflow', await ph.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    const w = await ph.evaluate(() => {
      const p = document.querySelector('[data-ask] [data-primary]').getBoundingClientRect();
      const f = document.querySelector('[data-ask]').getBoundingClientRect();
      return { p: p.width, f: f.width };
    });
    R.ok('the press spans the work', w.p >= w.f - 2, JSON.stringify(w));
    await shot(ph, 'phone');
    await ph.close();

    R.test('Beacon turns a tech pack request into an editable private artifact and revises it without writing', () => {});
    const draftPack = {kind:'tech_pack',title:'Navy cap tech pack',items:[
      {item:'Fit',status:'Done',notes:'Use the fit from the supplied brief.'},
      {item:'Embroidery placement',status:'Not started',notes:'Needs the artwork spec.'}
    ]};
    const pack = await suite.open('/v2/today.html?canvas=beacon', {...BASE(),beacon_private_trackers:[]}, {
      cachedCompany: CO, ready: READY, rpc: RPC, edge: {'silo-chat':[
        {body:{answer:'Here is the working draft.',queries_run:[],canvas_tracker_draft:draftPack}},
        {body:{answer:'I added the packaging section.',queries_run:[],canvas_tracker_draft:{
          ...draftPack,items:[{...draftPack.items[0],notes:'Confirm fit against the navy sample.'},draftPack.items[1],
            {item:'Packaging',status:'Not started',notes:'Needs the packaging spec.'}]}}}
      ]}
    });
    await askIt(pack,'Build a tech pack for the navy cap');
    const packEditor=pack.getByRole('region',{name:'Tech pack workspace'});
    await packEditor.getByRole('textbox',{name:'Details and source notes'}).first().fill('Confirm fit against the navy sample.');
    await packEditor.getByRole('textbox',{name:'Revision request'}).fill('Add a packaging section');
    await packEditor.getByRole('button',{name:'Propose changes'}).click();
    await pack.getByText('I added the packaging section.',{exact:true}).waitFor();
    R.eq((await inserts(pack,'beacon_private_trackers')).length,0,'generation and revision do not save');
    const revision=await pack.evaluate(()=>window.__EDGE_CALLS__.filter(c=>c.name==='silo-chat')[1].body);
    R.eq(revision.canvas_artifact_context.kind,'tech_pack');
    R.eq(revision.canvas_artifact_context.items[0].notes,'Confirm fit against the navy sample.');
    R.eq(revision.history.length,1,'unrelated chat history is not part of the explicit revision');
    R.eq(await pack.getByRole('button',{name:'Connect a tool'}).count(),0);
    R.eq(await pack.getByRole('button',{name:'Send to someone'}).count(),0);
    await packEditor.getByRole('button',{name:'Save privately'}).click();
    await until(pack,()=>window.__QUERIES__.some(q=>q.table==='beacon_private_trackers'&&q._op==='insert'));
    const savedPack=(await inserts(pack,'beacon_private_trackers'))[0];
    R.eq(savedPack.items[0].artifact_kind,'tech_pack');
    R.eq(savedPack.items[2].item,'Packaging');
    await pack.close();

    R.test('Renaming a kept report updates the existing private report, not the query or pin', () => {});
    const rename = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(),
      silo_today_kept: [{id:'k-name',report_id:'r-name',title:'Stale wording',area_key:'sales',company_entity_id:CO.id,created_by:USER}],
      silo_chat_saved_reports: [{id:'r-name',title:'Old sales name',visibility:'private',company_entity_id:CO.id,
        created_by:USER,queries_run:SALES_ANSWER.queries_run}]
    }, {cachedCompany:CO,ready:READY,rpc:RPC});
    await rename.getByRole('button',{name:'Workflows'}).click();
    await rename.getByRole('button',{name:'Old sales name'}).click();
    await rename.getByRole('button',{name:'Rename report'}).click();
    await rename.getByRole('textbox',{name:'Report name'}).fill('Online inventory retail value');
    await rename.getByRole('button',{name:'Save name'}).click();
    await rename.getByRole('heading',{name:'Online inventory retail value'}).waitFor();
    R.eq((await inserts(rename,'silo_chat_saved_reports')).length,0,'no duplicate report');
    R.eq((await inserts(rename,'silo_today_kept')).length,0,'no new pin');
    await rename.close();

    R.test('A saved build is scheduled from its own header, and nothing is sent', () => {});
    const sched={id:'b-sched',title:'Assortment exceptions',company_entity_id:CO.id,created_by:USER,version:1,shared:false,updated_at:'2026-12-18T03:20:00Z',
      spec:{sources:[{id:'R1',kind:'sql',sql:'select SCHEDSOURCE from t'}],blocks:[{type:'grid',title:'Exceptions',source:'R1',key:'id',
        columns:[{name:'Check',type:'text',field:'check'},{name:'Status',type:'choice',options:['Open','Done']}]}]},
      rows:[{_key:'1',_source:'R1',Check:'Missing costs',Status:'Open'}],schedule:null};
    const review = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), silo_builds:[sched] },{cachedCompany:CO,ready:READY,rpc:RPC});
    await review.getByRole('button',{name:'Workflows',exact:true}).click();
    await review.getByRole('button',{name: 'Boards',exact:true}).click();
    await review.getByRole('button',{name:sched.title,exact:true}).click();
    const sb = review.locator('[data-silo-build="b-sched"]');
    await sb.locator('[data-build-schedule]').click();
    await sb.getByLabel('When',{exact:true}).selectOption('weekdays');
    await sb.getByLabel('What happens',{exact:true}).selectOption('append');
    await sb.locator('[data-schedule-set]').click();
    R.eq(await text(review, '[data-build-schedule-label]'), 'Every weekday 7:00 AM · adds new rows');
    R.eq(await review.evaluate(()=>window.__QUERIES__.filter(q=>q.table==='silo_builds'&&q._op==='update').length),0,'setting it does not save until Save');
    await sb.locator('[data-build-save]').click();
    await until(review, () => window.__QUERIES__.some(q => q.table==='silo_builds' && q._op==='update'));
    const put = await review.evaluate(()=>window.__QUERIES__.find(q=>q.table==='silo_builds'&&q._op==='update').patch);
    R.eq(put.schedule, {cadence:'weekdays',at:'07:00',mode:'append'});
    R.eq(await review.evaluate(()=>(window.__EDGE_CALLS__||[]).length),0,'scheduling never calls a send or action function');
    await review.close();

    R.test('Beacon edits and reopens the active calculator from the normal composer without saving', () => {});
    const calcSpec={
      kind:'what_if',title:'Landed cost calculator',items:[{item:'USD assumptions',status:'Not started',notes:'Review against the supplier quote.'}],
      calculation:{inputs:[{key:'units',label:'Units',value:4},{key:'unit_cost',label:'Unit cost',value:3}],
        steps:[{key:'total',op:'multiply',left:'units',right:'unit_cost'}],outputs:[{key:'total',label:'Total cost'}]}
    };
    const calc=await suite.open('/v2/today.html?canvas=beacon',{...BASE(),beacon_private_trackers:[]},{
      cachedCompany:CO,ready:READY,rpc:RPC,edge:{'silo-chat':{byQuestion:{
        'Build a what-if calculator for landed cost':{body:{answer:'Your cost calculator is ready.',queries_run:[],canvas_tracker_draft:calcSpec}},
        'Add seasonality':{body:{answer:'I added a seasonal multiplier.',queries_run:[],canvas_tracker_draft:{
          ...calcSpec,calculation:{inputs:[{key:'units',label:'Units',value:7},calcSpec.calculation.inputs[1],{key:'season',label:'Seasonal multiplier',value:2}],
            steps:[...calcSpec.calculation.steps,{key:'adjusted',op:'multiply',left:'total',right:'season'}],
            outputs:[{key:'adjusted',label:'Adjusted cost'}]}
        }}},
        'Send PO 341':{body:{answer:'Review the purchase-order email.',queries_run:[]}}
      }}}
    });
    await askIt(calc,'Build a what-if calculator for landed cost');
    const panel=calc.getByRole('region',{name:'What-if calculator',exact:true});
    await panel.getByRole('spinbutton',{name:'Units',exact:true}).fill('7');
    R.eq(await panel.locator('output[aria-label="Total cost"]').innerText(),'21');
    R.eq(await calc.evaluate(()=>window.__EDGE_CALLS__.filter(c=>c.name==='silo-chat').length),1,'changing an input does not call the model');
    await askIt(calc,'Add seasonality');
    await panel.locator('output[aria-label="Adjusted cost"]').waitFor();
    const revised=await calc.evaluate(()=>window.__EDGE_CALLS__.filter(c=>c.name==='silo-chat')[1].body);
    R.eq(revised.canvas_artifact_context?.calculation?.inputs[0]?.value,7,'revision sees typed unsaved input');
    await panel.getByRole('spinbutton',{name:'Seasonal multiplier',exact:true}).fill('3');
    await askIt(calc,'Draft a PO from this calculator');
    await calc.locator('[data-native-work]').waitFor();
    R.eq(await calc.evaluate(()=>window.__EDGE_CALLS__.length),2,'native preparation does not call the model or write action');
    await calc.getByRole('button',{name:'Back to previous work',exact:true}).click();
    R.eq(await panel.locator('output[aria-label="Adjusted cost"]').innerText(),'63','returning from the PO preview keeps unsaved inputs');
    await askIt(calc,'Send PO 341');
    await calc.getByText('Review the purchase-order email.',{exact:true}).waitFor();
    const operational=await calc.evaluate(()=>window.__EDGE_CALLS__.filter(c=>c.name==='silo-chat')[2].body);
    R.ok('unrelated operational requests do not submit private artifact context',!operational.canvas_artifact_context);
    await askIt(calc,'Open calculator');
    await panel.locator('output[aria-label="Adjusted cost"]').waitFor();
    R.eq(await panel.locator('output[aria-label="Adjusted cost"]').innerText(),'63');
    R.eq(await calc.evaluate(()=>window.__EDGE_CALLS__.filter(c=>c.name==='silo-chat').length),3,'reopening uses the same editor, without a model call');
    R.eq((await inserts(calc,'beacon_private_trackers')).length,0,'no implicit draft save');
    await calc.getByRole('button',{name:'Save privately',exact:true}).click();
    await until(calc,()=>window.__QUERIES__.some(q=>q.table==='beacon_private_trackers'&&q._op==='insert'));
    R.eq((await inserts(calc,'beacon_private_trackers'))[0].items[0].artifact_calculation.inputs[2].value,3);
    await calc.close();

    R.test('Beacon opens a ranked overflow story and returns focus to its row', () => {});
    const queueChecks = Array.from({length:8}, (_, i) => ({
      check_key:'operations.queue_'+i, area_key:'ap', title:'Check '+(i+1),
      slot:i+1, origin:'shipped', active:true,
      query:'select '+i+' from VERIFYQUEUE where company_entity_id = {{company}}'
    }));
    const queuePage = await suite.open('/v2/today.html?canvas=beacon',{
      ...BASE(), silo_today_checks: queueChecks, silo_area_handoffs:[]
    },{cachedCompany:CO,ready:READY,rpc:{...RPC,chat_run_readonly_query:(args)=>{
      const match = args.query.match(/select (\d+) from VERIFYQUEUE/i);
      if (!match) return [];
      const i = Number(match[1]);
      if (window.__BEACON_QUEUE_REMOVE && i >= 2) return [];
      return [{headline:'Attention story '+(i+1), stake_usd:(window.__BEACON_QUEUE_RERANK && i===5)
        ? 10 : 800-i*100, as_of:new Date().toISOString(),records:[],watch:'test'}];
    }}});
    const queue = queuePage.getByRole('region',{name:'Needs your attention'});
    const more = queue.getByText('+3 more',{exact:true});
    await more.waitFor();
    R.eq(await queue.getByRole('button').count(),5,'only five rows are available before opening overflow');
    await more.focus();
    await queuePage.keyboard.press('Enter');
    const sixth = queue.getByRole('button').nth(5);
    await sixth.waitFor();
    R.eq(await queue.getByRole('button').count(),8,'keyboard expansion exposes all eight ranked stories');
    const selectedKey = await sixth.getAttribute('data-beacon-queue-check');
    await sixth.focus();
    await queuePage.keyboard.press('Enter');
    const storyBack = queuePage.locator('.tc-beacon-story-back');
    await storyBack.waitFor();
    R.eq(await queuePage.locator('.tc-focus-story').getAttribute('data-check'),selectedKey,'sixth story opens on the same canvas');
    await storyBack.focus();
    await queuePage.keyboard.press('Enter');
    await sixth.waitFor();
    R.eq(await sixth.getAttribute('data-beacon-queue-check'),selectedKey,'return keeps the overflow expanded');
    R.ok('return focuses the original story row',await sixth.evaluate(el=>el===document.activeElement));
    await queuePage.addStyleTag({content:'.tc-beacon-at-home .tc-focus {height:180px;min-height:0;max-height:180px;overflow:auto} .tc-beacon-queue-row {min-height:70px}'});
    await queuePage.evaluate(async () => {
      window.__BEACON_QUEUE_RERANK = true;
      await window.SiloToday.refresh();
    });
    R.ok('live rerank keeps the original row focused and visible at its new position',await queuePage.evaluate(key=>{
      const row=document.activeElement;
      const scroller=document.querySelector('.tc-focus');
      const r=row.getBoundingClientRect(), s=scroller.getBoundingClientRect();
      return row.dataset.beaconQueueCheck===key && r.top>=s.top-1 && r.bottom<=s.bottom+1;
    },selectedKey));
    await queuePage.evaluate(async () => {
      window.__BEACON_QUEUE_REMOVE = true;
      await window.SiloToday.refresh();
    });
    R.ok('disappearing row falls back to the attention heading',await queuePage.evaluate(()=>document.activeElement.id==='tc-beacon-attention'));
    await queuePage.evaluate(()=>window.SiloToday.refresh());
    R.ok('the next redraw preserves heading focus',await queuePage.evaluate(()=>document.activeElement.id==='tc-beacon-attention'));
    await queuePage.close();

    R.test('Beacon keeps chat and opens a server-selected blank PO editor without saving', () => {});
    const nativeSkill = await suite.open('/v2/today.html?canvas=beacon', BASE(), {
      cachedCompany:CO,ready:READY,rpc:{...RPC,po_builder_can_write:()=>true},
      edge:{'silo-chat':{body:{answer:'Ready to review',canvas_native_skill:{id:'purchase_order_draft',values:{sku:'TEE-XL',quantity:24}}}}}
    });
    await askIt(nativeSkill,'draft new purchase order');
    const po = nativeSkill.getByRole('region',{name:'Purchase order draft',exact:true});
    await po.getByRole('button',{name:'Save SILO draft',exact:true}).waitFor();
    // What the person named opens the review prefilled; nothing is saved.
    R.eq(await po.getByRole('textbox',{name:'Exact SKU',exact:true}).inputValue(),'TEE-XL','the review opens with the SKU the person named');
    R.eq(await po.getByRole('spinbutton',{name:'Order quantity',exact:true}).inputValue(),'24','and the quantity');
    R.eq(await nativeSkill.evaluate(()=>window.__QUERIES__.filter(q=>/^rpc:beacon_save_(catalog_po_draft|po_draft_lines)$/.test(q.table)).length),0);
    R.eq(new URL(nativeSkill.url()).pathname,'/v2/today.html','the draft stays on Beacon');
    await nativeSkill.getByRole('button',{name:'Back to previous work',exact:true}).click();
    const priorAnswer = nativeSkill.getByText('Purchase order review is ready. Nothing has been saved or sent.',{exact:true});
    await priorAnswer.waitFor(); // Back renders on the next View Transition frame.
    R.ok('the originating answer is retained without a second Ask',await priorAnswer.isVisible() &&
      await nativeSkill.evaluate(()=>window.__EDGE_CALLS__.filter(c=>c.name==='silo-chat').length===1));
    const lobby = await nativeSkill.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith('silo_beacon_thread_v1:')).map(k=>JSON.parse(sessionStorage[k])));
    R.ok('thread has text, not a resumable command',lobby.some(s=>s.history.some(m=>m.content==='draft new purchase order')) &&
      lobby.every(s=>s.history.every(m=>!m.canvasNativeSkill && !m.nativeSkill && !m.action_id)));
    await nativeSkill.close();

    R.test('everyday phrasing opens a typed native editor only after review is chosen', () => {});
    const natural = await suite.open('/v2/today.html?canvas=beacon', BASE(), {
      cachedCompany:CO,ready:READY,rpc:RPC,
      edge:{'silo-chat':{body:{answer:'Ready to review',canvas_native_skill:{id:'reviewed_native_field',
         intent:{id:'task_due_date',name:'Review samples',value:'2027-01-12'}}}}}
    });
    R.ok('the loopback browser has loaded the typed edit ES module',await natural.evaluate(()=>
      window.SiloBeaconReviewedFields?.has?.('task_due_date')===true));
    await askIt(natural,'Can we give the samples team until January 12?');
    const reviewNative = natural.getByRole('button',{name:'Review this update',exact:true});
    await reviewNative.waitFor();
    R.eq(await natural.locator('[data-native-work="reviewed_native_field"]').count(),0,'no native form before the explicit choice');
    await reviewNative.click();
    await natural.locator('[data-native-work="reviewed_native_field"] form').waitFor();
    R.eq(await natural.evaluate(()=>window.__QUERIES__.filter(q=>q._op==='update').length),0);
    await natural.close();

    R.test('a bill typed in the ask opens filled in; a correction refills it; another bill starts its own', () => {});
    const billOf = (v, correction) => ({ body: { answer: 'Ready to review', canvas_native_skill: { id: 'payment_request_draft', values: v, ...(correction ? { correction } : {}) } } });
    const typedBill = { vendor_name: 'BANK Vendor A', invoice_number: 'WEEK-704', amount_due: '310', due_date: '2027-01-08' };
    const bills = await suite.open('/v2/today.html?canvas=beacon',
      { ...BASE(), company_settings: [{ company_entity_id: CO.id, default_currency: 'USD' }] }, { cachedCompany: CO, ready: READY, rpc: RPC,
      edge: { 'silo-chat': [billOf(typedBill), billOf({ amount_due: '301', invoice_number: 'WEEK-740' }, true),
        billOf({ vendor_name: 'BANK Vendor A', amount_due: '86' }), billOf({ vendor_name: 'BANK Vendor A', amount_due: '86' })] } });
    const billField = (k) => bills.locator('.beacon-payment-workspace [id$="-' + k + '"]');
    const openBill = async (q, amount) => {
      await askIt(bills, q);
      const open = bills.getByRole('button', { name: 'Review this bill', exact: true }).last();
      await open.waitFor(); await open.click();
      await bills.waitForFunction((want) => document.querySelector('.beacon-payment-workspace [id$="-amount_due"]')?.value === want, amount);
    };
    await openBill('add a bill from BANK Vendor A, invoice WEEK-704, 310 due jan 8', '310');
    R.eq([await billField('vendor_name').inputValue(), await billField('invoice_number').inputValue(), await billField('due_date').inputValue(), await billField('request_type').inputValue()],
      ['BANK Vendor A', 'WEEK-704', '2027-01-08', 'invoice_vendor_payment'], 'what they said is on the form');
    R.ok('the form is open to check, not confirmed for them', await billField('submitBtn').isVisible() && !(await billField('reviewed').isChecked()));
    await billField('location_name').fill('KEEP');
    await openBill('wait its 301 not 310, and the invoice is WEEK-740', '301');
    R.eq([await billField('vendor_name').inputValue(), await billField('invoice_number').inputValue(), await billField('location_name').inputValue()], ['BANK Vendor A', 'WEEK-740', 'KEEP'], 'a corrected invoice number is still the same bill');
    R.eq(await bills.getByRole('button', { name: /BANK Vendor A · Resume draft/ }).count(), 0, 'a correction leaves no second draft');
    await openBill('add another one from them, 86', '86');
    R.eq([await billField('vendor_name').inputValue(), await billField('invoice_number').inputValue(), await billField('location_name').inputValue()], ['BANK Vendor A', '', ''], 'nothing carries over');
    await openBill('add another 86 bill from them', '86');
    await until(bills, () => [...document.querySelectorAll('.beacon-payment-workspace button')].filter((b) => /BANK Vendor A · Resume draft/.test(b.textContent)).length === 2);
    R.eq(await bills.evaluate(() => window.__QUERIES__.filter((q) => ['insert', 'update', 'upsert'].includes(q._op) && /payment_request/.test(q.table || q._table || '')).length), 0, 'nothing filed');
    await bills.close();

    R.test('Beacon discovers reviewable actions through normal chat without executing them', () => {});
    const availability='silo_action_record_write_options';
    const what = 'What can you do?';
    const SKILLS={answer:'I can build trackers and dashboards here, and do or prepare most SILO work.'};
    const empty=await suite.open('/v2/today.html?canvas=beacon',{
      ...BASE(), silo_today_checks:[], silo_area_handoffs:[]
    },{cachedCompany:CO,ready:()=>!!document.querySelector('.tc-cmd input'),rpc:RPC,edge:{'silo-chat':{body:SKILLS}}});
    await askIt(empty,'What can you build?');
    // SILO answers the question itself; the full list opens from the answer.
    await empty.getByText(SKILLS.answer).waitFor();
    R.eq(await empty.getByRole('region',{name:'What SILO can do',exact:true}).count(),0,'no list instead of an answer');
    await empty.getByRole('button',{name:'Everything SILO can do',exact:true}).click();
    const emptyChoices=empty.getByRole('region',{name:'What SILO can do',exact:true});
    await emptyChoices.getByRole('button',{name:'Start a build',exact:true}).waitFor();
    R.eq(await emptyChoices.getByRole('button',{name:/^Review:/}).count(),0);
    // This page is opened with no edge stubs at all, so the recorder is never
    // created -- which is itself the proof, and must not read as a crash.
    R.eq(await empty.evaluate(()=>(window.__EDGE_CALLS__||[]).filter(c=>c.name!=='silo-chat').length),0,'discovery prepares nothing');
    await empty.keyboard.press('Escape');
    await emptyChoices.waitFor({state:'hidden'});
    R.ok('Escape returns focus to the composer',await empty.locator('.tc-cmd input').evaluate(el=>document.activeElement===el));
    await empty.close();

    const context=await suite.open('/v2/today.html?canvas=beacon',{
      ...BASE(),
      silo_today_checks:[{check_key:'operations.test_action',area_key:'ap',title:'Open artwork task',slot:1,origin:'shipped',active:true,
        query:'select 1 from VERIFYACTIONSTORY where company_entity_id = {{company}}'}],
      silo_record_types:[{record_type:'launch_task',company_entity_id:null,label:'Task',target_table:'launch_tasks',active:true,
        card_query:'select 1 from VERIFYACTIONCARD where id in ({{keys}})'}],
      silo_action_capabilities:[{capability:'set_task_stage',noun:'task',target_table:'launch_tasks',record_write:{column:'stage_key'},active:true}]
    },{cachedCompany:CO,ready:READY,rpc:{...RPC,
      chat_run_readonly_query:(args)=>{
        if(args.query.includes('VERIFYACTIONCARD'))return [{key:'task-1',name:'Update artwork',facts:[]}];
        if(args.query.includes('VERIFYACTIONSTORY'))return [{
          headline:'Artwork needs a review before the next launch: confirm the latest artwork and send the approved version to production before tomorrow’s deadline.',stake_usd:500,stake_label:'1 task',forecast:'One change needed',
          as_of:new Date().toISOString(), records:[{type:'launch_task',key:'task-1'}],watch:'test',open_href:'/v2/task-manager.html'
        }];
        return [];
      },
      [availability]:()=>[{value:'ready',label:'Ready'}]
    },edge:{'silo-chat':{body:SKILLS},'silo-action-run':{body:{ok:true,action:{id:'artwork-review',kind:'record_write',value:'ready',value_label:'Ready',
      records:[{record:'Update artwork',now:'Checking'}]}}}}});
    const attention = context.getByRole('region',{name:'Needs your attention'});
    await attention.waitFor();
    R.eq(await context.getByText('Update artwork',{exact:true}).count(),0,'landing does not open story evidence');
    R.ok('landing composer precedes the attention list in the same page',await context.evaluate(() => {
      const form=document.querySelector('.tc-cmd');
      const attention=document.querySelector('.tc-beacon-landing');
      const greeting=document.querySelector('.tc-beacon-intro [data-canvas-greeting]');
      return greeting && document.querySelectorAll('[data-canvas-greeting]').length===1 &&
        document.querySelectorAll('.tc-cmd').length===1 &&
        !!(greeting.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        !!(form.compareDocumentPosition(attention) & Node.DOCUMENT_POSITION_FOLLOWING);
    }));
    await context.setViewportSize({width:1440,height:900});
    const fitsAttention = async mobile => context.evaluate(narrow => {
      const form=document.querySelector('.tc-cmd').getBoundingClientRect();
      const pane=document.querySelector('.tc-beacon-landing').getBoundingClientRect();
      const row=document.querySelector('.tc-beacon-queue-row').getBoundingClientRect();
      const title=document.querySelector('.tc-beacon-queue-title');
      const label=document.querySelector('.tc-beacon-queue-area').getBoundingClientRect();
      const rect=title.getBoundingClientRect();
      const range=document.createRange();
      range.selectNodeContents(title);
      const lines=new Set(Array.from(range.getClientRects(),line=>Math.round(line.top))).size;
      const intro=document.querySelector('.tc-beacon-intro').getBoundingClientRect();
      const edges=Math.abs(form.left-pane.left)<=2 && Math.abs(form.right-pane.right)<=2 &&
        Math.abs(form.left-intro.left)<=2 && intro.bottom<=form.top+1;
      return edges && row.right<=pane.right+1 && rect.right<=row.right+1 &&
        (narrow ? pane.right<=window.innerWidth+1 && rect.top>=label.bottom
                : rect.width>label.width*2 && lines>0 && lines<=2);
    },mobile);
    R.ok('desktop aligns the composer and queue and gives a long headline two lines or less',await fitsAttention(false));
    await context.setViewportSize({width:390,height:844});
    // The text box's own width comes from the machine's font, and a narrow one
    // hid an overflow: made wide, the composer must still shrink to the phone.
    await context.evaluate(() => { document.querySelector('.tc-cmd input').size = 60; });
    R.ok('phone stacks metadata with no attention or composer overflow',await fitsAttention(true));
    await context.evaluate(() => { document.querySelector('.tc-cmd input').removeAttribute('size'); });
    // And on the narrowest phones in use, as a person sees it.
    await context.setViewportSize({width:360,height:800});
    R.ok('a narrower phone has no attention or composer overflow either',await fitsAttention(true));
    await context.setViewportSize({width:1440,height:900});
    await attention.getByRole('button',{name:/Artwork needs a review/}).click();
    await context.getByText('Update artwork',{exact:true}).waitFor();
    R.eq(await attention.count(),0,'selecting attention opens the native story in place');
    await askIt(context,what);
    const choice=context.getByRole('button',{name:'Review: Move the task · Update artwork',exact:true});
    await choice.waitFor();
    R.eq(await context.evaluate((rpc)=>window.__QUERIES__.filter(q=>q.table==='rpc:'+rpc).length,availability),1);
    R.eq(await context.evaluate(()=>window.__EDGE_CALLS__.filter(c=>c.name!=='silo-chat').length),0,'discovery does not prepare or approve');
    await context.evaluate(()=>{document.activeElement.blur();});
    await context.keyboard.press('Enter');
    R.eq(await context.evaluate(()=>window.__EDGE_CALLS__.filter(c=>c.name!=='silo-chat').length),0,'body Enter cannot trigger the primary behind discovery');
    await choice.focus();
    await context.keyboard.press('Enter');
    await context.getByRole('button',{name:'Approve',exact:true}).waitFor();
    const reviewCall=await context.evaluate(()=>window.__EDGE_CALLS__.find(c=>c.name==='silo-action-run')?.body);
    R.eq(reviewCall?.mode,'draft');
    R.eq(reviewCall?.target,'task-1');
    await context.evaluate(()=>{document.activeElement.blur();});
    await context.keyboard.press('Enter');
    R.eq(await context.evaluate(()=>window.__EDGE_CALLS__.filter(c=>c.name==='silo-action-run').length),1,'the resulting card still requires a focused confirmation');
    await context.close();

  } catch (e) {
    R.ok('suite ran without throwing', false, String((e && e.stack) || e));
  } finally {
    await suite.close();
  }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
