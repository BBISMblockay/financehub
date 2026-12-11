/* /v2/today.html — the suite board, with the real page and the real renderer.
 *
 * Blake, 2026-12-11: "How would this look to workers this feels like ceo board
 * lol", then "If all same just call it more suite orn department and say hello
 * Jenny." So what is asserted here is mostly about honesty rather than layout:
 *
 *   1. the board opens already full -- a lead sentence, numbers, a queue -- with
 *      no prompt and nothing to press first
 *   2. the kick line names the SUITE and greets the person, and the footer says
 *      plainly that everyone in the suite sees these same rows
 *   3. a row says "yours" ONLY where the record names this person, and
 *      otherwise says who it does belong to -- the suite
 *   4. every queue row carries its own record and a button into the page that
 *      owns it, so the board is a second door and not a replacement
 *   5. a block whose query does not return the columns its kind promises is
 *      SKIPPED, not drawn with blanks
 *   6. a hostile open_href never becomes a link, and the row still renders
 *   7. a hostile title renders as TEXT -- asserted on the DOM, because a
 *      "no script ran" assertion depends on when the browser gives up on a
 *      failed fetch and passes in CI while failing locally
 *   8. switching suite re-reads that suite and redraws the whole board
 *   9. a block that errors does not take the board down with it
 *  10. no horizontal overflow at 390px
 *
 * Mutations (CI runs each and requires the suite to FAIL):
 *   TODAY_BOARD_MUTATION=drawanyway   a block is drawn whatever its query returned
 *   TODAY_BOARD_MUTATION=minealways   every row reads "yours"
 *   TODAY_BOARD_MUTATION=trusthref    open_href becomes a link without being checked
 *   TODAY_BOARD_MUTATION=innerhtml    a row's title is written as markup
 *   TODAY_BOARD_MUTATION=noscope      the company placeholder is left in the query
 *   TODAY_BOARD_MUTATION=blockkills   one failing block takes the whole board down
 *   TODAY_BOARD_MUTATION=nofoot       the board stops saying the suite shares it
 *   TODAY_BOARD_MUTATION=falseallclear a board that could not be read reads as "nothing needs you"
 *   TODAY_BOARD_MUTATION=looseq       a queue row may be drawn with no way into its record
 *   TODAY_BOARD_MUTATION=earlycache   a suite pressed before the blocks land caches its empty answer
 *   TODAY_BOARD_MUTATION=silentcontract a block that broke its contract vanishes without being counted
 */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('today-board');

