/* /v2/today.html — ONE JOB, with the real page and the real renderer.
 *
 * Blake, 2026-12-11, on what PR 1 shipped: "This page looks like just suite
 * department lists. Not great. Or even close to our plan." So the suite tabs
 * are gone and this suite asserts the shape that replaced them, and mostly
 * asserts honesty rather than layout:
 *
 *   1. the page opens already full -- a question, a decision, numbered
 *      evidence, what moved -- with nothing to press or type first, and with
 *      NO department switcher anywhere on it
 *   2. the decision leads and carries its trade-off, not a fact and not a list
 *   3. every evidence row opens its own query AND the rows it returned, where
 *      it sits; the dock shows the DECLARED query, never the viewer's uuid
 *   4. a block whose query does not return the columns its kind promises is
 *      counted as broken, not drawn with blanks and not silently dropped
 *   5. a block that errors does not take the page down with it, and a page
 *      whose every block failed never reads as "nothing needs you"
 *   6. a truncated answer (a full 1000-row page) is refused, not drawn
 *   7. hostile text renders as TEXT -- asserted on the DOM, because a "no
 *      script ran" assertion depends on when the browser gives up on a failed
 *      fetch and passes in CI while failing locally
 *   8. the trace strip names only what was actually drawn
 *   9. every query reaches the database scoped to the active company
 *  10. no horizontal overflow at 390px, and the page is indented like the rest
 *      of the shell (the clipped left edge Blake photographed)
 *  11. the read clock says when it last looked and how much of it ran
 *  12. a check whose answer CHANGED since this browser last read it is lit, and
 *      nothing is lit on a first read -- it remembers, per workspace
 *
 * Mutations (CI runs each and requires the suite to FAIL):
 *   TODAY_BOARD_MUTATION=drawanyway     a block is drawn whatever its query returned
 *   TODAY_BOARD_MUTATION=silentcontract a block that broke its contract vanishes uncounted
 *   TODAY_BOARD_MUTATION=noscope        the company placeholder is left in the query
 *   TODAY_BOARD_MUTATION=dockleak       the dock shows the filled-in query instead of the declared one
 *   TODAY_BOARD_MUTATION=nodock         the chip stops opening the query and the rows
 *   TODAY_BOARD_MUTATION=innerhtml      a claim is written as markup
 *   TODAY_BOARD_MUTATION=blockkills     one failing block takes the whole page down
 *   TODAY_BOARD_MUTATION=falseallclear  a page that could not be read reads as an answer
 *   TODAY_BOARD_MUTATION=nofoot         the page stops saying the queries ran as the reader
 *   TODAY_BOARD_MUTATION=fullpage       a truncated 1000-row answer is drawn as an answer
 *   TODAY_BOARD_MUTATION=tracealways    the trace strip lights a block that was never drawn
 *   TODAY_BOARD_MUTATION=looseev        an evidence block may be drawn with no claim
 *   TODAY_BOARD_MUTATION=nomemory       a check whose answer changed is not noticed
 *   TODAY_BOARD_MUTATION=movedforever   every check claims to have moved on a first read
 *   TODAY_BOARD_MUTATION=followloose    a follow-up chip may point anywhere
 *   TODAY_BOARD_MUTATION=flushleft      the page loses the shell's own indent
 *   TODAY_BOARD_MUTATION=storeraw       the answers themselves are left in browser storage
 */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('today-board');

const MUTATIONS = {
  // The gap closer.
  capsaysall: ['/today-board.js', "          : ready.length > MATCH_CAP ? 'Confirm the first ' + MATCH_CAP\n", ''],
  tieconfirmed: ['/today-board.js', "    return !(Number(row.others) > 0) && !!row.readiness_id && !!row.listing;",
    "    return !!row.readiness_id && !!row.listing;"],
  matchfolded: ['/today-board.js', "        node = entry.rows.length ? drawMatch(entry, jobKey, !decisionHasMove(entries)) : null;\n        into = root;",
    "        node = entry.rows.length ? drawMatch(entry, jobKey, !decisionHasMove(entries)) : null;\n        into = det;"],
  matchtwoprimary: ['/today-board.js', "'bcn-btn' + (primary ? ' bcn-btn--primary tb-move' : '') + ' tb-match-all'",
    "'bcn-btn bcn-btn--primary tb-move tb-match-all'"],
  refusedaslinked: ['/today-board.js', "      if (!res || res.error) throw (res && res.error) || new Error('no answer');", ''],
  matchnoreread: ['/today-board.js', "    S.linking = false;\n    loadJob(jobKey, true);\n  }", "    S.linking = false;\n  }"],
  matchemptybroken: ['/today-board.js', '    if (!rows.length) return kind === MATCH;', '    if (!rows.length) return false;'],
  drawanyway: ['/today-board.js', 'if (!keeps(entry.block.kind, rows)) {', 'if (false) {'],
  // A block that broke its own contract must be COUNTED, or a malfunction is
  // indistinguishable from "there was nothing to say".
  silentcontract: ['/today-board.js', '          entry.broken = true;\n', ''],
  noscope: ['/today-board.js', "return String(query).split('{{company}}').join(companyLiteral());",
    'companyLiteral(); return String(query);'],
  // The dock is the page's claim to be checkable. It must show the query as
  // the migration declared it, not the viewer's own uuid pasted in.
  dockleak: ['/today-board.js', "return String(query).split('{{company}}').join('$company').trim();",
    'return fill(query).trim();'],
  // Both places a dock is opened from: the numbered row, and the node on the
  // ring. Removing one alone leaves the other able to answer for it.
  nodock: ['/today-board.js', '    if (S.open[entry.block.block_key]) sec.appendChild(drawDock(entry));', '',
    '    if (S.open[entry.block.block_key]) wrap.appendChild(drawDock(entry));', ''],
  innerhtml: ['/today-board.js', "    main.appendChild(el('div', 'tb-ev-claim', row.claim));",
    "    var c = el('div', 'tb-ev-claim'); c.innerHTML = row.claim; main.appendChild(c);"],
  blockkills: ['/today-board.js',
    'function (err) { settle(entry, [], err); }',
    'function (err) { throw err; }'],
  falseallclear: ['/today-board.js', '      if (entry.failed || entry.broken) { broke += 1; return; }',
    '      if (entry.failed || entry.broken) { return; }'],
  nofoot: ['/today-board.js', "    root.appendChild(el('div', 'tb-foot',\n      'Every query here ran as you'",
    "    if (false) root.appendChild(el('div', 'tb-foot',\n      'Every query here ran as you'"],
  fullpage: ['/today-board.js', "    if (r.data.length >= 1000) throw new Error('Block returned a full page');", ''],
  // The trace strip says what the page looked at. A pill for a block the page
  // could not draw is the page claiming a check it never showed.
  tracealways: ['/today-board.js', "      var state = entry.pending ? 'live'\n        : (entry.failed || entry.broken) ? 'bad'\n        : entry.moved ? 'moved' : 'ok';",
    "      var state = 'ok';"],
  // "What moved since you last looked" is the end of the thing v4 exists to
  // kill: a board that reads identically every morning. A page that cannot
  // notice a change, and one that claims everything changed, are both lies.
  nomemory: ['/today-board.js', '      if (slot.sig !== sig) S.moved[key] = true;', ''],
  movedforever: ['/today-board.js', '    entry.moved = !!S.moved[key];', '    entry.moved = true;'],
  // What it remembers is a DIGEST. localStorage outlives a sign-out, and these
  // blocks answer with bank balances and the last four of an account.
  storeraw: ['/today-board.js', "    return ('0000000' + a.toString(16)).slice(-8) + ('0000000' + b.toString(16)).slice(-8);",
    '    return text;'],
  // A chip with nowhere to go says nothing, so an href this page will not
  // follow must not become one.
  followloose: ['/today-board.js', '      if (!href || !hrefOk(href)) return;', ''],
  // The bug Blake photographed: .tb-wrap is a sibling of .bcn-header, which
  // has padding of its own, so without padding here the headline sits flush
  // against the sidebar while the page title is indented.
  flushleft: ['/today-board.css', '  padding: 30px clamp(18px, 3.4vw, 46px) 90px;', '  padding: 30px 0 90px;'],
  looseev: ['/today-board.js', "    evidence: ['claim'],", '    evidence: [],'],
  // A wire naming a block that is not on the ring would be drawn to an edge
  // of the canvas: a hand-off between two things the reader cannot see.
  ringghost: ['/today-circuit.js', '      if (a === undefined || b === undefined || a === b) return;', ''],
  // A dropped hand-off counted as nothing: the ring would print a verdict
  // over hand-offs it never read.
  hubsilent: ['/today-circuit.js', '    var dropped = Math.max(0, (links || []).length - ws.length);',
    '    var dropped = 0;'],
  // A press on the node the ring opened on, doing nothing.
  pickdead: ['/today-board.js', '          if (S.open[key]) delete S.open[key]; else S.open[key] = true;',
    '          delete S.open[key]; S.pick = null;'],
  // A node must be as bad as the WORST wire touching it. Taking the best
  // instead hides the break behind a node that reads fine.
  ringworse: ['/today-circuit.js', "      if (RANK[w.state] > RANK[st[w.a]]) st[w.a] = w.state;",
    "      if (RANK[w.state] < RANK[st[w.a]]) st[w.a] = w.state;"],
  // The numbered evidence is what a narrow screen draws. Folding it away
  // everywhere would make the ring the only way in.
  // The ring hiding every numbered check, including the ones it has no node
  // for: those claims then exist nowhere above 861px.
  ringhidesall: ['/today-circuit.css', '.tb-wrap--ring .tb-ev--onring { display: none; }',
    '.tb-wrap--ring .tb-ev { display: none; }'],
  // PR 5: the audience, the nodes that travel, and the coverage lens.
  // A switcher that is never drawn leaves the page on one loop for good.
  noswitch: ['/today-board.js', '    if (list.length > 1) {\n      var seg', '    if (false) {\n      var seg'],
  // A press on an audience that moves the pill and leaves the loop where it was.
  audiencesticky: ['/today-board.js', '    S.job = mine[0].job_key;\n    S.open = {};', '    S.open = {};'],
  // Nodes that simply reappear in their new slots: the page reloads instead
  // of recomposing, which is the whole of what Blake asked for.
  notravel: ['/today-circuit.js', "    if (!to || typeof node.animate !== 'function') return;",
    '    return;'],
  // A node redrawn mid-move starting its move over, or landing early: the
  // board redraws on every answer, so without this the travel lasts a frame.
  travelrestart: ['/today-circuit.js', '      if (elapsed > 0) anim.currentTime = elapsed;', '',
    '      from = f.from;\n      elapsed = now - f.start;', '      elapsed = 0;\n      return;'],
  // Keyframes holding only the offset: while an animation runs it overrides
  // the transform attribute, so the node would start from the middle of the
  // drawing rather than from where it was.
  travelrelative: ['/today-circuit.js',
    "        [{ transform: 'translate(' + from.x.toFixed(1) + 'px,' + from.y.toFixed(1) + 'px)' },\n         { transform: 'translate(' + to.x.toFixed(1) + 'px,' + to.y.toFixed(1) + 'px)' }],",
    "        [{ transform: 'translate(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px)' },\n         { transform: 'translate(0px,0px)' }],"],
  // An area nothing is watching, drawn in the same colour as a watched one.
  covblind: ['/today-board.js', "    if (v === 'nothing is watching it') return 'bad';", ''],
  // The dot-dot refusal dropped: the pattern alone allows /v2/../anything.
  covhreflax: ['/today-board.js', "    return HREF_OK.test(href) && href.indexOf('..') < 0;", '    return HREF_OK.test(href);'],
  // A lens that could not be read drawing as an empty table, which reads as
  // nothing being unwatched.
  covsilentfail: ['/today-board.js',
    "      wrap.appendChild(el('div', 'tb-empty',\n        'What is watched could not be read, so nothing here says the board is covering your work.'));\n      return wrap;",
    '      return wrap;'],
  ringonly: ['/today-circuit.css', '@media (min-width: 861px) {\n  /* Only the checks the ring ANSWERED FOR. A check no hand-off names has no\n     node, so hiding its row would take it off the page entirely. */\n  .tb-wrap--ring .tb-sec--empty,',
    '@media (min-width: 1px) {\n  .tb-wrap--ring .tb-sec--empty,'],
};
const MUT = process.env.TODAY_BOARD_MUTATION || '';
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }
const stale = (name, rel) => {
  console.error(`mutation ${name}: pattern missing in ${rel} -- the mutation is stale, not caught`);
  process.exit(3);
};
// A mutation is [file, from, to, from, to, ...]: some guards only stage
// anything when they all go at once, and removing one of three while the
// other two still block the press is a mutation that reads as caught while
// testing nothing.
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
const HOSTILE = '<img src=x onerror="window.__PWNED__=1">';

