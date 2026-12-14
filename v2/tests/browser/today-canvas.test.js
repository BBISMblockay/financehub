/* /v2/today.html — the canvas, with the real page and the real renderer.
 *
 * Blake, 2026-12-13: "Be generative", "just cause silo has status on item etc
 * doesn't make it the Bible for reality", "Just want agent and human working
 * together moving things forward". So what this suite holds is that nothing
 * on the page is written story by story, and that nothing moves without a
 * press:
 *
 *   1. the lead is the biggest stake in dollars; a check with no stake ranks
 *      after every check with one
 *   2. the picture comes from the SHAPE of the answer; an answer of no known
 *      shape is still drawn, as a table
 *   3. a record a story names gets its card from its type's own query, with
 *      the keys quoted safely; a status a record CLAIMS is drawn as a claim
 *   4. a check that broke its contract, failed, or came back truncated is
 *      COUNTED, never silently dropped, and a page that read nothing never
 *      says nothing needs you
 *   5. "Leave it" quiets a story only while its watch value holds; once it
 *      moves the story comes back saying so
 *   6. In motion: SILO offers what the records' own capabilities allow,
 *      prepares a draft on a press, asks when it needs an answer, runs only on
 *      Approve, then watches the outcome
 *   7. every query reaches the database scoped to the active company, hostile
 *      text renders as text, links are SILO's own pages, images are https
 *   8. the launch listing match keeps its two rules: ties are never confirmed,
 *      and a press capped at N says N
 *   9. no horizontal overflow at 390px, and the canvas is indented like the
 *      page title
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS.
 */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('today-canvas');

