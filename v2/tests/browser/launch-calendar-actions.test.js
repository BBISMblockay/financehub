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
  // Already removed from the calendar (20261204230000). Nothing should draw it
  // or count it until the ARCHIVED filter asks for it.
  { id: 'l-d', company_entity_id: CO, title: 'Delta Drop', launch_date: D10, status: 'planned',
    launch_readiness: 'ready', launch_type: 'seasonal', designer: 'Ida', linked_po_id: 'po-4',
    archived_at: '2026-12-01T00:00:00Z', archived_by: 'test-user' },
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
  // What the PO quick-add searches. `po_name` is deliberately null so the
  // payload carries no PO number, which is the branch of
  // launchHasSimilarProduct that compares titles alone -- so this row is a
  // duplicate of pr-1 above, and the quick-add has to ask before inserting.
  v_launch_po_product_lookup: [
    { product_title: 'Pinstripe Tee', po_name: null, product_type: 'tee', factory_name: 'Incotexco',
      total_units: 240, effective_arrival_date: D20 },
  ],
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
    // The agenda shows the next two weeks from today. Past the 20th, D20 is
    // behind it and DNEXT (the 12th) beyond it, so the agenda was empty and
    // the suite red for the last ten days of every month. The page's today is
    // pinned to the 12th of the fixtures' own month.
    await suite.context.clock.setFixedTime(new Date(now.getFullYear(), now.getMonth(), 12, 12));
    // delete_launch_if_empty answers like the real one: ok for a launch with
    // nothing attached, and not_empty for l-a, which has a child row in every
    // table. The page must archive instead when it hears not_empty.
    const page = await suite.open('/v2/launch-calendar.html', TABLES, {
      ready: READY,
      rpc: {
        delete_launch_if_empty: (args) => (String(args.p_launch_id) === 'l-a'
          ? { ok: false, reason: 'not_empty', attached: { samples: 1 } }
          : { ok: true, deleted: args.p_launch_id, title: 'gone' }),
      },
    });

    // ── 1: boot ──────────────────────────────────────────────────────────
    R.eq(await page.textContent('#page-status'), 'Ready.', 'boot');
    const monthNow = now.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }).toUpperCase();
    R.eq(await page.textContent('#monthTitle'), monthNow, 'opens on this month');
    R.test('the month line counts this month only', async () => {});
    R.has(await page.textContent('#calMeta'), '2 LAUNCHES', 'two of the three launches are in this month');
    R.has(await page.textContent('#calMeta'), '1 INITIATIVE THIS MONTH', 'and its one initiative, singular');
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
      'nothing deletes a launch row directly \u2014 the only path is the RPC below, '
      + 'which refuses a launch that is not empty');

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

    // ── 7b: the EIGHTH confirm, on the quick-add path ────────────────────
    // quickAddProduct() has a duplicate guard of its own, reached from the PO
    // and catalog ADD buttons rather than the form's Save. An async-dialog
    // replacement that let Cancel fall through here would insert a duplicate
    // product while every assertion above still passed.
    await page.fill('#prodLookupInput', 'Pinstripe');
    await page.click('#prodLookupBtn');
    await page.waitForSelector('[data-quick-po]', { timeout: 5000 });
    await answerConfirm(page, false);
    const beforeQuick = await inserts(page, 'launch_product_readiness');
    await page.click('[data-quick-po]');
    await page.waitForTimeout(200);
    R.eq((await confirmsSeen(page)).length, 1, 'the quick-add asks about a duplicate too');
    R.has((await confirmsSeen(page))[0], 'similar product', 'with the same question');
    R.eq(await inserts(page, 'launch_product_readiness'), beforeQuick,
      'declining the quick-add inserts nothing');

    await answerConfirm(page, true);
    await page.click('[data-quick-po]');
    await page.waitForFunction(() => /Added ·/.test(document.getElementById('page-status').textContent), null, { timeout: 5000 });
    R.eq(await inserts(page, 'launch_product_readiness'), beforeQuick + 1,
      'accepting it inserts exactly one product line');
    const quickRow = await page.evaluate(() => {
      const q = (window.__QUERIES__ || []).filter((x) => x._op === 'insert' && x.table === 'launch_product_readiness');
      const rows = q[q.length - 1].rows;
      return Array.isArray(rows) ? rows[0] : rows;
    });
    R.eq(quickRow.product_title, 'Pinstripe Tee', 'carrying the product it was asked about');
    R.eq(quickRow.launch_id, 'l-a', 'onto the open launch');

    // ── 8: removing a launch (20261204230000) ────────────────────────────
    const rpcCalls = () => page.evaluate(() => (window.__QUERIES__ || [])
      .filter((q) => q.table === 'rpc:delete_launch_if_empty').map((q) => q.args));
    const patches = () => page.evaluate(() => (window.__QUERIES__ || [])
      .filter((q) => q._op === 'update' && q.table === 'launch_calendar')
      .map((q) => ({ patch: q.patch, filters: (q.filters || []).map((f) => [f.col, f.val]) })));

    // An archived launch is not on the calendar, in the agenda or in a KPI.
    R.eq(await page.$eval('[data-kpi="count"]', (e) => e.textContent), '3',
      'the archived launch is not counted');
    R.eq(await chipIds(), ['l-a', 'l-b'], 'and is not drawn, though its date is this month');

    await page.selectOption('#archivedFilter', 'only');
    R.eq(await shown(), '1', 'ARCHIVED > Only archived shows it');
    R.eq(await chipIds(), ['l-d'], 'and only it');
    await page.selectOption('#archivedFilter', 'all');
    R.eq(await shown(), '4', 'ARCHIVED > Shown shows everything');
    await page.selectOption('#archivedFilter', '');
    R.eq(await shown(), '3', 'and back to hidden');

    // A launch with things attached: archived, never deleted, and the question
    // says what it keeps and where to find it again.
    await page.evaluate(() => openDrawer('l-a'));
    await page.waitForTimeout(80);
    R.eq(await page.textContent('#removeLaunchBtn'), 'REMOVE', 'a live launch offers REMOVE');
    await answerConfirm(page, false);
    let beforePatches = (await patches()).length;
    await page.click('#removeLaunchBtn');
    await page.waitForTimeout(150);
    const asked = (await confirmsSeen(page))[0] || '';
    R.has(asked, 'Alpha Drop', 'the question names the launch');
    R.has(asked, 'ARCHIVED', 'and where to restore it from');
    R.truthy(/1 product|1 task|1 asset/.test(asked), 'and what it keeps');
    R.not(asked, 'cannot be undone', 'it is not presented as permanent, because it is not');
    R.eq((await patches()).length, beforePatches, 'Cancel writes nothing');
    R.eq((await rpcCalls()).length, 0, 'and never reaches the delete');

    await answerConfirm(page, true);
    await page.click('#removeLaunchBtn');
    await page.waitForFunction(() => /Launch archived\./.test(document.getElementById('page-status').textContent), null, { timeout: 5000 });
    let p1 = (await patches()).slice(beforePatches);
    R.eq(p1.length, 1, 'archiving writes exactly one update');
    R.truthy(/^\d{4}-\d{2}-\d{2}T/.test(p1[0].patch.archived_at), 'with a timestamp');
    R.truthy(!('archived_by' in p1[0].patch),
      'and no client-supplied author \u2014 the trigger stamps it');
    R.truthy(p1[0].filters.some((f) => f[0] === 'id' && f[1] === 'l-a'), 'scoped to that launch');
    R.eq((await rpcCalls()).length, 0, 'a launch with children never reaches the delete RPC');
    R.truthy(!(await page.$eval('#detailDrawer', (e) => e.classList.contains('open'))),
      'the drawer closes on what is no longer on the calendar');

    // A launch with nothing attached: the real delete, and it says so.
    await page.evaluate(() => openDrawer('l-b'));
    await page.waitForTimeout(80);
    await answerConfirm(page, false);
    await page.click('#removeLaunchBtn');
    await page.waitForTimeout(150);
    const askedB = (await confirmsSeen(page))[0] || '';
    R.has(askedB, 'Delete', 'an empty launch is offered as a delete');
    R.has(askedB, 'cannot be undone', 'and says it cannot be undone');
    R.eq((await rpcCalls()).length, 0, 'Cancel calls nothing');

    await answerConfirm(page, true);
    await page.click('#removeLaunchBtn');
    await page.waitForFunction(() => /Launch deleted\./.test(document.getElementById('page-status').textContent), null, { timeout: 5000 });
    const calls = await rpcCalls();
    R.eq(calls.length, 1, 'OK calls delete_launch_if_empty once');
    R.eq(calls[0].p_launch_id, 'l-b', 'with that launch\u2019s own id');
    R.eq((await patches()).length, beforePatches + 1, 'and writes no update of its own');

    // The database can see sample, test and catalog rows this page never
    // reads, so its not_empty answer has to archive rather than report
    // success. l-a is wired to answer that way above; reached by asking for
    // the delete on a launch the page believes is empty.
    await page.evaluate(() => {
      // Hide l-a's children from the page only, so it offers the delete.
      window.__SAVED__ = { products, channels, tasks, assets, systemLinks, comments, trackerProducts };
      products.length = 0; channels.length = 0; tasks.length = 0;
      assets.length = 0; systemLinks.length = 0; comments.length = 0; trackerProducts.length = 0;
      openDrawer('l-a');
    });
    await page.waitForTimeout(80);
    await answerConfirm(page, true);
    beforePatches = (await patches()).length;
    await page.click('#removeLaunchBtn');
    await page.waitForFunction(() => /archived instead|Launch archived\./.test(document.getElementById('page-status').textContent), null, { timeout: 5000 });
    const p2 = (await patches()).slice(beforePatches);
    R.eq(p2.length, 1, 'a not_empty answer falls back to archiving');
    R.truthy(/^\d{4}-\d{2}-\d{2}T/.test(p2[0].patch.archived_at), 'with the same archive write');

    // Restore.
    await page.evaluate(() => openDrawer('l-d'));
    await page.waitForTimeout(80);
    R.eq(await page.textContent('#removeLaunchBtn'), 'RESTORE', 'an archived launch offers RESTORE');
    R.has(await page.textContent('#drawerSub'), 'ARCHIVED', 'and says it is archived');
    await answerConfirm(page, true);
    beforePatches = (await patches()).length;
    await page.click('#removeLaunchBtn');
    await page.waitForFunction(() => /Launch restored\./.test(document.getElementById('page-status').textContent), null, { timeout: 5000 });
    const p3 = (await patches()).slice(beforePatches);
    R.eq(p3.length, 1, 'restoring writes exactly one update');
    R.eq(p3[0].patch.archived_at, null, 'clearing the stamp, not setting a status');

    await page.close();
  } catch (err) {
    R.ok('suite ran without throwing', false, err && err.stack);
  } finally {
    await suite.close();
  }
  const out = R.summary();
  process.exit(out.fail ? 1 : 0);
})();