const JOBS = [
  { job_key: 'job.launch', question: 'Can we still run the next launch?', slot: 10 },
];

const BLOCKS = [
  { block_key: 'job.decision', job_key: 'job.launch', slot: 10, kind: 'decision', title: null, subtitle: null,
    query: "select 'DECIDE' as marker where company_entity_id = {{company}}" },
  { block_key: 'job.ev.one', job_key: 'job.launch', slot: 20, kind: 'evidence', title: 'Launch record',
    subtitle: 'A launch with nothing linked is a container nobody carried through.',
    query: "select 'EV1' as marker where company_entity_id = {{company}}" },
  { block_key: 'job.ev.two', job_key: 'job.launch', slot: 30, kind: 'evidence', title: 'Stock on it', subtitle: null,
    query: "select 'EV2' as marker where company_entity_id = {{company}}" },
  // An evidence block whose query answers with a column this kind cannot
  // draw: a column renamed under the block.
  { block_key: 'job.ev.three', job_key: 'job.launch', slot: 35, kind: 'evidence', title: 'Money behind it', subtitle: null,
    query: "select 'EV3' as marker where company_entity_id = {{company}}" },
  // The hand-offs between those three checks: what the ring is drawn from.
  // One of the four names a block that is not on the ring.
  { block_key: 'job.links', job_key: 'job.launch', slot: 15, kind: 'link', title: null, subtitle: null,
    query: "select 'LINKS' as marker where company_entity_id = {{company}}" },
  // Readable, and named by NO hand-off: what workspace-wide AP and cash are
  // on the live board. It has no node, so its row has to stay on the page.
  { block_key: 'job.ev.wide', job_key: 'job.launch', slot: 36, kind: 'evidence', title: 'Money across the workspace', subtitle: null,
    query: "select 'EVWIDE' as marker where company_entity_id = {{company}}" },
  { block_key: 'job.ev.broken', job_key: 'job.launch', slot: 40, kind: 'evidence', title: 'Half a claim', subtitle: null,
    query: "select 'SHORT' as marker where company_entity_id = {{company}}" },
  // One that cannot run at all, which is what a statement timeout looks like.
  { block_key: 'job.ev.angry', job_key: 'job.launch', slot: 50, kind: 'evidence', title: 'A block that errors', subtitle: null,
    query: "select 'ERROR' as marker where company_entity_id = {{company}}" },
  // One that answers with a full page, which means its answer was truncated.
  { block_key: 'job.ev.huge', job_key: 'job.launch', slot: 60, kind: 'evidence', title: 'A truncated answer', subtitle: null,
    query: "select 'HUGE' as marker where company_entity_id = {{company}}" },
  // A kind this page does not draw: the suite kinds PR 1 shipped. It must not
  // reach the page, and must not be counted as a check it looked at.
  { block_key: 'job.stray', job_key: 'job.launch', slot: 70, kind: 'lead', title: 'A kind from PR 1', subtitle: null,
    query: "select 'STRAY' as marker where company_entity_id = {{company}}" },
  { block_key: 'job.moved', job_key: 'job.launch', slot: 80, kind: 'moved', title: 'What moved since yesterday', subtitle: null,
    query: "select 'MOVED' as marker where company_entity_id = {{company}}" },
  { block_key: 'job.quiet', job_key: 'job.launch', slot: 90, kind: 'quiet', title: null, subtitle: null,
    query: "select 'QUIET' as marker where company_entity_id = {{company}}" },
  // Follow-ups: a count it can read now, and the page that owns the work. One
  // of the two rows points somewhere this page will not follow.
  { block_key: 'job.follow', job_key: 'job.launch', slot: 95, kind: 'followup', title: null, subtitle: null,
    query: "select 'FOLLOW' as marker where company_entity_id = {{company}}" },
];