const MUTATIONS = {
  // Ranked by slot alone: the lead stops being what is most at stake.
  norank: ['/today-canvas.js', '      if (sa !== null && sb !== null && sa !== sb) return sb - sa;\n      if (sa !== null && sb === null) return -1;\n      if (sa === null && sb !== null) return 1;\n', ''],
  noscope: ['/today-canvas.js', "return String(query).split('{{company}}').join(companyLiteral());",
    'companyLiteral(); return String(query);'],
  // A record's name is typed by a person; unquoted it is SQL.
  keysraw: ['/today-canvas.js', `.split("'").join("''")`, ''],
  drawanyway: ['/today-canvas.js', '        if (!keeps(rows)) { entry.broken = true; return; }', ''],
  silentbroken: ['/today-canvas.js', "    if (broke) rest.appendChild(el('div', 'tc-quiet bcn-mono', broke + (broke === 1 ? ' check' : ' checks') + ' could not be read",
    "    if (false) rest.appendChild(el('div', 'tc-quiet bcn-mono', broke + (broke === 1 ? ' check' : ' checks') + ' could not be read"],
  // ── the business loop and the banners (PR 2) ──
  // Small problems drawn as big as large ones.
  smalldrawn: ['/today-loop.js', 'var drawn = all.filter(function (a) { return a.unknown || a.stake >= SMALL; });', 'var drawn = all;'],
  // A story with no dollar figure called small, so its area vanishes.
  unknownsmall: ['/today-loop.js', 'var drawn = all.filter(function (a) { return a.unknown || a.stake >= SMALL; });',
    'var drawn = all.filter(function (a) { return a.stake >= SMALL; });',
    'var quiet = all.filter(function (a) { return !(a.unknown || a.stake >= SMALL); });',
    'var quiet = all.filter(function (a) { return !(a.stake >= SMALL); });'],
  nowire: ['/today-loop.js', '          wires.push({ a: list[p], b: list[q], rec: list[p].rec });', ''],
  // A hand-off drawn between any two areas, whether or not they share a record.
  wireimagined: ['/today-loop.js', '          if (list[p].area === list[q].area) continue;', '          if (false) continue;',
    "          var k = r.type + '|' + r.key;", "          var k = 'any';"],
  // Areas rebuilt each read: nothing can travel, it all reappears.
  reattach: ['/today-loop.js', '    var keep = {};\n    m.all.forEach(function (a) { keep[a.key] = true; });',
    '    var keep = {};\n    while (L.layerA.firstChild) L.layerA.removeChild(L.layerA.firstChild);\n    m.all.forEach(function (a) { keep[a.key] = true; });'],
  stalespot: ['/today-loop.js', 'g.__born = false; g.style.transform = g.__to;', "g.__born = false; g.style.transform = 'translate(500px,280px)';"],
  nofocusfilter: ['/today-canvas.js', '      shown = list.filter(function (e) { return areaOf(e) === S.focus; });',
    '      shown = list;'],
  nobanner: ['/today-loop.js', '    if (!B.host || !result.events.length) return;', '    return;'],
  // A check that failed announced as having gone quiet.
  failgone: ['/today-loop.js', '        if (k in now || failedKeys[k]) return;', '        if (k in now) return;'],
  // The answer itself remembered in the browser, readable after sign-out.
  // Zoomed into a loop, but another loop's story still leads the page.
  focuslead: ['/today-canvas.js', '        var lead = shown[0];', '        var lead = list[0];'],
  // ── one screen (Blake: "not a scrolling page … things morph into view") ──
  // The canvas allowed to run past the window: the page scrolls again.
  scrollpage: ['/today-canvas.css', '  .tc-stage > .tc-map { flex: 1; min-height: 0; margin: 0; grid-template-rows: minmax(0, 1fr) auto; }', '',
    '  .tc-map-svg { aspect-ratio: auto; height: 100%; }', ''],
  // Every story stacked below the business again.
  allstories: ['/today-canvas.js', '        head.appendChild(rail(shown, null));',
    "        head.appendChild(rail(shown, null)); shown.forEach(function (e) { rest.appendChild(story(e, false)); });"],
  // A story's dot on the loop does nothing.
  dotnoopen: ['/today-loop.js', "      if (dot && L.onOpen) { L.onOpen(dot.getAttribute('data-check')); return; }", ''],
  // A banner that cannot bring its story into view.
  bannernoopen: ['/today-loop.js', '    if (L.onOpen) { L.onOpen(checkKey); return; }', ''],
  // Every story small: the loop hidden and the quiet line with it.
  quiethidden: ['/today-loop.js', '    L.host.hidden = !m.all.length;', '    L.host.hidden = !m.drawn.length;'],
  // ── the whole business (Blake: "biz has more than 4 loops") ──
  // Only areas with a story drawn: the loop shrinks back to what is wrong.
  calmhidden: ['/today-loop.js', '    m.all.forEach(function (a) {\n      var g = areaNode(a);', '    m.drawn.concat(m.quiet).forEach(function (a) {\n      var g = areaNode(a);'],
  // An area nothing watches drawn as clear.
  blindclear: ['/today-loop.js', "kind: !w.checks ? (w.figure ? 'live' : 'blind') : ", 'kind: '],
  // An area whose checks failed drawn as clear.
  failedclear: ['/today-loop.js', "w.failed ? 'unread' : ", ''],
  // Zooming into an area with no story bounces straight back out.
  // A story a person left counted as clear.
  leftclear: ['/today-canvas.js', '      else if (e.rows.length) { var d = decisionState(e); if (d && d.holds) w.left++; }', ''],
  // The all-clear line said over a pressed area that is not clear.
  focusgeneric: ['/today-canvas.js', '    } else if (S.focus && !shown.length) {', '    } else if (S.focus && !shown.length && list.length) {'],
  // ── live (Blake: "not a stale canvas all day") ──
  livenosub: ['/today-canvas.js', '    await refresh();\n    subscribeLive();', '    await refresh();'],
  liveclaimslive: ['/today-canvas.js', "          S.live = status === 'SUBSCRIBED';", '          S.live = true;'],
  liveanycompany: ['/today-canvas.js', "          filter: 'company_entity_id=eq.' + S.company.id }", '          }',
    '    if (!ev || String(ev.company_entity_id) !== String(S.company.id)) return;', '    if (!ev) return;'],
  liveunknown: ['/today-canvas.js', '    if (!src || !(n > 0)) return;', "    if (!(n > 0)) return; src = src || { noun: ev.table_name, nouns: ev.table_name, area_key: null };"],
  livelost: ['/today-canvas.js', '    cur.n += n;', '    cur.n = n;'],
  liverunall: ['/today-canvas.js', '    var list = S.checks.filter(function (c) { return areas[c.area_key]; });', '    var list = S.checks.slice();'],
  calmzoomends: ['/today-canvas.js', '      if (!shown.length && !pending && !isArea(S.focus)) {', '      if (!shown.length && !pending) {'],
  // A hand-off whose record has no card drawn as an unnamed line.
  wirenolabel: ['/today-loop.js', '      var name = L.nameOf(w.rec) || w.rec.key;', '      var name = L.nameOf(w.rec);'],
  // The loop's own display rule beating [hidden]: an empty box on the page.
  hiddenbeaten: ['/today-canvas.css', '.tc-map[hidden], .tc-map-stage[hidden] { display: none; }', ''],
  // A partial read ends the zoom before the loop's own story has landed.
  focuspartial: ['/today-canvas.js', '      if (!shown.length && !pending && !isArea(S.focus)) {', '      if (!shown.length && !isArea(S.focus)) {'],
  // The page ends the zoom but the loop is left zoomed in.
  focusdesync: ['/today-canvas.js', '        if (LOOP()) LOOP().setFocus(null);', ''],
  // An open story swapped out for the business while a re-read lands.
  storyflicker: ['/today-canvas.js', "    if (S.view && pending && stage.classList.contains('tc-stage--story')", "    if (false && S.view && pending && stage.classList.contains('tc-stage--story')"],
  seenraw: ['/today-loop.js', '    stories.forEach(function (s) { now[s.check.check_key] = digest(s.rows[0].watch); });',
    '    stories.forEach(function (s) { now[s.check.check_key] = String(s.rows[0].watch); });'],
  fullpage: ['/today-canvas.js', "    if (r.data.length >= 1000) throw new Error('Check returned a full page');", ''],
  innerhtml: ['/today-canvas.js', "    if (!lead) art.appendChild(el('h3', 'tc-h', row.headline));",
    "    if (!lead) { var hh = el('h3', 'tc-h'); hh.innerHTML = row.headline; art.appendChild(hh); }"],
  imgloose: ['/today-canvas.js', "typeof c.image_url === 'string' && IMG_OK.test(c.image_url)", "typeof c.image_url === 'string'"],
  // A status is a claim. Drawn like a fact, it is the "Bible for reality".
  claimsolid: ['/today-canvas.js', "x.tone === 'claim' || ", ''],
  decisionforever: ['/today-canvas.js', '    return { mark: m, holds: m.watch_value === now };', '    return { mark: m, holds: true };'],
  noreopen: ['/today-canvas.js', "    if (d && !d.holds) art.appendChild(el('div', 'tc-reopened',", "    if (false) art.appendChild(el('div', 'tc-reopened',"],
  hrefloose: ['/today-canvas.js', "    return typeof href === 'string' && HREF_OK.test(href) && href.indexOf('..') < 0;",
    "    return typeof href === 'string';"],
  // A draft that runs itself: agent without the human.
  skipapprove: ['/today-canvas.js', "        d.state = 'ready';\n        d.action = r.out.action;",
    "        d.state = 'ready';\n        d.action = r.out.action;\n        setTimeout(function () { approve(offer); }, 0);"],
  nowatch: ['/today-canvas.js', "      await mark(offer.entry, 'watch', (d.action.title || verb(offer.cap)) + ' · ' + (offer.rec.label || offer.rec.key), d.action.id);", ''],
  falseallclear: ['/today-canvas.js', '      } else if (broke && broke === all.length) {', '      } else if (false) {'],
  tieconfirmed: ['/today-canvas.js', "    var ready = entry.rows.filter(function (r) { return !(Number(r.others) > 0) && !!r.readiness_id && !!r.right_label; });",
    "    var ready = entry.rows.filter(function (r) { return !!r.readiness_id && !!r.right_label; });"],
  capsaysall: ['/today-canvas.js', "        : ready.length > MATCH_CAP ? 'Confirm the first ' + MATCH_CAP : 'Confirm all ' + ready.length);",
    "        : 'Confirm all ' + ready.length);"],
  nohero: ['/today-canvas.js', "        if (hero) {\n          var hi = el('img', 'tc-hero');", "        if (false) {\n          var hi = el('img', 'tc-hero');"],
  watchfailsaction: ['/today-canvas.js', "      d.watchError = 'Done, but SILO could not start watching the outcome.';",
    "      d.state = 'failed'; d.error = 'watch'; d.watchError = 'x';"],
  noreread: ['/today-canvas.js', "    delete S.cards[offer.rec.type + '|' + offer.rec.key];\n    await refresh();\n  }", "  }"],
  nochoices: ['/today-canvas.js', "      if (!r.ok && r.out && Array.isArray(r.out.choices) && r.out.choices.length) {", "      if (false) {"],
  flushleft: ['/today-canvas.css', '  padding: 18px clamp(18px, 3.4vw, 46px) 90px;', '  padding: 18px 0 90px;'],
};
const MUT = process.env.TODAY_CANVAS_MUTATION || '';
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

