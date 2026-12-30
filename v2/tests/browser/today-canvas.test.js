/* /v2/today.html — the canvas, with the real page and the real renderer.
 *
 * Blake, 2026-12-14: "my goal is keep the business gaps and breaks known where
 * to connect and fill a loop essentially" -- and, on the mockup that answered
 * it, "ship it" (https://claude.ai/artifact/DKMKumnmXYUKBfRELj99pZ). What this
 * suite holds:
 *
 *   1. ONE focus: the biggest stake leads; ←/→ walk the rest in rank order;
 *      the page is one screen and the press under the focus is never cut off
 *   2. the picture comes from the SHAPE of the answer, unknown shapes as a table
 *   3. a record a story names gets its card from its type's own query; a status
 *      a record CLAIMS is drawn as a claim
 *   4. a check that broke its contract, failed, or came back truncated is
 *      COUNTED, and a page that read nothing never says nothing needs you
 *   5. "Leave it" quiets a story only while its watch value holds
 *   6. SILO offers what the records' capabilities allow, drafts on a press,
 *      asks when it needs an answer, runs only on the second press, then
 *      watches the outcome
 *   7. every query is scoped, hostile text is text, links are SILO's own
 *   8. the listing match never confirms a tie and says how many
 *   9. layout: indented like the title, no overflow at 390px, a list there
 *  10. THE CYCLE: every area in slot order; a hand-off is drawn only as its
 *      declared query measured it (flow / weak / break), an undeclared pair is
 *      a plain line, a failed or nonsense answer is "not read"; every break is
 *      counted, even one between areas this workspace does not draw
 *  11. live: what happens in SILO crosses the canvas, re-reading only what it
 *      touched
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS.
 */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('today-canvas');

// A press that did not fit beside the main one is under More.
async function pressAlt(pg, words) {
  if (!(await pg.locator(`[data-head] .tc-row .tc-gh:has-text("${words}")`).count())) await pg.click('[data-head] [data-more]');
  await pg.click(`[data-head] .tc-gh:has-text("${words}")`);
}

