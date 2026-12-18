/* /v2/today.html — loops inside loops, with the real page and the real renderer.
 *
 * Blake, 2026-12-14: "Within major functions are mini loops of things needing
 * done and worked", and of the mockup, "Ok". What this suite holds:
 *
 *   1. pressing an area that has a loop opens its stages: counts, the share
 *      late, the stage that stalls most chosen, and the business makes way
 *   2. what the drawing may claim: a stage with nothing in it now says
 *      "none now" (never "never used"); a done stage is never stuck; the
 *      headline's numbers are the loop's own sums
 *   3. a stuck record is worked where it is listed: the record type's own
 *      capabilities, prepared on a press, run only on Approve, then the loop
 *      reads again; a record with no key offers nothing
 *   4. a live write in the area reads the loop again and the stage whose
 *      count moved is marked
 *   5. both queries are scoped to the company, a workspace row overrides the
 *      shipped one, hostile text is text, a loop that cannot be read says so
 *   6. an area with no loop behaves exactly as before; no horizontal overflow
 *      at 390, where the oval becomes a stepper
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS.
 */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('today-stages');

const MUTATIONS = {
  // The strip stretched to the column: on a wide screen labels ~60px tall.
  stripstretch: ['/today-stages.js', "    if (strip) { s.setAttribute('width', SW); s.setAttribute('height', STRIP.h); }", ''],
  // A sub-line above a strip node drawn across its late ring.
  labelonring: ['/today-stages.js', "      if (strip && !below) { sy = p.y - r - 12; ly = sub ? sy - 15 : sy; }", ''],
  // The area panel never drawn: pressing Purchasing just filters stories.
  nopanel: ['/today-canvas.js', '    if (S.loops[area] && STAGES()) {\n      if (!S.loopData[area]) runLoop(area);\n      // the loop is the whole desk',
    '    if (false) {\n      if (!S.loopData[area]) runLoop(area);\n      // the loop is the whole desk'],
  // The workspace's own loop ignored for the shipped one.
  nooverride: ['/today-canvas.js', '      if (!cur || (r.company_entity_id && !cur.company_entity_id)) S.loops[r.area_key] = r;',
    '      if (!cur) S.loops[r.area_key] = r;'],
  // A loop query sent with its company placeholder unfilled.
  loopnoscope: ['/today-canvas.js', '    try { q1 = fill(def.stages_query); q2 = fill(def.items_query); }',
    '    try { q1 = def.stages_query; q2 = def.items_query; }'],
  // A zero today drawn as a fact about the past.
  neverused: ['/today-stages.js', "st.n ? '' : 'none now'", "st.n ? '' : 'never used'"],
  // Finished work counted as stuck.
  donestuck: ['/today-stages.js', '    var open = stages.filter(function (s) { return !s.done; });', '    var open = stages;'],
  // The list opens on the first stage, not the one that stalls.
  firststage: ['/today-canvas.js', 'sel = S.loopSel[area] = m.worst ? m.worst.key : (m.stages[0] && m.stages[0].key);',
    'sel = S.loopSel[area] = m.stages[0] && m.stages[0].key;'],
  // A record runs the moment it is pressed: no approval.
  itemskipapprove: ['/today-canvas.js', "          prepare(o).then(function () { render(); });",
    "          prepare(o).then(function () { if (S.drafts[o.key] && S.drafts[o.key].action) approve(o); render(); });"],
  // After acting, the loop is not read again: it still shows the old count.
  // Both paths that re-read a loop after an act: its own, and the page's refresh.
  noloopreread: ['/today-canvas.js', "offer.state = d.state === 'done' ? 'done' : 'open'; runLoop(area);", "offer.state = d.state === 'done' ? 'done' : 'open';",
    '.concat(Object.keys(S.loops || {}).map(runLoop))', ''],
  // A live write no longer reaches the loop.
  liveskiploop: ['/today-canvas.js', '    Object.keys(areas).forEach(function (a) { if (S.loopData[a]) runLoop(a); });', ''],
  // A count that moved is not marked.
  nomoved: ['/today-canvas.js', "      if (g) g.classList.add('ts-st--moved');", ''],
  // Half a loop read failing takes the whole panel down again.
  loopallornothing: ['/today-canvas.js', '      if (!out[0].ok) { d.pending = false; d.failed = true; render(); return; }',
    '      if (!out[0].ok || !out[1].ok) { d.pending = false; d.failed = true; render(); return; }'],
  // The records nobody read drawn as records nobody needs.
  itemsfailquiet: ['/today-canvas.js', "      if (!items.length && d.itemsFailed) list.appendChild(el('p', 'tc-muted ts-none', 'These records could not be read just now.'));\n      else if (!items.length)",
    "      if (!items.length)"],
  // A re-read that failed drawn as this read's figures.
  staleloopquiet: ['/today-canvas.js', "    if (d.failed) wrap.appendChild(el('div', 'tc-quiet bcn-mono', 'Could not be read just now; these are the last figures read.'));\n", ''],
  // A loop that failed to read shown as an empty one.
  failquiet: ['/today-canvas.js', "    if (!d.model) { wrap.appendChild(el('div', 'tc-empty tc-empty--bad', areaLabel(area) + ' could not be read.')); return wrap; }",
    "    if (!d.model) { d.model = STAGES().model([], []); }"],
  // A record with no key offered an action that can find nothing.
  keylessacts: ['/today-canvas.js', '    if (!item.type || item.key === null) return box;', '    if (!item.type) return box;'],
  // The oval kept on a phone, too small to read.
  novertical: ['/today-canvas.js', 'vertical: window.innerWidth < 640,', 'vertical: false,'],
  watchuuid: ['/today-canvas.js', "' · ' + (offer.rec.label || offer.rec.key), d.action.id);", "' · ' + offer.rec.key, d.action.id);"],
  // An area watched only by its loop drawn as if nothing watched it.
  loopblind: ['/today-canvas.js', "if (S.loops[k] && (out.kind === 'blind' || out.kind === 'clear')) {", 'if (false) {'],
  innerhtmlitem: ['/today-canvas.js', "        top.appendChild(el('b', null, it.title));",
    "        var tb = el('b'); tb.innerHTML = it.title; top.appendChild(tb);"],
};
const MUT = process.env.TODAY_STAGES_MUTATION || '';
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
  silo_record_types: [
    { record_type: 'po', company_entity_id: null, label: 'Purchase order', target_table: 'po_headers', active: true,
      card_query: "select 'CARD_PO' as m from p where c = {{company}} and k = any({{keys}})" },
  ],
  silo_action_capabilities: [
    { capability: 'set_po_status', noun: 'purchase order', target_table: 'po_headers', record_write: { ask: 'Move to' }, active: true },
    { capability: 'send_po_email', noun: 'purchase order', target_table: 'po_headers', record_write: null, active: true },
  ],
  silo_today_marks: [],
  silo_board_areas: [
    { area_key: 'stock', label: 'Stock and inventory', slot: 20, open_href: '/v2/inventory-overview.html', active: true },
    { area_key: 'purchasing', label: 'Purchasing and orders', slot: 30, open_href: '/v2/po-report.html', active: true },
    { area_key: 'ap', label: 'Money owed', slot: 70, open_href: '/v2/request_manager.html', active: true },
    { area_key: 'returns', label: 'Returns', slot: 80, open_href: '/v2/returns-overview.html', active: true },
  ],
  silo_today_event_sources: [
    { table_name: 'po_headers', area_key: 'purchasing', noun: 'purchase order', nouns: 'purchase orders', active: true },
  ],
  silo_area_loops: [
    // The shipped loop, and this workspace's own, which must win.
    { area_key: 'purchasing', company_entity_id: null, stages_query: sq('SHIPPED_STAGES'), items_query: sq('SHIPPED_ITEMS'), active: true },
    { area_key: 'purchasing', company_entity_id: CO.id, stages_query: sq('PO_STAGES'), items_query: sq('PO_ITEMS'), active: true },
    { area_key: 'ap', company_entity_id: null, stages_query: sq('AP_STAGES'), items_query: sq('AP_ITEMS'), active: true },
  ],
};