const MUTATIONS = {
  drawanyway: ['/today-board.js', 'if (!keeps(res.block.kind, res.rows)) {', 'if (false) {'],
  minealways: ['/today-board.js', 'var tag = row.is_mine === true', 'var tag = true'],
  trusthref: ['/today-board.js', 'if (href && HREF_OK.test(href)) {', 'if (href) {'],
  innerhtml: ['/today-board.js', "main.appendChild(el('div', 'tb-row-title', row.title));",
    "var t = el('div', 'tb-row-title'); t.innerHTML = row.title; main.appendChild(t);"],
  noscope: ['/today-board.js', "return String(query).split('{{company}}').join(companyLiteral());",
    'companyLiteral(); return String(query);'],
  blockkills: ['/today-board.js', 'function (err) { return { block: b, rows: [], failed: true, message: err.message }; }',
    'function (err) { throw err; }'],
  nofoot: ['/today-board.js', "root.appendChild(el('div', 'tb-foot', 'Everyone in '", "if (false) root.appendChild(el('div', 'tb-foot', 'Everyone in '"],
  // Review cycle 1: a board that could not be read must not read as a board
  // with nothing on it.
  falseallclear: ['/today-board.js', 'var failed = S.failed[S.suite] || 0;', 'var failed = 0;'],
  // Review cycle 2: a suite read before the blocks have landed must not cache
  // its empty answer, or that suite says "Nothing needs you" about a board it
  // never read.
  // All three guards go together: the disabled tab, the handler's own check,
  // and the one inside loadSuite.
  earlycache: ['/today-board.js',
    '    if (!S.blocks) return;\n    if (S.loading[suite]) return;', '    if (S.loading[suite]) return;',
    '      if (!S.blocks) b.disabled = true;', '',
    '        if (!S.blocks) return;\n        if (S.suite === s.key) return;', '        if (S.suite === s.key) return;'],
  // And a block that broke its own contract is counted, not silently dropped.
  silentcontract: ['/today-board.js', "          failed += 1;\n          if (window.console) {\n            window.console.warn('Board block broke its own column contract: '", "          if (window.console) {\n            window.console.warn('Board block broke its own column contract: '"],
  // And a queue row must be able to open its own record.
  looseq: ['/today-board.js', "queue:   ['title', 'detail', 'record', 'open_label', 'open_href'],",
    "queue:   ['title', 'detail'],"],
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

const BLOCKS = [
  { block_key: 'owner.lead', suite: 'owner', slot: 10, kind: 'lead', title: 'Before Friday', subtitle: null,
    query: "select 'LEAD' as marker where company_entity_id = {{company}}" },
  { block_key: 'owner.numbers', suite: 'owner', slot: 20, kind: 'numbers', title: 'Where the money is', subtitle: null,
    query: "select 'NUMS' as marker where company_entity_id = {{company}}" },
  { block_key: 'owner.queue', suite: 'owner', slot: 30, kind: 'queue', title: 'Launches that cannot sell', subtitle: null,
    query: "select 'QUEUE' as marker where company_entity_id = {{company}}" },
  { block_key: 'owner.broken', suite: 'owner', slot: 40, kind: 'queue', title: 'Half a block', subtitle: null,
    query: "select 'SHORT' as marker where company_entity_id = {{company}}" },
  { block_key: 'owner.angry', suite: 'owner', slot: 50, kind: 'numbers', title: 'A block that errors', subtitle: null,
    query: "select 'ERROR' as marker where company_entity_id = {{company}}" },
  { block_key: 'owner.quiet', suite: 'owner', slot: 90, kind: 'quiet', title: null, subtitle: null,
    query: "select 'QUIET' as marker where company_entity_id = {{company}}" },
  { block_key: 'fin.queue', suite: 'finance', slot: 10, kind: 'queue', title: 'Oldest first', subtitle: null,
    query: "select 'FINQ' as marker where company_entity_id = {{company}}" },
  // Purchasing is a suite whose every block fails, which is what a statement
  // timeout or an expired token looks like from the page's side.
  { block_key: 'buy.one', suite: 'purchasing', slot: 10, kind: 'numbers', title: 'Still owed', subtitle: null,
    query: "select 'ERROR' as marker, 1 where company_entity_id = {{company}}" },
  { block_key: 'buy.two', suite: 'purchasing', slot: 20, kind: 'queue', title: 'Past the date', subtitle: null,
    query: "select 'ERROR' as marker, 2 where company_entity_id = {{company}}" },
];

// One router, keyed on the marker each declared query carries. The ARGUMENTS
// are inspected too: the company has to arrive as a uuid literal, because the
// whole scoping argument rests on it.
//
// This function is SERIALISED into the page by the harness, so it can close
// over nothing: every value it needs is written out here. A reference to an
// outer const throws inside the page, every block fails, and the board reads
// "Nothing in owner needs you" -- which looks exactly like a page bug.
const ANSWERS = (args) => {
  const ID = '11111111-1111-1111-1111-111111111111';
  const HOSTILE_IN = '<img src=x onerror="window.__PWNED__=1">';
  const q = String((args && args.query) || '');
  if (!q.includes("'" + ID + "'::uuid")) return { __error: { message: 'the query was not scoped' } };
  if (q.includes('{{company}}')) return { __error: { message: 'the placeholder was not filled' } };
  if (q.includes('LEAD')) {
    return [{ headline: 'Tech Travel Collection has nothing sellable on it.',
      detail: 'Went live 1 day ago · one of them is not in the stock snapshot at all' }];
  }
  if (q.includes('NUMS')) {
    return [{ label: 'Requests waiting to be paid', value: '$3,692,077', tone: 'warn' },
      { label: 'Products that cannot sell', value: '2', tone: 'neg' }];
  }
  if (q.includes('QUEUE')) {
    return [
      { title: 'Drop One', detail: '2 of 3 products have no stock', record: 'Dec 12 · planned',
        tone: 'warn', open_label: 'Open in Launch Calendar', open_href: '/v2/launch-calendar.html',
        is_mine: false },
      { title: HOSTILE_IN, detail: 'one never reached the stock snapshot', record: 'Dec 20 · planned',
        tone: 'neg', open_label: 'Open in Launch Calendar', open_href: 'javascript:window.__PWNED2__=1',
        is_mine: true }];
  }
  // A queue row with no way into the record it belongs to. The board's whole
  // claim is that it is a second door, so this is not a row it may draw.
  if (q.includes('SHORT')) return [{ title: 'Half a row', detail: 'no way in', record: 'r' }];
  if (q.includes('ERROR')) return { __error: { message: 'canceling statement due to statement timeout' } };
  if (q.includes('QUIET')) return [{ label: 'Looked at 49 launch products. Margin is not quoted here.' }];
  if (q.includes('FINQ')) {
    return [{ title: 'Late Vendor', detail: '$1,000.00 · past its due date by 30 days',
      record: 'invoice INV-1', tone: 'neg', open_label: 'Open in Request Manager',
      open_href: '/v2/request_manager.html', is_mine: false }];
  }
  return [];
};

const TABLES = {
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin',
    department: 'accounting', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }],
  silo_board_blocks: BLOCKS,
};