const MUTATIONS = {
  // The row squeezes what does not fit instead of moving it under More.
  nomore: ['/today-canvas.js', '    fitRows(head);\n', ''],
  // A reading goes wherever it falls, over a neighbour or a break.
  labelsanywhere: ['/today-ring.js', '    var free = function (b) {\n', '    var free = function (b) { return true;\n'],
  // The evidence sheet scrolls to show the rest of its own chart.
  nofitviz: ['/today-canvas.js', '    fitViz(head);\n', ''],
  // The owning page replaces Today instead of opening beside it.
  sametab: ['/today-canvas.js', "    if (href) { b.href = href; b.target = '_blank'; b.rel = 'noopener'; } else { b.type = 'button'; b.addEventListener('click', fn); }\n    return b;", "    if (href) { b.href = href; } else { b.type = 'button'; b.addEventListener('click', fn); }\n    return b;"],
  norank: ['/today-canvas.js', '      if (sa !== null && sb !== null && sa * na !== sb * nb) return sb * nb - sa * na;\n      if (sa !== null && sb === null) return -1;\n      if (sa === null && sb !== null) return 1;\n', ''],
  noscope: ['/today-canvas.js', "return String(query).split('{{company}}').join(companyLiteral());",
    'companyLiteral(); return String(query);'],
  keysraw: ['/today-canvas.js', `.split("'").join("''")`, ''],
  drawanyway: ['/today-canvas.js', '        if (!keeps(rows)) { entry.rows = []; entry.shape = null; entry.broken = true; render(); return; }', ''],
  silentbroken: ['/today-canvas.js', "    if (broke && broke < all.length) foot.appendChild(", "    if (false) foot.appendChild("],
  quietline: ['/today-canvas.js', "    if (left) foot.appendChild(", "    if (false) foot.appendChild("],
  // ── the cycle ──
  smalldrawn: ['/today-canvas.js', '        var small = !a.unknown && a.stake < SMALL;', '        var small = false;'],
  // A story with no figure counted as $0, so its area is drawn small.
  nullzero: ['/today-canvas.js', "      var st = e.rows[0].stake_usd === null || e.rows[0].stake_usd === undefined || e.rows[0].stake_usd === '' ? null : num(e.rows[0].stake_usd);",
    '      var st = num(e.rows[0].stake_usd);'],
  blindclear: ['/today-canvas.js', "        out.kind = !ww.checks ? (ww.figure ? 'live' : 'blind') : ", '        out.kind = '],
  failedclear: ['/today-canvas.js', "ww.failed ? 'unread' : ww.left", 'ww.left'],
  leftclear: ['/today-canvas.js', '      else if (e.rows.length) { var d = decisionState(e); if (d && d.holds) w.left++; }', ''],
  // A pair nobody measured drawn as flowing.
  handimagined: ['/today-canvas.js', "    if (!S.handoffs[key]) return { state: 'none' };", "    if (!S.handoffs[key]) return { state: 'flow' };"],
  // A hand-off that could not be read drawn as flowing.
  handfailflow: ['/today-canvas.js', "    if (h.failed || !h.row) return { state: 'unread' };", "    if (h.failed || !h.row) return { state: 'flow' };"],
  // A state no one defined trusted as it came.
  handanystate: ['/today-canvas.js', "      if (!r || ['flow', 'weak', 'break'].indexOf(String(r.state)) < 0) { h.failed = true; h.row = null; }",
    '      if (!r) { h.failed = true; h.row = null; }'],
  // A break between areas this workspace does not draw goes uncounted.
  offringdropped: ['/today-canvas.js', "      .filter(function (x) { return x.s.state === 'break' || x.s.state === 'weak'; })",
    "      .filter(function (x) { return isArea(S.handoffs[x.key].from_area) && isArea(S.handoffs[x.key].to_area) && (x.s.state === 'break' || x.s.state === 'weak'); })"],
  handrerunall: ['/today-canvas.js', '      if (areas[d.from_area] || areas[d.to_area]) runHandoff(k);', '      runHandoff(k);'],
  // A break drawn as an ordinary line: the gap is not on the ring.
  ringnogap: ['/today-ring.js', "      if (h.state === 'break') {", '      if (false) {'],
  // The ring never turns to what is in focus.
  ringnoturn: ['/today-ring.js', '      R.target += d;', ''],
  // The ring drawn in whatever order the rows arrived.
  ringorder: ['/today-canvas.js', '      .sort(function (a, b) { return (a.slot || 0) - (b.slot || 0); });', ';'],
  // On a phone, the breaks are not in the list.
  listnobreak: ['/today-ring.js', "      if (h.state === 'break' || h.state === 'weak') breaks.push({ i: i, h: h });", '      if (false) breaks.push({ i: i, h: h });'],
  // ── one screen ──
  noheight: ['/today-canvas.js', "    wrap.style.height = Math.max(600, window.innerHeight - top) + 'px';", "    wrap.style.height = '';"],
  focusclip: ['/today-canvas.css', 'align-self: stretch; min-height: 0; max-height: 100%; overflow-y: auto;', 'align-self: start;'],
  flushleft: ['/today-canvas.css', '  padding: 0 clamp(16px, 3vw, 40px);', '  padding: 0;'],
  nokeys: ['/today-canvas.js', "      if (ev.key === 'ArrowRight' && S.mode === 'story' && !beaconLanding()) step(1);", ''],
  // ── live ──
  // Every batch of one sync its own banner again.
  livesamecard: ['/today-loop.js', '    if (cur && cur.update(e)) return;\n', ''],
  // A break that says a sentence about itself and shows nothing stuck at it.
  gapnostories: ['/today-canvas.js', '      var mine = live().filter(function (e) { return areaOf(e) === def.from_area || areaOf(e) === def.to_area; });',
    '      var mine = [];'],
  livenosub: ['/today-canvas.js', '    await refresh();\n    subscribeLive();', '    await refresh();'],
  liveclaimslive: ['/today-canvas.js', "          S.live = status === 'SUBSCRIBED';", '          S.live = true;'],
  liveanycompany: ['/today-canvas.js', "          filter: 'company_entity_id=eq.' + S.company.id }", '          }',
    '    if (!ev || String(ev.company_entity_id) !== String(S.company.id)) return;', '    if (!ev) return;'],
  liveunknown: ['/today-canvas.js', '    if (!src || !(n > 0)) return;', "    if (!(n > 0)) return; src = src || { noun: ev.table_name, nouns: ev.table_name, area_key: null };"],
  livelost: ['/today-canvas.js', '    cur.n += n;', '    cur.n = n;'],
  liverunall: ['/today-canvas.js', '    var list = S.checks.filter(function (c) { return areas[c.area_key]; });', '    var list = S.checks.slice();'],
  livenoping: ['/today-canvas.js', '    if (RING()) RING().ping(cur.area);', ''],
  // An open story swapped out while its check re-reads. What keeps it is that a
  // pending check stays drawn with the rows it last answered; dropping it again
  // is the fault, and `hold` (a whole redraw skipped) is what that replaced.
  storyflicker: ['/today-canvas.js', "      .filter(function (e) { return e && !e.failed && !e.broken && e.rows.length; });",
    "      .filter(function (e) { return e && !e.pending && !e.failed && !e.broken && e.rows.length; });"],
  // ── banners ──
  nobanner: ['/today-loop.js', '    if (!B.host || !result.events.length) return;', '    return;'],
  failgone: ['/today-loop.js', '        if (k in now || failedKeys[k]) return;', '        if (k in now) return;'],
  bannernoopen: ['/today-loop.js', '      b.addEventListener(\'click\', function (ev) { if (ev.target !== x) { if (B.onReveal) B.onReveal(e.s.check.check_key); out(); } });',
    "      b.addEventListener('click', function (ev) { if (ev.target !== x) { out(); } });"],
  seenraw: ['/today-loop.js', '    stories.forEach(function (s) { now[s.check.check_key] = digest(s.rows[0].watch); });',
    '    stories.forEach(function (s) { now[s.check.check_key] = String(s.rows[0].watch); });'],
  // ── safety ──
  fullpage: ['/today-canvas.js', "    if (r.data.length >= 1000) throw new Error('Check returned a full page');", ''],
  innerhtml: ['/today-canvas.js', "    var h = el('h2', 'tc-headline', text);", "    var h = el('h2', 'tc-headline'); h.innerHTML = text;"],
  imgloose: ['/today-canvas.js', "typeof c.image_url === 'string' && IMG_OK.test(c.image_url)", "typeof c.image_url === 'string'"],
  claimsolid: ['/today-canvas.js', "x.tone === 'claim' || ", ''],
  decisionforever: ['/today-canvas.js', '    return { mark: m, holds: m.watch_value === now };', '    return { mark: m, holds: true };'],
  noreopen: ['/today-canvas.js', "    if (d && !d.holds) box.appendChild(el('div', 'tc-reopened',", "    if (false) box.appendChild(el('div', 'tc-reopened',"],
  hrefloose: ['/today-canvas.js', "    return typeof href === 'string' && HREF_OK.test(href) && href.indexOf('..') < 0;",
    "    return typeof href === 'string';"],
  // ── nothing moves without a press ──
  skipapprove: ['/today-canvas.js', "        d.state = 'ready';\n        d.action = r.out.action;",
    "        d.state = 'ready';\n        d.action = r.out.action;\n        setTimeout(function () { approve(offer); }, 0);"],
  autodraft: ['/today-canvas.js', '      if (offer) {\n        all.forEach(function (o, i) {',
    '      if (offer) {\n        if (!S.drafts[offer.key]) setTimeout(function () { pick(offer); }, 0);\n        all.forEach(function (o, i) {'],
  nowatch: ['/today-canvas.js', "      await mark(offer.entry, 'watch', (d.action.title || verb(offer.cap)) + ' · ' + (offer.rec.label || offer.rec.key), d.action.id);", ''],
  falseallclear: ['/today-canvas.js', "        : broke && broke === all.length ? 'None of the checks", "        : false ? 'None of the checks"],
  tieconfirmed: ['/today-canvas.js', "    var ready = entry.rows.filter(function (r) { return !(Number(r.others) > 0) && !!r.readiness_id && !!r.right_label; });",
    "    var ready = entry.rows.filter(function (r) { return !!r.readiness_id && !!r.right_label; });"],
  capsaysall: ['/today-canvas.js', "        : ready.length > MATCH_CAP ? 'Confirm the first ' + MATCH_CAP : 'Confirm all ' + ready.length);",
    "        : 'Confirm all ' + ready.length);"],
  nohero: ['/today-canvas.js', "    if (hero) {\n      var hi = el('img', 'tc-hero');", "    if (false) {\n      var hi = el('img', 'tc-hero');"],
  watchfailsaction: ['/today-canvas.js', "      d.watchError = 'Done, but SILO could not start watching the outcome.';",
    "      d.state = 'failed'; d.error = 'watch'; d.watchError = 'x';"],
  noreread: ['/today-canvas.js', "    delete S.cards[offer.rec.type + '|' + offer.rec.key];\n    await refresh();\n  }", "  }"],
  nochoices: ['/today-canvas.js', "      if (!r.ok && r.out && Array.isArray(r.out.choices) && r.out.choices.length) {", "      if (false) {"],
  // A typed question with an & in it cut short on the way to Ask SILO.
  // A failed re-read of an open break still showed the old answer and its fix.
  stalefix: ['/today-canvas.js', 'var r = h && !h.failed ? h.row : null;', 'var r = h && h.row;',
    '      h.failed = true;\n      h.row = null;\n      render();', '      h.failed = true;\n      render();'],
  // The logo never drawn on the ring.
  nologo: ['/today-ring.js', '    if (R.model.logo) {', '    if (false) {'],
  // An area drawn as a bare dot, no icon.
  noicons: ['/today-ring.js', "      node.appendChild(sv('path', { d: iconFor(a.key), 'class': 'tr-ic',", "      if (0) node.appendChild(sv('path', { d: iconFor(a.key), 'class': 'tr-ic',"],
  // An unwatched area spelled out in words beside its dashed ring.
  blindwords: ['/today-ring.js', "a.kind !== 'blind' && a.kind !== 'reading'", "a.kind !== 'reading'"],
  // The logo pushed off the centre.
  logoaside: ['/today-ring.js', "x: g.cx - bw / 2, y: g.cy - bh / 2", "x: g.cx - bw / 2, y: g.cy - g.ry"],
  // The ring's height kept to a floor taller than the band leaves it.
  ringfloor: ['/today-ring.js', 'ry: Math.max(44, Math.min(h / 2 - 46, 330))', 'ry: Math.max(70, Math.min(h / 2 - 12, 330))'],
  // The work drawn under the ring again, not below it.
  workinring: ['/today-canvas.css', 'grid-template-rows: minmax(240px, 50%) minmax(0, 1fr); }', 'grid-template-rows: 1fr; } .tc-field > * { grid-area: 1 / 1; }'],
  // The logo read for any workspace, not the one being shown.
  logoother: ['/today-canvas.js', ".select('logo_url').eq('company_entity_id', S.company.id).maybeSingle()", ".select('logo_url').limit(1).maybeSingle()"],
  // A typed question sent off to the Ask SILO page instead of answered here.
  // The canvas's back press spans both columns, so the story starts below its evidence (Blake 2026-12-21: "canvas ratios a bit odd").
  storyunder: ['/today-canvas.css', '.tc-preview-beacon .tc-focus-story .tc-beacon-story-back { grid-column: 1;', '.tc-preview-beacon .tc-focus-story .tc-beacon-story-back { grid-column: 1 / -1;'],
  cmdleave: ['/today-canvas.js', "if (v) { input.value = ''; input.blur(); submitCanvasQuestion(v); }", "if (v) { window.location.href = '/v2/silo-chat.html?q=' + encodeURIComponent(v); }"],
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
// Ops has no area row, so it is filed under Other and is not on the ring;
// Launches holds only a $900 story, so it is drawn small. The areas arrive
// out of slot order on purpose: the ring orders them itself.
const AREAS = [
  { area_key: 'stock', label: 'Stock and inventory', slot: 30, open_href: '/v2/inventory-overview.html', active: true },
  { area_key: 'marketing', label: 'Marketing and ads', slot: 50, open_href: '/v2/marketing-overview.html', active: true },
  { area_key: 'sales', label: 'Sales and orders', slot: 40, open_href: '/v2/bi-sales-overview.html', active: true },
  { area_key: 'ap', label: 'Money owed', slot: 70, open_href: '/v2/request_manager.html', active: true },
  { area_key: 'launches', label: 'Launches', slot: 10, open_href: 'https://evil.example/', active: true },
  // No check is filed here: on the loop, it reads as not watched yet.
  { area_key: 'purchasing', label: 'Purchasing and orders', slot: 20, open_href: '/v2/po-report.html', active: true },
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
  // The cycle's hand-offs (silo_area_handoffs).
  if (s.includes('HO_BREAK') && window.__HO_FAIL__) return { __error: { message: 'canceling statement due to statement timeout' } };
  if (s.includes('HO_BREAK')) return [{ state: 'break', label: '13 launches, nothing linked', n: 13, open_href: '/v2/launch-calendar.html',
    headline: '13 launches in the next 60 days have nothing linked to buy or sell.' }];
  if (s.includes('HO_FLOW')) return [{ state: 'flow', label: null, n: 0, open_href: '/v2/po-report.html', headline: 'Every open purchase order is inside its expected date.' }];
  if (s.includes('HO_NONSENSE')) return [{ state: 'probably fine', label: 'looks fine', n: 0, open_href: null, headline: 'x' }];
  if (s.includes('HO_ERR')) return { __error: { message: 'relation does not exist' } };
  if (s.includes('HO_WEAK')) return [{ state: 'weak', label: 'cash not stated', n: 1, open_href: '/v2/transactions.html',
    headline: 'A connected balance mirrors its own pending rows, so cash cannot be stated beside the bills today.' }];
  if (s.includes('HO_OFF')) return [{ state: 'break', label: 'cost on 2 of 9', n: 7, open_href: '/v2/product-margin.html',
    headline: 'Unit cost is set on 2 of 9 products, so margin cannot close for the rest.' }];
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
  company_settings: [
    { company_entity_id: 'f0000000-0000-4000-8000-0000000000ff', logo_url: 'https://cdn.example.test/someone-else.png' },
    { company_entity_id: CO.id, logo_url: 'https://cdn.example.test/our-logo.png' },
  ],
  silo_area_handoffs: [
    ['launches', 'purchasing', 'HO_BREAK'], ['purchasing', 'stock', 'HO_FLOW'], ['stock', 'sales', 'HO_NONSENSE'],
    ['sales', 'marketing', 'HO_ERR'], ['marketing', 'ap', 'HO_WEAK'], ['cost', 'close', 'HO_OFF'],
  ].map(([f, t, m]) => ({ from_area: f, to_area: t, company_entity_id: null, active: true,
    query: `select '${m}' as m from t where company_entity_id = {{company}}` })),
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
const focusKey = (page) => page.evaluate(() => {
  const n = document.querySelector('[data-head] [data-check]');
  return n ? n.getAttribute('data-check') : null;
});
// The canvas re-draws as reads land; a press is dispatched, not aimed.
const press = (page, sel) => page.evaluate((s) => document.querySelector(s).dispatchEvent(new MouseEvent('click', { bubbles: true })), sel);
// A press that changes the focus lands after the view cross-over: wait for it.
const moved = (page, from) => page.waitForFunction((k) => {
  const n = document.querySelector('[data-head] [data-check]');
  return (n ? n.getAttribute('data-check') : null) !== k;
}, from, { timeout: 3000 });
const next = async (page) => { const k = await focusKey(page); await page.click('.tc-nav [aria-label="Next"]'); await moved(page, k); };
const key = async (page, name) => { const k = await focusKey(page); await page.keyboard.press(name); await moved(page, k); };
// The order the focus walks: press → until it comes round again.
const walk = async (page) => {
  const seen = [await focusKey(page)];
  for (let i = 0; i < 12; i++) {
    if (!(await page.locator('.tc-nav [aria-label="Next"]').count())) break;
    await next(page);
    const k = await focusKey(page);
    if (k === seen[0]) break;
    seen.push(k);
  }
  return seen;
};
// Bring one story into the focus the way a person would: → until it is there.
const openS = async (page, key) => {
  // Escape may already be taking the view back: look and press in one step.
  await page.evaluate(() => { const b = document.querySelector('.tc-back'); if (b) b.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  await page.waitForFunction(() => !!document.querySelector('[data-head] [data-check]'));
  for (let i = 0; i < 12 && (await focusKey(page)) !== key; i++) await next(page);
  if ((await focusKey(page)) !== key) throw new Error('could not bring ' + key + ' into focus');
};
const queries = (page) => page.evaluate(() => (window.__QUERIES__ || [])
  .filter((x) => x.table === 'rpc:chat_run_readonly_query').map((x) => x.args.query));
const kinds = (page) => page.$$eval('.tr-ring [data-area]', (ns) => ns.map((n) => n.getAttribute('data-area') + ':' + n.getAttribute('data-kind')));
const segs = (page) => page.$$eval('.tr-ring .tr-seg', (ns) => ns.map((n) => (n.getAttribute('class') || '').replace('tr-seg ', '')));

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform });
  try {
    const page = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS }, edge: EDGE });
    await page.waitForFunction(() => !!document.querySelector('.tc-hero, .tc-rec-img'), null, { timeout: 8000 }).catch(() => {});

    // ── 1: one focus ───────────────────────────────────────────────────
    R.test('the biggest stake leads, and ←/→ walk the rest in rank order', async () => {});
    R.eq(await focusKey(page), 'stock.runway', 'the biggest stake in dollars is the focus');
    R.eq(await text(page, '[data-head] .tc-headline'), 'Taylor Backpack has 43 left and runs out in 3 days. If nothing changes it is out by Dec 16.',
      'its headline, with what happens if nothing changes said after it');
    R.eq(await page.getAttribute('[data-head] .tc-hero', 'src'), IMG, 'the product it names is pictured beside it');
    const ord = await walk(page);
    R.eq(ord[1], 'marketing.depth', 'the next stake is next');
    R.ok('a check with no stake comes after every check that has one',
      ord.indexOf('sales.pace') > ord.indexOf('launch.tiny') && ord.indexOf('odd.shape') > ord.indexOf('launch.tiny'), JSON.stringify(ord));
    R.ok('a story left and unmoved is not walked to', !ord.includes('money.bills'), JSON.stringify(ord));
    R.has(await text(page, '.tc-nav'), '1 of 5 need you');
    await key(page, 'ArrowRight');
    R.eq(await focusKey(page), 'marketing.depth', 'the arrow keys walk it too');
    await key(page, 'ArrowLeft');
    R.eq(await focusKey(page), 'stock.runway');

    R.test('one screen: nothing to scroll, nothing cut off', async () => {});
    for (const h of [900, 640]) {
      await page.setViewportSize({ width: 1440, height: h });
      await page.waitForTimeout(200);
      // The ring redraws for its new band and turns to the focus: measure it once it has stopped.
      await page.evaluate(() => { window.__ring = { at: '', since: 0 }; });
      await page.waitForFunction(() => {
        const v = document.querySelector('.tr-ring').viewBox.baseVal, b = document.querySelector('.tc-ringhost'), k = window.__ring;
        const at = [...document.querySelectorAll('.tr-ring .tr-label')].map((t) => { const q = t.getBoundingClientRect(); return q.left + ',' + q.top; }).join(' ');
        if (at !== k.at) { k.at = at; k.since = performance.now(); }
        return Math.abs(v.height - b.clientHeight) <= 1 && Math.abs(v.width - b.clientWidth) <= 1 && performance.now() - k.since > 300;
      });
      const m = await page.evaluate(() => {
        const r = (s) => document.querySelector(s).getBoundingClientRect();
        return { scroll: document.scrollingElement.scrollHeight - window.innerHeight, field: r('.tc-field').height,
          cmd: r('.tc-cmd').bottom, pri: r('[data-head] [data-primary]').bottom, focus: r('.tc-focus').bottom, win: window.innerHeight,
          ring: r('.tc-ringhost').bottom, top: r('.tc-focus').top, sheet: r('[data-head] .tc-sheet').bottom,
          left: r('[data-head] [data-primary]').right, ev: r('[data-head] .tc-sheet').left,
          hit: (() => {
            const box = (n) => n.getBoundingClientRect();
            const L = [...document.querySelectorAll('.tr-ring .tr-label')].map((t) => ({ t: t.textContent, b: box(t) }));
            const M = [...document.querySelectorAll('.tr-ring .tr-plus')].map((c) => ({ t: '(+)', b: box(c) }));
            const over = (a, b) => a.b.left < b.b.right - 1 && a.b.right > b.b.left + 1 && a.b.top < b.b.bottom - 1 && a.b.bottom > b.b.top + 1;
            const out = [];
            L.forEach((a, i) => L.slice(i + 1).concat(M).forEach((b) => { if (over(a, b)) out.push(a.t + ' / ' + b.t); }));
            return out;
          })(),
          scrolls: (() => { const e = document.querySelector('[data-head] .tc-sheet'); return e.scrollHeight - e.clientHeight; })(),
          lab: (() => { const b = r('.tc-ringhost'); return [...document.querySelectorAll('.tr-ring .tr-label')].filter((t) => { const q = t.getBoundingClientRect(); return q.top < b.top - 1 || q.bottom > b.bottom + 1; }).map((t) => t.textContent); })() };
      });
      R.ok(`${h}px tall: nothing to scroll`, m.scroll <= 1, JSON.stringify(m));
      R.ok(`${h}px tall: the field has the room the window leaves`, m.field > 300, JSON.stringify(m));
      R.ok(`${h}px tall: the command bar is in the window`, m.cmd <= m.win + 1, JSON.stringify(m));
      R.ok(`${h}px tall: the press under the focus is never cut off`, m.pri <= m.focus + 1, JSON.stringify(m));
      R.ok(`${h}px tall: the ring is a band above the work, never under it`, m.ring <= m.top + 1, JSON.stringify(m));
      R.ok(`${h}px tall: the evidence scrolls inside the work, never cut off`, m.sheet <= m.focus + 1, JSON.stringify(m));
      R.ok(`${h}px tall: words and press on the left, evidence on the right`, m.left <= m.ev, JSON.stringify(m));
      R.eq(m.lab.join(', '), '', `${h}px tall: every area's name stays inside the ring band`);
      R.eq(m.hit.join(' | '), '', `${h}px tall: no area's words print over another's, or over a break`);
      if (h === 900) R.ok(`${h}px tall: the picture fits its sheet without scrolling`, m.scrolls <= 1, JSON.stringify(m));
    }
    // A narrower window crowds the ring: names still never print over each other.
    for (const [w, h] of [[1190, 770], [960, 700]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(250);
      const hit = await page.evaluate(() => {
        const box = (n) => n.getBoundingClientRect();
        const L = [...document.querySelectorAll('.tr-ring .tr-label')].map((t) => ({ t: t.textContent, b: box(t) }));
        const M = [...document.querySelectorAll('.tr-ring .tr-plus')].map((c) => ({ t: '(+)', b: box(c) }));
        const over = (a, b) => a.b.left < b.b.right - 1 && a.b.right > b.b.left + 1 && a.b.top < b.b.bottom - 1 && a.b.bottom > b.b.top + 1;
        const out = [];
        L.forEach((a, i) => L.slice(i + 1).concat(M).forEach((b) => { if (over(a, b)) out.push(a.t + ' / ' + b.t); }));
        return out;
      });
      R.eq(hit.join(' | '), '', `${w}x${h}: no area's words print over another's, or over a break`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(150);

    // ── 2: picture by shape ────────────────────────────────────────────
    R.test('the picture comes from the shape of the answer', async () => {});
    await openS(page, 'marketing.depth');
    R.ok('depth drawn as two lines', await page.locator('[data-head] svg.tc-viz polyline').count() === 2);
    R.eq(await page.locator('[data-head] a[href^="https://evil"]').count(), 0, 'another site never becomes a link');
    await openS(page, 'odd.shape');
    R.ok('an unknown shape is still drawn, as a table', await page.locator('[data-head] table.tc-table').count() === 1);
    R.has(await text(page, '[data-head] .tc-headline'), '<img', 'a hostile headline reads as the text it is');
    await openS(page, 'stock.runway');
    R.ok('runway drawn as a picture', await page.locator('[data-head] svg.tc-viz .tc-drain').count() === 1);

    // ── 3: record cards ────────────────────────────────────────────────
    R.test('a record a story names gets its own card', async () => {});
    const cardQs = (await queries(page)).filter((s) => s.includes('CARD_'));
    R.eq(cardQs.length, 2, 'one card query per record type, none for a type nobody declared');
    const poQ = cardQs.find((s) => s.includes('CARD_PO')) || '';
    R.has(poQ, "array['O''Brien-K3']::text[]", "a record's name is quoted, its own quote doubled");
    R.ok('the placeholder is gone', !poQ.includes('{{keys}}') && !poQ.includes('{{company}}'));
    R.eq(await page.getAttribute('[data-head] .tc-rec-img', 'src'), IMG, 'the product photo is drawn');
    R.eq(await page.locator('img[src^="javascript"]').count(), 0, 'a non-https image never becomes an image');
    R.ok('a card with no usable picture has a glyph instead', await page.locator('[data-head] .tc-rec-glyph').count() >= 1);
    R.has(await text(page, '[data-head] .tc-fact--claim'), 'says Shipped', 'a status the record claims is drawn as a claim, not a fact');

    // ── 4: counted ─────────────────────────────────────────────────────
    R.test('a broken, failed or truncated check is counted', async () => {});
    const quiet = (await page.$$eval('.tc-quiet', (ns) => ns.map((n) => n.textContent))).join(' | ');
    R.has(quiet, '3 checks could not be read', 'contract broken + query failed + full page = 3');
    R.ok('a truncated answer is never walked to', !ord.includes('bad.full'));
    R.has(await text(page, '[data-clock]'), '3 could not be read');

    // ── 5: decisions ───────────────────────────────────────────────────
    R.test('a decision quiets a story only while its watch holds', async () => {});
    R.has(quiet, '1 story is left until it moves');
    await openS(page, 'sales.pace');
    R.has(await text(page, '[data-head] .tc-reopened'), 'Reopened', 'left, but it moved: back, saying so');
    R.eq(await page.locator('[data-head] a[href*="secret"]').count(), 0, 'a path that climbs out of /v2/ never becomes a link');
    await openS(page, 'stock.runway');

    // ── 7: scope, text, links ──────────────────────────────────────────
    R.test('every query is scoped, hostile text is text, links are our own', async () => {});
    const all = await queries(page);
    R.ok('every query names the active company', all.length > 0 && all.every((s) => s.includes(`'${CO.id}'::uuid`) && !s.includes('{{company}}')));
    R.ok('the hand-offs are read as the reader, through the same engine', ['HO_BREAK', 'HO_WEAK', 'HO_OFF'].every((m) => all.some((s) => s.includes(m))));
    R.ok('a hostile headline renders as text', await page.evaluate(() => !window.__PWNED__ && !document.querySelector('img[onerror]')));
    R.eq(await page.locator('[data-head] a[href="/v2/inventory.html?q=Taylor"]').count(), 1, 'its own page is one press away');
    R.eq(await page.locator('[data-head] a[href="/v2/inventory.html?q=Taylor"]').getAttribute('target'), '_blank', 'the owning page opens in a new tab; the work stays on Today');
    R.eq(await page.locator('iframe').count(), 0, 'Today never frames a page in');
    R.ok('every press that opens a page opens it beside Today', await page.evaluate(() =>
      [...document.querySelectorAll('a.tc-pri[href], a.tc-gh[href]')].every((x) => x.target === '_blank' && x.rel === 'noopener')
      && document.querySelectorAll('a.tc-pri[href], a.tc-gh[href]').length > 0));

    // ── 10: the cycle ──────────────────────────────────────────────────
    R.test('the ring is the whole business, in the order work moves through it', async () => {});
    const k = await kinds(page);
    R.eq(k.map((x) => x.split(':')[0]).join(' '), 'launches purchasing stock sales marketing ap', 'slot order, whatever order the rows came in');
    R.ok('stories, sized by stake', ['stock:story', 'marketing:story', 'sales:story'].every((x) => k.includes(x)), JSON.stringify(k));
    R.ok('an area holding only $900 is drawn small', k.includes('launches:small'), JSON.stringify(k));
    R.ok('an area whose only story was left reads left, never clear', k.includes('ap:left'), JSON.stringify(k));
    R.ok('an area no check watches says so', k.includes('purchasing:blind'), JSON.stringify(k));
    R.has(await page.getAttribute('.tr-ring [data-area="purchasing"]', 'aria-label'), 'not watched yet');
    R.ok('its dashed ring says it, not words', !(await text(page, '.tr-ring [data-area="purchasing"]')).includes('not watched'));
    R.eq(await page.locator('.tr-ring [data-area] .tr-ic').count(), k.length, 'every area is an icon');
    R.eq(await page.locator('.tr-ring [data-area="_other"]').count(), 0, 'a story filed under no area is in the walk, not on the ring');
    const rr = await page.evaluate(() => ({ stock: +document.querySelector('.tr-ring [data-area="stock"] .tr-dot').getAttribute('r'),
      sales: +document.querySelector('.tr-ring [data-area="sales"] .tr-dot').getAttribute('r') }));
    R.ok('the biggest stake draws biggest', rr.stock > rr.sales, JSON.stringify(rr));
    await page.waitForTimeout(700);
    const top = await page.evaluate(() => {
      const ys = [...document.querySelectorAll('.tr-ring [data-area] .tr-dot')].map((c) => [c.closest('[data-area]').getAttribute('data-area'), +c.getAttribute('cy')]);
      ys.sort((a, b) => a[1] - b[1]);
      return ys[0][0];
    });
    R.eq(top, 'stock', 'the area in focus has turned to the top');
    R.ok('and is marked', await page.locator('.tr-ring .tr-area--on[data-area="stock"]').count() === 1);

    R.test('a hand-off is drawn only as its declared query measured it', async () => {});
    const sg = await segs(page);
    R.eq(sg.filter((c) => /tr-seg--break/.test(c)).length, 2, 'the break is a real gap: two halves either side of its marker');
    R.eq(await text(page, '.tr-gap[data-gap="launches>purchasing"]'), '13 launches, nothing linked');
    R.eq(sg.filter((c) => /tr-seg--flow/.test(c)).length, 1, 'only the hand-off measured as flowing moves');
    R.eq(sg.filter((c) => /tr-seg--weak/.test(c)).length, 1, 'the weak one is amber');
    R.has(await text(page, '.tr-weak[data-gap="marketing>ap"]'), 'cash not stated');
    R.eq(sg.filter((c) => /tr-seg--unread/.test(c)).length, 2, 'a failed read and a state nobody defined are both "not read"');
    R.eq(sg.filter((c) => /tr-seg--none/.test(c)).length, 1, 'a pair nobody declared is a plain line, never flowing');
    R.eq(await page.getAttribute('.tr-ring .tr-logo image', 'href'), 'https://cdn.example.test/our-logo.png',
      "the workspace's own logo (Workspace Settings) is the ring's centre, never another workspace's");
    const lg = await page.evaluate(() => {
      const i = document.querySelector('.tr-ring .tr-logo image'), v = document.querySelector('.tr-ring').viewBox.baseVal;
      return { cx: +i.getAttribute('x') + +i.getAttribute('width') / 2, cy: +i.getAttribute('y') + +i.getAttribute('height') / 2, w: v.width, h: v.height, iw: +i.getAttribute('width') };
    });
    R.ok('the logo sits at the centre, and large', Math.abs(lg.cx - lg.w / 2) < 2 && Math.abs(lg.cy - lg.h / 2) < 2 && lg.iw >= 80, JSON.stringify(lg));
    R.eq(await text(page, '[data-breaks]'), '2 breaks in the loop', 'every break counted, one between areas this workspace does not draw too');

    R.test('pressing a break brings it into the centre', async () => {});
    await press(page, '.tr-gap[data-gap="launches>purchasing"]');
    await page.waitForFunction(() => !!document.querySelector('[data-gap-focus="launches>purchasing"]'));
    R.has(await text(page, '[data-head] .tc-ctx'), 'Launches → Purchasing and orders · broken hand-off');
    R.eq(await text(page, '[data-head] .tc-headline'), '13 launches in the next 60 days have nothing linked to buy or sell.');
    R.eq(await page.getAttribute('[data-head] [data-primary]', 'href'), '/v2/launch-calendar.html', 'the page that owns the fix');
    R.has(await text(page, '[data-head] .tc-ctx'), '13 stuck here', 'the count sits with the hand-off it belongs to');
    // The ring turns to it over the next frames, after the centre has changed.
    R.ok('the ring marks it', await page.waitForFunction(() =>
      document.querySelectorAll('.tr-gap--on[data-gap="launches>purchasing"]').length === 1).then(() => true, () => false));
    // A break is what is stuck at it, not a sentence about it: with no loop
    // declared for the area, the stories either side are there to open.
    const gapPicks = await page.$$eval('[data-gap-focus="launches>purchasing"] .tc-sheet-pick',
      (ns) => ns.map((n) => n.getAttribute('data-open')));
    R.ok('a break opens with the stories either side of it, each pressable',
      gapPicks.length > 0 && gapPicks.every((k) => /^(launch|po|purchas)/.test(k)), JSON.stringify(gapPicks));
    R.eq(await page.locator('[data-gap-focus="launches>purchasing"] .tc-back').count(), 1, 'and one way back');

    R.test('a re-read that fails while a break is open never shows the old fix as current', async () => {});
    await page.evaluate(() => { window.__HO_FAIL__ = true; return window.SiloToday.refresh(); });
    await page.waitForFunction(() => /could not be read/.test((document.querySelector('[data-head] .tc-headline') || {}).textContent || ''), null, { timeout: 8000 });
    R.eq(await page.locator('[data-gap-focus="launches>purchasing"] [data-primary]').count(), 0, 'no press for a fix nobody just measured');
    R.ok('and no stuck count', !/stuck here/.test(await text(page, '[data-head] .tc-ctx')));
    R.has(await text(page, '[data-head] .tc-ctx'), 'not read');
    await page.evaluate(() => { window.__HO_FAIL__ = false; return window.SiloToday.refresh(); });
    await page.waitForFunction(() => !!document.querySelector('[data-gap-focus="launches>purchasing"] [data-primary]'), null, { timeout: 8000 });
    await page.click('[data-breaks]');
    await page.waitForFunction(() => !!document.querySelector('[data-gap-focus="cost>close"]'));
    R.has(await text(page, '[data-head] .tc-ctx'), 'cost → close', 'the break off the ring is reached from the count, named by its keys');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-gap-focus]'));
    R.eq(await focusKey(page), 'stock.runway', 'Escape is back to what needs you');

    R.test('pressing an area says what is true of it', async () => {});
    await press(page, '.tr-ring [data-area="purchasing"]');
    await page.waitForFunction(() => !!document.querySelector('[data-area-focus="purchasing"]'));
    R.eq(await text(page, '[data-head] .tc-headline'), 'Nothing watches Purchasing and orders yet.');
    R.eq(await page.locator('[data-area-focus="purchasing"] button[data-primary]').count(), 0, 'no "watch this" press until a watcher can be saved');
    await press(page, '.tr-ring [data-area="ap"]');
    await page.waitForFunction(() => !!document.querySelector('[data-area-focus="ap"]'));
    R.eq(await text(page, '[data-head] .tc-headline'), 'What Money owed raised has been left, and has not moved since.');
    await press(page, '.tr-ring [data-area="marketing"]');
    await page.waitForFunction(() => document.querySelector('[data-head] [data-check="marketing.depth"]'));
    R.ok('an area with a story brings its story into the centre', true);
    await openS(page, 'stock.runway');
    R.eq(await page.locator('.tc-banner').count(), 0, 'a first visit announces nothing');
    const seen = await page.evaluate(() => localStorage.getItem('silo.today.canvas.seen.v1') || '');
    R.ok('what it remembers between visits is a digest, never the answer', seen.length > 0 && !seen.includes('457263') && !seen.includes('18.5'), seen.slice(0, 120));

    // ── 11: live ───────────────────────────────────────────────────────
    R.test('what happens in SILO crosses the canvas as it happens', async () => {});
    await page.waitForFunction(() => / · live$/.test(document.querySelector('[data-clock]').textContent));
    const sub = await page.evaluate(() => (window.__CHANNELS__ || []).map((c) => c.subs.map((x) => x.filter))[0][0]);
    R.eq(sub.table, 'silo_today_events', 'it listens to the events table');
    R.eq(sub.filter, `company_entity_id=eq.${CO.id}`, 'and only to its own workspace');
    const count = async (m) => (await queries(page)).filter((q) => q.includes(m)).length;
    const before = { bills: await count('BILLS'), runway: await count('RUNWAY'), weak: await count('HO_WEAK'), brk: await count('HO_BREAK') };
    await page.evaluate((co) => {
      const ev = (t, op, n, person) => window.__EMIT__('silo_today_events',
        { company_entity_id: co, table_name: t, area_key: null, op, row_count: n, by_person: person });
      ev('payment_requests', 'update', 3, false);
      ev('payment_requests', 'update', 4, false);
      ev('payment_requests', 'insert', 1, true);
      ev('not_a_source', 'insert', 9, false);
      window.__EMIT__('silo_today_events', { company_entity_id: '99999999-9999-9999-9999-999999999999',
        table_name: 'payment_requests', op: 'insert', row_count: 5, by_person: false });
    }, CO.id);
    R.ok('the area it touched pulses on the ring', await page.locator('.tr-ring [data-area="ap"].tr-area--ping').count() === 1);
    await page.waitForFunction(() => document.querySelectorAll('.tc-banner--live').length >= 2);
    await page.waitForTimeout(400);
    const live = await page.$$eval('.tc-banner--live', (ns) => ns.map((n) => n.textContent));
    R.eq(live.length, 2, 'one banner per table and writer: ' + JSON.stringify(live));
    R.ok('a sync burst is counted whole and named by its area', live.some((t) => t.includes('Money owed') && t.includes('A sync updated 7 payment requests')), JSON.stringify(live));
    R.ok('a person\'s write reads as theirs', live.some((t) => t.includes('1 payment request added')), JSON.stringify(live));
    R.ok('nothing from another workspace or an unknown table', !live.some((t) => /\b5\b|9/.test(t)), JSON.stringify(live));
    await page.waitForFunction((n) => (window.__QUERIES__ || []).filter((x) => x.table === 'rpc:chat_run_readonly_query'
      && String(x.args.query).includes('BILLS')).length > n, before.bills);
    await page.waitForTimeout(300);
    R.eq(await count('RUNWAY'), before.runway, 'only the touched area\'s checks re-read');
    R.ok('the hand-off into the touched area re-reads', await count('HO_WEAK') > before.weak);
    R.eq(await count('HO_BREAK'), before.brk, 'and no other');
    R.has(await text(page, '[data-now]'), '1 payment request added', 'the line under the field says what just happened');
    // A sync writes in batches: the next batch lands in the banner already on
    // screen, with the run's total, instead of a second card saying the same.
    await page.evaluate((co) => window.__EMIT__('silo_today_events',
      { company_entity_id: co, table_name: 'payment_requests', area_key: null, op: 'update', row_count: 4, by_person: false }), CO.id);
    await page.waitForFunction(() => [...document.querySelectorAll('.tc-banner--live')]
      .some((n) => n.textContent.includes('A sync updated 11 payment requests')), null, { timeout: 6000 });
    const again = await page.$$eval('.tc-banner--live:not(.tc-banner--out)', (ns) => ns.map((n) => n.textContent));
    R.eq(again.filter((t) => t.includes('A sync updated')).length, 1,
      'a sync\'s next batch raises no second banner: ' + JSON.stringify(again));
    R.ok('it ticks the one on screen up to the run\'s total', again.some((t) => t.includes('A sync updated 11 payment requests'))
      && !again.some((t) => /A sync updated 4 payment/.test(t)), JSON.stringify(again));
    await page.click('.tc-banner--live:has-text("A sync updated")');
    await page.waitForFunction(() => !!document.querySelector('[data-area-focus="ap"]'));
    R.ok('pressing a live banner brings its area into the centre', true);
    await page.keyboard.press('Escape');
    await page.evaluate(() => document.querySelectorAll('.tc-banner').forEach((b) => b.remove()));

    // ── 6: SILO and the person ─────────────────────────────────────────
    R.test('SILO offers what the records allow, and nothing runs without a press', async () => {});
    await openS(page, 'stock.runway');
    R.eq(await text(page, '[data-head] [data-primary]'), "Move the purchase order · O'Brien-K3", 'the first thing the PO\'s capabilities allow');
    R.eq(await page.locator('[data-head] .tc-gh:has-text("Send the purchase order · O\'Brien-K3")').count(), 1, 'and the other, beside it or under More');
    // Read for a quarter second, five times at least: every reading must be whole,
    // so one early look cannot hide a cut press, and no later one excuses it.
    const fits = await page.evaluate(async () => {
      const seen = [];
      for (const end = performance.now() + 250; seen.length < 5 || performance.now() < end;) {
        const r = document.querySelector('[data-head] .tc-focus-story > .tc-row');
        seen.push(r && r.clientWidth ? { over: r.scrollWidth - r.clientWidth,
          cut: [...r.children].filter((n) => n.scrollWidth > n.clientWidth + 1).map((n) => n.textContent) } : { over: 0, cut: ['no row'] });
        await new Promise(requestAnimationFrame);
      }
      return seen;
    });
    const unfit = fits.filter((f) => f.over > 1 || f.cut.length);
    R.ok('no press in the row is cut short', fits.length >= 5 && !unfit.length, JSON.stringify(unfit.slice(0, 3)));
    if (await page.locator('[data-head] [data-more]').count()) {
      await page.click('[data-head] [data-more]');
      R.ok('More opens what did not fit, whole', await page.locator('[data-head] [data-more-menu]:not([hidden]) .tc-gh').count() >= 1);
      await page.click('[data-head] [data-more]');
    }
    R.eq(await page.locator('[data-head] .tc-row :text("task")').count(), 0, 'nothing for a table no record here lives on');
    R.eq(await page.evaluate(() => (window.__EDGE_CALLS__ || []).length), 0, 'nothing called before a press');
    await page.click('[data-head] [data-primary]');
    await page.waitForFunction(() => !!document.querySelector('[data-head] .tc-choices button'));
    let calls = await page.evaluate(() => window.__EDGE_CALLS__);
    R.eq(calls[0].body.mode, 'draft', 'the press asks for a DRAFT');
    R.eq(calls[0].body.capability, 'set_po_status');
    R.eq(calls[0].body.target, "O'Brien-K3", 'about the record the story named');
    R.eq(calls[0].headers.apikey, 'fake-anon-key', 'carrying the project key the gateway needs');
    await page.click('[data-head] .tc-choices button:has-text("Received")');
    await page.waitForFunction(() => /Approve/.test((document.querySelector('[data-head] [data-primary]') || {}).textContent || ''));
    calls = await page.evaluate(() => window.__EDGE_CALLS__);
    R.eq(JSON.stringify(calls[1].body.inputs), '{"value":"Received"}', 'the answer goes back with the draft');
    await page.waitForTimeout(300);
    R.eq(await page.evaluate(() => window.__EDGE_CALLS__.length), 2, 'a draft waits for its second press');
    R.ok('the draft is shown in full before that press', await page.locator('[data-head] .tc-sheet--draft').count() === 1);
    await page.click('[data-head] [data-primary]');
    await page.waitForFunction(() => !!document.querySelector('[data-head] .tc-done-state'));
    calls = await page.evaluate(() => window.__EDGE_CALLS__);
    R.eq(calls[2].body.action_id, 'act-1', 'the second press runs that card and nothing else');
    const watch = await page.evaluate(() => (window.__QUERIES__ || [])
      .filter((x) => x.table === 'silo_today_marks' && x._op === 'insert').map((x) => x.rows));
    R.eq(watch.length, 1, 'once done, SILO watches the outcome');
    R.eq(watch[0].kind, 'watch');
    R.eq(watch[0].watch_value, '43', 'against the value the story read when it acted');
    await page.click('[data-done]');
    await page.waitForFunction(() => /it has moved/.test(document.querySelector('[data-donepop]').textContent));
    R.has(await text(page, '[data-donepop]'), 'Watching · it has moved', 'the outcome is READ after the action, not assumed');
    await page.click('[data-done]');
    R.ok('and the card of the record acted on is read again',
      (await queries(page)).filter((s) => s.includes('CARD_PO')).length >= 2);

    R.test('a check that moved on a re-read slides in a banner', async () => {});
    await page.waitForFunction(() => !!document.querySelector('.tc-banner--moved'), null, { timeout: 4000 }).catch(() => {});
    R.has(await text(page, '.tc-banners'), 'Taylor Backpack has 43 left', 'the banner carries the new headline');
    R.has(await text(page, '[data-head] .tc-ctx'), 'Moved', 'and the story is tagged');
    await openS(page, 'marketing.depth');
    await page.click('.tc-banner--moved');
    await page.waitForFunction(() => document.querySelector('[data-head] [data-check="stock.runway"]'));
    R.ok('pressing the banner brings its story into the centre', true);

    R.test('"Leave it" remembers the decision and the story goes quiet', async () => {});
    await openS(page, 'marketing.depth');
    await page.click('[data-head] .tc-row .tc-gh:has-text("Leave it")');
    await page.waitForFunction(() => !document.querySelector('[data-head] [data-check="marketing.depth"]'));
    const dec = await page.evaluate(() => (window.__QUERIES__ || [])
      .filter((x) => x.table === 'silo_today_marks' && x._op === 'insert').map((x) => x.rows).pop());
    R.eq(dec.kind, 'decision');
    R.eq(dec.watch_value, '18.5', 'held against the value it was left at');
    R.eq(dec.company_entity_id, CO.id);
    await page.click('[data-done]');
    R.ok('only your own decision offers to bring it back',
      await page.locator('.tc-pop-i:has-text("by a teammate") button').count() === 0
      && await page.locator('.tc-pop-i:has-text("by you") button').count() >= 1);
    await page.click('[data-done]');

    // ── 9: layout ──────────────────────────────────────────────────────
    R.test('indented like the page title', async () => {});
    const lefts = await page.evaluate(() => ({
      title: document.querySelector('.bcn-header-title').getBoundingClientRect().left,
      bar: document.querySelector('.tc-bar-top').getBoundingClientRect().left,
    }));
    R.ok('the top line starts no further left than the title', lefts.bar >= lefts.title - 1, JSON.stringify(lefts));

    R.test('Ctrl/⌘ K opens "do anything here", and a question never leaves Today', async () => {});
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
    R.ok('the palette opens with the cursor in it', await page.evaluate(() => !document.querySelector('[data-pal]').hidden
      && document.activeElement && document.activeElement.closest('[data-pal]') !== null));
    await page.keyboard.press('Escape');
    R.ok('Escape closes it', await page.evaluate(() => document.querySelector('[data-pal]').hidden));
    await page.focus('.tc-cmd input');
    await page.keyboard.type('sales & returns this week');
    const navs = [];
    page.on('request', (r) => { if (r.isNavigationRequest()) navs.push(r.url()); });
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !!document.querySelector('[data-ask]'), null, { timeout: 4000 });
    R.eq(navs.filter((u) => /silo-chat\.html/.test(u)).length, 0, 'Ask SILO is not opened');
    R.has(await text(page, '[data-ask] .tc-ctx'), 'You asked “sales & returns this week”', 'the question is answered here');
    await page.close();

    // ── 6b: the action ran, so it stays done ──────────────────────────
    R.test('a watch that cannot be saved never turns a done action into "Not done"', async () => {});
    const wf = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS }, edge: {
        'silo-action-run': [
          { body: { ok: true, action: { id: 'act-9', title: 'Send the PO', to: 'orders@factory.example', subject: 'PO 318',
            body: 'Hi team,\n\nCan you send tracking today?', via: 'Gmail · ops', po_name: 'PO 318' } } },
          { body: { ok: true, status: 'done', message: 'Sent' } },
        ] } });
    await pressAlt(wf, 'Send the purchase order');
    await wf.waitForFunction(() => !!document.querySelector('[data-head] .tc-sheet--draft'));
    R.has(await text(wf, '[data-head] .tc-sheet--draft'), 'orders@factory.example', 'the email is shown: to whom');
    R.has(await text(wf, '[data-head] .tc-sheet--draft'), 'Can you send tracking today?', 'and what it says');
    R.eq(await text(wf, '[data-head] [data-primary]'), 'Send from Gmail · ops↵', 'the press says where it sends from');
    await wf.click('[data-head] [data-primary]');
    await wf.waitForFunction(() => !!document.querySelector('[data-head] .tc-done-state'));
    R.eq(await wf.locator('[data-head] .tc-reopened--bad').count(), 0, 'no "Not done" for an action that ran');
    R.has(await text(wf, '[data-head] .tc-done-state'), 'Sent', 'it says it is done');
    await wf.close();
    const wf2 = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS }, edge: {
        'silo-action-run': [
          { body: { ok: true, action: { id: 'act-9', title: 'Send the PO' } } },
          { body: { ok: true, status: 'done', message: 'Sent' } },
        ] } });
    await wf2.evaluate(() => { window.__FAIL_WRITES__ = [{ table: 'silo_today_marks', code: '57014', times: 1 }]; });
    await pressAlt(wf2, 'Send the purchase order');
    await wf2.waitForFunction(() => /Approve/.test((document.querySelector('[data-head] [data-primary]') || {}).textContent || ''));
    await wf2.click('[data-head] [data-primary]');
    await wf2.waitForFunction(() => !!document.querySelector('[data-head] .tc-done-state'));
    R.eq(await wf2.locator('[data-head] .tc-reopened--bad').count(), 0, 'a failed watch never reads as "Not done"');
    R.has(await text(wf2, '[data-head] .tc-done-state'), 'could not start watching', 'the watch failure is said on its own');
    await wf2.close();

    R.test('two mailboxes: the press offers the choice and sends it back', async () => {});
    const mb = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS }, edge: {
        'silo-action-run': [
          { status: 409, body: { error: 'Two mailboxes can send this. Which one?', choices: ['Gmail · ops', 'Outlook · buying'] } },
          { body: { ok: true, action: { id: 'act-7', title: 'Send the PO' } } },
        ] } });
    await pressAlt(mb, 'Send the purchase order');
    await mb.waitForFunction(() => document.querySelectorAll('[data-head] .tc-choices button').length === 2);
    R.has(await text(mb, '[data-head] .tc-sheet'), 'Which one?', 'the refusal reads as the question it is');
    await mb.click('[data-head] .tc-choices button:has-text("Outlook · buying")');
    await mb.waitForFunction(() => /Approve/.test((document.querySelector('[data-head] [data-primary]') || {}).textContent || ''));
    const mbCalls = await mb.evaluate(() => window.__EDGE_CALLS__);
    R.eq(mbCalls[1].body.inputs.connection, 'Outlook · buying', 'the mailbox chosen goes back as the connection');
    R.eq(mbCalls[1].body.capability, 'send_po_email', 'for the card that was pressed, not the first one offered');
    await mb.close();

    R.test('at 390px: the cycle is one strip, breaks and what needs you first, and nothing overflows', async () => {});
    const narrow = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS } });
    await narrow.setViewportSize({ width: 390, height: 900 });
    await narrow.waitForTimeout(300);
    R.ok('no horizontal overflow', await narrow.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    R.ok('the ring gives way to the list', await narrow.locator('.tr-ring').isHidden() && await narrow.locator('.tr-list').isVisible());
    const items = await narrow.$$eval('.tr-list > li > button', (ns) => ns.map((n) => n.getAttribute('data-area') || ('gap:' + n.getAttribute('data-gap'))));
    R.eq(items[0], 'gap:launches>purchasing', 'a break leads the strip');
    R.ok('then the area that needs you most', await narrow.$eval('.tr-list > li > button[data-area]', (b) => b.classList.contains('tr-tone--neg')));
    R.ok('the strip runs across, above the work', await narrow.evaluate(() => {
      const l = document.querySelector('.tr-list').getBoundingClientRect(), f = document.querySelector('.tc-focus').getBoundingClientRect();
      return l.bottom <= f.top + 1 && getComputedStyle(document.querySelector('.tr-list')).display === 'flex';
    }));
    R.eq(await narrow.evaluate(() => getComputedStyle(document.querySelector('.tc-bottom')).position), 'sticky', 'the command bar stays on screen');
    await narrow.close();

    // ── 4b: nothing readable is not an all-clear ───────────────────────
    R.test('a page that read nothing never says nothing needs you', async () => {});
    const bad = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ALL_BAD } });
    R.has(await text(bad, '[data-head]'), 'None of the checks could be read');
    await bad.waitForTimeout(1600);
    R.eq(await bad.locator('.tc-banner--gone').count(), 0, 'a check that failed is never announced as gone quiet');
    R.eq((await kinds(bad)).sort().join(','), 'ap:unread,launches:unread,marketing:unread,purchasing:blind,sales:unread,stock:unread',
      'a watched area whose checks failed reads not read, never clear');
    R.ok('no hand-off it could not read is drawn as flowing or broken', (await segs(bad)).every((c) => /unread|none/.test(c)), JSON.stringify(await segs(bad)));
    R.ok('and no break is counted', await bad.locator('[data-breaks]').isHidden());
    await bad.close();
    R.test('a channel that never comes up never claims to be live', async () => {});
    const down = await suite.open('/v2/today.html', TABLES, { cachedCompany: CO, ready: READY,
      rpc: { chat_run_readonly_query: () => [] }, realtimeStatus: 'CHANNEL_ERROR' });
    await down.waitForTimeout(300);
    R.ok('the clock does not say live', !/live/.test(await text(down, '[data-clock]')), await text(down, '[data-clock]'));
    R.ok('nor the line under the field', !/live/.test(await text(down, '[data-now]')), await text(down, '[data-now]'));
    await down.close();

    R.test('with no story at all, the whole business is still drawn', async () => {});
    const none = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: () => [] } });
    R.eq((await kinds(none)).filter((x) => /:clear$/.test(x)).length, 5, 'every watched area clear, the unwatched one not');
    R.eq(await text(none, '[data-head] .tc-headline'), 'Nothing these checks watch needs you right now.');
    R.has(await text(none, '[data-now]'), 'Watching 5 of 6 areas', 'and how much of the business is watched is said');
    await none.close();
    const bare = await suite.open('/v2/today.html', Object.assign({}, TABLES, { silo_board_areas: [] }),
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: () => [] } });
    R.eq(await bare.locator('.tr-ring *').count(), 0, 'with no areas, no empty ring is drawn');
    await bare.close();

    // ── 10c: an open story holds while its check re-reads ──────────────
    R.test('an open story stays in the centre while its check re-reads last', async () => {});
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
    await openS(oo, 'odd.shape');
    await oo.evaluate(() => { window.__RR__ = window.SiloToday.refresh(); });
    await oo.waitForTimeout(300);
    R.eq(await focusKey(oo), 'odd.shape', 'mid-read the open story is still the focus');
    await oo.evaluate(() => window.__RR__);
    R.eq(await focusKey(oo), 'odd.shape', 'and still is once its answer lands');
    await oo.evaluate(() => { window.__QUIET__ = true; return window.SiloToday.refresh(); });
    R.eq(await focusKey(oo), 'stock.runway', 'a complete read without it hands the centre to the lead');
    await oo.close();

    R.test('a full loop at a laptop size: every name clear of the others and of the breaks', async () => {});
    const A14 = [['launches','Launches'],['purchasing','Purchasing and orders'],['stock','Stock and inventory'],['seo','Search and SEO'],
      ['marketing','Marketing and ads'],['affiliates','Affiliates'],['sales','Sales and orders'],['customers','Customers'],['returns','Returns'],
      ['cash','Cash and banking'],['ap','Money owed'],['cost','Product cost and margin'],['close','Accounting close'],['team','Team and tasks']]
      .map(([k, l], i) => ({ area_key: k, label: l, slot: (i + 1) * 10, open_href: '/v2/x.html', active: true }));
    const qf = (m) => `select '${m}' as m from t where company_entity_id = {{company}}`;
    const C14 = [['stock','F_RUN'],['marketing','F_DEP'],['sales','F_PACE'],['ap','F_BILL'],['returns','F_RET'],['launches','F_LAU'],['purchasing','F_PO']]
      .map(([a, m], i) => ({ check_key: a + '.f', area_key: a, title: a, slot: i, origin: 'shipped', active: true, query: qf(m) }));
    const H14 = [['launches','purchasing','F_HB1'],['purchasing','stock','F_HB2'],['cash','ap','F_HW']]
      .map(([f, t, m]) => ({ from_area: f, to_area: t, company_entity_id: null, active: true, query: qf(m) }));
    const FULL = (args) => {
      const q = String(args && args.query || '');
      const h = (o) => Object.assign({ stake_usd: null, stake_label: null, as_of: new Date().toISOString(), records: [], watch: 'w', open_href: null }, o);
      if (q.includes('F_HB1')) return [{ state: 'break', label: '4 in 14 days, nothing linked', n: 4, headline: 'x' }];
      if (q.includes('F_HB2')) return [{ state: 'break', label: '85 POs past their date', n: 85, headline: 'x' }];
      if (q.includes('F_HW')) return [{ state: 'weak', label: 'cash not stated', n: 1, headline: 'x' }];
      const st = { F_RUN: [907460, '~$3,582 a day of sales at risk'], F_DEP: [60000, '19.1% vs 15.7%'], F_PACE: [50000, '-11% vs last year'],
        F_BILL: [449760, '$449,760 in 14 days'], F_RET: [26509, '$26,509 refunded'], F_LAU: [30000, '17 past date'], F_PO: [90000, '85 past date'] };
      const k = Object.keys(st).find((x) => q.includes(x));
      return k ? [h({ headline: k + ' story.', stake_usd: st[k][0], stake_label: st[k][1], watch: k })] : [];
    };
    const full = await suite.open('/v2/today.html', Object.assign({}, TABLES, { silo_board_areas: A14, silo_today_checks: C14, silo_area_handoffs: H14 }),
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: FULL } });
    for (const [w, h] of [[1190, 770], [1288, 718], [1720, 958]]) {
      await full.setViewportSize({ width: w, height: h });
      await full.waitForTimeout(300);
      const hit = await full.evaluate(() => {
        const box = (n) => n.getBoundingClientRect();
        const L = [...document.querySelectorAll('.tr-ring .tr-label')].map((t) => ({ t: t.textContent, b: box(t) }));
        const M = [...document.querySelectorAll('.tr-ring .tr-plus')].map((c) => ({ t: '(+)', b: box(c) }));
        const over = (a, b) => a.b.left < b.b.right - 1 && a.b.right > b.b.left + 1 && a.b.top < b.b.bottom - 1 && a.b.bottom > b.b.top + 1;
        const out = [];
        L.forEach((a, i) => L.slice(i + 1).concat(M).forEach((b) => { if (over(a, b)) out.push(a.t + ' / ' + b.t); }));
        return { out, n: L.length };
      });
      R.eq(hit.n, 14, `${w}x${h}: every area is named`);
      R.eq(hit.out.join(' | '), '', `${w}x${h}: no area's words print over another's, or over a break`);
    }
    await full.close();

    // ── 8: listing match ───────────────────────────────────────────────
    R.test('the listing match never confirms a tie, and says how many', async () => {});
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
    R.eq(await focusKey(tie), 'launch.match');
    R.eq(await text(tie, '.tc-match-act button'), 'Confirm this listing', 'two ties of three leave one to confirm');
    await tie.click('.tc-match-act button');
    await tie.waitForFunction(() => (window.__QUERIES__ || []).some((x) => x.table === 'rpc:silo_confirm_launch_listings'));
    const sent = await tie.evaluate(() => (window.__QUERIES__ || []).filter((x) => x.table === 'rpc:silo_confirm_launch_listings')[0].args.p_pairs);
    R.eq(JSON.stringify(sent), '[{"readiness_id":"r-2","listing_title":"Game Day Hoodie 2"}]', 'and only that one is sent');
    await tie.close();
    const many = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: MATCH51 } });
    R.eq(await text(many, '.tc-match-act button'), 'Confirm the first 50', 'a press that links 50 of 51 never says "all"');
    await many.close();

    // ── the canvas: a story opened from the list keeps its words beside its evidence
    R.test('canvas: a story opened from the attention list starts at the top, beside its picture', async () => {});
    const cv = await suite.open('/v2/today.html?canvas=beacon', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS }, edge: EDGE });
    await cv.setViewportSize({ width: 1278, height: 637 });
    await cv.click('text=Online sales are 20% behind');
    await cv.waitForSelector('.tc-focus-story .tc-sheet--story');
    await cv.waitForTimeout(300);
    const lay = await cv.evaluate(() => {
      const b = (s) => document.querySelector(s).getBoundingClientRect();
      return { back: b('.tc-beacon-story-back'), head: b('.tc-focus-story .tc-headline'), sheet: b('.tc-focus-story .tc-sheet--story') };
    });
    R.ok('the back press is level with the top of the picture', Math.abs(lay.back.top - lay.sheet.top) <= 2, JSON.stringify(lay));
    R.ok('the headline sits beside the picture, not under it', lay.head.top < lay.sheet.bottom && lay.head.right <= lay.sheet.left, JSON.stringify(lay));
    await cv.close();
  } catch (err) {
    R.ok('suite ran without throwing', false, err && err.stack);
  } finally {
    await suite.close();
  }
  const out = R.summary();
  process.exit(out.fail ? 1 : 0);
})();