// SERIALISED into the page: closes over nothing.
const ANSWERS = (args) => {
  const s = String((args && args.query) || '');
  const moved = !!window.__MOVED__;
  if (s.includes('RUNWAY')) {
    return [{ headline: 'Taylor Backpack runs out in 3 days.', watch: '43', stake_usd: 80000, stake_label: '$80,000',
      records: [], as_of: null, open_href: null, forecast: null }];
  }
  if (s.includes('SHIPPED_')) return [{ stage: 'WRONG LOOP', sort: 1, n: 99, late: 0, done: false }];
  if (s.includes('PO_STAGES')) {
    if (window.__STAGES_FAIL__) return { __error: { message: 'canceling statement due to statement timeout' } };
    return [
      { stage: 'Draft', sort: 10, n: 26, late: 0, done: false, amount: null },
      { stage: 'Sent to Factory', sort: 30, n: moved ? 129 : 130, late: 44, done: false, amount: null },
      { stage: 'Confirmed', sort: 40, n: 0, late: 0, done: false, amount: null },
      { stage: 'In Production', sort: 50, n: moved ? 20 : 19, late: 13, done: false, amount: null },
      { stage: 'Partially Received', sort: 80, n: 27, late: 27, done: false, amount: null },
      { stage: 'Received', sort: 90, n: 63, late: 0, done: true, amount: null },
      { stage: 'Closed', sort: 100, n: 24, late: 9, done: true, amount: null },
    ];
  }
  if (s.includes('PO_ITEMS')) {
    if (window.__ITEMS_FAIL__) return { __error: { message: 'canceling statement due to statement timeout' } };
    return [
      { stage: 'Sent to Factory', record_type: 'po', record_key: 'a0000000-0000-4000-8000-000000000001', title: 'StickerGiant-1', detail: 'StickerGiant · due Jul 10', value_label: '156 days late', late: true, weight: 156 },
      { stage: 'Sent to Factory', record_type: 'po', record_key: 'a0000000-0000-4000-8000-000000000002', title: "O'Brien-7", detail: 'Healong · due Sep 4', value_label: '100 days late', late: true, weight: 100 },
      { stage: 'Sent to Factory', record_type: 'po', record_key: null, title: '<img src=x onerror="window.__PWNED__=1">', detail: 'no name', value_label: '9 days late', late: true, weight: 9 },
    ];
  }
  if (s.includes('AP_STAGES')) return { __error: { message: 'permission denied for table payment_requests' } };
  if (s.includes('AP_ITEMS')) return [];
  return [];
};