// One router, keyed on the marker each declared query carries. The ARGUMENTS
// are inspected too: the company has to arrive as a uuid literal, because the
// whole scoping argument rests on it.
//
// This function is SERIALISED into the page by the harness, so it can close
// over nothing: every value it needs is written out here. A reference to an
// outer const throws inside the page, every block fails, and the page reads
// as a board that found nothing -- which looks exactly like a page bug.
const ANSWERS = (args) => {
  const ID = '11111111-1111-1111-1111-111111111111';
  const HOSTILE_IN = '<img src=x onerror="window.__PWNED__=1">';
  const q = String((args && args.query) || '');
  if (!q.includes("'" + ID + "'::uuid")) return { __error: { message: 'the query was not scoped' } };
  if (q.includes('{{company}}')) return { __error: { message: 'the placeholder was not filled' } };
  if (q.includes('DECIDE')) {
    return [{ headline: 'Nothing on Tech Travel Collection can sell.',
      tradeoff: 'Pull those products off the launch, or run it short. Stock is read from the snapshot, not from the purchase order status.',
      open_label: 'Review unmatched products', open_href: '/v2/launch-calendar.html' }];
  }
  if (q.includes('EV1')) {
    return [{ claim: 'The record reads planned and carries 8 products.',
      detail: 'Tech Travel Collection · Dec 10' }];
  }
  if (q.includes('EV2')) {
    return [{ claim: HOSTILE_IN, detail: 'Snapshot taken Dec 11 00:10' }];
  }
  if (q.includes('LINKS')) {
    return [{ from_key: 'job.ev.one', to_key: 'job.ev.two', state: 'break', mark: 'nothing linked to measure' },
      { from_key: 'job.ev.two', to_key: 'job.ev.three', state: 'weak', mark: 'a promo shares one pool' },
      { from_key: 'job.ev.three', to_key: 'job.ev.one', state: 'flow', mark: null },
      { from_key: 'job.ev.one', to_key: 'job.ev.ghost', state: 'break', mark: 'to a block not on the ring' }];
  }
  if (q.includes('EVWIDE')) {
    return [{ claim: 'A workspace-wide check that this launch does not hand off to.',
      open_label: 'Open in Request Manager', open_href: '/v2/request_manager.html' }];
  }
  if (q.includes('EV3')) {
    return [{ claim: '$3,711,713 is waiting to be paid across 225 requests.',
      detail: 'A discount weekend is a money question as well as a marketing one',
      open_label: 'Open in Request Manager', open_href: '/v2/request_manager.html' }];
  }
  if (q.includes('SHORT')) return [{ headline: 'a claim by another name' }];
  if (q.includes('ERROR')) return { __error: { message: 'canceling statement due to statement timeout' } };
  if (q.includes('HUGE')) {
    const rows = [];
    for (let i = 0; i < 1000; i++) rows.push({ claim: 'row ' + i });
    return rows;
  }
  if (q.includes('STRAY')) return [{ headline: 'from the old board', detail: 'and not drawn here' }];
  if (q.includes('MOVED')) {
    return [{ label: 'Requests raised', value: '16', note: '$167,096 in 24 hours' },
      { label: 'Orders yesterday', value: '1,499', note: '$93,909' }];
  }
  if (q.includes('QUIET')) return [{ label: 'Also checked and not raised here: 292 purchase orders.' }];
  if (q.includes('FOLLOW')) {
    return [{ label: '14 launches in the window with nothing linked', open_href: '/v2/launch-calendar.html' },
      { label: 'somewhere else entirely', open_href: 'https://example.com/v2/x.html' }];
  }
  return [];
};

// The same board on a later visit, with ONE check answering differently. Used
// to prove the page notices, and says so.
const ANSWERS_LATER = (args) => {
  const ID = '11111111-1111-1111-1111-111111111111';
  const q = String((args && args.query) || '');
  if (!q.includes("'" + ID + "'::uuid")) return { __error: { message: 'the query was not scoped' } };
  if (q.includes('DECIDE')) {
    return [{ headline: 'Nothing on Tech Travel Collection can sell.',
      tradeoff: 'Pull those products off the launch, or run it short. Stock is read from the snapshot, not from the purchase order status.',
      open_label: 'Review unmatched products', open_href: '/v2/launch-calendar.html' }];
  }
  if (q.includes('EV1')) {
    return [{ claim: 'The record reads planned and carries 11 products.',
      detail: 'Tech Travel Collection · Dec 10' }];
  }
  if (q.includes('EV2')) return [{ claim: 'Snapshot unchanged', detail: 'Snapshot taken Dec 11 00:10' }];
  if (q.includes('LINKS')) {
    return [{ from_key: 'job.ev.one', to_key: 'job.ev.two', state: 'break', mark: 'nothing linked to measure' },
      { from_key: 'job.ev.two', to_key: 'job.ev.three', state: 'weak', mark: 'a promo shares one pool' },
      { from_key: 'job.ev.three', to_key: 'job.ev.one', state: 'flow', mark: null },
      { from_key: 'job.ev.one', to_key: 'job.ev.ghost', state: 'break', mark: 'to a block not on the ring' }];
  }
  if (q.includes('EVWIDE')) {
    return [{ claim: 'A workspace-wide check that this launch does not hand off to.',
      open_label: 'Open in Request Manager', open_href: '/v2/request_manager.html' }];
  }
  if (q.includes('EV3')) {
    return [{ claim: '$3,711,713 is waiting to be paid across 225 requests.',
      detail: 'A discount weekend is a money question as well as a marketing one',
      open_label: 'Open in Request Manager', open_href: '/v2/request_manager.html' }];
  }
  if (q.includes('SHORT')) return [{ headline: 'a claim by another name' }];
  if (q.includes('ERROR')) return { __error: { message: 'canceling statement due to statement timeout' } };
  if (q.includes('HUGE')) {
    const rows = [];
    for (let i = 0; i < 1000; i++) rows.push({ claim: 'row ' + i });
    return rows;
  }
  if (q.includes('MOVED')) return [{ label: 'Requests raised', value: '16', note: '$167,096 in 24 hours' }];
  if (q.includes('QUIET')) return [{ label: 'Also checked and not raised here: 292 purchase orders.' }];
  if (q.includes('FOLLOW')) {
    return [{ label: '14 launches in the window with nothing linked', open_href: '/v2/launch-calendar.html' }];
  }
  return [];
};

// ── PR 5: two audiences, each with its loop, and the coverage lens ──
// Blake, 2026-12-12: "Should be owner executive cant just be one person?" Each
// audience is one job. Money owed and cost are on BOTH loops under the same
// AREA, measured by a different check in each -- which is what travels.
const JOBS2 = [
  { job_key: 'job.launch', question: 'Can we still run the next launch?', slot: 10,
    audience: 'owner', audience_label: 'Owner' },
  { job_key: 'job.money', question: 'Is the money moving?', slot: 20,
    audience: 'executive', audience_label: 'Executive' },
];
const blk = (key, job, slot, kind, title, area, marker) => ({
  block_key: key, job_key: job, slot, kind, title, subtitle: null, area_key: area,
  query: "select '" + marker + "' as marker where company_entity_id = {{company}}" });
const BLOCKS2 = [
  blk('l.decision', 'job.launch', 10, 'decision', null, 'launches', 'LDEC'),
  blk('l.links', 'job.launch', 15, 'link', null, 'launches', 'LLINKS'),
  blk('l.record', 'job.launch', 20, 'evidence', 'Launch record', 'launches', 'LREC'),
  blk('l.stock', 'job.launch', 30, 'evidence', 'Stock on it', 'stock', 'LSTOCK'),
  blk('l.owed', 'job.launch', 40, 'evidence', 'Money behind it', 'ap', 'LOWED'),
  blk('l.cost', 'job.launch', 50, 'evidence', 'Why margin is not quoted', 'cost', 'LCOST'),
  blk('m.decision', 'job.money', 10, 'decision', null, 'ap', 'MDEC'),
  blk('m.links', 'job.money', 15, 'link', null, 'ap', 'MLINKS'),
  blk('m.owed', 'job.money', 20, 'evidence', 'What is owed', 'ap', 'MOWED'),
  blk('m.cash', 'job.money', 30, 'evidence', 'What the bank states', 'cash', 'MCASH'),
  blk('m.orders', 'job.money', 40, 'evidence', 'Bills still coming', 'purchasing', 'MORDERS'),
  blk('m.cost', 'job.money', 50, 'evidence', 'What can be priced', 'cost', 'MCOST'),
  { block_key: 'board.coverage', job_key: null, slot: 10, kind: 'coverage', title: 'What is watched',
    subtitle: 'Asks count the questions you can read, your own unless you are an exec.', area_key: null,
    query: "select 'COVERAGE' as marker where company_entity_id = {{company}}" },
];
// Serialised into the page: closes over nothing.
const ANSWERS2 = (args) => {
  const ID = '11111111-1111-1111-1111-111111111111';
  const q = String((args && args.query) || '');
  if (!q.includes("'" + ID + "'::uuid")) return { __error: { message: 'the query was not scoped' } };
  const ev = (claim) => [{ claim: claim, detail: 'fixture' }];
  if (q.includes('LDEC')) {
    return [{ headline: 'We cannot verify stock for 8 launch products.',
      tradeoff: 'Match them to stock, or run the launch short.',
      open_label: 'Review unmatched products', open_href: '/v2/launch-calendar.html' }];
  }
  if (q.includes('MDEC')) {
    return [{ headline: '$3,441,974 is owed against $52,711 the bank has stated.',
      tradeoff: '152 requests are past their due date',
      open_label: 'Open in Request Manager', open_href: '/v2/request_manager.html' }];
  }
  if (q.includes('LLINKS')) {
    return [{ from_key: 'l.record', to_key: 'l.stock', state: 'flow', mark: null },
      { from_key: 'l.stock', to_key: 'l.owed', state: 'break', mark: '8 of 8 not matched to stock' },
      { from_key: 'l.owed', to_key: 'l.cost', state: 'flow', mark: null },
      { from_key: 'l.cost', to_key: 'l.record', state: 'weak', mark: 'cost on 2 of 8' }];
  }
  if (q.includes('MLINKS')) {
    return [{ from_key: 'm.owed', to_key: 'm.cash', state: 'break', mark: 'owed is more than the bank states' },
      { from_key: 'm.cash', to_key: 'm.orders', state: 'weak', mark: '82 orders past their arrival date' },
      { from_key: 'm.orders', to_key: 'm.cost', state: 'weak', mark: 'cost on 2 of 21,598' },
      { from_key: 'm.cost', to_key: 'm.owed', state: 'flow', mark: null }];
  }
  if (q.includes('LREC')) return ev('The record reads planned.');
  if (q.includes('LSTOCK')) return ev('8 of 8 products are not in the stock snapshot.');
  if (q.includes('LOWED')) return ev('$3,441,974 is waiting to be paid.');
  if (q.includes('LCOST')) return ev('Unit cost is set on 2 of 8 of its products.');
  if (q.includes('MOWED')) return ev('$3,441,974 is waiting to be paid across 224 requests.');
  if (q.includes('MCASH')) return ev('The bank states $52,711 across 1 accounts.');
  if (q.includes('MORDERS')) return ev('82 open orders are past the date they were due to arrive.');
  if (q.includes('MCOST')) return ev('Unit cost is set on 2 of 21,598 products.');
  if (q.includes('COVERAGE')) {
    return [
      { area: 'Purchasing and orders', checks: '0', wired: '0', asks: '228', state: 'nothing is watching it',
        open_href: '/v2/po-report.html', note: null },
      { area: 'Sales and orders', checks: '1', wired: '0', asks: '323', state: 'watched, not on a loop',
        open_href: '/v2/../pages/login.html', note: null },
      { area: 'Affiliates', checks: '0', wired: '0', asks: '47', state: 'nothing is watching it',
        open_href: '/v2/affiliates/index.html', note: null },
      { area: 'Money owed', checks: '3', wired: '2', asks: '21', state: 'watched',
        open_href: 'https://example.com/v2/x.html', note: null },
      { area: 'Checks filed under no area', checks: '1', wired: '0', asks: '0',
        state: 'in none of the figures above', open_href: null,
        note: 'a check with no area is counted here and nowhere else' },
    ];
  }
  return [];
};
// The lens answering with a column renamed under it.
const ANSWERS2_BADCOV = (args) => {
  const ID = '11111111-1111-1111-1111-111111111111';
  const q = String((args && args.query) || '');
  if (!q.includes("'" + ID + "'::uuid")) return { __error: { message: 'the query was not scoped' } };
  if (q.includes('LDEC')) {
    return [{ headline: 'We cannot verify stock for 8 launch products.',
      tradeoff: 'Match them to stock, or run the launch short.',
      open_label: 'Review unmatched products', open_href: '/v2/launch-calendar.html' }];
  }
  if (q.includes('COVERAGE')) return [{ area: 'Purchasing and orders', checks: '0', wired: '0' }];
  return [];
};
const TABLES2 = {
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin',
    department: 'accounting', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }],
  silo_board_jobs: JOBS2,
  silo_board_blocks: BLOCKS2,
};