const q = (marker) => `select '${marker}' as m from t where company_entity_id = {{company}}`;
const CHECKS = [
  { check_key: 'stock.runway', area_key: 'stock', title: 'Stock', slot: 10, origin: 'shipped', active: true, query: q('RUNWAY') },
  { check_key: 'launch.match', area_key: 'launches', title: 'Launches', slot: 20, origin: 'shipped', active: true, query: q('MATCH') },
  { check_key: 'marketing.depth', area_key: 'marketing', title: 'Marketing', slot: 30, origin: 'shipped', active: true, query: q('DEPTH') },
  { check_key: 'sales.pace', area_key: 'sales', title: 'Sales', slot: 5, origin: 'shipped', active: true, query: q('PACE') },
  { check_key: 'money.bills', area_key: 'ap', title: 'Bills', slot: 50, origin: 'shipped', active: true, query: q('BILLS') },
  { check_key: 'odd.shape', area_key: 'ops', title: 'Ops', slot: 60, origin: 'silo', active: true, query: q('ODD') },
  { check_key: 'bad.contract', area_key: 'ops', title: 'Broken', slot: 70, origin: 'silo', active: true, query: q('BROKEN') },
  { check_key: 'bad.fails', area_key: 'ops', title: 'Fails', slot: 80, origin: 'silo', active: true, query: q('FAILS') },
  { check_key: 'bad.full', area_key: 'ops', title: 'Full', slot: 90, origin: 'silo', active: true, query: q('FULLPAGE') },
  { check_key: 'launch.tiny', area_key: 'launches', title: 'Launch extras', slot: 95, origin: 'silo', active: true, query: q('TINY') },
];
// Ops has no area row, so it is filed under Other; Launches holds only a
// $900 story, so it is drawn small and named in the quiet line.
const AREAS = [
  { area_key: 'stock', label: 'Stock and inventory', slot: 20, open_href: '/v2/inventory-overview.html', active: true },
  { area_key: 'marketing', label: 'Marketing and ads', slot: 50, open_href: '/v2/marketing-overview.html', active: true },
  { area_key: 'sales', label: 'Sales and orders', slot: 40, open_href: '/v2/bi-sales-overview.html', active: true },
  { area_key: 'ap', label: 'Money owed', slot: 70, open_href: '/v2/request_manager.html', active: true },
  { area_key: 'launches', label: 'Launches', slot: 10, open_href: 'https://evil.example/', active: true },
  // No check is filed here: on the loop, it reads as not watched yet.
  { area_key: 'purchasing', label: 'Purchasing and orders', slot: 30, open_href: '/v2/po-report.html', active: true },
];
const TYPES = [
  { record_type: 'product', company_entity_id: null, label: 'Product', target_table: null, active: true,
    card_query: "select 'CARD_PRODUCT' as m from p where c = {{company}} and k = any({{keys}})" },
  { record_type: 'po', company_entity_id: null, label: 'Purchase order', target_table: 'po_headers', active: true,
    card_query: "select 'CARD_PO' as m from p where c = {{company}} and k = any({{keys}})" },
];
const CAPS = [
  { capability: 'set_po_status', noun: 'purchase order', target_table: 'po_headers', record_write: { ask: 'Move to' }, active: true },
  { capability: 'send_po_email', noun: 'purchase order', target_table: 'po_headers', record_write: null, active: true },
  { capability: 'set_task_stage', noun: 'task', target_table: 'launch_tasks', record_write: { ask: 'Move to' }, active: true },
];
const IMG = 'https://cdn.example.com/backpack.jpg';

// Fixture functions are SERIALISED into the page, so they close over nothing:
// every value they return is written inline.
const ANSWERS = (args) => {
  const s = String((args && args.query) || '');
  const head = (o) => Object.assign({ stake_usd: null, stake_label: null, forecast: null, as_of: new Date().toISOString(),
    records: [], watch: 'w', open_href: null }, o);
  if (s.includes('RUNWAY')) {
    return [0, 1, 2, 3, 4, 5].map((i) => head({
      headline: 'Taylor Backpack has 43 left and runs out in 3 days.',
      stake_usd: 81967, stake_label: '~$2,928 a day of sales', forecast: 'If nothing changes it is out by Dec 16.',
      records: [{ type: 'product', key: 'Taylor Backpack' }, { type: 'po', key: "O'Brien-K3" }, { type: 'nope', key: 'x' }],
      // Once the card has run (third call to the action runner) the story
      // reads differently -- which is what the outcome watch must notice.
      watch: ((window.__EDGE_CALLS__ || []).length >= 3 ? '40' : '43'), open_href: '/v2/inventory.html?q=Taylor',
      day: '2026-12-0' + (i + 1), units: 10 + i, stock_left: 43, out_on: '2026-12-16', arrival_label: "O'Brien-K3 says Shipped · was due Nov 16",
    }));
  }
  if (s.includes('DEPTH')) {
    return [0, 1, 2].map((i) => head({
      headline: 'Discounts ran 18.5% of gross this week against 15.6% last year.',
      records: [{ type: 'vendor', key: 'Only here' }],
      stake_usd: 75442, stake_label: '$75,442 over 30 days', watch: '18.5', open_href: 'https://evil.example/x',
      day: '2026-12-0' + (i + 1), pct: 18 + i, last_year_pct: 15,
    }));
  }
  if (s.includes('PACE')) {
    return [0, 1, 2].map((i) => head({
      headline: 'Online sales are 20% behind last year this week.', watch: '-20', open_href: '/v2/../secret.html',
      day: '2026-12-0' + (i + 1), value: 100 + i, last_year: 130,
    }));
  }
  if (s.includes('BILLS')) {
    return [head({ headline: '$457,263 of bills fall due in the next two weeks.', watch: '457263',
      day: '2026-12-16', amount: 95184 })];
  }
  if (s.includes('ODD')) {
    return [head({ headline: '<img src=x onerror="window.__PWNED__=1">', watch: 'o', region: 'West', count: 3,
      records: [{ type: 'po', key: "O'Brien-K3" }, { type: 'vendor', key: 'Only here' }] })];
  }
  if (s.includes('TINY')) {
    return [head({ headline: 'Two launch extras have no listing.', stake_usd: 900, stake_label: '$900', watch: '2',
      records: [{ type: 'vendor', key: 'Only here' }] })];
  }
  if (s.includes('BROKEN')) return [{ day: '2026-12-01', value: 1 }];
  if (s.includes('FAILS')) return { __error: { message: 'relation does not exist' } };
  if (s.includes('FULLPAGE')) return Array.from({ length: 1000 }, () => head({ headline: 'Truncated', watch: 't' }));
  if (s.includes('MATCH')) return [];
  if (s.includes('CARD_PRODUCT')) {
    return [{ key: 'Taylor Backpack', name: 'Taylor Glove Leather Backpack', image_url: 'https://cdn.example.com/backpack.jpg',
      facts: [{ text: '43 on hand', tone: null }, { text: '~21 a day', tone: 'neg' }], as_of: null, open_href: null }];
  }
  if (s.includes('CARD_PO')) {
    return [{ key: "O'Brien-K3", name: "O'Brien-K3", image_url: 'javascript:alert(1)',
      facts: (window.__EDGE_CALLS__ || []).length >= 3
        ? [{ text: 'says Received', tone: null }]
        : [{ text: 'says Shipped · unconfirmed', tone: 'claim' }, { text: '27 days late', tone: 'neg' }], as_of: null, open_href: null }];
  }
  return [];
};
// Every check broken: the page must not read as an all-clear.
const ALL_BAD = () => ({ __error: { message: 'permission denied' } });

const MARKS = [
  // Left while bills read 457263 -- they still do, so the story stays quiet.
  { id: 'm1', check_key: 'money.bills', kind: 'decision', watch_value: '457263', note: 'Bills are scheduled',
    action_id: null, created_by: USER, created_at: new Date(Date.now() - 3600e3).toISOString(), cleared_at: null, company_entity_id: CO.id },
  // Left at -15; it is -20 now, so it comes back saying so.
  { id: 'm2', check_key: 'sales.pace', kind: 'decision', watch_value: '-15', note: 'Pace is fine',
    action_id: null, created_by: 'someone-else', created_at: new Date(Date.now() - 86400e3).toISOString(), cleared_at: null, company_entity_id: CO.id },
];

