/* The canvas on a phone (v2/canvas-phone.css + v2/canvas-phone.js), upright and
 * turned, with touch.
 *
 *   1. eight screens at five sizes: the page never goes sideways, no press is
 *      under 44, no field under 16, and Ask and the header are on screen at
 *      every scroll position with the send that is open never under them
 *   2. what needs you, the first row and the first figure come first
 *   3. a tracker's rows are cards: each opens every column, changes are kept,
 *      and every control the table had is still reached
 *   4. notices and filters are one line until they are pressed
 *   5. the keyboard: the bar steps aside, Ask or the send sits on it, and what
 *      is typed survives it and a turn
 *   6. off, or on a wide screen, nothing is different: same pictures, same
 *      controls, same requests
 *
 * This is a browser set to a phone's size. A real phone's keyboard, notch and
 * Safari's own bar are not proven here.
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS. */
'use strict';

const fs = require('fs'), path = require('path');
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');
const { tables, rpc, edge, CO, BOARD } = require('../lib/canvas-phone-fixtures');
const { measure, downThePage, problems, footPlace } = require('../lib/canvas-phone-measure');
const { samePicture, withNoise } = require('../lib/same-picture');

const R = createReporter('canvas-phone');
const MUT = process.env.CANVAS_PHONE_MUTATION || '';
const CSS = '/canvas-phone.css', JS = '/canvas-phone.js', PAGE = '/today-canvas.js';
const MUTATIONS = { // the part that must fail, the file, what is broken in it
  // Ask scrolls away.
  askscrolls: [1, CSS, 'position: sticky; bottom: 0; z-index: 25;', 'position: static;'],
  // The header scrolls away.
  headscrolls: [1, CSS, 'position: sticky; top: 0; z-index: 26;', 'position: static;'],
  // The page stops growing with what is in it, so both let go near the end.
  shrinks: [3, CSS, '.tc-wrap { flex: 0 0 auto;', '.tc-wrap { flex: 0 1 auto;'],
  // A turned phone gets the desk's layout.
  noturn: [1, JS, "mq('(pointer: coarse)') && tallest[w] < 700", 'false'],
  // The bar stays along the bottom of a turned phone.
  barbelow: [1, CSS, 'html.silo-phone-turned #silo-app { flex-direction: row; }', ''],
  // Styles that come later are not turned with the rest.
  latesheets: [5, JS, "n.addEventListener('load', function () { if (turned) restyle(); edges(); });", 'n.id;'],
  // Turned back to a wide screen, the page keeps a phone's rules.
  noback: [5, JS, 'r.rule.media.mediaText = r.was;', ''],
  // Small presses, small letters.
  thumbs: [1, CSS, 'html.silo-phone #silo-app .silo-main :is(button, .bcn-btn, summary, select),', 'html.none #silo-app .silo-main :is(button, .bcn-btn, summary, select),'],
  letters: [1, CSS, 'min-height: 44px; font-size: 16px; box-sizing: border-box;', 'min-height: 44px; box-sizing: border-box;'],
  // Rows go back to being a table.
  notcards: [3, JS, 'followTable(b); cards(b);', 'followTable(b);'],
  // A card says nothing of what was typed in its row.
  nowords: [3, JS, "typed ? (part === 'words' ?", "false ? (part === 'words' ?"],
  // An opened row cannot be changed.
  readonly: [3, JS, 'if (c !== name) td.inert = !on;', 'if (c !== name) td.inert = true;'],
  // A record's own press swallows the card's.
  swallowed: [3, JS, 'if (x.parentNode !== cells[name.i]) {', 'if (!x.parentNode) {'],
  // The first row waits under the notices, the first figure under the filters.
  notices: [1, CSS, '.tc-onyou[data-board-needs]:not(.is-phone-open) > :not(.tc-phone-fold)', '.tc-onyou.none > :not(.tc-phone-fold)'],
  filters: [1, CSS, '#slicerBar:not(.is-phone-open) > :not(.tc-phone-fold)', '#slicerBar.none > :not(.tc-phone-fold)'],
  // A control the table had is out of reach.
  loses: [3, JS, "if (q('[data-col-add]')) out.push(", "if (false) out.push("],
  noconfirm: [3, JS, "if (asks && inMenu && inMenu.hidden) press(q('[data-build-more]'));", ''],
  // The keyboard covers Ask, or pushes it under the bar.
  covered: [5, JS, "a.style.top = v.offsetTop + 'px'; a.style.height = v.height + 'px';", ''],
  barstays: [5, CSS, 'html.silo-phone-typing #silo-app > .silo-tabbar { display: none; }', ''],
  // A keyboard on a wide touch screen is taken for a turn.
  keyboardturn: [5, JS, 'tallest[w] < 700;', 'window.innerHeight < 700;'],
  // The send of an open review is under Ask.
  footunder: [1, CSS, '.tc-review-foot { position: sticky;', '.tc-review-foot { position: static;'],
  // A task's own card cuts its foot off, so the send stands over a field.
  cardclips: [1, CSS, '.sf-review .tc-review { background: none;', '.sf-review > .tc-review { background: none;'],
  // A review's fields share their line with their names.
  narrowfields: [1, CSS, 'grid-column: 1 / -1 !important; min-width: 0;', ''],
  // A tile cuts a tracker's rows off.
  cutoff: [3, CSS, '[data-reader-kind="own"] { height: auto !important;', '[data-reader-kind="own"] { --none: 0;'],
  // Back leaves a record open, which opens its row again.
  recordstays: [3, JS, ".tc-row-open[aria-expanded=\"true\"]'", ".none'"],
  // The side panel closes first and the record is drawn open again.
  sidefirst: [3, JS, `press(b.querySelector('tr:has(+ tr.tc-row-work) .tc-row-open[aria-expanded="true"]'));
    press(b.querySelector('[data-side-close]'));`, `press(b.querySelector('[data-side-close]'));
    press(b.querySelector('tr:has(+ tr.tc-row-work) .tc-row-open[aria-expanded="true"]'));`],
  // A plain picture keeps the width of a drawn one; Turn on hangs under its line.
  plaingap: [3, CSS, '.sf-row { grid-template-columns: 48px', '.sf-row { grid-template-columns: 84px'],
  turnlow: [3, CSS, '.sf-top:has(.sf-turn) { align-items: baseline; }', ''],
  // A brief loses the press that writes it.
  nobrief: [3, CSS, '[data-build-grid] .sb-grid-head:not(:has([data-build-filter]))', '.sb-grid-head:not(:has([data-build-filter]))'],
  // Ask cannot grow for what was picked.
  askfixed: [3, CSS, 'max-width: none; min-height: 52px;', 'max-width: none; height: 52px;'],
  // A wide table does not say there is more of it, or loses its first column.
  noedge: [3, JS, "put(n, 'phMore', more ? '1' : null);", ''],
  firstcolumn: [3, CSS, 'position: sticky; left: 0; z-index: 1;', ''],
  // Two rows of header where what SILO found could not be read.
  tallheader: [5, PAGE, 'var on = findingsOn() || onPhone();', 'var on = findingsOn();'],
  // Nothing under the notch or the home line.
  notch: [5, JS, "meta.content += ',viewport-fit=cover';", ''],
  // It is on without the workspace's switch.
  always: [6, PAGE, "S.phone = on('canvas_phone') && !!window.SiloPhone;", 'S.phone = !!window.SiloPhone;'],
  // It reaches a wide screen.
  leaks: [6, JS, "html.classList.toggle('silo-phone', is());", "html.classList.toggle('silo-phone', true);"],
};
const transform = (rel, source) => {
  const m = MUTATIONS[MUT];
  if (!m || !rel.endsWith(m[1])) return source;
  if (source.split(m[2]).length !== 2) throw new Error('Mutation ' + MUT + ' pattern missing, or not unique');
  return source.replace(m[2], () => m[3]);
};

