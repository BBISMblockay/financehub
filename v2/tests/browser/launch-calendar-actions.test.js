/* /v2/launch-calendar.html — the calendar itself, and the six deletions.
 *
 * The page already has a suite (`launch-form-link`), but it covers one thing:
 * the launch form's measurement link. Everything a style refactor or a dialog
 * swap would actually break is untested — the month grid, the month and feed
 * navigation, the filter bar, the drawer's tabs, and every `confirm()` on the
 * page. This suite covers that, so the modernization work has something to
 * break loudly against.
 *
 * Why the deletions matter most: all six funnel through one `deleteRow()`,
 * and each is guarded by a synchronous `window.confirm`. Replacing `confirm`
 * with a promise-returning dialog rewrites the control flow of every one of
 * them, and the failure mode is silent — a dialog whose Cancel no longer
 * stops the delete looks exactly like a dialog that works. So each is
 * asserted BOTH ways: declining writes nothing at all, and accepting writes
 * exactly one delete, to the right table, filtered by the row's own id.
 *
 * What is asserted is what the page WRITES (recorded queries), not only what
 * it shows.
 *
 *   1. boot: the calendar pane, the month title, the month's own counts
 *   2. the grid: a launch is a chip on its own day; another month's is not
 *   3. PREV / NEXT / TODAY move the month, and the agenda tab hides them
 *   4. the filter bar: status, readiness, free text (which reaches the
 *      launch's PRODUCT titles, not just its own columns), date range, RESET
 *   5. the drawer: one pane active at a time
 *   6. six deletions × { declined → no write, accepted → one scoped delete }
 *   7. the duplicate-product guard: declining it writes no product row
 *
 * Run:  node v2/tests/run.js launch-calendar-actions
 */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('launch-calendar-actions');

/* Dates are built from TODAY's month so the page opens on them whenever this
   runs: the page anchors on the current month, and a fixture pinned to a
   literal month passes in that month and nowhere else. */