const READY = () => !!document.querySelector('#tb-root .tb-lead-head')
  || !!document.querySelector('#tb-root .tb-empty');

const text = (page, sel) => page.$eval(sel, (e) => e.textContent.trim());
const keys = (page) => page.$$eval('#tb-root [data-block]', (ns) => ns.map((n) => n.dataset.block));

(async () => {
  const suite = await startSuite({ viewport: { width: 1400, height: 1000 }, transform });
  try {
    const page = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: { chat_run_readonly_query: ANSWERS } });

    // ── 1: already full ────────────────────────────────────────────────
    R.test('the board opens already full, with no prompt to answer first', async () => {});
    R.has(await text(page, '.tb-lead-head'), 'nothing sellable on it',
      'the lead is a sentence about the business');
    R.eq(await page.locator('.tb-num').count(), 2, 'the numbers are drawn');
    R.eq(await page.locator('.tb-queue .tb-row').count(), 2, 'and the queue');
    R.ok('nothing on the page asks for a question first',
      !(await page.locator('#tb-root textarea, #tb-root input[type=text]').count()));

    // ── 2: whose board this is ─────────────────────────────────────────
    R.test('the kick line names the suite and greets the person', async () => {});
    R.eq(await text(page, '.tb-kick-suite'), 'Owner');
    R.eq(await text(page, '.tb-kick-hello'), 'hello Jenny', 'the first name, from their own profile');
    R.has(await text(page, '.tb-kick-read'), 'read ', 'and when it was read');
    R.has(await text(page, '.tb-foot'), 'Everyone in owner sees this same board',
      'the page does not pretend the board is personal');

    // ── 3: yours, or the suite's ───────────────────────────────────────
    R.test('a row says "yours" only where the record names this person', async () => {});
    const tags = await page.$$eval('.tb-queue .tb-row .tb-tag', (ns) => ns.map((n) => n.textContent.trim()));
    R.eq(tags[0], 'anyone in owner', 'a record that names nobody belongs to the suite');
    R.eq(tags[1], 'yours', 'and one that names this person says so');

    // ── 4: the second door ─────────────────────────────────────────────
    R.test('every row carries its record and opens the page that owns it', async () => {});
    R.eq(await text(page, '.tb-queue .tb-row:first-child .tb-row-record'), 'Dec 12 · planned');
    R.eq(await page.$eval('.tb-queue .tb-row:first-child .tb-open', (a) => a.getAttribute('href')),
      '/v2/launch-calendar.html');
    R.eq(await text(page, '.tb-queue .tb-row:first-child .tb-open'), 'Open in Launch Calendar');

    // ── 5 and 9: a block that cannot be trusted is not drawn ───────────
    const drawn = await keys(page);
    R.test('a block missing a promised column is skipped, not drawn with blanks', async () => {});
    R.ok('the short block is not on the page', !drawn.includes('owner.broken'));
    R.test('a block that errors does not take the board with it', async () => {});
    R.ok('the failing block is not on the page', !drawn.includes('owner.angry'));
    R.eq(drawn.join(','), 'owner.lead,owner.numbers,owner.queue',
      'and everything else is still there, in slot order');
    R.ok('the quiet line is drawn, without a heading',
      !!(await page.locator('.tb-quiet').count()));
    // Two of this suite's blocks could not be used -- one errored, one broke
    // its own column contract -- so the board says something is missing from
    // it. A malfunction must not be indistinguishable from an absence.
    R.has(await text(page, '#tb-root .tb-empty'), '2 blocks of this board could not be read',
      'a partly-read board says so');

    // ── 6 and 7: a row is data, never markup ───────────────────────────
    R.test('a hostile open_href never becomes a link', async () => {});
    R.eq(await page.locator('.tb-queue .tb-row:nth-child(2) .tb-open').count(), 0,
      'no button on a row whose link is not one of SILO\'s pages');
    R.ok('and the row itself is still drawn', !!(await page.locator('.tb-queue .tb-row:nth-child(2)').count()));
    R.test('a hostile title renders as text', async () => {});
    // Asserted on the DOM, not on a "no script ran" flag: an injected onerror
    // only fires once the browser has finished failing the fetch, so the flag
    // is a race and the DOM is true the moment the row renders.
    R.eq(await page.$eval('.tb-queue .tb-row:nth-child(2) .tb-row-title',
      (e) => e.querySelectorAll('*').length), 0, 'no element was built from the row');
    R.eq(await text(page, '.tb-queue .tb-row:nth-child(2) .tb-row-title'), HOSTILE,
      'the row still shows what the record says');

    // ── 8: the switcher recomposes ─────────────────────────────────────
    R.test('switching suite reads that suite and redraws the board', async () => {});
    await page.click('.tb-tabs [data-suite="finance"]');
    await page.waitForFunction(() => document.querySelector('.tb-kick-suite')
      && document.querySelector('.tb-kick-suite').textContent.trim() === 'Accounts payable');
    R.eq(await text(page, '.tb-kick-suite'), 'Accounts payable',
      'the suite is named for what the people in it do');
    R.eq((await keys(page)).join(','), 'fin.queue', 'only that suite\'s blocks');
    R.eq(await text(page, '.tb-queue .tb-row:first-child .tb-row-title'), 'Late Vendor');
    R.has(await text(page, '.tb-foot'), 'Everyone in accounts payable sees this same board');
    R.eq(await page.locator('.tb-lead-head').count(), 0, 'the owner lead is gone, not left behind');

    // Every query that ran carried a filled-in uuid; the router answers with
    // an error if one does not, so an un-scoped read would already have shown
    // up as an empty board.
    const asked = await page.evaluate(() => (window.__QUERIES__ || [])
      .filter((q) => q.table === 'rpc:chat_run_readonly_query')
      .map((q) => q.args.query));
    R.eq(asked.length, 7, 'six owner blocks and then the one finance block');
    R.ok('no query reached the database with its placeholder unfilled',
      asked.every((q) => !q.includes('{{company}}')));

    // ── a board that could not be read is not a board with nothing on it ──
    await page.click('.tb-tabs [data-suite="purchasing"]');
    await page.waitForFunction(() => document.querySelector('.tb-kick-suite')
      && document.querySelector('.tb-kick-suite').textContent.trim() === 'Purchasing');
    await page.waitForFunction(() => !!document.querySelector('#tb-root .tb-empty'));
    R.test('a board whose every block failed says so, instead of a false all-clear', async () => {});
    const said = await text(page, '#tb-root .tb-empty');
    R.has(said, 'could not be read', 'the page says what actually happened');
    R.ok('and never tells the person their work is clear', !/needs you/.test(said));
    R.eq((await keys(page)).length, 0, 'nothing was drawn, because nothing could be');

    // ── pressed before the blocks have landed ──────────────────────────
    // The board's own read is held in flight, which is what a slow first load
    // looks like. A suite pressed in that window must not cache an empty
    // answer and then tell the person their work is clear.
    R.test('a suite pressed before the board has loaded still reads itself', async () => {});
    const slow = await suite.open('/v2/today.html', TABLES, {
      cachedCompany: CO, rpc: { chat_run_readonly_query: ANSWERS },
      gateTables: ['silo_board_blocks'],
      ready: () => !!document.querySelector('#tb-root .tb-tabs'),
    });
    if (MUT !== 'earlycache') {
      R.eq(await slow.$eval('.tb-tabs [data-suite="finance"]', (b) => b.disabled), true,
        'a suite cannot be pressed before there is a board to read');
    }
    // Pressed anyway, as a mouse on a slow connection would. With the guards
    // gone this caches an empty answer for the suite.
    await slow.$eval('.tb-tabs [data-suite="finance"]', (b) => b.click());
    await slow.evaluate(() => window.__RELEASE_TABLE__('silo_board_blocks'));
    await slow.waitForFunction(() => !!document.querySelector('#tb-root .tb-foot'));
    // Whichever suite is showing, it must not be a suite that was never read.
    await slow.waitForFunction(() => {
      const b = document.querySelector('.tb-tabs [data-suite=\"finance\"]');
      return b && !b.disabled;
    });
    await slow.click('.tb-tabs [data-suite="finance"]').catch(() => {});
    await slow.waitForFunction(() => document.querySelector('.tb-kick-suite')
      && document.querySelector('.tb-kick-suite').textContent.trim() === 'Accounts payable');
    await slow.waitForTimeout(150);
    const after = await slow.$eval('#tb-root', (e) => e.textContent);
    R.ok('the suite pressed too early is not left saying nothing needs you',
      !/needs you/.test(after));
    R.has(after, 'Late Vendor', 'it reads itself once there is a board to read');
    await slow.close();

    // ── 10: a phone ────────────────────────────────────────────────────
    await page.click('.tb-tabs [data-suite="owner"]');
    await page.waitForFunction(() => document.querySelector('.tb-lead-head'));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    R.test('the board fits a phone', async () => {});
    const widths = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    R.eq(widths.scroll, widths.client, 'no horizontal overflow at 390px');
    R.ok('and the lead is still the first thing on it',
      !!(await page.locator('.tb-lead-head').count()));

    await page.close();
  } catch (err) {
    R.ok('suite ran without throwing', false, err && err.stack);
  } finally {
    await suite.close();
  }
  const out = R.summary();
  process.exit(out.fail ? 1 : 0);
})();