const TABLES = {
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }],
  silo_today_checks: CHECKS,
  silo_record_types: TYPES,
  silo_action_capabilities: CAPS,
  silo_today_marks: MARKS,
  silo_board_areas: AREAS,
  silo_today_event_sources: [
    { table_name: 'payment_requests', area_key: 'ap', noun: 'payment request', nouns: 'payment requests', active: true },
    { table_name: 'shopify_orders', area_key: 'sales', noun: 'order', nouns: 'orders', active: true },
  ],
};

const EDGE = {
  'silo-action-run': [
    { body: { ok: true, capability: 'set_po_status', needs_input: [{ key: 'value', kind: 'choice', question: 'Move to ...?',
      choices: [{ value: 'Received', label: 'Received' }, { value: 'Closed', label: 'Closed' }] }] } },
    { body: { ok: true, action: { id: 'act-1', title: "Move to Received: O'Brien-K3" } } },
    { body: { ok: true, status: 'done', message: "O'Brien-K3 is now Received" } },
  ],
};

const READY = () => {
  const c = document.querySelector('[data-clock]');
  return !!c && /^Read /.test(c.textContent) && !document.querySelector('.tc-live--busy');
};
const text = (page, sel) => page.$eval(sel, (e) => e.textContent.trim());
const order = (page) => page.$$eval('.tc-rail .tc-chip', (ns) => ns.map((n) => n.dataset.open));
// One screen: a story is brought into the stage by its own button.
const openS = async (page, key) => {
  await page.click('.tc-chip[data-open="' + key + '"]');
  await page.waitForFunction((k) => !!document.querySelector('.tc-story[data-check="' + k + '"]'), key);
};
const home = async (page) => {
  if (await page.locator('.tc-back').count()) await page.click('.tc-back');
  await page.waitForFunction(() => !document.querySelector('.tc-stage--story'));
};
const queries = (page) => page.evaluate(() => (window.__QUERIES__ || [])
  .filter((x) => x.table === 'rpc:chat_run_readonly_query').map((x) => x.args.query));

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform });
  try {
    const page = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS }, edge: EDGE });
    await page.waitForFunction(() => !!document.querySelector('.tc-rec-img'), null, { timeout: 8000 }).catch(() => {});

    // ── 1: biggest stake leads ─────────────────────────────────────────
    R.test('the lead is the biggest stake, and a check with none ranks after', async () => {});
    const ord = await order(page);
    R.eq(ord[0], 'stock.runway', 'the biggest stake in dollars leads');
    R.eq(ord[1], 'marketing.depth', 'the next stake is next, ahead of a lower slot with no stake');
    R.ok('a check with no stake comes after every check that has one', ord.indexOf('sales.pace') > ord.indexOf('marketing.depth'));
    R.eq(await text(page, '.tc-headline'), 'Taylor Backpack has 43 left and runs out in 3 days.', 'its headline is the page headline');
    R.eq(await page.getAttribute('.tc-headline', 'data-open'), 'stock.runway', 'the headline opens its own story');
    // The mockup's top: the headline with the picture of what it names beside
    // it, said once -- the lead card below carries the evidence, not a copy.
    R.eq(await page.getAttribute('.tc-top .tc-hero', 'src'), 'https://cdn.example.com/backpack.jpg',
      'the lead names a product SILO has a picture of, so the picture sits beside the headline');
    R.eq(await page.locator('.tc-story').count(), 0, 'one screen: no story is stacked below the business');
    const fits = await page.evaluate(() => document.scrollingElement.scrollHeight - window.innerHeight);
    R.ok('the business fits the window: nothing to scroll', fits <= 1, String(fits));
    // A short window: the loop gives up height, the page never scrolls.
    await page.setViewportSize({ width: 1440, height: 640 });
    await page.waitForTimeout(150);
    const fitsShort = await page.evaluate(() => document.scrollingElement.scrollHeight - window.innerHeight);
    R.ok('a 640px-tall window still has nothing to scroll', fitsShort <= 1, String(fitsShort));
    // And nothing is simply cut off below the window instead.
    const lowest = await page.evaluate(() => Math.max(...['.tc-map', '.tc-map-svg', '.tc-stage-rest', '.tc-pane']
      .map((q) => document.querySelector(q)).filter(Boolean).map((n) => n.getBoundingClientRect().bottom)));
    R.ok('the loop and everything under it end inside the window', lowest <= 641, String(lowest));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(100);

    // ── 2: picture by shape ────────────────────────────────────────────
    R.test('the picture comes from the shape of the answer', async () => {});
    await openS(page, 'marketing.depth');
    R.ok('depth drawn as two lines', await page.locator('[data-check="marketing.depth"] svg.tc-viz polyline').count() === 2);
    R.eq(await page.locator('[data-check="marketing.depth"] .tc-open').count(), 0, 'another site never becomes a link');
    R.ok('one story at a time: the business makes way for it', await page.locator('.tc-story').count() === 1
      && await page.locator('.tc-map').isHidden());
    await openS(page, 'odd.shape');
    R.ok('an unknown shape is still drawn, as a table', await page.locator('[data-check="odd.shape"] table.tc-table').count() === 1);
    R.has(await text(page, '[data-check="odd.shape"] .tc-h'), '<img', 'a hostile headline reads as the text it is');
    await openS(page, 'stock.runway');
    R.ok('runway drawn as a picture', await page.locator('[data-check="stock.runway"] svg.tc-viz .tc-drain').count() === 1);
    const fitsStory = await page.evaluate(() => document.scrollingElement.scrollHeight - window.innerHeight);
    R.ok('a story fits the window too', fitsStory <= 1, String(fitsStory));

    // ── 3: record cards ────────────────────────────────────────────────
    R.test('a record a story names gets its own card', async () => {});
    const cardQs = (await queries(page)).filter((s) => s.includes('CARD_'));
    R.eq(cardQs.length, 2, 'one card query per record type, none for a type nobody declared');
    const poQ = cardQs.find((s) => s.includes('CARD_PO')) || '';
    R.has(poQ, "array['O''Brien-K3']::text[]", "a record's name is quoted, its own quote doubled");
    R.ok('the placeholder is gone', !poQ.includes('{{keys}}') && !poQ.includes('{{company}}'));
    R.eq(await page.getAttribute('[data-check="stock.runway"] .tc-rec-img', 'src'), IMG, 'the product photo is drawn');
    R.eq(await page.locator('.tc-rec-img[src^="javascript"]').count(), 0, 'a non-https image never becomes an image');
    R.ok('a card with no usable picture has a glyph instead', await page.locator('[data-check="stock.runway"] .tc-rec-glyph').count() >= 1);
    R.has(await text(page, '[data-check="stock.runway"] .tc-fact--claim'), 'says Shipped',
      'a status the record claims is drawn as a claim, not a fact');

    // ── 4: counted, not dropped ────────────────────────────────────────
    R.test('a broken, failed or truncated check is counted', async () => {});
    const quiet = (await page.$$eval('.tc-quiet', (ns) => ns.map((n) => n.textContent))).join(' | ');
    R.has(quiet, '3 checks could not be read', 'contract broken + query failed + full page = 3');
    R.ok('a truncated answer is never drawn', await page.locator('[data-check="bad.full"]').count() === 0);
    R.has(await text(page, '[data-clock]'), '3 could not be read');

    // ── 5: decisions ───────────────────────────────────────────────────
    R.test('a decision quiets a story only while its watch holds', async () => {});
    R.eq(await page.locator('[data-open="money.bills"]').count(), 0, 'left, and nothing moved: quiet');
    R.has(quiet, '1 story is left until it moves');
    await openS(page, 'sales.pace');
    R.has(await text(page, '[data-check="sales.pace"] .tc-reopened'), 'Reopened', 'left, but it moved: back, saying so');
    R.eq(await page.locator('[data-check="sales.pace"] .tc-open').count(), 0, 'a path that climbs out of /v2/ never becomes a link');
    await openS(page, 'stock.runway');

    // ── 7: scope, text, links ──────────────────────────────────────────
    R.test('every query is scoped, hostile text is text, links are our own', async () => {});
    const all = await queries(page);
    R.ok('every query names the active company', all.length > 0 && all.every((s) => s.includes(`'${CO.id}'::uuid`) && !s.includes('{{company}}')));
    R.ok('a hostile headline renders as text', await page.evaluate(() => !window.__PWNED__
      && !document.querySelector('.tc-story img[onerror]')));
    R.eq(await page.getAttribute('[data-check="stock.runway"] .tc-open', 'href'), '/v2/inventory.html?q=Taylor', 'our own page links');
    await home(page);

    // ── 10: the business loop ──────────────────────────────────────────
    R.test('the loop draws the whole business, stories sized by stake', async () => {});
    const areas = await page.$$eval('[data-area]:not([data-leaving])', (ns) => ns.map((n) => n.getAttribute('data-area') + ':' + n.getAttribute('data-kind')));
    R.ok('stock, marketing and Other are stories on the loop', ['stock:story', 'marketing:story', '_other:story'].every((k) => areas.includes(k)), JSON.stringify(areas));
    R.ok('an area whose stories state no dollar figure is still a story', areas.includes('sales:story'), JSON.stringify(areas));
    R.ok('an area holding only $900 is drawn small, not by its stake', areas.includes('launches:small')
      && await page.$eval('[data-area="launches"] .tc-area-ring', (c) => +c.getAttribute('r')) <= 30, JSON.stringify(areas));
    R.ok('an area whose only story was left reads left, never clear', areas.includes('ap:left'), JSON.stringify(areas));
    R.ok('an area no check watches is on the loop, as not watched yet', areas.includes('purchasing:blind'), JSON.stringify(areas));
    R.eq(areas.length, 7, 'every area once, and Other');
    R.has(await text(page, '.tc-map-side'), 'Under $2,500: Launches $900', 'the small story is named in the quiet line');
    const radii = await page.evaluate(() => ({
      stock: +document.querySelector('[data-area="stock"] .tc-area-ring').getAttribute('r'),
      sales: +document.querySelector('[data-area="sales"] .tc-area-ring').getAttribute('r') }));
    R.ok('the biggest stake draws biggest', radii.stock > radii.sales, JSON.stringify(radii));
    R.eq(await page.locator('.tc-wire').count(), 2, 'two hand-offs: the two records drawn areas share, and no more');
    R.has(await text(page, '.tc-map-wires'), "O'Brien-K3", 'labelled with the record it is');
    R.has(await text(page, '.tc-map-wires'), 'Only here', 'a record with no card is labelled with its own key');
    R.eq(await text(page, '.tc-hub-v'), '7 loops · 5 need you · 2 shared records');
    await page.waitForTimeout(900);
    const spot = await page.$eval('[data-area="stock"]', (g) => g.style.transform);
    R.ok('the heaviest area has left the hub for its place on the loop', !/500px,\s*280px/.test(spot), spot);
    const before = await page.$('[data-area="stock"]');
    // A focus change redraws the whole page; the loop must keep its nodes.
    await page.evaluate(() => window.SiloTodayLoop.focus(null));
    await page.waitForTimeout(100);
    R.ok('an area kept between draws is the same node, so it can travel',
      await before.evaluate((g) => g.isConnected && !g.getAttribute('data-leaving')));

    R.test('tapping an area zooms into its loop and filters the stories', async () => {});
    await page.dispatchEvent('[data-area="marketing"]', 'click');
    await page.waitForFunction(() => !document.querySelector('.tc-map-back').hidden);
    R.ok('only the zoomed area\'s stories are on the page',
      await page.locator('.tc-chip[data-open="odd.shape"]').count() === 0
      && await page.locator('.tc-chip[data-open="marketing.depth"]').count() === 1);
    R.has(await text(page, '.tc-map-side'), 'Marketing and ads loop');
    R.eq(await text(page, '.tc-headline'), 'Discounts ran 18.5% of gross this week against 15.6% last year.',
      'zoomed in, the loop\'s own biggest story leads the page');
    R.eq(await page.locator('.tc-chip[data-open="stock.runway"]').count(), 0, 'and another loop\'s story is not offered as its lead');
    R.eq(await page.getAttribute('.tc-map-side .tc-open', 'href'), '/v2/marketing-overview.html', 'it opens the page that owns the area');
    await page.click('.tc-map-back');
    await page.waitForFunction(() => document.querySelector('.tc-map-back').hidden);
    R.ok('the whole business comes back', await page.locator('.tc-chip[data-open="odd.shape"]').count() === 1);
    R.test('an area born mid-read lands where the LAST read put it', async () => {});
    await page.evaluate(() => {
      const L = window.SiloTodayLoop;
      const mk = (k, a, st) => ({ check: { check_key: k, area_key: a, title: k }, rows: [{ stake_usd: st, headline: 'h', watch: 'w' }], records: [] });
      const areas = [{ area_key: 'zz1', label: 'Zed one', slot: 1 }, { area_key: 'zz2', label: 'Zed two', slot: 2 }];
      L.draw([mk('x1', 'zz1', 9000)], areas);                       // alone: the hub
      L.draw([mk('x1', 'zz1', 9000), mk('x2', 'zz2', 5000)], areas); // two: its place
    });
    await page.waitForTimeout(200);
    const born = await page.$eval('[data-area="zz1"]', (g) => g.style.transform);
    R.ok('not pinned at the hub by the first read', !/500px,\s*280px/.test(born), born);
    await page.evaluate(() => window.SiloTodayLoop.focus(null));
    await page.waitForFunction(() => !document.querySelector('[data-area="zz1"]:not([data-leaving])'));

    R.test('an area with nothing in it zooms and says what is true of it', async () => {});
    await page.dispatchEvent('[data-area="purchasing"]', 'click');
    await page.waitForFunction(() => !document.querySelector('.tc-map-back').hidden);
    R.has(await text(page, '.tc-map-side'), 'Nothing watches this yet.');
    R.eq(await text(page, '.tc-empty--area'), 'Nothing watches Purchasing and orders yet.', 'the page says the same, and holds');
    R.eq(await page.getAttribute('.tc-map-side .tc-open', 'href'), '/v2/po-report.html');
    await page.dispatchEvent('[data-area="ap"]', 'click');
    await page.waitForFunction(() => /Money owed loop/.test(document.querySelector('.tc-map-side').textContent));
    R.has(await text(page, '.tc-map-side'), '1 story left until it moves · 1 check watching');
    R.eq(await text(page, '.tc-empty--area'), 'What Money owed raised has been left, and has not moved since.');
    await page.click('.tc-map-back');
    await page.waitForFunction(() => document.querySelector('.tc-map-back').hidden);

    R.test('a story\'s dot on the loop brings that story into view', async () => {});
    await page.dispatchEvent('[data-area="marketing"] [data-check="marketing.depth"]', 'click');
    await page.waitForFunction(() => !!document.querySelector('.tc-story[data-check="marketing.depth"]'));
    R.ok('the story morphs into the stage, the loop makes way', await page.locator('.tc-map').isHidden());
    await home(page);
    R.eq(await page.locator('.tc-banner').count(), 0, 'a first visit announces nothing');
    const seen = await page.evaluate(() => localStorage.getItem('silo.today.canvas.seen.v1') || '');
    R.ok('what it remembers between visits is a digest, never the answer', seen.length > 0 && !seen.includes('457263') && !seen.includes('18.5'), seen.slice(0, 120));

    // ── 10d: live ──────────────────────────────────────────────────────
    R.test('what happens in SILO crosses the canvas as it happens', async () => {});
    await page.waitForFunction(() => / · live$/.test(document.querySelector('[data-clock]').textContent));
    const sub = await page.evaluate(() => (window.__CHANNELS__ || []).map((c) => c.subs.map((x) => x.filter))[0][0]);
    R.eq(sub.table, 'silo_today_events', 'it listens to the events table');
    R.eq(sub.filter, `company_entity_id=eq.${CO.id}`, 'and only to its own workspace');
    const billsBefore = (await queries(page)).filter((q) => q.includes("BILLS")).length;
    const runwayBefore = (await queries(page)).filter((q) => q.includes('RUNWAY')).length;
    await page.evaluate((co) => {
      const ev = (t, op, n, person) => window.__EMIT__('silo_today_events',
        { company_entity_id: co, table_name: t, area_key: null, op, row_count: n, by_person: person });
      ev('payment_requests', 'update', 3, false);
      ev('payment_requests', 'update', 4, false);                     // same burst: one banner
      ev('payment_requests', 'insert', 1, true);
      ev('not_a_source', 'insert', 9, false);                          // never announced
      window.__EMIT__('silo_today_events', { company_entity_id: '99999999-9999-9999-9999-999999999999',
        table_name: 'payment_requests', op: 'insert', row_count: 5, by_person: false });
    }, CO.id);
    R.ok('the area it touched pulses on the loop', await page.locator('[data-area="ap"].tc-area-g--ping').count() === 1);
    await page.waitForFunction(() => document.querySelectorAll('.tc-banner--live').length >= 2);
    await page.waitForTimeout(400);
    const live = await page.$$eval('.tc-banner--live', (ns) => ns.map((n) => n.textContent));
    R.eq(live.length, 2, 'one banner per table and writer, the burst coalesced: ' + JSON.stringify(live));
    R.ok('a sync burst is counted whole and named by its area', live.some((t) => t.includes('Money owed') && t.includes('A sync updated 7 payment requests')), JSON.stringify(live));
    R.ok('a person\'s write reads as theirs', live.some((t) => t.includes('1 payment request added')), JSON.stringify(live));
    R.ok('nothing from another workspace or an unknown table', !live.some((t) => /\b5\b|9/.test(t)), JSON.stringify(live));
    await page.waitForFunction((n) => (window.__QUERIES__ || []).filter((x) => x.table === 'rpc:chat_run_readonly_query'
      && String(x.args.query).includes('BILLS')).length > n, billsBefore);
    R.eq((await queries(page)).filter((q) => q.includes('RUNWAY')).length, runwayBefore, 'only the touched area\'s checks re-read');
    await page.click('.tc-banner--live:has-text("A sync updated")');
    await page.waitForFunction(() => !document.querySelector('.tc-map-back').hidden);
    R.has(await text(page, '.tc-map-side'), 'Money owed loop', 'pressing a live banner zooms to its area');
    await page.click('.tc-map-back');
    await page.evaluate(() => document.querySelectorAll('.tc-banner').forEach((b) => b.remove()));

    // ── 6: In motion ───────────────────────────────────────────────────
    R.test('SILO offers what the records allow, and nothing runs without a press', async () => {});
    const offers = await page.$$eval('.tc-card--offer p', (ns) => ns.map((n) => n.textContent));
    R.ok('an offer for each capability on the PO the lead names', offers.includes("Move the purchase order · O'Brien-K3")
      && offers.includes("Send the purchase order · O'Brien-K3"), JSON.stringify(offers));
    R.ok('nothing for a table no record here lives on', !offers.some((o) => /task/.test(o)));
    R.eq(await page.evaluate(() => (window.__EDGE_CALLS__ || []).length), 0, 'nothing called before a press');
    await page.click('.tc-card--offer:has-text("Move the purchase order") button');
    await page.waitForFunction(() => !!document.querySelector('.tc-choices button'));
    let calls = await page.evaluate(() => window.__EDGE_CALLS__);
    R.eq(calls[0].body.mode, 'draft', 'Prepare asks for a DRAFT');
    R.eq(calls[0].body.capability, 'set_po_status');
    R.eq(calls[0].body.target, "O'Brien-K3", 'about the record the story named');
    R.eq(calls[0].headers.apikey, 'fake-anon-key', 'carrying the project key the gateway needs');
    await page.click('.tc-choices button:has-text("Received")');
    await page.waitForFunction(() => !!document.querySelector('.tc-card--ready .bcn-btn--primary'));
    calls = await page.evaluate(() => window.__EDGE_CALLS__);
    R.eq(JSON.stringify(calls[1].body.inputs), '{"value":"Received"}', 'the answer goes back with the draft');
    await page.waitForTimeout(300);
    R.eq(await page.evaluate(() => window.__EDGE_CALLS__.length), 2, 'a prepared card waits for Approve');
    R.has(await text(page, '.tc-card--ready'), 'Nothing changes until you press');
    await page.click('.tc-card--ready .bcn-btn--primary');
    await page.waitForFunction(() => !!document.querySelector('.tc-card--done'));
    calls = await page.evaluate(() => window.__EDGE_CALLS__);
    R.eq(calls[2].body.action_id, 'act-1', 'Approve runs that card and nothing else');
    const watch = await page.evaluate(() => (window.__QUERIES__ || [])
      .filter((x) => x.table === 'silo_today_marks' && x._op === 'insert').map((x) => x.rows));
    R.eq(watch.length, 1, 'once done, SILO watches the outcome');
    R.eq(watch[0].kind, 'watch');
    R.eq(watch[0].watch_value, '43', 'against the value the story read when it acted');
    await page.waitForFunction(() => /it has moved/.test(document.querySelector('[data-motion]').textContent));
    R.has(await text(page, '[data-motion]'), 'Watching · it has moved', 'the outcome is READ after the action, not assumed');
    await openS(page, 'stock.runway');
    R.has(await text(page, '[data-check="stock.runway"] .tc-rec:nth-child(2)'), 'says Received',
      'and the card of the record acted on is read again');
    R.test('a check that moved on a re-read slides in a banner', async () => {});
    await page.waitForFunction(() => !!document.querySelector('.tc-banner--moved'), null, { timeout: 4000 }).catch(() => {});
    R.has(await text(page, '.tc-banners'), 'Taylor Backpack has 43 left', 'the banner carries the new headline');
    R.has(await text(page, '[data-check="stock.runway"] .tc-story-head'), 'Moved', 'and the story is tagged');
    R.has(await text(page, '.tc-chip[data-open="stock.runway"]'), 'Moved', 'and so is its button');
    await home(page);
    await page.click('.tc-banner--moved');
    await page.waitForFunction(() => !!document.querySelector('.tc-story[data-check="stock.runway"]'));
    R.ok('pressing the banner brings its story into view', true);

    R.test('"Leave it" remembers the decision and the story goes quiet', async () => {});
    await openS(page, 'marketing.depth');
    await page.click('[data-check="marketing.depth"] .tc-leave');
    await page.waitForFunction(() => !document.querySelector('[data-check="marketing.depth"]'));
    const dec = await page.evaluate(() => (window.__QUERIES__ || [])
      .filter((x) => x.table === 'silo_today_marks' && x._op === 'insert').map((x) => x.rows).pop());
    R.eq(dec.kind, 'decision');
    R.eq(dec.watch_value, '18.5', 'held against the value it was left at');
    R.eq(dec.company_entity_id, CO.id);
    R.ok('only your own decision offers to bring it back',
      await page.locator('.tc-card--decided:has-text("by a teammate") button').count() === 0
      && await page.locator('.tc-card--decided:has-text("by you") button').count() >= 1);

    // ── 6b: the action ran, so it stays done ──────────────────────────
    R.test('a watch that cannot be saved never turns a done action into "Not done"', async () => {});
    const wf = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS }, edge: {
        'silo-action-run': [
          { body: { ok: true, action: { id: 'act-9', title: 'Send the PO' } } },
          { body: { ok: true, status: 'done', message: 'Sent' } },
        ] } });
    await wf.evaluate(() => { window.__FAIL_WRITES__ = [{ table: 'silo_today_marks', code: '57014', times: 1 }]; });
    await wf.click('.tc-card--offer:has-text("Send the purchase order") button');
    await wf.waitForFunction(() => !!document.querySelector('.tc-card--ready .bcn-btn--primary'));
    await wf.click('.tc-card--ready .bcn-btn--primary');
    await wf.waitForFunction(() => !!document.querySelector('.tc-card--done'));
    R.eq(await wf.locator('.tc-card--failed').count(), 0, 'no "Not done" for an action that ran');
    R.has(await text(wf, '.tc-card--done'), 'could not start watching', 'the watch failure is said on its own');
    await wf.close();

    R.test('two mailboxes: Prepare offers the choice and sends it back', async () => {});
    const mb = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS }, edge: {
        'silo-action-run': [
          { status: 409, body: { error: 'Two mailboxes can send this. Which one?', choices: ['Gmail · ops', 'Outlook · buying'] } },
          { body: { ok: true, action: { id: 'act-7', title: 'Send the PO' } } },
        ] } });
    await mb.click('.tc-card--offer:has-text("Send the purchase order") button');
    await mb.waitForFunction(() => document.querySelectorAll('.tc-choices button').length === 2);
    R.has(await text(mb, '.tc-card--ready'), 'Which one?', 'the refusal reads as the question it is');
    await mb.click('.tc-choices button:has-text("Outlook · buying")');
    await mb.waitForFunction(() => !!document.querySelector('.tc-card--ready .bcn-btn--primary'));
    const mbCalls = await mb.evaluate(() => window.__EDGE_CALLS__);
    R.eq(mbCalls[1].body.inputs.connection, 'Outlook · buying', 'the mailbox chosen goes back as the connection');
    await mb.close();

    // ── 9: layout ──────────────────────────────────────────────────────
    R.test('indented like the page title', async () => {});
    const lefts = await page.evaluate(() => ({
      title: document.querySelector('.bcn-header-title').getBoundingClientRect().left,
      head: document.querySelector('.tc-headline').getBoundingClientRect().left,
    }));
    R.ok('the headline starts no further left than the title', lefts.head >= lefts.title - 1, JSON.stringify(lefts));
    await page.close();

    R.test('no overflow at 390px', async () => {});
    const phone = await suite.context.newPage();
    await phone.setViewportSize({ width: 390, height: 900 });
    await phone.close();
    const narrow = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS } });
    await narrow.setViewportSize({ width: 390, height: 900 });
    await narrow.waitForTimeout(200);
    R.ok('no horizontal overflow', await narrow.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await narrow.close();

    // ── 4b: nothing readable is not an all-clear ───────────────────────
    R.test('a page that read nothing never says nothing needs you', async () => {});
    const bad = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ALL_BAD } });
    R.has(await text(bad, '.tc-empty'), 'None of the checks could be read');
    await bad.waitForTimeout(1600);
    R.eq(await bad.locator('.tc-banner--gone').count(), 0, 'a check that failed is never announced as gone quiet');
    const badKinds = await bad.$$eval('[data-area]:not([data-leaving])', (ns) => ns.map((n) => n.getAttribute('data-area') + ':' + n.getAttribute('data-kind')).sort().join(','));
    R.eq(badKinds, 'ap:unread,launches:unread,marketing:unread,purchasing:blind,sales:unread,stock:unread',
      'a watched area whose checks failed reads not read, never clear');
    await bad.close();
    R.test('a channel that never comes up never claims to be live', async () => {});
    const down = await suite.open('/v2/today.html', TABLES, { cachedCompany: CO, ready: READY,
      rpc: { chat_run_readonly_query: () => [] }, realtimeStatus: 'CHANNEL_ERROR' });
    await down.waitForTimeout(300);
    R.ok('the clock does not say live', !/live/.test(await text(down, '[data-clock]')), await text(down, '[data-clock]'));
    await down.close();

    // ── 10b: every story small ─────────────────────────────────────────
    R.test('when every story is small, the loop still draws and the quiet line names them', async () => {});
    const TINY_ONLY = (args) => (String(args.query).includes('TINY')
      ? [{ headline: 'Two launch extras have no listing.', stake_usd: 900, stake_label: '$900', watch: '2', records: [],
        as_of: null, open_href: null, forecast: null }] : []);
    const small = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: TINY_ONLY } });
    R.ok('the loop is drawn', await small.locator('.tc-map-stage').isVisible());
    R.eq(await small.getAttribute('[data-area="launches"]', 'data-kind'), 'small', 'the small story drawn small');
    R.has(await text(small, '.tc-map-side'), 'Under $2,500: Launches $900', 'the small story is still named');
    R.ok('and the line is on screen', await small.locator('.tc-side-quiet').isVisible());
    await small.close();
    const none = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: () => [] } });
    R.ok('with no story at all, the whole business is still drawn', await none.locator('.tc-map-stage').isVisible()
      && await none.locator('[data-area][data-kind="story"]').count() === 0
      && await none.locator('[data-area][data-kind="clear"]').count() === 5);
    R.eq(await text(none, '.tc-hub-v'), '6 loops · 0 need you');
    R.test('on a day with no story anywhere, a pressed area still speaks for itself', async () => {});
    await none.dispatchEvent('[data-area="purchasing"]', 'click');
    await none.waitForFunction(() => !!document.querySelector('.tc-empty--area'));
    R.eq(await text(none, '.tc-empty--area'), 'Nothing watches Purchasing and orders yet.');
    await none.dispatchEvent('[data-area="ap"]', 'click');
    await none.waitForFunction(() => /Money owed/.test(document.querySelector('.tc-empty--area').textContent));
    R.eq(await text(none, '.tc-empty--area'), 'Nothing in Money owed needs you right now.', 'and clear is said only of an area that raised nothing');
    await none.close();
    const bare = await suite.open('/v2/today.html', Object.assign({}, TABLES, { silo_board_areas: [] }),
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: () => [] } });
    R.ok('with no areas and no story, no empty loop box is left on the page', await bare.locator('.tc-map').isHidden());
    await bare.close();

    // ── 10c: the zoom survives a read that lands out of order ──────────
    R.test('a zoom holds while a re-read lands, and ends on page and loop together', async () => {});
    // Serialised into the page: every value is inline.
    const OOO = (args) => {
      const q = String(args.query);
      const base = { as_of: null, open_href: null, stake_label: null, forecast: null, records: [], label: 'a', value: 1 };
      if (q.includes('RUNWAY')) return [Object.assign({}, base, { headline: 'Stock leads.', stake_usd: 81967, watch: 'r' })];
      if (q.includes('ODD')) {
        window.__ND = (window.__ND || 0) + 1;
        const rows = [Object.assign({}, base, { headline: 'Other story.', stake_usd: 5000, watch: 'd' + window.__ND })];
        if (window.__ND === 1) return rows;
        return { __delay: 900, rows: window.__QUIET__ ? [] : rows };
      }
      return [];
    };
    const oo = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: OOO } });
    await oo.dispatchEvent('[data-area="_other"]', 'click');
    await oo.waitForFunction(() => document.querySelector('.tc-headline') && document.querySelector('.tc-headline').textContent === 'Other story.');
    await oo.evaluate(() => { window.__RR__ = window.SiloToday.refresh(); });
    await oo.waitForTimeout(300);
    R.ok('mid-read, the zoomed page never falls back to another loop\'s lead',
      !(await oo.locator('.tc-headline:has-text("Stock leads.")').count()));
    await oo.evaluate(() => window.__RR__);
    R.eq(await text(oo, '.tc-headline'), 'Other story.', 'once its story lands, the loop still leads');
    R.ok('and the loop is still zoomed in', await oo.locator('.tc-map-back').isVisible());
    R.test('an open story stays on screen while its check re-reads last', async () => {});
    await oo.click('.tc-chip[data-open="odd.shape"]');
    await oo.waitForFunction(() => !!document.querySelector('.tc-story[data-check="odd.shape"]'));
    await oo.evaluate(() => { window.__RR2__ = window.SiloToday.refresh(); });
    await oo.waitForTimeout(300);
    R.ok('mid-read the open story is still the stage', await oo.locator('.tc-stage--story .tc-story[data-check="odd.shape"]').count() === 1);
    await oo.evaluate(() => window.__RR2__);
    R.ok('and still is once its answer lands', await oo.locator('.tc-stage--story .tc-story[data-check="odd.shape"]').count() === 1);
    await oo.click('.tc-back');
    await oo.evaluate(() => { window.__QUIET__ = true; return window.SiloToday.refresh(); });
    R.eq(await text(oo, '.tc-headline'), 'Stock leads.', 'a complete read without the loop\'s story ends the zoom on the page');
    R.ok('and on the loop, together', await oo.locator('.tc-map-back').isHidden());
    R.has(await text(oo, '.tc-map-side'), 'On the business now');
    R.test('an area of the business stays zoomed when its story goes quiet', async () => {});
    await oo.dispatchEvent('[data-area="marketing"]', 'click');
    await oo.waitForFunction(() => !!document.querySelector('.tc-empty--area'));
    R.eq(await text(oo, '.tc-empty--area'), 'Nothing in Marketing and ads needs you right now.');
    R.ok('the loop holds the zoom', await oo.locator('.tc-map-back').isVisible());
    await oo.close();

    // ── 8: listing match ───────────────────────────────────────────────
    R.test('the listing match never confirms a tie, and says how many', async () => {});
    // Serialised into the page, so the counts are literals in each.
    const MATCH3 = (args) => {
      if (!String(args.query).includes('MATCH')) return [];
      return [0, 1, 2].map((i) => ({
        headline: 'Tech Travel has products with no listing linked.', stake_usd: 9000, watch: '3',
        records: [], as_of: null, open_href: null, stake_label: null, forecast: null,
        left_label: 'Hoodie ' + i, right_label: 'Game Day Hoodie ' + i, value: 10, readiness_id: 'r-' + i,
        others: i < 2 ? 1 : 0, reason: 'same garment',
      }));
    };
    const MATCH51 = (args) => {
      if (!String(args.query).includes('MATCH')) return [];
      return Array.from({ length: 51 }, (_, i) => ({
        headline: 'Tech Travel has products with no listing linked.', stake_usd: 9000, watch: '51',
        records: [], as_of: null, open_href: null, stake_label: null, forecast: null,
        left_label: 'Hoodie ' + i, right_label: 'Game Day Hoodie ' + i, value: 10, readiness_id: 'r-' + i,
        others: 0, reason: 'same garment',
      }));
    };
    const tie = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: MATCH3, silo_confirm_launch_listings: (a) => a.p_pairs.length } });
    await openS(tie, 'launch.match');
    R.eq(await text(tie, '.tc-match-act button'), 'Confirm this listing', 'two ties of three leave one to confirm');
    await tie.click('.tc-match-act button');
    await tie.waitForFunction(() => (window.__QUERIES__ || []).some((x) => x.table === 'rpc:silo_confirm_launch_listings'));
    const sent = await tie.evaluate(() => (window.__QUERIES__ || []).filter((x) => x.table === 'rpc:silo_confirm_launch_listings')[0].args.p_pairs);
    R.eq(JSON.stringify(sent), '[{"readiness_id":"r-2","listing_title":"Game Day Hoodie 2"}]', 'and only that one is sent');
    await tie.close();
    const many = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: MATCH51 } });
    await openS(many, 'launch.match');
    R.eq(await text(many, '.tc-match-act button'), 'Confirm the first 50', 'a press that links 50 of 51 never says "all"');
    await many.close();
  } catch (err) {
    R.ok('suite ran without throwing', false, err && err.stack);
  } finally {
    await suite.close();
  }
  const out = R.summary();
  process.exit(out.fail ? 1 : 0);
})();