// ── The gap closer: a launch product that sells under another name ──
// Blake, 2026-12-12, on Tech Travel: "shopify has different names so this
// reads as false claims cause is ready technically". The decision says NOT
// LINKED and carries no button; the likely listings sit under it with the one
// primary press. Serialised into the page: closes over nothing, and keeps its
// state on window so a confirm changes what the next reading returns.
const JOBS3 = [{ job_key: 'job.launch', question: 'Can we still run the next launch?', slot: 10,
  audience: 'owner', audience_label: 'Owner' }];
const BLOCKS3 = [
  blk('g.decision', 'job.launch', 10, 'decision', null, 'launches', 'GDEC'),
  { block_key: 'g.match', job_key: 'job.launch', slot: 12, kind: 'match', title: 'Likely listings',
    subtitle: null, area_key: 'stock',
    query: "select 'GMATCH' as marker where company_entity_id = {{company}}" },
  blk('g.stock', 'job.launch', 30, 'evidence', 'Stock on it', 'stock', 'GSTOCK'),
];
const ANSWERS3 = (args) => {
  const q = String((args && args.query) || '');
  const linked = !!window.__LINKED__;
  if (q.includes('GDEC')) {
    return linked
      ? [{ headline: 'Tech Travel Collection can sell everything on it.', tradeoff: 'Measured against the stock snapshot.',
        open_label: 'Open in Launch Calendar', open_href: '/v2/launch-calendar.html' }]
      : [{ headline: 'None of the 3 products on Tech Travel Collection is linked to the listing it sells under.',
        tradeoff: 'Until then this is a naming gap, not proof they cannot sell.', open_label: null, open_href: null }];
  }
  if (q.includes('GMATCH')) {
    if (linked) return [];
    return [
      { readiness_id: 'r-1', product: 'Flag Man Tech Travel Hoodie - Washed Black',
        listing: 'Game Day Comfort Hoodie - Washed Black', units: '114', reason: 'Same hoodie, Washed Black in its SKU and its name', others: 0 },
      { readiness_id: 'r-2', product: 'Flag Man Youth Tech Travel Hoodie - HT Grey',
        listing: 'Game Day Comfort Youth Hoodie - Heather Grey', units: '1,025', reason: 'Same hoodie, HT Grey in its SKU', others: 0 },
      { readiness_id: 'r-3', product: 'Twin Jacket - Navy', listing: 'Bench Jacket - Navy', units: '6',
        reason: 'Same jacket, Navy in its name · 1 other listing scores the same', others: 1 },
    ];
  }
  if (q.includes('GSTOCK')) return [{ claim: linked ? 'Every product on it has units in the snapshot.'
    : '3 of its 3 products are not linked to the listing they sell under, so their units are not counted.' }];
  return [];
};
// A launch with a REAL stock problem as well: the decision keeps its own move
// (another page), so the listings' Confirm all is not a second primary.
const ANSWERS3_BOTH = (args) => {
  const q = String((args && args.query) || '');
  if (q.includes('GDEC')) {
    return [{ headline: 'One of 4 products on Tech Travel Collection has no units to sell.',
      tradeoff: 'Pull it off the launch, or run it short.', open_label: 'Open in Launch Calendar',
      open_href: '/v2/launch-calendar.html' }];
  }
  if (q.includes('GMATCH')) {
    return [{ readiness_id: 'r-1', product: 'Flag Man Tech Travel Hoodie - Washed Black',
      listing: 'Game Day Comfort Hoodie - Washed Black', units: '114', reason: 'Same hoodie', others: 0 }];
  }
  if (q.includes('GSTOCK')) return [{ claim: '1 of its 4 products has no units in the snapshot.' }];
  return [];
};
// More confirmable products than one call may link: the press must say it
// links the first 50, not "all 51". Serialised into the page, so the rows are
// built inside and close over nothing.
const ANSWERS3_MANY = (args) => {
  const q = String((args && args.query) || '');
  if (q.includes('GDEC')) {
    return window.__LINKED__ ? [{ headline: 'One of 51 products on Big Drop is not linked to the listing it sells under.',
      tradeoff: 'Until then this is a naming gap.', open_label: null, open_href: null }]
      : [{ headline: 'None of the 51 products on Big Drop is linked to the listing it sells under.',
        tradeoff: 'Until then this is a naming gap.', open_label: null, open_href: null }];
  }
  if (q.includes('GMATCH')) {
    const n = window.__LINKED__ ? 1 : 51;
    const out = [];
    for (let i = 0; i < n; i++) {
      out.push({ readiness_id: 'm-' + i, product: 'Tee ' + i + ' - Navy', listing: 'Shop Tee ' + i + ' - Navy',
        units: '1', reason: 'Same tee, Navy in its SKU', others: 0 });
    }
    return out;
  }
  return [];
};
const CONFIRM_OK = (args) => {
  window.__LINKED__ = true;
  return ((args && args.p_pairs) || []).length;
};
const CONFIRM_REFUSED = () => ({ __error: { message: 'That launch product could not be changed, so nothing was linked.' } });
const TABLES3 = {
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin',
    department: 'accounting', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }],
  silo_board_jobs: JOBS3,
  silo_board_blocks: BLOCKS3,
};

const TABLES = {
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin',
    department: 'accounting', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }],
  silo_board_jobs: JOBS,
  silo_board_blocks: BLOCKS,
};

const READY = () => !!document.querySelector('#tb-root .tb-decision-head')
  || !!document.querySelector('#tb-root .tb-empty');

const text = (page, sel) => page.$eval(sel, (e) => e.textContent.trim());
const keys = (page) => page.$$eval('#tb-root [data-block]', (ns) => ns.map((n) => n.dataset.block));