const EDGE = {
  'silo-action-run': [
    { body: { ok: true, action: { id: 'act-9', title: 'Move StickerGiant-1 to In Production' } } },
    { body: { ok: true, status: 'done', message: 'StickerGiant-1 is now In Production' } },
  ],
};

const READY = () => {
  const c = document.querySelector('[data-clock]');
  return !!c && /^Read /.test(c.textContent) && !document.querySelector('.tc-live--busy');
};
const text = (page, sel) => page.$eval(sel, (e) => e.textContent.trim());
const queries = (page) => page.evaluate(() => (window.__QUERIES__ || [])
  .filter((x) => x.table === 'rpc:chat_run_readonly_query').map((x) => x.args.query));
const press = (page, sel) => page.evaluate((s) => document.querySelector(s).dispatchEvent(new MouseEvent('click', { bubbles: true })), sel);
const edgeCalls = (page) => page.evaluate(() => (window.__EDGE_CALLS__ || []).length);

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform });
  try {
    const page = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS }, edge: EDGE });

    // ── 0: an area with its own loop is watched by it ─────────────────
    R.test('an area with a loop reads what it holds past its date', async () => {});
    await page.waitForFunction(() => { const n = document.querySelector('.tr-ring [data-area="purchasing"]'); return n && n.getAttribute('data-kind') === 'loop'; }, null, { timeout: 8000 }).catch(() => {});
    R.eq(await page.getAttribute('.tr-ring [data-area="purchasing"]', 'data-kind'), 'loop', 'never "not watched yet"');
    R.has(await text(page, '.tr-ring [data-area="purchasing"] .tr-v'), '84 past date');

    // ── 1: zoom into an area with a loop ───────────────────────────────
    R.test('pressing an area with a loop opens its stages', async () => {});
    await press(page, '.tr-ring [data-area="purchasing"]');
    await page.waitForFunction(() => !!document.querySelector('.ts-loop'), null, { timeout: 8000 });
    // The ring repaints on the next animation frame, after the focus is drawn.
    await page.waitForFunction(() => !!document.querySelector('.tr-ring .tr-area--on[data-area="purchasing"]'), null, { timeout: 8000 }).catch(() => {});
    R.ok('the area comes into the centre of the ring', await page.locator('[data-area-focus="purchasing"]').count() === 1
      && await page.locator('.tr-ring .tr-area--on[data-area="purchasing"]').count() === 1);
    const stages = await page.$$eval('.ts-st', (ns) => ns.map((n) => n.getAttribute('data-stage')));
    R.eq(stages.join('|'), 'Draft|Sent to Factory|Confirmed|In Production|Partially Received|',
      "the workspace's own loop, in its own order -- not the shipped one; finished stages fold into one Done node");
    R.eq(await text(page, '.ts-st--done .ts-l'), 'Done', 'the finished stages are one node, never a press');
    R.eq(await text(page, '.ts-h'), '84 of 202 open are past their date', 'the headline is the loop\'s own sums, done stages left out');
    R.has(await text(page, '.ts-why'), 'Sent to Factory holds the most: 44 of its 130 are late.');
    R.eq(await page.getAttribute('.ts-st--sel', 'data-stage'), 'Sent to Factory', 'the list opens on the stage that stalls most');
    R.eq(await page.getAttribute('.ts-full', 'href'), '/v2/po-report.html', 'the full page is one small link away');

    // ── 2: what the drawing may claim ──────────────────────────────────
    R.test('a zero is "none now", and finished work is never stuck', async () => {});
    R.eq(await text(page, '.ts-st[data-stage="Confirmed"] .ts-s'), 'none now');
    R.eq(await page.locator('.ts-st--done .ts-late').count(), 0, 'finished work has no late arc, whatever the query says');
    const arc = await page.$eval('.ts-st[data-stage="Partially Received"] .ts-late', (c) => c.getAttribute('stroke-dasharray'));
    const [on, all] = arc.split(' ').map(Number);
    R.ok('all 27 late draws the whole ring', Math.abs(on - all) < 0.01, arc);

    // ── 3: worked where it is listed ───────────────────────────────────
    R.test('a stuck record is worked in place, and runs only on Approve', async () => {});
    const items = await page.$$eval('.ts-item', (ns) => ns.map((n) => n.querySelector('b').textContent));
    R.eq(items.length, 3, 'every stuck record the query listed');
    R.ok('a hostile title renders as text', await page.evaluate(() => !window.__PWNED__ && !document.querySelector('.ts-item img')));
    R.eq(await page.locator('.ts-item').nth(2).locator('.ts-acts button').count(), 0, 'a record with no key offers nothing');
    const btns = await page.locator('.ts-item').first().locator('.ts-acts button').allTextContents();
    R.eq(btns.join('|'), 'Move to…|Send', 'what its record type allows, nothing invented');
    const callsBefore = await edgeCalls(page);
    await page.locator('.ts-item').first().locator('.ts-acts button').first().click();
    await page.waitForFunction(() => /Approve/.test((document.querySelector('.ts-item .ts-act-state') || {}).textContent || ''));
    R.eq(await edgeCalls(page), callsBefore + 1, 'the press prepared a draft, and nothing else');
    R.has(await text(page, '.ts-item .ts-act-state'), 'Move StickerGiant-1 to In Production');
    const loopReads = (await queries(page)).filter((q) => q.includes('PO_STAGES')).length;
    await page.evaluate(() => { window.__MOVED__ = true; });
    await page.locator('.ts-item .ts-act-state button').click();
    await page.waitForFunction(() => document.querySelector('.ts-st[data-stage="In Production"] .ts-n').textContent === '20', null, { timeout: 8000 });
    R.eq(await edgeCalls(page), callsBefore + 2, 'Approve ran the card once');
    R.ok('the loop read again after the act', (await queries(page)).filter((q) => q.includes('PO_STAGES')).length > loopReads);
    R.ok('the stage that gained it is marked as moved', await page.locator('.ts-st[data-stage="In Production"].ts-st--moved').count() === 1);
    const sentRun = await page.evaluate(() => (window.__EDGE_CALLS__ || []).map((c) => c.body || c.payload || c));
    R.ok('the draft named the record by its id, never by a name another record could contain',
      JSON.stringify(sentRun).includes('a0000000-0000-4000-8000-000000000001'), JSON.stringify(sentRun).slice(0, 300));
    await page.click('[data-done]');
    await page.waitForFunction(() => /Watching/.test(document.querySelector('[data-donepop]').textContent));
    const watch = await page.$eval('[data-donepop]', (e) => e.textContent);
    await page.click('[data-done]');
    R.ok('the watch it opened names the record as a person reads it', watch.includes('· StickerGiant-1') && !watch.includes('a0000000-'), watch.slice(0, 300));

    // ── 4: live ────────────────────────────────────────────────────────
    R.test('a live write in the area reads its loop again', async () => {});
    const before = (await queries(page)).filter((q) => q.includes('PO_STAGES')).length;
    await page.evaluate((co) => window.__EMIT__('silo_today_events', { company_entity_id: co, table_name: 'po_headers',
      area_key: 'purchasing', op: 'update', row_count: 1, by_person: true }), CO.id);
    await page.waitForFunction((n) => (window.__QUERIES__ || []).filter((x) => x.table === 'rpc:chat_run_readonly_query'
      && String(x.args.query).includes('PO_STAGES')).length > n, before, { timeout: 6000 });
    R.ok('a write on a watched table of the area re-read the loop', true);

    // ── 5: scope, failure ──────────────────────────────────────────────
    R.test('loop queries are scoped, and a loop that cannot be read says so', async () => {});
    const loopQs = (await queries(page)).filter((q) => /PO_|AP_|SHIPPED_/.test(q));
    R.ok('every loop query names the active company', loopQs.length > 0
      && loopQs.every((q) => q.includes(`'${CO.id}'::uuid`) && !q.includes('{{company}}')));
    R.ok('the shipped row a workspace overrides is never run', !loopQs.some((q) => q.includes('SHIPPED_')));
    await press(page, '.tc-back');
    await page.waitForFunction(() => !document.querySelector('[data-area-focus]'));
    R.ok('back to what needs you', true);
    await press(page, '.tr-ring [data-area="ap"]');
    await page.waitForFunction(() => !!document.querySelector('.ts-area .tc-empty--bad, .ts-loop'), null, { timeout: 6000 });
    R.eq(await text(page, '.ts-area .tc-empty--bad'), 'Money owed could not be read.', 'never drawn as an empty loop');

    R.test('the stages answering and the records not is said, never drawn as nothing to do', async () => {});
    await press(page, '.tc-back');
    await press(page, '.tr-ring [data-area="purchasing"]');
    await page.waitForFunction(() => !!document.querySelector('.ts-loop'), null, { timeout: 8000 });
    await page.evaluate(() => { window.__ITEMS_FAIL__ = true; return window.SiloToday.refresh(); });
    await page.waitForFunction(() => /could not be read/.test((document.querySelector('.ts-list .ts-none') || {}).textContent || ''), null, { timeout: 9000 });
    R.eq(await page.locator('.ts-area .tc-empty--bad').count(), 0, 'the half that failed does not take the panel down');
    R.eq(await text(page, '.ts-h'), '84 of 202 open are past their date', 'the picture is drawn on the stages alone');
    R.eq(await page.locator('.ts-item').count(), 0, 'and no record is shown as current');
    await page.evaluate(() => { window.__ITEMS_FAIL__ = false; return window.SiloToday.refresh(); });
    await page.waitForFunction(() => document.querySelectorAll('.ts-item').length > 0, null, { timeout: 9000 });

    R.test('a re-read that failed never shows the last read\'s figures as current', async () => {});
    await page.evaluate(() => { window.__STAGES_FAIL__ = true; return window.SiloToday.refresh(); });
    await page.waitForFunction(() => /last figures read/.test((document.querySelector('.ts-area .tc-quiet') || {}).textContent || ''), null, { timeout: 9000 });
    R.ok('the panel keeps what it last read, and says so', await page.locator('.ts-st').count() > 0);
    await page.evaluate(() => { window.__STAGES_FAIL__ = false; return window.SiloToday.refresh(); });
    await page.waitForFunction(() => !document.querySelector('.ts-area .tc-quiet'), null, { timeout: 9000 });

    // ── 6: no loop; phones ─────────────────────────────────────────────
    R.test('an area with no loop behaves as before', async () => {});
    await press(page, '.tc-back');
    await press(page, '.tr-ring [data-area="returns"]');
    await page.waitForFunction(() => !!document.querySelector('[data-area-focus="returns"]'));
    R.eq(await page.locator('.ts-area').count(), 0);
    R.eq(await text(page, '[data-area-focus="returns"] .tc-headline'), 'Nothing watches Returns yet.');

    R.test('on a wide screen the strip keeps its size: labels read at text size, none cut off', async () => {});
    await page.setViewportSize({ width: 2576, height: 1400 });
    await page.waitForTimeout(150);
    await press(page, '[data-area-focus] .tc-back');
    await press(page, '.tr-ring [data-area="purchasing"]');
    await page.waitForFunction(() => !!document.querySelector('.ts-loop--strip .ts-l'));
    await page.waitForTimeout(400);
    if (process.env.TODAY_STAGES_SHOTS) await page.screenshot({ path: require('path').join(process.env.TODAY_STAGES_SHOTS, 'stages-wide.png') });
    const wide = await page.evaluate(() => {
      const s = document.querySelector('.ts-loop--strip').getBoundingClientRect();
      const ls = [...document.querySelectorAll('.ts-loop--strip .ts-l, .ts-loop--strip .ts-s')].map((t) => t.getBoundingClientRect());
      const nums = [...document.querySelectorAll('.ts-loop--strip .ts-dot')].map((c) => c.getBoundingClientRect().height);
      const rings = [...document.querySelectorAll('.ts-loop--strip .ts-dot, .ts-loop--strip .ts-late')].map((c) => c.getBoundingClientRect());
      const hit = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
      // a ring's box leaves out its stroke, so a label must clear it by 2px
      const near = (a, b) => a.left < b.right + 2 && b.left < a.right + 2 && a.top < b.bottom + 2 && b.top < a.bottom + 2;
      const crossRing = ls.filter((t) => rings.some((c) => near(t, c))).length;
      let crossText = 0;
      ls.forEach((a, i) => ls.forEach((b, j) => { if (i < j && hit(a, b)) crossText++; }));
      return { crossRing, crossText, tallest: Math.max(...ls.map((r) => r.height)), out: ls.filter((r) => r.left < s.left - 1 || r.right > s.right + 1).length,
        dot: Math.max(...nums) };
    });
    R.ok('label text stays text-sized (≤ 22px tall)', wide.tallest <= 22, JSON.stringify(wide));
    R.eq(wide.out, 0, 'no label runs past the drawing');
    R.eq(wide.crossRing, 0, 'no label crosses a stage ring');
    R.eq(wide.crossText, 0, 'no two labels collide');
    R.ok('a stage circle stays under 60px', wide.dot <= 60, JSON.stringify(wide));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(150);

    R.test('on a phone the loop is a stepper and nothing overflows', async () => {});
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    await press(page, '[data-area-focus] .tc-back');
    await press(page, '.tr-list [data-area="purchasing"]');
    await page.waitForFunction(() => !!document.querySelector('.ts-loop'));
    await page.waitForTimeout(150);
    R.ok('the stages stack', await page.locator('.ts-loop--v').count() === 1);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    R.ok('no horizontal overflow at 390px', over <= 1, String(over));
  } catch (err) {
    R.ok('suite ran without throwing', false, err && err.stack);
  } finally {
    await suite.close();
  }
  const out = R.summary();
  process.exit(out.fail ? 1 : 0);
})();
