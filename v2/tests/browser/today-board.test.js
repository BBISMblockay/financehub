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
 *  10. no horizontal overflow at 390px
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
 */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('today-board');

const MUTATIONS = {
  drawanyway: ['/today-board.js', 'if (!keeps(res.block.kind, res.rows)) {', 'if (false) {'],
  // A block that broke its own contract must be COUNTED, or a malfunction is
  // indistinguishable from "there was nothing to say".
  silentcontract: ['/today-board.js', '          res.broken = true;\n', ''],
  noscope: ['/today-board.js', "return String(query).split('{{company}}').join(companyLiteral());",
    'companyLiteral(); return String(query);'],
  // The dock is the page's claim to be checkable. It must show the query as
  // the migration declared it, not the viewer's own uuid pasted in.
  dockleak: ['/today-board.js', "return String(query).split('{{company}}').join('$company').trim();",
    'return fill(query).trim();'],
  nodock: ['/today-board.js', '    if (S.open[entry.block.block_key]) main.appendChild(drawDock(entry));', ''],
  innerhtml: ['/today-board.js', "    main.appendChild(el('div', 'tb-ev-claim', row.claim));",
    "    var c = el('div', 'tb-ev-claim'); c.innerHTML = row.claim; main.appendChild(c);"],
  blockkills: ['/today-board.js',
    'function (err) { return { block: b, rows: [], failed: true, broken: false, message: err.message }; }',
    'function (err) { throw err; }'],
  falseallclear: ['/today-board.js', '      if (entry.failed || entry.broken) { broke += 1; return; }',
    '      if (entry.failed || entry.broken) { return; }'],
  nofoot: ['/today-board.js', "    root.appendChild(el('div', 'tb-foot',\n      'Every query here ran as you'",
    "    if (false) root.appendChild(el('div', 'tb-foot',\n      'Every query here ran as you'"],
  fullpage: ['/today-board.js', "    if (r.data.length >= 1000) throw new Error('Block returned a full page');", ''],
  // The trace strip says what the page looked at. A pill for a block the page
  // could not draw is the page claiming a check it never showed.
  tracealways: ['/today-board.js', "      var state = loading ? 'live' : (entry.failed || entry.broken ? 'bad' : 'ok');",
    "      var state = 'ok';"],
  looseev: ['/today-board.js', "    evidence: ['claim'],", '    evidence: [],'],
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
  { block_key: 'job.ev.one', job_key: 'job.launch', slot: 20, kind: 'evidence', title: 'Launch record', subtitle: null,
    query: "select 'EV1' as marker where company_entity_id = {{company}}" },
  { block_key: 'job.ev.two', job_key: 'job.launch', slot: 30, kind: 'evidence', title: 'Stock on it', subtitle: null,
    query: "select 'EV2' as marker where company_entity_id = {{company}}" },
  // An evidence block whose query answers with a column this kind cannot
  // draw: a column renamed under the block.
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
      tradeoff: 'Pull those products off the launch, or run it short. Stock is read from the snapshot, not from the purchase order status.' }];
  }
  if (q.includes('EV1')) {
    return [{ claim: 'The record reads planned and carries 8 products.',
      detail: 'Tech Travel Collection · Dec 10' }];
  }
  if (q.includes('EV2')) {
    return [{ claim: HOSTILE_IN, detail: 'Snapshot taken Dec 11 00:10' }];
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
  return [];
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
  const suite = await startSuite({ viewport: { width: 1400, height: 1000 }, transform });
  try {
    const page = await suite.open('/v2/today.html', TABLES,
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

    // ── 3: numbered evidence that opens its own query ───────────────────
    R.test('evidence is numbered, and each row opens its query and its rows', async () => {});
    const nums = await page.$$eval('.tb-ev .tb-ev-num', (ns) => ns.map((n) => n.textContent.trim()));
    R.eq(nums.join(','), '1,2', 'the two readable evidence rows are numbered in order');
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
    R.eq(await page.$eval('.tb-ev[data-block="job.ev.one"] .tb-chip',
      (b) => b.getAttribute('aria-expanded')), 'true');

    // ── 4, 5, 6: a block that cannot be trusted is counted, not drawn ───
    const drawn = await keys(page);
    R.test('a block that broke its contract, errored or truncated is not drawn', async () => {});
    R.ok('the block missing its claim is not on the page', !drawn.includes('job.ev.broken'));
    R.ok('the failing block is not on the page', !drawn.includes('job.ev.angry'));
    R.ok('the truncated answer is not on the page', !drawn.includes('job.ev.huge'));
    R.ok('a kind this page does not draw never reaches it', !drawn.includes('job.stray'));
    R.eq(drawn.join(','), 'job.decision,job.ev.one,job.ev.two,job.moved',
      'decision, then evidence, then what moved -- in that order whatever order they arrived in');
    R.ok('the quiet line is drawn, without a heading', !!(await page.locator('.tb-quiet').count()));
    R.has(await text(page, '#tb-root .tb-empty'), '3 checks could not be read',
      'and a partly-read answer says what is missing from it');

    // ── 8: the trace strip ─────────────────────────────────────────────
    R.test('the trace strip names only the checks that answered', async () => {});
    const pillClasses = await page.$$eval('.tb-trace .tb-pill', (ns) => ns.map((n) => n.className));
    R.eq(pillClasses.filter((c) => c.includes('tb-pill--bad')).length, 3,
      'the three that could not be read are marked as such, not lit');
    R.eq(pillClasses.filter((c) => c.includes('tb-pill--ok')).length, 5,
      'and the five that answered are the five the page drew');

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

    // ── 9: every query arrived scoped ──────────────────────────────────
    const asked = await page.evaluate(() => (window.__QUERIES__ || [])
      .filter((q) => q.table === 'rpc:chat_run_readonly_query')
      .map((q) => q.args.query));
    R.test('every query reaches the database scoped to the active company', async () => {});
    R.eq(asked.length, 8, 'the eight blocks this page can draw, and not the ninth');
    R.ok('no query reached the database with its placeholder unfilled',
      asked.every((q) => !q.includes('{{company}}')));
    R.ok('and every one carried the company as a uuid literal',
      asked.every((q) => q.includes("'" + CO.id + "'::uuid")));

    // ── looking again ──────────────────────────────────────────────────
    R.test('looking again re-reads the whole job', async () => {});
    await page.click('#tb-again');
    await page.waitForFunction(() => (window.__QUERIES__ || [])
      .filter((q) => q.table === 'rpc:chat_run_readonly_query').length >= 16);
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

    // ── 5 again: a job whose every block failed ────────────────────────
    R.test('a job whose every block failed says so, instead of a false answer', async () => {});
    const allBad = await suite.open('/v2/today.html', {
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
    const noJob = await suite.open('/v2/today.html', { ...TABLES, silo_board_jobs: [], silo_board_blocks: [] },
      { cachedCompany: CO, rpc: { chat_run_readonly_query: ANSWERS },
        ready: () => !!document.querySelector('#tb-root .tb-empty') });
    const none = await noJob.$eval('#tb-root', (e) => e.textContent);
    R.has(none, 'no job on this board yet', 'it says there is no job');
    R.has(none, 'nothing here says your work is clear',
      'and refuses the all-clear it never measured');
    await noJob.close();
  } catch (err) {
    R.ok('suite ran without throwing', false, err && err.stack);
  } finally {
    await suite.close();
  }
  const out = R.summary();
  process.exit(out.fail ? 1 : 0);
})();