const now = new Date();
const inMonth = (day) => {
  const d = new Date(now.getFullYear(), now.getMonth(), day);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const nextMonth = (day) => {
  const d = new Date(now.getFullYear(), now.getMonth() + 1, day);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const D10 = inMonth(10);
const D20 = inMonth(20);
const DNEXT = nextMonth(12);

const CO = 'test-company';

const LAUNCHES = [
  { id: 'l-a', company_entity_id: CO, title: 'Alpha Drop', launch_date: D10, status: 'planned',
    launch_readiness: 'ready', launch_type: 'seasonal', designer: 'Ida', linked_po_id: 'po-1' },
  { id: 'l-b', company_entity_id: CO, title: 'Bravo Drop', launch_date: D20, status: 'launched',
    launch_readiness: 'at_risk', launch_type: 'collab', designer: 'Jo', linked_po_id: 'po-2' },
  { id: 'l-c', company_entity_id: CO, title: 'Charlie Drop', launch_date: DNEXT, status: 'planned',
    launch_readiness: 'ready', launch_type: 'seasonal', designer: 'Ida', linked_po_id: 'po-3' },
];

const TABLES = {
  launch_calendar: LAUNCHES,
  // One of each child row on l-a, so every drawer tab has something to delete.
  launch_product_readiness: [
    { id: 'pr-1', company_entity_id: CO, launch_id: 'l-a', product_title: 'Pinstripe Tee',
      readiness_status: 'ready', created_at: '2026-11-01T00:00:00Z' },
  ],
  launch_channel_items: [
    { id: 'ch-1', company_entity_id: CO, launch_id: 'l-a', channel: 'email', item_title: 'Teaser send',
      status: 'planned', scheduled_date: D10, created_at: '2026-11-01T00:00:00Z' },
  ],
  launch_tasks: [
    { id: 'tk-1', company_entity_id: CO, launch_id: 'l-a', task_title: 'Shoot the hero',
      status: 'open', priority: 'normal', created_at: '2026-11-01T00:00:00Z' },
  ],
  launch_assets: [
    { id: 'as-1', company_entity_id: CO, launch_id: 'l-a', asset_name: 'Hero image',
      asset_type: 'hero image', asset_url: 'https://example.com/hero.jpg', created_at: '2026-11-01T00:00:00Z' },
  ],
  launch_system_links: [
    { id: 'ln-1', company_entity_id: CO, launch_id: 'l-a', link_type: 'po', ref_label: 'PO 496',
      ref_table: 'po_headers', ref_id: 'po-1', created_at: '2026-11-01T00:00:00Z' },
  ],
  // The DELETE button only renders on a comment the signed-in person wrote,
  // and the harness signs in as test-user.
  launch_comments: [
    { id: 'cm-1', company_entity_id: CO, launch_id: 'l-a', comment: 'Looks good to me',
      user_id: 'test-user', created_by: 'test-user', created_at: '2026-11-01T00:00:00Z' },
  ],
  product_tracker: [],
  profiles: [{ id: 'test-user', name: 'Test User', email: 'test@baseballism.com', is_active: true }],
  affiliate_launch_claims: [],
  affiliates: [],
};

const READY = () => {
  const s = document.getElementById('page-status');
  return s && /Ready\.|Load failed/.test(s.textContent);
};

/* Every recorded delete, with the table and the filters it carried. */
const deletes = (page) => page.evaluate(() => (window.__QUERIES__ || [])
  .filter((q) => q._op === 'delete')
  .map((q) => ({ table: q.table, filters: (q.filters || []).map((f) => [f.op, f.col, f.val]) })));

const inserts = (page, table) => page.evaluate((t) => (window.__QUERIES__ || [])
  .filter((q) => q._op === 'insert' && q.table === t).length, table);

/* confirm() is driven from inside the page rather than through Playwright's
   dialog event, because that is where the page reads it: a replacement that
   stops calling window.confirm has to fail this suite, not quietly pass it. */
const answerConfirm = (page, value) => page.evaluate((v) => {
  window.__CONFIRMS__ = [];
  window.confirm = (msg) => { window.__CONFIRMS__.push(String(msg)); return v; };
}, value);

const confirmsSeen = (page) => page.evaluate(() => window.__CONFIRMS__ || []);

const openTab = async (page, launchId, tab) => {
  await page.evaluate(([id, t]) => { openDrawer(id); switchDrawerTab(t); }, [launchId, tab]);
  await page.waitForTimeout(80);
};

/* One deletion, both ways. `click` is the row button's selector. */
async function deletionRefusedThenDone(page, { label, tab, click, table, id, status }) {
  await openTab(page, 'l-a', tab);
  await answerConfirm(page, false);
  const before = (await deletes(page)).length;
  await page.click(click);
  await page.waitForTimeout(150);
  R.eq((await deletes(page)).length, before, `${label}: Cancel writes nothing`);
  const asked = await confirmsSeen(page);
  R.eq(asked.length, 1, `${label}: the page asked exactly once`);
  R.truthy(asked[0] && asked[0].length > 0, `${label}: the question is not empty`);

  await answerConfirm(page, true);
  await page.click(click);
  await page.waitForFunction(
    (s) => /removed\.|Could not delete/.test(document.getElementById('page-status').textContent),
    status, { timeout: 5000 });
  const after = (await deletes(page)).slice(before);
  R.eq(after.length, 1, `${label}: OK writes exactly one delete`);
  R.eq(after[0].table, table, `${label}: against ${table}`);
  R.truthy(after[0].filters.some((f) => f[0] === 'eq' && f[1] === 'id' && f[2] === id),
    `${label}: scoped to its own id (${id}), not the whole table`);
  R.has(await page.textContent('#page-status'), status, `${label}: says what was removed`);
}

(async () => {
  const suite = await startSuite();
  try {
    const page = await suite.open('/v2/launch-calendar.html', TABLES, { ready: READY });

    // ── 1: boot ──────────────────────────────────────────────────────────
    R.eq(await page.textContent('#page-status'), 'Ready.', 'boot');
    const monthNow = now.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }).toUpperCase();
    R.eq(await page.textContent('#monthTitle'), monthNow, 'opens on this month');
    R.test('the month line counts this month only', async () => {});
    R.has(await page.textContent('#calMeta'), '2 LAUNCHES', 'two of the three launches are in this month');
    R.has(await page.textContent('#calMeta'), '1 INITIATIVES', 'and its one initiative');
    R.eq(await page.$eval('[data-kpi="count"]', (e) => e.textContent), '3', 'the KPI counts every launch, filtered');

    // ── 2: the grid ──────────────────────────────────────────────────────
    const chipIds = async () => page.$$eval('#calendarGrid .ev-chip[data-lid]', (els) => els.map((e) => e.dataset.lid).sort());
    R.eq(await chipIds(), ['l-a', 'l-b'], 'this month draws its own two launches');
    R.truthy(await page.$('#calendarGrid .ev-chip-init[data-cid="ch-1"]'),
      'an initiative is drawn on its own scheduled day');
    R.eq(await page.$$eval('#calendarGrid .cal-dow', (e) => e.length), 7, 'seven day-of-week headers');
    R.truthy(await page.$$eval('#calendarGrid .cal-cell', (e) => e.length % 7 === 0),
      'the grid is whole weeks');

    // ── 3: month navigation ──────────────────────────────────────────────
    await page.click('#nextMonth');
    await page.waitForTimeout(80);
    R.eq(await chipIds(), ['l-c'], 'NEXT shows next month and only its launch');
    R.not(await page.textContent('#monthTitle'), monthNow, 'the title moved with it');
    await page.click('#prevMonth');
    await page.waitForTimeout(80);
    R.eq(await page.textContent('#monthTitle'), monthNow, 'PREV comes back');
    await page.click('#nextMonth');
    await page.click('#nextMonth');
    await page.click('#todayMonth');
    await page.waitForTimeout(80);
    R.eq(await page.textContent('#monthTitle'), monthNow, 'TODAY returns from two months out');

    await page.click('[data-tab="agenda"]');
    await page.waitForTimeout(80);
    R.truthy(await page.$$eval('.agenda-row', (r) => r.length > 0), 'the agenda lists launches');
    const feedTitle = await page.textContent('#feedTitle');
    await page.click('#nextFeed');
    await page.waitForTimeout(80);
    R.not(await page.textContent('#feedTitle'), feedTitle, 'NEXT 2W moves the feed window');
    await page.click('#todayFeed');
    await page.waitForTimeout(80);
    R.eq(await page.textContent('#feedTitle'), feedTitle, 'TODAY returns to it');
    R.truthy(await page.$eval('#prevMonth', (e) => e.hidden),
      'the month buttons are hidden on the agenda, where they mean nothing');
    await page.click('[data-tab="calendar"]');
    await page.waitForTimeout(80);
    R.truthy(!(await page.$eval('#prevMonth', (e) => e.hidden)), 'and come back on the calendar');

    // ── 4: the filter bar ────────────────────────────────────────────────
    await page.click('button[aria-controls="lc2-filters"]');
    // The text box is debounced by 180ms, so every read settles past it.
    const shown = async () => {
      await page.waitForTimeout(320);
      return page.$eval('[data-kpi="count"]', (e) => e.textContent);
    };
    await page.selectOption('#statusFilter', 'launched');
    R.eq(await shown(), '1', 'status: one launch has launched');
    R.eq(await chipIds(), ['l-b'], 'and the grid draws that one');
    await page.selectOption('#statusFilter', '');

    // TYPE and DESIGNER are built from the launches themselves, so an empty
    // list here is a real failure: the filter exists but can select nothing.
    R.eq(await page.$$eval('#typeFilter option', (o) => o.map((x) => x.value).sort()),
      ['', 'collab', 'seasonal'], 'TYPE is populated from the launches');
    await page.selectOption('#typeFilter', 'collab');
    R.eq(await shown(), '1', 'type: one collab');
    await page.selectOption('#typeFilter', '');
    R.eq(await page.$$eval('#designerFilter option', (o) => o.map((x) => x.value).sort()),
      ['', 'Ida', 'Jo'], 'DESIGNER is populated from the launches');
    await page.selectOption('#designerFilter', 'Ida');
    R.eq(await shown(), '2', 'designer: two of Ida\u2019s');
    await page.selectOption('#designerFilter', '');

    await page.selectOption('#readinessFilter', 'at_risk');
    R.eq(await shown(), '1', 'readiness: one launch is at risk');
    await page.selectOption('#readinessFilter', '');

    await page.fill('#q', 'pinstripe');
    R.eq(await shown(), '1', 'free text reaches the launch’s PRODUCT titles');
    R.eq(await chipIds(), ['l-a'], 'and finds the launch the product belongs to');
    await page.fill('#q', 'teaser send');
    R.eq(await shown(), '1', 'and its initiative titles');
    await page.fill('#q', 'nothing matches this');
    R.eq(await shown(), '0', 'a miss shows nothing rather than everything');
    await page.fill('#q', '');

    await page.fill('#fromFilter', D20);
    R.eq(await shown(), '2', 'FROM keeps the launches on or after that day');
    await page.fill('#toFilter', D20);
    R.eq(await shown(), '1', 'TO closes the range');

    await page.click('#resetBtn');
    await page.waitForTimeout(80);
    R.eq(await page.inputValue('#fromFilter'), '', 'RESET clears the dates');
    R.eq(await page.inputValue('#q'), '', 'and the text');
    R.eq(await page.inputValue('#statusFilter'), '', 'and the status');
    R.eq(await shown(), '3', 'and every launch is back');

    // ── 5: the drawer ────────────────────────────────────────────────────
    await openTab(page, 'l-a', 'dp-products');
    R.has(await page.textContent('#drawerTitle'), 'Alpha Drop', 'the drawer opens on the launch');
    const activePanes = async () => page.$$eval('.dp.active', (els) => els.map((e) => e.id));
    R.eq(await activePanes(), ['dp-products'], 'exactly one pane is active');
    await openTab(page, 'l-a', 'dp-tasks');
    R.eq(await activePanes(), ['dp-tasks'], 'switching leaves exactly one active');
    R.truthy(await page.$('[data-del-task="tk-1"]'), 'the task row is drawn with its own delete');

    // ── 6: the six deletions ─────────────────────────────────────────────
    await deletionRefusedThenDone(page, {
      label: 'product', tab: 'dp-products', click: '[data-del-prod="pr-1"]',
      table: 'launch_product_readiness', id: 'pr-1', status: 'Product removed.',
    });
    await deletionRefusedThenDone(page, {
      label: 'initiative', tab: 'dp-channels', click: '[data-del-ch="ch-1"]',
      table: 'launch_channel_items', id: 'ch-1', status: 'Initiative removed.',
    });
    await deletionRefusedThenDone(page, {
      label: 'task', tab: 'dp-tasks', click: '[data-del-task="tk-1"]',
      table: 'launch_tasks', id: 'tk-1', status: 'Task removed.',
    });
    await deletionRefusedThenDone(page, {
      label: 'asset', tab: 'dp-assets', click: '[data-del-asset="as-1"]',
      table: 'launch_assets', id: 'as-1', status: 'Asset removed.',
    });
    await deletionRefusedThenDone(page, {
      label: 'link', tab: 'dp-links', click: '[data-del-link="ln-1"]',
      table: 'launch_system_links', id: 'ln-1', status: 'Link removed.',
    });
    await deletionRefusedThenDone(page, {
      label: 'comment', tab: 'dp-comments', click: '[data-del-comment="cm-1"]',
      table: 'launch_comments', id: 'cm-1', status: 'Comment removed.',
    });

    // Nothing above deleted a LAUNCH: there is no path to, which is the gap
    // Blake asked for on 2026-12-04. Pinned so that when one is added it is
    // added deliberately, with its own guard, rather than inherited.
    R.eq((await deletes(page)).filter((d) => d.table === 'launch_calendar').length, 0,
      'no path in the page deletes a launch itself');

    // ── 7: the duplicate-product guard ───────────────────────────────────
    await openTab(page, 'l-a', 'dp-products');
    await page.click('#showProductFormBtn');
    await page.fill('#prodTitle', 'Pinstripe Tee');
    await answerConfirm(page, false);
    const before = await inserts(page, 'launch_product_readiness');
    await page.click('#productFormSaveBtn');
    await page.waitForTimeout(200);
    R.eq((await confirmsSeen(page)).length, 1, 'a duplicate title is questioned once');
    R.has((await confirmsSeen(page))[0], 'similar product', 'and the question says what is similar');
    R.eq(await inserts(page, 'launch_product_readiness'), before,
      'declining the duplicate writes no product row');

    await page.close();
  } catch (err) {
    R.ok('suite ran without throwing', false, err && err.stack);
  } finally {
    await suite.close();
  }
  const out = R.summary();
  process.exit(out.fail ? 1 : 0);
})();