(async () => {
  // 820px: below the 861px the ring needs, so the checks below run against
  // the numbered evidence -- the shape a narrow screen draws, and the shape
  // every screen draws when no link block ships. The ring gets its own pass
  // at 1400 further down.
  const suite = await startSuite({ viewport: { width: 820, height: 1000 }, transform });
  try {
    const page = await suite.open('/v2/today-board.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS } });

    // ── 1: already full, and not a department menu ─────────────────────
    R.test('the page opens already answered, with no tabs and nothing to type', async () => {});
    R.has(await text(page, '.tb-kick-q'), 'Can we still run the next launch?',
      'the question the page answers is on it, in the words a person asks it');
    R.eq(await page.locator('#tb-root [data-suite]').count(), 0,
      'no suite or department switcher anywhere -- the tabs were the failure');
    R.eq(await page.locator('#tb-root .bcn-tabs').count(), 0,
      'one job ships, so there is no switcher at all');
    R.ok('nothing on the page asks for a question first',
      !(await page.locator('#tb-root textarea, #tb-root input[type=text]').count()));

    // ── 2: the decision leads ──────────────────────────────────────────
    R.test('the decision leads, and carries its trade-off', async () => {});
    R.has(await text(page, '.tb-decision-head'), 'can sell', 'a decision in a sentence');
    R.has(await text(page, '.tb-decision-trade'), 'or run it short',
      'and what it costs either way');
    const firstBlock = (await keys(page))[0];
    R.eq(firstBlock, 'job.decision', 'and it is the first thing on the page');

    // ── 2b: one decision, why, one next move ───────────────────────────
    // Blake, 2026-12-12, on the first cut of the ring: "the actual decision
    // gets buried. It's still a list of checks, just arranged in a circle."
    // So the main view is the decision, the trade-off that is its why, and
    // ONE move -- and everything the decision was read off is folded away
    // until it is asked for, at every width.
    R.test('the main view is one decision, its why, and one next move', async () => {});
    R.eq(await page.locator('#tb-root .tb-decision-acts .bcn-btn').count(), 1,
      'exactly one next move on the main view');
    R.eq(await page.locator('#tb-root .tb-ev:visible').count(), 0,
      'and no check is on it until it is asked for');
    R.eq(await page.locator('.tc-wrap:visible').count(), 0, 'nor the ring');
    R.eq(await page.$eval('#tb-why', (b) => b.getAttribute('aria-expanded')), 'false',
      'the fold says it is shut');
    R.has(await text(page, '#tb-why'), 'checks', 'and says how much is behind the decision');
    await page.click('#tb-why');
    await page.waitForFunction(() => !!document.querySelector('.tb-ev'));
    R.eq(await page.$eval('#tb-why', (b) => b.getAttribute('aria-expanded')), 'true',
      'and opens on a press');

    // ── 3: numbered evidence that opens its own query ───────────────────
    R.test('evidence is numbered, and each row opens its query and its rows', async () => {});
    const nums = await page.$$eval('.tb-ev .tb-ev-num', (ns) => ns.map((n) => n.textContent.trim()));
    R.eq(nums.join(','), '01,02,03,04',
      'the four readable evidence rows are numbered in order, in the margin, as the mockup numbers them');
    R.eq(await page.locator('.tb-dock').count(), 0, 'nothing is open until it is asked for');
    await page.click('.tb-ev[data-block="job.ev.one"] .tb-chip');
    await page.waitForFunction(() => !!document.querySelector('.tb-dock'));
    const sql = await text(page, '.tb-dock-sql');
    R.has(sql, "select 'EV1' as marker", 'the dock shows the query that ran');
    R.has(sql, '$company', 'declared as the migration wrote it');
    R.ok('and never pastes the viewer\'s own company id into the page',
      !sql.includes('11111111-1111-1111-1111-111111111111'));
    R.has(await text(page, '.tb-dock-table'), 'The record reads planned',
      'and the rows it returned, so the claim can be checked rather than trusted');
    R.has(await text(page, '.tb-dock-note'), 'container nobody carried through',
      'and what those rows are not, which is the half the rows cannot tell you');
    R.eq(await page.$eval('.tb-ev[data-block="job.ev.one"] .tb-chip',
      (b) => b.getAttribute('aria-expanded')), 'true');

    // ── 4, 5, 6: a block that cannot be trusted is counted, not drawn ───
    const drawn = await keys(page);
    R.test('a block that broke its contract, errored or truncated is not drawn', async () => {});
    R.ok('the block missing its claim is not on the page', !drawn.includes('job.ev.broken'));
    R.ok('the failing block is not on the page', !drawn.includes('job.ev.angry'));
    R.ok('the truncated answer is not on the page', !drawn.includes('job.ev.huge'));
    R.ok('a kind this page does not draw never reaches it', !drawn.includes('job.stray'));
    R.eq(drawn.join(','), 'job.decision,job.ev.one,job.ev.two,job.ev.three,job.ev.wide,job.moved,job.follow',
      'decision, evidence, what moved, then where to go next -- in that order whatever order they arrived in');
    R.ok('the quiet line is drawn, without a heading', !!(await page.locator('.tb-quiet').count()));
    R.has(await text(page, '#tb-root .tb-empty'), '3 checks could not be read',
      'and a partly-read answer says what is missing from it');

    // ── 8: the trace strip ─────────────────────────────────────────────
    R.test('the trace strip names only the checks that answered', async () => {});
    const pillClasses = await page.$$eval('.tb-trace .tb-pill', (ns) => ns.map((n) => n.className));
    R.eq(pillClasses.filter((c) => c.includes('tb-pill--bad')).length, 3,
      'the three that could not be read are marked as such, not lit');
    R.eq(pillClasses.filter((c) => c.includes('tb-pill--ok')).length, 9,
      'and the nine that answered are the nine the page used -- eight drawn, plus the hand-offs the ring is made of');
    R.eq(pillClasses.filter((c) => c.includes('tb-pill--moved')).length, 0,
      'nothing is lit as moved on the first read, because nothing was there to compare with');

    // ── the read clock ─────────────────────────────────────────────────
    R.test('the strip opens with when it last looked and how much of it ran', async () => {});
    const clock = await text(page, '.tb-pill--clock');
    R.has(clock, 'looked just now', 'the clock is live, not a static line');
    R.has(clock, '9 of 12 checks', 'and it says how many of its checks answered');
    R.eq(await text(page, '.tb-pill--sum'), '0 of 12 moved',
      'and on a first read nothing has moved');
    R.eq(await page.locator('.tb-moved-tag').count(), 0,
      'so no row claims to have changed');
    // What it remembers has to be a DIGEST: localStorage outlives a sign-out
    // and belongs to the browser, so an answer left there is readable by the
    // next person at a shared machine, where RLS would refuse the live query.
    const kept = await page.evaluate(() => {
      const out = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        out[k] = localStorage.getItem(k);
      }
      return JSON.stringify(out);
    });
    R.ok('nothing a block answered is left in browser storage',
      !kept.includes('planned') && !kept.includes('Requests raised')
      && !kept.includes('167,096') && !kept.includes('claim'));

    // ── where to go next ───────────────────────────────────────────────
    R.test('a follow-up is a count it can read and the page that owns it', async () => {});
    R.eq(await page.locator('.tb-follow-chip').count(), 1,
      'the row pointing off SILO is not drawn: a chip with nowhere to go says nothing');
    R.has(await text(page, '.tb-follow-chip'), '14 launches in the window',
      'and the chip carries the live count, not a question the page cannot answer');
    R.eq(await page.$eval('.tb-follow-chip', (a) => a.getAttribute('href')), '/v2/launch-calendar.html');

    // ── the left edge Blake photographed ───────────────────────────────
    R.test('the page is indented like the rest of the shell', async () => {});
    const edges = await page.evaluate(() => {
      const wrap = document.querySelector('.tb-wrap');
      const head = document.querySelector('.bcn-header h1');
      const dec = document.querySelector('.tb-decision-head');
      return { pad: parseFloat(getComputedStyle(wrap).paddingLeft),
        title: head.getBoundingClientRect().left,
        decision: dec.getBoundingClientRect().left };
    });
    R.ok('.tb-wrap carries its own horizontal padding', edges.pad >= 12);
    R.ok('and the decision starts no further left than the page title',
      edges.decision >= edges.title - 1);

    // ── 7: a claim is data, never markup ───────────────────────────────
    R.test('a hostile claim renders as text', async () => {});
    // Asserted on the DOM, not on a "no script ran" flag: an injected onerror
    // only fires once the browser has finished failing the fetch, so the flag
    // is a race and the DOM is true the moment the row renders.
    R.eq(await page.$eval('.tb-ev[data-block="job.ev.two"] .tb-ev-claim',
      (e) => e.querySelectorAll('*').length), 0, 'no element was built from the row');
    R.eq(await text(page, '.tb-ev[data-block="job.ev.two"] .tb-ev-claim'), HOSTILE,
      'the row still shows what the query said');

    // ── what moved, and who can read this ──────────────────────────────
    R.test('what moved is drawn from the rows, and the foot says whose read it was', async () => {});
    R.eq(await page.locator('.tb-moved-cell').count(), 2);
    R.eq(await text(page, '.tb-moved-cell:first-child .tb-moved-value'), '16');
    R.has(await text(page, '.tb-moved-cell:first-child .tb-moved-note'), '$167,096');
    R.has(await text(page, '.tb-foot'), 'ran as you, Jenny',
      'the page says the read was the reader\'s own, which is what RLS makes true');

    // ── the circuit ────────────────────────────────────────────────────
    // Blake, 2026-12-11: "you still in list mode." The same checks, drawn as
    // the loop they belong to, with the state of each hand-off ON the wire.
    R.test('the checks are drawn as the loop they belong to, with the break on the wire', async () => {});
    await page.setViewportSize({ width: 1400, height: 1000 });
    await page.waitForFunction(() => {
      const w = document.querySelector('.tc-wrap');
      return !!w && getComputedStyle(w).display !== 'none';
    });
    R.eq(await page.locator('.tc-cv').count(), 1, 'one ring, drawn from the link block');
    // Four hand-offs were declared and one of them names a block that is not
    // on the ring. Drawing it would put a wire between two things the reader
    // cannot see.
    R.eq(await page.locator('.tc-arc').count(), 3,
      'the wire to a block that is not on the ring is dropped, not drawn to an edge');
    R.has(await text(page, '.tc-arcs'), 'nothing linked to measure',
      'what is wrong is written on the wire it is wrong on');
    R.ok('and a hand-off with nothing wrong carries no label',
      !(await text(page, '.tc-arcs')).includes('undefined'));

    const nodeCls = await page.$$eval('.tc-node',
      (ns) => ns.map((n) => n.getAttribute('data-node') + ':' + n.getAttribute('class')));
    const classOf = (key) => (nodeCls.find((c) => c.startsWith(key + ':')) || '');
    // A node is as bad as the worst wire touching it and never worse: the
    // ring can show no condition a query did not measure.
    R.ok('a node a break touches is drawn as broken', classOf('job.ev.one').includes('tc-node--break'));
    R.ok('a node only a thin hand-off touches is drawn as thin',
      classOf('job.ev.three').includes('tc-node--weak')
      && !classOf('job.ev.three').includes('tc-node--break'));
    R.eq(nodeCls.length, 3, 'the three readable checks are the ring; the ones that failed are not on it');

    // A hand-off that was DROPPED is still counted in the middle of the ring.
    // Dropping it quietly would let a ring with two clean wires print
    // "closes" over an all-clear nobody measured.
    R.has(await text(page, '.tc-hub-s'), '3 of 4 hand-offs read',
      'the hand-off it could not draw is counted where the verdict is');

    // The drawing is a group, not an image: a browser prunes an image's
    // subtree, and the nodes inside it are the only path to the claims once
    // the numbered list is folded away.
    R.eq(await page.$eval('.tc-cv', (n) => n.getAttribute('role')), 'group',
      'the ring does not hide its own buttons from assistive tech');
    R.eq(await page.$eval('.tc-node[data-node="job.ev.two"]', (n) => n.getAttribute('aria-label')),
      'Stock on it', 'and each node carries its own name');

    // It opens on the break, not on whatever sorts first.
    R.has(await text(page, '.tc-caption'), 'The record reads planned',
      'the ring opens on the check the break runs from, with its claim in full');

    // The ring opens ON the break, so the break node is the likeliest first
    // press. Treating that press as a deselect made it do nothing at all:
    // the next draw re-selected the same node and shut the query again. So a
    // press on the open node TOGGLES its query, and two presses come back to
    // where they started.
    //
    // Dispatched rather than clicked: this node sits at the top of the ring,
    // under the sticky header, so a real pointer lands on the header.
    const pressBreak = () => page.evaluate(() => {
      document.querySelector('.tc-node[data-node="job.ev.one"]')
        .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const ringDock = () => page.evaluate(() => !!document.querySelector('.tc-caption .tb-dock-sql'));
    const before = await ringDock();
    await pressBreak();
    R.eq(await ringDock(), !before, 'a press on the node the ring opened on is never a dead press');
    await pressBreak();
    R.eq(await ringDock(), before, 'and a second press puts it back');
    if (!(await ringDock())) await pressBreak();
    R.has(await text(page, '.tc-caption .tb-dock-sql'), "select 'EV1' as marker",
      'the query it opens is that node\'s own');
    await page.click('.tc-node[data-node="job.ev.three"] rect');
    await page.waitForFunction(() => {
      const c = document.querySelector('.tc-caption');
      return !!c && c.getAttribute('data-caption') === 'job.ev.three';
    });
    const ringSql = await text(page, '.tc-caption .tb-dock-sql');
    R.has(ringSql, "select 'EV3' as marker", 'a node opens the query behind it, where it sits');
    R.has(ringSql, '$company', 'declared as the migration wrote it');
    R.ok('and the ring never pastes the viewer\'s own company id into the page',
      !ringSql.includes('11111111-1111-1111-1111-111111111111'));
    R.has(await text(page, '.tc-caption .tb-dock-table'), '3,711,713',
      'with the rows it returned');

    // The numbered evidence is not removed -- it is what a narrow screen
    // draws, and what every screen draws when no link block ships.
    const foldedAway = await page.$eval('.tb-ev', (n) => getComputedStyle(n).display === 'none');
    R.ok('with the ring up, a check the ring answered for is folded away', foldedAway);
    // But a check NO hand-off names has no node to fold into. Hiding its row
    // would take its claim, its detail and its query off the page entirely --
    // which is what workspace-wide AP and cash are on the live board.
    R.ok('and a check the ring does not answer for stays on the page',
      await page.$eval('.tb-ev[data-block="job.ev.wide"]', (n) => getComputedStyle(n).display !== 'none'));
    await page.setViewportSize({ width: 820, height: 1000 });
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.tb-ev')).display !== 'none');
    R.ok('and comes back on a screen too narrow for a ring',
      await page.$eval('.tb-ev', (n) => getComputedStyle(n).display !== 'none'));

    // ── 9: every query arrived scoped ──────────────────────────────────
    const asked = await page.evaluate(() => (window.__QUERIES__ || [])
      .filter((q) => q.table === 'rpc:chat_run_readonly_query')
      .map((q) => q.args.query));
    R.test('every query reaches the database scoped to the active company', async () => {});
    R.eq(asked.length, 12, 'the twelve blocks this page can use, and not the kind it cannot');
    R.ok('no query reached the database with its placeholder unfilled',
      asked.every((q) => !q.includes('{{company}}')));
    R.ok('and every one carried the company as a uuid literal',
      asked.every((q) => q.includes("'" + CO.id + "'::uuid")));

    // ── looking again ──────────────────────────────────────────────────
    R.test('looking again re-reads the whole job', async () => {});
    await page.click('#tb-again');
    await page.waitForFunction(() => (window.__QUERIES__ || [])
      .filter((q) => q.table === 'rpc:chat_run_readonly_query').length >= 18);
    R.has(await text(page, '.tb-decision-head'), 'can sell', 'the decision is still there after a re-read');

    // ── 10: a phone ────────────────────────────────────────────────────
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    R.test('the page fits a phone', async () => {});
    const widths = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    R.eq(widths.scroll, widths.client, 'no horizontal overflow at 390px');
    R.ok('and the decision is still the first thing on it',
      !!(await page.locator('.tb-decision-head').count()));
    await page.close();

    // ── what moved since you last looked ───────────────────────────────
    // The same board, read again by the same browser, with one check
    // answering differently. This is the whole point of the page: a board
    // that reads identically every morning is the staleness v4 exists to end.
    R.test('a check whose answer changed since this browser last read it is lit', async () => {});
    const again = await suite.open('/v2/today-board.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS_LATER } });
    await again.waitForFunction(() => !!document.querySelector('.tb-moved-tag'));
    const movedRows = await again.$$eval('.tb-ev .tb-moved-tag',
      (ns) => ns.map((n) => n.closest('.tb-ev').dataset.block));
    R.eq(movedRows.join(','), 'job.ev.one,job.ev.two',
      'the two checks that answer differently are the two marked, and only those');
    R.eq(await again.$$eval('.tb-trace .tb-pill--moved', (ns) => ns.length), 5,
      'their pills are lit too -- those two, what moved, where to go next, and the summary');
    R.has(await text(again, '.tb-pill--sum'), 'of 12 moved',
      'and the strip counts them for a phone, where the pills do not fit');
    R.eq(await again.locator('.tb-ev[data-block="job.decision"] .tb-moved-tag').count(), 0,
      'a check that answered the same is not marked');
    await again.close();

    // ── 5 again: a job whose every block failed ────────────────────────
    R.test('a job whose every block failed says so, instead of a false answer', async () => {});
    const allBad = await suite.open('/v2/today-board.html', {
      ...TABLES,
      silo_board_blocks: [
        { block_key: 'bad.one', job_key: 'job.launch', slot: 10, kind: 'decision', title: null, subtitle: null,
          query: "select 'ERROR' as marker, 1 where company_entity_id = {{company}}" },
        { block_key: 'bad.two', job_key: 'job.launch', slot: 20, kind: 'evidence', title: 'Also gone', subtitle: null,
          query: "select 'ERROR' as marker, 2 where company_entity_id = {{company}}" },
      ],
    }, { cachedCompany: CO, rpc: { chat_run_readonly_query: ANSWERS },
      ready: () => !!document.querySelector('#tb-root .tb-empty') });
    const said = await text(allBad, '#tb-root .tb-empty');
    R.has(said, 'could not be read', 'the page says what actually happened');
    R.ok('and never says the question is answered',
      !/Nothing answered this question/.test(said));
    R.eq((await keys(allBad)).length, 0, 'nothing was drawn, because nothing could be');
    await allBad.close();

    // ── no job at all ──────────────────────────────────────────────────
    R.test('a workspace with no job is told nothing was looked at', async () => {});
    const noJob = await suite.open('/v2/today-board.html', { ...TABLES, silo_board_jobs: [], silo_board_blocks: [] },
      { cachedCompany: CO, rpc: { chat_run_readonly_query: ANSWERS },
        ready: () => !!document.querySelector('#tb-root .tb-empty') });
    const none = await noJob.$eval('#tb-root', (e) => e.textContent);
    R.has(none, 'no job on this board yet', 'it says there is no job');
    R.has(none, 'nothing here says your work is clear',
      'and refuses the all-clear it never measured');
    await noJob.close();
    // ── PR 5: one page, three loops ────────────────────────────────────
    // Blake, 2026-12-12: "Should be owner executive cant just be one person?"
    // and "Def cool how to ensure all be captured".
    R.test('the switcher names audiences, and each one is a loop', async () => {});
    const loops = await suite.open('/v2/today-board.html', TABLES2,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS2 } });
    await loops.setViewportSize({ width: 1400, height: 1000 });
    const seg = await loops.$$eval('.tb-segbtn', (ns) => ns.map((n) => n.textContent.trim() + ':'
      + n.getAttribute('aria-pressed')));
    R.eq(seg.join(','), 'Owner:true,Executive:false',
      'one pill per audience, from the data, and the first one is the one open');
    R.eq(await loops.locator('#tb-root .bcn-tabs').count(), 0,
      'one job per audience, so no question tabs on top of the switcher');
    R.ok('no pill names a person',
      !(await loops.$$eval('.tb-segbtn', (ns) => ns.some((n) => /Jenny|Okafor/.test(n.textContent)))));
    R.has(await text(loops, '.tb-decision-head'), 'cannot verify stock',
      'the owner reads the launch loop');

    // The mockup's bar, held as an assertion rather than as a picture: the
    // decision is the first thing drawn, and the main view carries ONE move.
    R.test('the main view matches the signed-off mockup', async () => {});
    R.eq((await keys(loops))[0], 'l.decision', 'the decision leads the page');
    R.eq(await loops.locator('#tb-root .bcn-btn--primary:visible').count(), 1,
      'exactly one primary move on the main view');

    // Open the fold so the ring is drawn, and note where every node sits.
    await loops.click('#tb-why');
    await loops.waitForFunction(() => document.querySelectorAll('.tc-node').length >= 4);
    R.eq(await loops.locator('.tc-cv:visible').count(), 1, 'the ring is drawn at desktop width');
    const where = () => loops.$$eval('.tc-node', (ns) => ns.map((n) => ({
      key: n.getAttribute('data-node'), travel: n.getAttribute('data-travel'),
      at: n.getAttribute('transform') })));
    const ownerNodes = await where();
    R.eq(ownerNodes.map((n) => n.travel).join(','), 'launches,stock,ap,cost',
      'each node travels as the AREA it watches, not as its check');

    R.test('switching audience recomposes the loop instead of reloading it', async () => {});
    const apBefore = (await where()).find((n) => n.travel === 'ap');
    // A move is over in under a second, so each is written down as it starts, and
    // the page's own clock stands still but for a small step at each redraw: every
    // redraw while the checks answer then lands mid-move, however long it took.
    await loops.evaluate(() => {
      window.__MOVES__ = []; window.__DRAWN__ = [];
      const animate = Element.prototype.animate;
      let clock = performance.now();
      performance.now = () => clock;
      Element.prototype.animate = function (frames, opts) {
        const run = animate.call(this, frames, opts);
        this.__run = run;
        window.__MOVES__.push({ travel: this.getAttribute('data-travel'), key: this.getAttribute('data-node'),
          frames: run.effect.getKeyframes().map((k) => String(k.transform)) });
        return run;
      };
      const seen = new WeakSet();
      const watch = new MutationObserver(() => {
        const n = document.querySelector('.tc-node[data-node="m.owed"]');
        if (!n || seen.has(n)) return;
        seen.add(n);
        clock += 20;
        window.__DRAWN__.push(n.__run ? Number(n.__run.currentTime) : null);
      });
      watch.observe(document.body, { childList: true, subtree: true });
      window.__REAL_TIME__ = () => { watch.disconnect(); Element.prototype.animate = animate; delete performance.now; };
    });
    await loops.click('.tb-segbtn[data-audience="executive"]');
    await loops.waitForFunction(() => {
      const h = document.querySelector('.tb-decision-head');
      return !!h && h.textContent.indexOf('is owed against') >= 0
        && document.querySelectorAll('.tc-node[data-node^="m."]').length >= 4 && window.__DRAWN__.length > 1;
    });
    R.eq(await loops.$$eval('.tb-segbtn', (ns) => ns.map((n) => n.getAttribute('aria-pressed')).join(',')),
      'false,true', 'the pill moves with the press');
    R.has(await text(loops, '.tb-decision-head'), 'is owed against',
      'and the executive reads the money loop');
    // The node that watches money owed is on BOTH loops. It is a different
    // check here -- m.owed, not l.owed -- and it has to TRAVEL from where it
    // was rather than simply appear in its new slot.
    const moved = await loops.evaluate(() => {
      const n = document.querySelector('.tc-node[data-travel="ap"]');
      return { key: n.getAttribute('data-node'), at: n.getAttribute('transform') };
    });
    const moves = await loops.evaluate(() => window.__MOVES__);
    const travelled = moves.filter((m) => m.travel === 'ap' && m.key === 'm.owed');
    R.eq(moved.key, 'm.owed', 'the node on the new loop is the new loop\'s own check');
    R.ok('it was moved to a new slot', moved.at !== apBefore.at);
    R.ok('and it travels there, rather than reappearing', travelled.length > 0);
    // The browser normalises the keyframe ("438.0px" reads back as "438px"),
    // so the points are compared as numbers.
    const point = (t) => (String(t).match(/translate\(\s*([-\d.]+)(?:px)?,\s*([-\d.]+)(?:px)?\)/) || []).slice(1).map(Number);
    const near = (a, b) => a.length === 2 && b.length === 2 && Math.abs(a[0] - b[0]) < 0.2 && Math.abs(a[1] - b[1]) < 0.2;
    const [first, last] = [travelled[0]?.frames[0], travelled[0]?.frames.slice(-1)[0]].map(point);
    R.ok('from exactly where it was drawn before, not from the middle of the ring',
      near(first, point(apBefore.at)), JSON.stringify({ was: apBefore.at, first }));
    R.ok('to where it now belongs', near(last, point(moved.at)), JSON.stringify({ at: moved.at, last }));
    // The ring is drawn again as each check answers: the move goes on from where it had got to.
    const redraws = await loops.evaluate(() => { window.__REAL_TIME__(); return window.__DRAWN__; });
    R.ok('the ring was drawn again mid-move', redraws.length > 1, JSON.stringify(redraws));
    R.ok('and each time the move carries on, never landing early or starting over',
      redraws.every((t, i) => t !== null && (i === 0 || t > redraws[i - 1])), JSON.stringify(redraws));
    // An area that was not on the last ring has nowhere to travel from.
    R.eq(await loops.locator('.tc-node[data-travel="cash"]').count(), 1, 'the new loop has an area the old one did not');
    const fresh = moves.filter((m) => m.travel === 'cash').length;
    R.eq(fresh, 0, 'a node new to this loop is redraws where it belongs, with no travel invented for it');

    // An audience is a VIEW. Switching it changes which checks run and never
    // how they are scoped: every query still carries this workspace, and no
    // query is filtered by the audience.
    const askedLoops = await loops.evaluate(() => (window.__QUERIES__ || [])
      .filter((q) => q.table === 'rpc:chat_run_readonly_query').map((q) => q.args.query));
    R.ok('every query after the switch is still scoped to the active company',
      askedLoops.every((q) => q.includes("'" + CO.id + "'::uuid")));
    R.ok('and none is filtered by the audience it was read for',
      askedLoops.every((q) => !/executive|owner/i.test(q)));

    R.test('the lens says what nothing is watching', async () => {});
    await loops.click('#tb-lens');
    await loops.waitForFunction(() => document.querySelectorAll('.tb-covtable tbody tr').length >= 5);
    R.eq(await text(loops, '.tb-kick-q'), 'What is watched', 'the lens has its own heading');
    R.eq(await loops.locator('.tc-cv').count(), 0, 'and leaves the loop behind');
    const areaState = (area) => loops.$eval(`.tb-covtable tr[data-area="${area}"] .tb-covstate`,
      (n) => n.className);
    R.ok('an area nothing is watching is drawn as a fault',
      (await areaState('Purchasing and orders')).includes('tb-covstate--bad'));
    R.ok('one watched but on no loop is drawn as thin',
      (await areaState('Sales and orders')).includes('tb-covstate--thin'));
    R.ok('and one on a loop as watched',
      (await areaState('Money owed')).includes('tb-covstate--ok'));
    R.has(await text(loops, '.tb-covband'), 'have nothing watching it',
      'the band counts the blind areas before the table lists them');
    R.has(await text(loops, '.tb-covband'), '4', 'four areas, and the row of unfiled checks is not one');
    R.has(await text(loops, '.tb-covtable tr[data-area="Checks filed under no area"]'),
      'counted here and nowhere else', 'a check filed under no area is said out loud');
    const covLink = (area) => loops.$$eval(`.tb-covtable tr[data-area="${area}"] a`,
      (ns) => ns.map((n) => n.getAttribute('href')));
    R.eq((await covLink('Purchasing and orders')).join(','), '/v2/po-report.html',
      'an area links to the page that owns the work');
    R.eq((await covLink('Affiliates')).join(','), '/v2/affiliates/index.html',
      'including a page that lives one folder down');
    R.eq((await covLink('Sales and orders')).length, 0, 'a dot-dot path is not followed');
    R.eq((await covLink('Money owed')).length, 0, 'nor a link that leaves SILO');
    await loops.click('.tb-cov .tb-chip');
    await loops.waitForFunction(() => !!document.querySelector('.tb-cov .tb-dock-sql'));
    R.has(await text(loops, '.tb-cov .tb-dock-sql'), '$company',
      'the lens opens its own query, declared as the migration wrote it');
    R.has(await text(loops, '.tb-cov .tb-dock-note'), 'questions you can read',
      'and says whose questions the ask figure can see');

    R.test('both views fit a phone and a wide screen', async () => {});
    for (const width of [390, 1600]) {
      await loops.setViewportSize({ width, height: 900 });
      await loops.waitForTimeout(120);
      const w = await loops.evaluate(() => ({ s: document.documentElement.scrollWidth,
        c: document.documentElement.clientWidth }));
      R.eq(w.s, w.c, `the lens has no horizontal overflow at ${width}px`);
    }
    await loops.click('#tb-lens');
    await loops.waitForFunction(() => !!document.querySelector('.tb-decision-head'));
    R.has(await text(loops, '.tb-decision-head'), 'is owed against',
      'leaving the lens returns to the audience you were reading');
    for (const width of [390, 1600]) {
      await loops.setViewportSize({ width, height: 900 });
      await loops.waitForTimeout(120);
      const w = await loops.evaluate(() => ({ s: document.documentElement.scrollWidth,
        c: document.documentElement.clientWidth }));
      R.eq(w.s, w.c, `the loop has no horizontal overflow at ${width}px`);
    }
    await loops.close();

    R.test('a lens that could not be read says so, rather than reading as covered', async () => {});
    const badCov = await suite.open('/v2/today-board.html', TABLES2,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS2_BADCOV } });
    await badCov.click('#tb-lens');
    await badCov.waitForFunction(() => !!document.querySelector('.tb-cov .tb-empty'));
    R.has(await text(badCov, '.tb-cov .tb-empty'), 'could not be read',
      'a coverage answer missing a column is a lens that could not be read');
    R.eq(await badCov.locator('.tb-covtable').count(), 0, 'and no half-table is drawn');
    await badCov.close();

    R.test('a product sold under another name is offered its listing, and one press links it', async () => {});
    const gap = await suite.open('/v2/today-board.html', TABLES3,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS3, silo_confirm_launch_listings: CONFIRM_OK } });
    await gap.waitForFunction(() => !!document.querySelector('.tb-match'));
    R.has(await text(gap, '.tb-decision-head'), 'is linked to the listing it sells under',
      'the decision names a naming gap, not a product that cannot sell');
    R.ok('the decision never says "cannot sell" about it',
      !/cannot sell\./.test(await text(gap, '.tb-decision-head')));
    R.ok('the listings sit outside the fold, right under the decision',
      await gap.evaluate(() => {
        const d = document.querySelector('.tb-decision'); const m = document.querySelector('.tb-match');
        return !!d && !!m && d.nextElementSibling === m && !m.closest('.tb-detail');
      }));
    R.eq(await gap.locator('#tb-root .bcn-btn--primary:visible').count(), 1,
      'still exactly one primary press on the page');
    R.eq(await text(gap, '#tb-match-all'), 'Confirm all 2',
      'a tie is not confirmed for anyone, so Confirm all leaves it out');
    R.eq(await gap.locator('.tb-match tr[data-readiness="r-3"] button').count(), 0,
      'and the tied row has no press of its own');
    R.has(await text(gap, '.tb-match tr[data-readiness="r-3"]'), 'Pick in Launch Calendar');
    R.has(await text(gap, '.tb-match-sum'), '1,145 units', 'units are summed from grouped text, not concatenated');
    await gap.click('#tb-match-all');
    await gap.waitForFunction(() => !document.querySelector('.tb-match')
      && /can sell everything/.test((document.querySelector('.tb-decision-head') || {}).textContent || ''));
    const call = await gap.evaluate(() => (window.__QUERIES__ || [])
      .filter((q) => q.table === 'rpc:silo_confirm_launch_listings').map((q) => q.args));
    R.eq(call.length, 1, 'one call for the lot');
    R.eq(JSON.stringify(call[0] && call[0].p_pairs), JSON.stringify([
      { readiness_id: 'r-1', listing_title: 'Game Day Comfort Hoodie - Washed Black' },
      { readiness_id: 'r-2', listing_title: 'Game Day Comfort Youth Hoodie - Heather Grey' }]),
      'it sends exactly the confirmable rows, each with the listing shown beside it');
    R.has(await text(gap, '#status'), 'Linked 2 products', 'the outcome is said even though the block is gone');
    R.ok('and the launch was read again', /can sell everything/.test(await text(gap, '.tb-decision-head')));
    R.eq(await gap.locator('#tb-root .tb-empty').count(), 0,
      'a match block with nothing left to offer is the good case, not a check that could not be read');
    for (const w of [390, 1600]) {
      await gap.setViewportSize({ width: w, height: 900 });
      R.ok(`no horizontal overflow at ${w}`, await gap.evaluate(() =>
        document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    }
    await gap.setViewportSize({ width: 820, height: 900 });
    await gap.close();

    R.test('with a real stock problem too, the decision keeps the one primary press', async () => {});
    const both = await suite.open('/v2/today-board.html', TABLES3,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS3_BOTH } });
    await both.waitForFunction(() => !!document.querySelector('.tb-match'));
    R.eq(await both.locator('#tb-root .bcn-btn--primary:visible').count(), 1, 'one primary, not two');
    R.ok('and it is the decision\'s', await both.evaluate(() =>
      !document.querySelector('#tb-match-all').classList.contains('bcn-btn--primary')
      && !!document.querySelector('.tb-decision .bcn-btn--primary')));
    R.eq(await text(both, '#tb-match-all'), 'Confirm this listing');
    await both.close();

    R.test('more than one call can link says so, and links exactly that many', async () => {});
    const many = await suite.open('/v2/today-board.html', TABLES3,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS3_MANY, silo_confirm_launch_listings: CONFIRM_OK } });
    await many.waitForFunction(() => !!document.querySelector('.tb-match'));
    R.eq(await text(many, '#tb-match-all'), 'Confirm the first 50',
      'a press that links 50 of 51 never says "all"');
    await many.click('#tb-match-all');
    await many.waitForFunction(() => /Linked/.test((document.querySelector('#status') || {}).textContent || '')
      && document.querySelectorAll('.tb-match tr[data-readiness]').length === 1);
    const sent = await many.evaluate(() => (window.__QUERIES__ || [])
      .filter((q) => q.table === 'rpc:silo_confirm_launch_listings').map((q) => q.args.p_pairs.length));
    R.eq(JSON.stringify(sent), '[50]', 'one call, the 50 the press named');
    R.has(await text(many, '#status'), 'Linked 50 products');
    R.eq(await text(many, '#tb-match-all'), 'Confirm this listing', 'and the one left over is offered again, by itself');
    await many.close();

    R.test('a refused link says nothing was linked and leaves the offers up', async () => {});
    const refused = await suite.open('/v2/today-board.html', TABLES3,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS3, silo_confirm_launch_listings: CONFIRM_REFUSED } });
    await refused.waitForFunction(() => !!document.querySelector('.tb-match'));
    await refused.click('.tb-match tr[data-readiness="r-1"] button');
    await refused.waitForFunction(() => !!document.querySelector('.tb-match-note'));
    R.has(await text(refused, '.tb-match-note'), 'Nothing was linked',
      'a refusal is never reported as linked');
    R.eq(await refused.locator('.tb-match tr[data-readiness]').count(), 3, 'and every offer is still there');
    R.ok('the presses come back', await refused.evaluate(() => !document.querySelector('#tb-match-all').disabled));
    await refused.close();

  } catch (err) {
    R.ok('suite ran without throwing', false, err && err.stack);
  } finally {
    await suite.close();
  }
  const out = R.summary();
  process.exit(out.fail ? 1 : 0);
})();