const SIZES = [[390, 844], [430, 932], [951, 587], [951, 669], [844, 390]];
const META = { canvas_phone: 'on', ask_about: 'on', tracker_notices: 'on' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** Small, real changes to a wide page: each must be seen. Each gives back its undo. */
const CHANGES = {
  'a press moved by one pixel': () => { const n = [...document.querySelectorAll('.sf-home .bcn-btn--primary')].find((e) => e.checkVisibility()); n.style.transform = 'translateX(1px)'; return () => n.style.removeProperty('transform'); },
  'one letter of a line': () => { const w = document.createTreeWalker(document.querySelector('.sf-home'), NodeFilter.SHOW_TEXT, (t) => /[a-z]{3}/.test(t.data) && t.parentElement.checkVisibility() ? 1 : 2), t = w.nextNode(), was = t.data; t.data = was.replace(/[a-z](?=[^a-z]*$)/, (c) => c === 'x' ? 'o' : 'x'); return () => { t.data = was; }; },
  'a press a few shades darker': () => { const n = [...document.querySelectorAll('.sf-home .bcn-btn--primary')].find((e) => e.checkVisibility()); n.style.filter = 'brightness(.97)'; return () => n.style.removeProperty('filter'); },
};
/** The pictures of a pair that differed, for whoever reads the failure. Several
 * runs at once share the folder (each-guard.sh), so each says which is its own. */
const keep = (name, pictures) => {
  const dir = process.env.CANVAS_PHONE_PICTURES;
  if (!dir || MUT) return;
  fs.mkdirSync(dir, { recursive: true });
  for (const [which, png] of Object.entries(pictures)) if (png) fs.writeFileSync(path.join(dir, `${process.pid}-${name.replace(/\W+/g, '-')}-${which}.png`), Buffer.from(png, 'base64'));
};

// Every check of a run is told, not only the first that fails.
const same = (got, want, said) => R.ok(said, got === want, `expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);

const ONLY = String(process.env.CANVAS_PHONE_ONLY || (MUTATIONS[MUT] || [''])[0]);
const at = (n) => !ONLY || ONLY.split(',').includes(String(n));

(async () => {
  const phone = { viewport: { width: 390, height: 844 }, context: { hasTouch: true, isMobile: true, reducedMotion: 'reduce' } };
  const suite = await startSuite({ ...phone, transform, secureContext: true });
  const open = async (p0, query, meta = META, more = {}) => {
    const p = await suite.open('/v2/today.html?canvas=beacon' + query, { ...tables(meta), ...more }, { cachedCompany: CO, rpc, edge, ready: () => !!document.querySelector('.tc-cmd input') });
    p.setDefaultTimeout(9000);
    await p.setViewportSize({ width: p0[0], height: p0[1] });
    // Laid out for that size before anything is looked for on it.
    if (meta.canvas_phone === 'on') await p.waitForFunction((t) => innerWidth === t[0] && document.documentElement.classList.contains('silo-phone-turned') === t[1], [p0[0], p0[0] > 760 && p0[1] < 700]);
    return p;
  };
  await suite.context.route('https://cdn.example.com/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
  const settled = (p) => p.waitForFunction(() => document.querySelector('.tc-beacon-landing .sf-item'));
  const library = async (p) => {
    const b = p.locator('.tc-workflows-open:visible').first();
    if (await b.count()) await b.click();
    else { await p.locator('[data-pal-open]').click(); await p.locator('dialog[open] button').filter({ hasText: 'Library' }).click(); }
    await p.locator('.tc-workflow-nav button').filter({ hasText: /^Boards$/ }).click();
    await p.locator('[data-build-row] .sb-open').first().waitFor();
  };
  const tracker = async (p) => { await library(p); await p.locator('[data-build-row] .sb-open').first().click(); await p.waitForSelector('[data-build-grid] tbody tr[data-row] td.tc-askrow'); await p.waitForSelector('[data-board-needs]'); };
  const more = async (p, words) => { await p.locator('.sb-actions .tc-phone-more').click(); if (words) await p.locator('dialog[open] button').filter({ hasText: words }).first().click(); };
  const back = (p) => p.locator('.tc-phone-back').click();
  const GO = {
    home: settled,
    item: async (p) => { await settled(p); await p.locator('.sf-sec .sf-row').first().click(); await p.waitForSelector('.sf-open .sf-meta'); },
    answer: async (p) => { await settled(p); await p.locator('.tc-cmd input').fill('Which orders are late?'); await p.keyboard.press('Enter'); await p.waitForSelector('.tc-beacon-answer table'); },
    library: async (p) => { await settled(p); await library(p); },
    tracker: async (p) => { await settled(p); await tracker(p); },
    row: async (p) => { await settled(p); await tracker(p); await p.locator('.tc-phone-open').first().click(); await p.waitForSelector('tr.is-phone-open'); },
    review: async (p) => { await settled(p); await p.getByRole('button', { name: 'Review email' }).first().click(); await p.waitForFunction(() => { const n = document.querySelector('.sf-review textarea'); return n && !n.disabled; }); },
    // A task takes a form of its own, a card inside the review.
    hand: async (p) => { await settled(p); await p.locator('.sf-sec .sf-row').filter({ hasText: 'Meta Trail Cap' }).first().click(); await p.locator('.sf-open .bcn-btn--primary').first().click(); await p.waitForSelector('.tc-review-foot .bcn-btn--primary'); },
    board: async (p) => { await p.waitForSelector('#grid .dw-table tbody tr'); await p.waitForSelector('#slicerBar:not([hidden])'); },
  };
  const top = (p, sel) => p.evaluate((s) => { const n = [...document.querySelectorAll(s)].find((e) => e.checkVisibility()); return n ? Math.round(n.getBoundingClientRect().top) : 9999; }, sel);

  const sizes = async ([width, height]) => {
    const turned = width > 760, tag = `${width}x${height}`;
    for (const screen of Object.keys(GO)) {
      const p = await open([width, height], screen === 'board' ? '&board=' + BOARD : '', screen === 'hand' ? { ...META, handoffs: 'on' } : META);
      try {
        await GO[screen](p); await p.waitForTimeout(150);
        const m = await p.evaluate(measure);
        same(problems(m), '', `${tag} ${screen}: nothing sideways, small or out of reach`);
        if (screen === 'library') continue;
        same(await p.evaluate(downThePage), '', `${tag} ${screen}: Ask and the header all the way down`);
        R.ok(`${tag} ${screen}: ${turned ? 'the bar is a strip at the side' : 'the bar is under Ask'}`, !!m.bar && (turned ? m.bar.right <= 70 && m.main.left >= 66 : m.bar.top >= m.ask.bottom && m.bar.bottom === height), JSON.stringify([m.bar, m.ask]));
        R.ok(`${tag} ${screen}: one row of header`, m.head.bottom - m.head.top <= 62, JSON.stringify(m.head));
        if (screen === 'home') {
          const go = await p.evaluate(() => { const b = [...document.querySelectorAll('.sf-first .bcn-btn--primary')][0].getBoundingClientRect(), a = document.querySelector('.tc-bottom').getBoundingClientRect(); return b.bottom <= a.top; });
          const first = await top(p, '.sf-first');
          R.ok(`${tag} home: what needs you starts at ${first}, its press in view`, first <= (turned ? 110 : 120) && go, String(go));
        }
        if (screen === 'tracker') { const y = await top(p, 'tr[data-row]'); R.ok(`${tag} tracker: the first row starts at ${y}, in the top half`, y <= height / 2); }
        if (screen === 'board') { const y = await top(p, '#grid .grid-stack-item'); R.ok(`${tag} board: the first figure starts at ${y}, in the top half`, y <= height / 2); }
        if (screen === 'hand') same(await p.evaluate(footPlace), '', `${tag} hand: the send ends its form, or stands on Ask`);
        if (screen === 'review') {
          const s = await p.evaluate(() => { const b = [...document.querySelectorAll('.tc-review-foot .bcn-btn--primary')][0].getBoundingClientRect(), a = document.querySelector('.tc-bottom').getBoundingClientRect(), f = [...document.querySelectorAll('.tc-review-row > .bcn-field')].map((n) => n.getBoundingClientRect().width), m0 = document.querySelector('.silo-main').clientWidth; return { seen: b.top > 0 && b.bottom <= a.top + 1, wide: Math.min(...f) >= m0 - 40, f, m0 }; });
          R.ok(`${tag} review: the send is in view and its fields take the width`, s.seen && s.wide, JSON.stringify(s));
        }
      } finally { await p.close(); }
    }
  };

  try {
    R.test('1 and 2. every screen at every size', async () => {});
    if (at(1)) await Promise.all([sizes(SIZES[0]), sizes(SIZES[2]), sizes(SIZES[4])]);
    if (at(1)) await Promise.all([sizes(SIZES[1]), sizes(SIZES[3])]);

    if (at(3)) {
      R.test('3 and 4. a tracker as cards, and folds', async () => {});
      const p = await open(SIZES[0], '');
      await GO.tracker(p);
      const card = await p.evaluate(() => document.querySelector('tr[data-row="PO-1042"]').getBoundingClientRect().width + '|' + [...document.querySelectorAll('tr[data-row="PO-1042"] > td[data-ph-part]')].filter((t) => t.checkVisibility() && t.dataset.phPart !== 'rest').map((t) => t.dataset.phPart + '=' + (t.dataset.phSays || t.innerText.trim())).join(';'));
      same(card, '366|name=PO-1042;sub=Harbor Mill;date=Dec 28, 2026 Past due;sum=$12,672;state=Open;words=“Ships Jan 8, one carton short.”', 'a card says the order, vendor, date, amount, status and the vendor\'s words');
      same(await p.evaluate(() => [document.querySelector('.tc-onyou .tc-phone-fold').innerText.replace(/\s+/g, ' ').trim(), [...document.querySelectorAll('.tc-onyou li')].filter((n) => n.checkVisibility()).length].join()), 'Needs you 1 ›,0', 'the notices are one line');
      await p.locator('.tc-onyou .tc-phone-fold').click();
      same(await p.locator('.tc-onyou li:visible').count(), 1, 'and open where they stand');
      await p.locator('.tc-onyou .tc-phone-fold').click();
      await p.locator('tr[data-row="PO-1047"] .tc-phone-open').click();
      same(await p.evaluate(() => [document.querySelector('.tc-phone-title').textContent, [...document.querySelectorAll('tr[data-row]')].filter((n) => n.checkVisibility()).length, [...document.querySelectorAll('tr.is-phone-open > td[data-ph-label]')].filter((n) => n.checkVisibility()).map((n) => n.dataset.phLabel).join('/')].join('|')),
        'PO-1047|1|Vendor/Due/Days late/Units/Amount/Status/What the vendor said/Notes', 'a press opens that row alone, with every column');
      await p.locator('tr.is-phone-open [aria-label="Notes"]').fill('Called them');
      await p.locator('tr.is-phone-open select').selectOption('Chased');
      await back(p);
      same(await p.evaluate(() => { const t = document.querySelector('tr[data-row="PO-1047"]'); return [document.querySelector('.tc-phone-title').textContent, t.querySelector('[data-ph-part="state"]').dataset.phSays, document.activeElement.getAttribute('aria-label')].join('|'); }), 'Late orders|Chased|Open PO-1047', 'back to the cards, with what was changed, where it was pressed');
      await p.waitForFunction(() => window.__QUERIES__.some((w) => w.table === 'silo_builds' && w._op === 'update' && JSON.stringify(w.patch).includes('Called them')));
      R.ok('and the change was saved the way the table saves it', true);
      // Everything the table's own header and columns had is under More.
      await more(p);
      const under = await p.locator('dialog[open] .sf-row').allTextContents();
      same(under.map((t) => t.replace('›', '').trim()).join('/'), 'Add a row/Columns/Add a column/Change this build/Rename/Instructions/Schedule/Share/Versions/Copy/Delete', 'More holds the rest');
      await p.keyboard.press('Escape');
      await more(p, 'Columns');
      same(await p.evaluate(() => [document.querySelector('.tc-phone-title').textContent, [...document.querySelectorAll('thead [data-col-sort]')].filter((n) => n.checkVisibility()).length, [...document.querySelectorAll('thead [data-col-edit]')].filter((n) => n.checkVisibility()).length].join()), 'Columns,9,9', 'each column can be sorted by and changed');
      await p.locator('thead [data-col-sort="Amount"]').click(); await back(p);
      same(await p.locator('tr[data-row]').first().getAttribute('data-row'), 'PO-1047', 'sorted by the smallest amount');
      await more(p, 'Delete');
      R.ok('deleting still asks first, in its own place', await p.locator('.sb-more-menu [data-build-delete-yes]').isVisible() && await p.locator('.sb-more-menu [data-build-delete-no]').isVisible());
      await p.locator('[data-build-delete-no]').click(); await p.keyboard.press('Escape');
      await more(p, 'Add a row');
      same(await p.evaluate(() => [document.querySelector('.tc-phone-title').textContent, document.querySelectorAll('tr[data-row]').length, !!document.querySelector('tr.is-phone-open [data-row-remove]')?.checkVisibility()].join()), 'New row,5,true', 'a new row opens to be filled in, and can be removed');
      await p.locator('tr.is-phone-open [data-row-remove]').click();
      same(await p.evaluate(() => [document.querySelector('.tc-phone-title').textContent, document.querySelectorAll('tr[data-row]').length, [...document.querySelectorAll('tr[data-row]')].filter((n) => n.checkVisibility()).length].join()), 'Late orders,4,4', 'removed, the cards are back');
      // A record's own review opens in its row, inside the screen.
      await p.locator('tr[data-row="PO-1042"] .tc-phone-open').click();
      await p.locator('tr.is-phone-open .tc-row-open').first().click();
      await p.waitForSelector('tr.tc-row-work .bcn-btn');
      same(problems(await p.evaluate(measure)), '', "a record opened in its row fits the screen");
      same(await p.evaluate(downThePage), '', 'with Ask and the header all the way down');
      await p.setViewportSize({ width: 844, height: 390 }); await p.waitForTimeout(150);
      same(await p.evaluate(downThePage), '', 'also turned, where the row is longer than the screen');
      await p.setViewportSize({ width: 390, height: 844 }); await back(p); await p.waitForTimeout(150);
      same(await p.evaluate(() => [document.querySelector('.tc-phone-title').textContent, document.querySelectorAll('tr.tc-row-work').length, [...document.querySelectorAll('tr[data-row]')].filter((n) => n.checkVisibility()).length].join()), 'Late orders,0,4', 'one press back closes the record and shows the cards');
      const both = tables({ ...META, build_briefs: 'on' }); both.silo_builds[0].spec.blocks[0].pay = { column: 'Vendor', is: ['Harbor Mill'] };
      const d = await open(SIZES[0], '', { ...META, build_briefs: 'on' }, { silo_builds: both.silo_builds });
      await GO.tracker(d);
      await d.locator('tr[data-row="PO-1042"] .tc-phone-open').click();
      await d.waitForSelector('.sb-side');
      await d.locator('tr.is-phone-open .tc-row-open').first().click();
      await d.waitForSelector('tr.tc-row-work .bcn-btn');
      await back(d); await d.waitForTimeout(600);
      same(await d.evaluate(() => [document.querySelector('.tc-phone-title').textContent, document.querySelectorAll('tr.tc-row-work, .sb-side').length, [...document.querySelectorAll('tr[data-row]')].filter((n) => n.checkVisibility()).length].join()), 'Late orders,0,4', "and with the row's own panel open too, both close");
      await d.close();
      await p.close();
      const b = await open(SIZES[0], '&board=' + BOARD);
      await GO.board(b);
      same(await b.evaluate(() => [document.querySelector('#slicerBar .tc-phone-fold').innerText.replace(/\s+/g, ' ').trim(), document.querySelector('#slicerFields select').checkVisibility()].join()), 'Region All ›,false', "a board's filters are one line");
      await b.locator('#slicerBar .tc-phone-fold').click();
      await b.locator('#slicerFields select').selectOption('North');
      await b.locator('#slicerBar .tc-phone-fold').click();
      R.ok('that says what was picked', /Region North/.test(await b.locator('#slicerBar .tc-phone-fold').innerText()));
      await b.locator('.tc-board .tc-phone-more').click();
      same((await b.locator('dialog[open] .sf-row').allTextContents()).map((t) => t.replace('›', '').trim()).join('/'), 'Refresh/Compact/Edit', "and its buttons are under More");
      await b.keyboard.press('Escape');
      const wide = await b.evaluate(() => { const w = [...document.querySelectorAll('#grid .dw-table-wrap, #grid .dw-body')].find((n) => n.scrollWidth > n.clientWidth + 4), before = w.dataset.phMore, c = w.querySelector('tbody td'); w.scrollLeft = 200; w.dispatchEvent(new Event('scroll')); const still = Math.abs(c.getBoundingClientRect().left - w.getBoundingClientRect().left) < 14; w.scrollLeft = w.scrollWidth; return new Promise((r) => setTimeout(() => r([before, still, w.dataset.phMore || 'end'].join()), 120)); });
      same(wide, '1,true,end', 'a wide table keeps its first column and says where it ends');
      await b.close();
      // Nothing found and nobody checking: only a bill that falls due, with a plain picture.
      const w = tables(META); w.found_state = [{ ...w.found_state[0], live: false, findings: [] }];
      const q = await open(SIZES[0], '', META, { found_state: w.found_state });
      await q.waitForSelector('.sf-turn'); await q.waitForSelector('.sf-sec .sf-row .sf-pic');
      const plain = await q.evaluate(() => { const r = document.querySelector('.sf-sec .sf-row'), g = r.querySelector('.sf-pic > *').getBoundingClientRect(), t = r.querySelector('.sf-head').getBoundingClientRect(), line = (s) => { const x = document.createRange(); x.selectNodeContents(document.querySelector(s)); return x.getBoundingClientRect().bottom; }; return { gap: Math.round(t.left - g.right), off: Math.abs(line('.sf-top small') - line('.sf-turn')) }; });
      R.ok('a plain picture leaves no gap, and Turn on stands on the line', plain.gap <= 20 && plain.off <= 1, JSON.stringify(plain));
      await q.close();
      // A tracker laid out in tiles, asked about by one of its rows.
      const laid = tables({ ...META, build_arrange: 'on', build_briefs: 'on' }), blocks = laid.silo_builds[0].spec.blocks;
      Object.assign(blocks[0], { id: 'b1', at: { x: 0, y: 3, w: 12, h: 3 } });
      blocks.unshift({ type: 'notes', id: 'b3', title: 'Notes', text: 'Chase daily', at: { x: 0, y: 0, w: 12, h: 3 } }, { type: 'brief', id: 'b4', title: 'Today', view: { open: true }, at: { x: 0, y: 6, w: 12, h: 3 } });
      for (const size of [SIZES[0], SIZES[4]]) {
      const a = await open(size, '', { ...META, build_arrange: 'on', build_briefs: 'on' }, { silo_builds: laid.silo_builds });
      await GO.tracker(a);
      await a.waitForSelector('.grid-stack [data-build-grid]');
      same(problems(await a.evaluate(measure)), '', `laid out in tiles at ${size.join('x')}, it fits`);
      R.ok('a brief that is due can still be written', await a.locator('[data-brief-write]').isVisible());
      R.ok('and no tile cuts its rows off', await a.evaluate(() => { const t = document.querySelector('.grid-stack-item:has([data-build-grid])').getBoundingClientRect(), rows = [...document.querySelectorAll('tr[data-row]')]; return rows[rows.length - 1].getBoundingClientRect().bottom <= t.bottom + 1; }));
      await a.locator('td.tc-askrow input').first().click();
      const picked = await a.evaluate(() => { const c = document.querySelector('.tc-cmd').getBoundingClientRect(), i = document.querySelector('.tc-cmd input').getBoundingClientRect(), bar = document.querySelector('[data-silo-tabbar]').getBoundingClientRect(); return [i.bottom <= c.bottom, c.bottom <= (bar.height > bar.width ? innerHeight : bar.top)].join(); });
      same(picked, 'true,true', 'with a row picked, Ask grows and is still whole');
      await a.locator('.tc-phone-open').first().click();
      same(await a.evaluate(() => [...document.querySelectorAll('.grid-stack-item')].filter((n) => n.checkVisibility()).length), 1, 'and one row in full has the screen to itself');
      R.ok('at the top of it', await a.evaluate(() => document.querySelector('tr.is-phone-open').getBoundingClientRect().top < 130));
      await a.close();
      }
    }

    if (at(5)) {
      R.test('5. the keyboard and turning', async () => {});
      const p = await open(SIZES[0], '');
      await settled(p);
      await p.locator('.tc-cmd input').click();
      await p.setViewportSize({ width: 390, height: 508 }); await p.waitForTimeout(120);
      let m = await p.evaluate(measure);
      R.ok('Ask sits on the keyboard and the bar steps aside', !m.bar && m.ask.bottom <= 508 && m.ask.bottom >= 490, JSON.stringify([m.bar, m.ask]));
      await p.locator('.tc-cmd input').evaluate((n) => n.blur());
      await p.setViewportSize({ width: 390, height: 844 }); await p.waitForTimeout(150);
      m = await p.evaluate(measure);
      R.ok('and comes back', !!m.bar && m.bar.bottom === 844 && m.ask.bottom <= m.bar.top, JSON.stringify([m.bar, m.ask]));
      // A real phone keeps the page's height and shortens only what is seen of it.
      const pinned = await p.evaluate(async () => {
        const v = window.visualViewport, was = Object.getOwnPropertyDescriptor(VisualViewport.prototype, 'height');
        document.querySelector('.tc-cmd input').focus();
        Object.defineProperty(VisualViewport.prototype, 'height', { configurable: true, get: () => 508 });
        v.dispatchEvent(new Event('resize')); await new Promise((r) => setTimeout(r, 60));
        const a = document.querySelector('.tc-bottom').getBoundingClientRect().bottom;
        Object.defineProperty(VisualViewport.prototype, 'height', was); document.activeElement.blur(); v.dispatchEvent(new Event('resize')); await new Promise((r) => setTimeout(r, 120));
        return Math.round(a) + ',' + document.getElementById('silo-app').style.position;
      });
      same(pinned, '508,', "an iPhone's keyboard, which does not shorten the page, is cleared too");
      await GO.review(p);
      const body = p.locator('.sf-review textarea');
      await body.click(); await body.evaluate((n) => { n.value = 'Please ship half now'; n.dispatchEvent(new Event('input', { bubbles: true })); n.setSelectionRange(7, 11); });
      await p.setViewportSize({ width: 390, height: 508 }); await p.waitForTimeout(120);
      const typing = await p.evaluate(() => { const s = [...document.querySelectorAll('.tc-review-foot .bcn-btn--primary')][0].getBoundingClientRect(), t = document.activeElement.getBoundingClientRect(); return [s.bottom <= innerHeight && s.top > 0, t.top < innerHeight - 100, document.querySelector('.tc-bottom').checkVisibility()].join(); });
      same(typing, 'true,true,false', 'typing in a review, its send sits on the keyboard and Ask waits');
      const held = () => p.evaluate(() => { const n = document.querySelector('.sf-review textarea'); return [n.value, n.selectionStart, n.selectionEnd, document.activeElement === n].join('|'); });
      await p.setViewportSize({ width: 844, height: 390 }); await p.waitForTimeout(150);
      same(await held(), 'Please ship half now|7|11|true', 'turned while typing: the words, the cursor and the review stay');
      R.ok('in the phone layout', await p.evaluate(() => document.documentElement.classList.contains('silo-phone')));
      await p.setViewportSize({ width: 390, height: 844 }); await p.waitForTimeout(150);
      same(await held(), 'Please ship half now|7|11|true', 'and turned back');
      await back(p);
      same(await p.locator('.sf-review').count(), 0, "the header's arrow leaves the review");
      await p.close();
      // A tablet on its stand: the keyboard makes it short, that is not a turn.
      const t = await open([1024, 768], '');
      await settled(t);
      await t.locator('.tc-cmd input').click(); await t.setViewportSize({ width: 1024, height: 420 }); await t.waitForTimeout(150);
      same(await t.evaluate(() => document.documentElement.className.includes('silo-phone')), false, "a tablet's keyboard is not a turn");
      // Turned small and wide again, every stylesheet is its own again.
      await t.locator('.tc-cmd input').evaluate((n) => n.blur());
      const sheets = () => t.evaluate(() => { const out = []; const walk = (l) => { for (const r of l) { if (r.media) out.push(r.media.mediaText); if (r.cssRules) walk(r.cssRules); } }; for (const s of document.styleSheets) try { walk(s.cssRules); } catch { /* another site's */ } return out.join('\n'); });
      await t.setViewportSize({ width: 1024, height: 768 }); await t.waitForTimeout(150);
      const was = await sheets();
      await t.setViewportSize({ width: 951, height: 587 }); await t.waitForTimeout(150);
      const between = await sheets();
      const late = await t.evaluate(async () => {
        const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/v3/dashboard.css';
        await new Promise((go) => { l.onload = go; document.head.append(l); }); await new Promise((go) => setTimeout(go, 30));
        const left = [...l.sheet.cssRules].filter((r) => r.media && /max-width: (7[6-9]|[89]\d)\d?px/.test(r.media.mediaText)).length, all = [...l.sheet.cssRules].filter((r) => r.media).length;
        l.remove(); return [all > 3, left].join();
      });
      same(late, 'true,0', 'a stylesheet that comes later is turned too');
      await t.setViewportSize({ width: 1024, height: 768 }); await t.waitForTimeout(150);
      R.ok('turned and turned back, the stylesheets are as they were', between !== was && await sheets() === was);
      await t.close();
      const n = await open(SIZES[0], '', META, { found_state: [{ on: false }] });
      await n.waitForSelector('.tc-beacon-landing');
      await n.waitForTimeout(200);
      R.ok('one row of header where what SILO found could not be read', (await n.evaluate(measure)).head.bottom <= 62 && await n.locator('.tc-bar-r > :visible').count() === 1);
      await n.locator('[data-pal-open]').click();
      R.ok('with chats and the Library still under the dots', /Chats.*Library/s.test(await n.locator('dialog[open]').innerText()));
      R.ok('the page reaches under the notch, and says so', /viewport-fit=cover/.test(await n.getAttribute('meta[name=viewport]', 'content')));
      await n.close();
    }
  } catch (error) { R.ok('no error stopped the suite', false, String((error && error.stack) || error)); }
  finally { await suite.close(); }

  if (at(6)) {
    R.test('6. off, or on a wide screen, nothing is different', async () => {});
    const desk = await startSuite({ viewport: { width: 1440, height: 900 }, context: { reducedMotion: 'reduce' }, transform, secureContext: true });
    try {
      await desk.context.route('https://cdn.example.com/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
      const shots = {}, changed = {};
      // One moment for both, in the page and in its data: a minute that turns between them is other words.
      await desk.context.clock.setFixedTime(new Date());
      const world = Object.fromEntries(['off', 'on'].map((on) => [on, tables({ ...META, canvas_phone: on })]));
      for (const on of ['off', 'on']) {
        const p = await desk.open('/v2/today.html?canvas=beacon', world[on], { cachedCompany: CO, rpc, edge, ready: () => !!document.querySelector('.tc-cmd input') });
        p.setDefaultTimeout(9000);
        const got = shots[on] = {};
        const picture = async () => (await p.screenshot({ animations: 'disabled', caret: 'hide', mask: [p.locator('.sf-top small, [data-checked]')] })).toString('base64');
        const shoot = async (screen) => {
          for (const [w, h] of [[1440, 900], [1120, 720]]) {
            await p.setViewportSize({ width: w, height: h }); await p.mouse.move(0, 0); await p.waitForTimeout(350);
            got[`${screen} at ${w}x${h}`] = await picture();
          }
        };
        await settled(p); await shoot('home');
        if (on === 'off') for (const [what, change] of Object.entries(CHANGES)) {
          const before = await picture(), undo = await p.evaluateHandle(change);
          changed[what] = [before, await picture()];
          await undo.evaluate((f) => f());
          // Put back, or the next change is told apart by this one.
          changed[what + ', put back'] = [before, await picture()];
        }
        await p.locator('.tc-workflows-open').click(); await p.locator('.tc-workflow-nav button').filter({ hasText: /^Boards$/ }).click();
        await p.locator('[data-build-row] .sb-open').first().click();
        await p.waitForSelector('[data-build-grid] td.tc-askrow'); await p.waitForSelector('[data-board-needs]'); await shoot('a tracker');
        got.asked = await p.evaluate(() => JSON.stringify([(window.__RPC_CALLS__ || []).map((c) => c.name || c[0] || c), window.__QUERIES__.map((q) => q._op + ' ' + q.table), window.__EDGE_CALLS__.map((c) => c.url)].map((l) => l.map(String).sort())));
        if (on === 'off') { await p.setViewportSize({ width: 390, height: 844 }); await p.waitForTimeout(200); got.phone = await p.evaluate(() => document.documentElement.className + document.querySelectorAll('[class*="tc-phone-back"], .tc-phone-open, .tc-phone-more').length); }
        await p.close();
      }
      const eye = await desk.context.newPage(), { asked, ...pictures } = shots.on;
      R.ok('it asks the server for nothing new', asked === shots.off.asked);
      for (const k of Object.keys(pictures)) {
        const t = await samePicture(eye, shots.off[k], pictures[k]);
        R.ok(`${k} is the same picture`, t.same, t.why);
        if (!t.same) keep(k, { off: shots.off[k], on: pictures[k], differs: t.marks });
      }
      // What "the same" lets through, and what it does not.
      const plain = shots.off['home at 1440x900'], told = async (b, a = plain) => samePicture(eye, a, b);
      R.ok('a few pixels a shade or two off are the same picture', (await told(await withNoise(eye, plain, 36, 2))).same);
      R.ok('so are two a dozen off, left by a repaint', (await told(await withNoise(eye, plain, 2, 12))).same);
      R.ok('two that anyone could see are not', !(await told(await withNoise(eye, plain, 2, 60))).same);
      R.ok('nor are a few dozen a dozen off', !(await told(await withNoise(eye, plain, 36, 12))).same);
      R.ok('nor is the faintest tint over an area', !(await told(await withNoise(eye, plain, 2000, 1))).same);
      for (const [what, [a, b]] of Object.entries(changed)) { const t = await told(b, a); R.ok(what.endsWith('put back') ? what : `${what} is another picture`, t.same === what.endsWith('put back'), t.why || 'no pixel differs'); }
      same(shots.off.phone, '0', 'switched off, a phone gets nothing of it');
    } catch (error) { R.ok('no error stopped the desktop part', false, String((error && error.stack) || error)); }
    finally { await desk.close(); }
  }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
