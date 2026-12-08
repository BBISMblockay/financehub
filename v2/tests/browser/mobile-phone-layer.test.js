/* The phone layer (2026-12-08): the three shared pieces that make a v2 page
 * usable at 390px, and the one rule that nothing changes above it.
 *
 *   1. the bottom tab bar       drawn by silo-chrome.js, built FROM the
 *                               rendered sidebar, so every nav gate applies
 *                               once rather than twice
 *   2. a table as list rows     table[data-mobile="rows"] reads top to bottom,
 *                               each cell carrying its column's name, and the
 *                               table no longer scrolls sideways
 *   3. SiloChrome.desktopOnly   a page that needs a keyboard says so, hides
 *                               its workspace by ATTRIBUTE (so widening the
 *                               window brings it back) and offers one link
 *
 * Why each assertion exists is in the assertion text. The two widths matter:
 * 390x780 is an iPhone 15/16, 1280x900 is the desktop the whole app already
 * ships for, and the suite asserts the desktop is untouched.
 *
 * Mutations (each must fail at least one assertion):
 *   PHONE_MUTATION=notabbar       the tab bar is never appended
 *   PHONE_MUTATION=tabbarungated  slots are drawn without checking the sidebar
 *   PHONE_MUTATION=nolabels       cells get no column name
 *   PHONE_MUTATION=norowhead      no identity cell, so the first hidden column
 *                                 takes the heading treatment
 *   PHONE_MUTATION=nowatch        rows added after load keep no labels
 *   PHONE_MUTATION=gateremoves    the gate removes the workspace instead of
 *                                 hiding it by attribute
 *   PHONE_MUTATION=tablestaystable  the list-row transform is off, so the
 *                                 table scrolls sideways again
 *   PHONE_MUTATION=tablekeepsfloor  the page's own min-width stands, so every
 *                                 value sits off screen behind a scroll
 *   PHONE_MUTATION=cellkeepsclip  the page's inline max-width/ellipsis wins
 *   PHONE_MUTATION=ordercellomitted  tasks.html omits a cell its own thead
 *                                 declares, so labels shift by one
 *   PHONE_MUTATION=labelunaligned  an unaligned row is labelled anyway
 *   PHONE_MUTATION=gatehidesstatus  the gate hides the page's status line
 *   PHONE_MUTATION=gatekeepsactions  the gate leaves header write buttons live
 *
 * The desktop suppression is deliberately double-guarded -- a base
 * `display:none` plus the rule above the phone query -- so no single-pattern
 * mutation can expose it; both widths are asserted instead.
 */
'use strict';

const assert = require('node:assert/strict');
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('mobile-phone-layer');

const MUTATIONS = {
  notabbar: ['/silo-chrome.js',
    "else appEl.appendChild(el(html));",
    "else { /* mutation: no tab bar */ }"],
  tabbarungated: ['/silo-chrome.js',
    "const slots = phoneTabs().filter((t) => have.has(pathOf(t.href))).map((t) => {",
    "const slots = phoneTabs().map((t) => {"],
  nolabels: ['/silo-chrome.js',
    "        if (label) cell.setAttribute('data-label', label);\n        else cell.removeAttribute('data-label');",
    "        cell.removeAttribute('data-label');"],
  norowhead: ['/silo-chrome.js',
    "      if (i === head && span === 1) {",
    "      if (false) {"],
  nowatch: ['/silo-chrome.js',
    "    watchPhoneRows();",
    "    /* mutation: no observer */"],
  gateremoves: ['/silo-chrome.js',
    "child.setAttribute('data-silo-desktop-hidden', '');",
    "child.remove();"],
  labelunaligned: ['/silo-chrome.js',
    "          const aligned = columnCount(tr) === labels.length;\n          labelRow(tr, aligned ? labels : [], headIndex);",
    "          labelRow(tr, labels, headIndex);"],
  tablekeepsfloor: ['/v2-mobile.css',
    "    min-width: 0 !important;\n    max-width: 100% !important;",
    "    /* mutation: the page's own width floor stands */"],
  cellkeepsclip: ['/v2-mobile.css',
    "    white-space: normal !important;\n    max-width: none !important;",
    "    white-space: normal;\n    max-width: none;"],
  ordercellomitted: ['/tasks.html',
    "const orderCell = `<td class=\"tm-order-col\" style=\"white-space:nowrap;${viewUserId ? '' : 'display:none;'}\">",
    "const orderCell = viewUserId === null ? '' : `<td class=\"tm-order-col\" style=\"white-space:nowrap;\">"],
  gatehidesstatus: ['/silo-chrome.js',
    "      if (child.classList.contains('bcn-status')) continue;",
    "      /* mutation: the status line is swept too */"],
  gatekeepsactions: ['/silo-chrome.js',
    "          actions.setAttribute('data-silo-desktop-hidden', '');",
    "          actions.removeAttribute('data-silo-desktop-hidden');"],
  tablestaystable: ['/v2-mobile.css',
    'table[data-mobile="rows"] {\n    width: 100%;\n    display: block;',
    'table[data-mobile="rows"] {\n    width: 100%;\n    display: table;'],
};
const MUT = process.env.PHONE_MUTATION || '';
assert.ok(!MUT || MUTATIONS[MUT], `Unknown mutation ${MUT}`);
const transform = (rel, source) => {
  if (!MUT) return source;
  const [file, from, to] = MUTATIONS[MUT];
  if (!rel.endsWith(file)) return source;
  assert.ok(source.includes(from), `mutation ${MUT}: pattern missing in ${rel}`);
  return source.split(from).join(to);
};

const PHONE = { width: 390, height: 780 };
const DESKTOP = { width: 1280, height: 900 };

const COMPANY = { id: 'test-company', title: 'Baseballism', entity_key: 'baseballism' };
const OTHER_CO = { id: 'acme-co', title: 'Acme Co', entity_key: 'acme' };

const who = ({ role, department, membership, entity }) => ({
  profiles: [{ id: 'test-user', role, department, email: 'test@baseballism.com' }],
  entity_memberships: [{ user_id: 'test-user', entity_id: entity, role: membership }],
});

const navReady = () => !!document.querySelector('#siloSbNav .silo-sb-link');

const readTabs = (page) => page.evaluate(() => {
  const bar = document.querySelector('[data-silo-tabbar]');
  if (!bar) return null;
  const barBox = bar.getBoundingClientRect();
  const main = document.querySelector('.silo-main');
  return {
    visible: !!bar.offsetParent && barBox.height > 0,
    top: barBox.top,
    height: barBox.height,
    mainBottom: main ? main.getBoundingClientRect().bottom : null,
    windowHeight: window.innerHeight,
    slots: Array.from(bar.querySelectorAll('a')).map((a) => ({
      label: a.querySelector('span')?.textContent.trim(),
      href: a.getAttribute('href'),
      current: a.getAttribute('aria-current') === 'page',
      height: a.getBoundingClientRect().height,
      hasIcon: !!a.querySelector('svg'),
    })),
  };
});

const TASK = (id, title, order) => ({
  id, task_title: title, task_type: 'Ops', status: 'open', priority: 'normal',
  due_date: null, estimated_minutes: 30, assigned_to_user_id: 'test-user',
  assigned_to_name: 'Alex Rivera', launch_id: null, channel_item_id: null,
  is_private: false, sort_order: order, notes: null,
});

// The same table names tasks-manager-views.test.js uses; the page reads
// launch_tasks, not `tasks`.
const TASK_TABLES = () => ({
  launch_tasks: [TASK('t1', 'Stage the retail window', 1), TASK('t2', 'Upload PDP shots', 2)],
  launch_calendar: [],
  launch_channel_items: [],
  profiles: [{ id: 'test-user', name: 'Alex Rivera', email: 'test@baseballism.com', avatar_url: null, is_active: true, role: 'admin' }],
  entity_memberships: [{ user_id: 'test-user', entity_id: 'test-company', role: 'owner_admin' }],
});

const tasksReady = () => {
  const tb = document.getElementById('tasksTbody');
  return tb && !/Loading/.test(tb.textContent) && !!tb.querySelector('tr td');
};

const readTable = (page) => page.evaluate(() => {
  const table = document.querySelector('#tasksTable');
  const row = table.querySelector('tbody tr');
  const cells = Array.from(row.cells).map((td) => ({
    label: td.getAttribute('data-label'),
    head: td.hasAttribute('data-mobile-row-head'),
    text: (td.textContent || '').trim().slice(0, 40),
    display: getComputedStyle(td).display,
    beforeLabel: getComputedStyle(td, '::before').content,
  }));
  const scroller = table.closest('.bcn-matrix-scroll') || table.parentElement;
  return {
    cells,
    tableDisplay: getComputedStyle(table).display,
    // The thing a phone user actually suffers: a table wider than its box.
    overflow: table.scrollWidth - table.clientWidth,
    scrollerOverflow: scroller.scrollWidth - scroller.clientWidth,
    headerHidden: getComputedStyle(table.tHead).display === 'none',
  };
});

(async () => {
  const suite = await startSuite({ viewport: PHONE, transform });
  try {
    /* ── 1 · the tab bar on a phone ─────────────────────────────────── */
    console.log('\n── phone 390x780, grandfathered owner: the tab bar ──');
    let page = await suite.open('/v2/finance.html',
      who({ role: 'owner', department: 'exec', membership: 'owner_admin', entity: 'test-company' }),
      { cachedCompany: COMPANY, ready: navReady });
    await page.waitForTimeout(900);   // department + grants repaint the nav
    let tabs = await readTabs(page);

    R.ok('a tab bar is drawn and visible on a phone', tabs && tabs.visible, JSON.stringify(tabs));
    R.ok('its slots are Home, Ask, Reports, Menu — in that order',
      JSON.stringify((tabs?.slots || []).map((s) => s.label)) === JSON.stringify(['Home', 'Ask', 'Reports', 'Menu']),
      JSON.stringify(tabs?.slots));
    R.ok('Home is marked as the current page on /v2/finance.html',
      tabs.slots[0].current && !tabs.slots[1].current, JSON.stringify(tabs.slots));
    R.ok('every slot carries an icon and is at least 44px tall (touch target)',
      tabs.slots.every((s) => s.hasIcon && s.height >= 44),
      JSON.stringify(tabs.slots.map((s) => s.height)));
    R.ok('the bar sits at the bottom of the window, below the page column',
      Math.abs(tabs.top + tabs.height - tabs.windowHeight) <= 1 && tabs.mainBottom <= tabs.top + 1,
      JSON.stringify({ top: tabs.top, h: tabs.height, win: tabs.windowHeight, mainBottom: tabs.mainBottom }));

    // Menu is the SAME drawer the header opens — not a second navigation.
    await page.click('[data-silo-tabbar] [data-silo-action="nav-menu"]');
    await page.waitForTimeout(120);
    R.ok('the Menu slot opens the existing nav drawer',
      await page.$eval('#silo-app', (n) => n.classList.contains('silo-nav-open')));
    // The bar must not add a SECOND element carrying the header button's own
    // action name: v3's product-workflow suite clicks that attribute, and a
    // duplicate turned it into a strict-mode violation (CI, 2026-12-08).
    R.ok('exactly one element carries data-silo-action="nav-toggle"',
      await page.$$eval('[data-silo-action="nav-toggle"]', (n) => n.length) === 1,
      String(await page.$$eval('[data-silo-action="nav-toggle"]', (n) => n.length)));
    await page.keyboard.press('Escape');
    await page.close();

    /* ── 2 · the bar is built from the sidebar, so nav gates apply ──── */
    console.log('\n── phone, standard member with no Ask SILO access ──');
    page = await suite.open('/v2/finance.html',
      who({ role: 'user', department: 'marketing', membership: 'member', entity: 'acme-co' }),
      { cachedCompany: OTHER_CO, ready: navReady });
    await page.waitForTimeout(900);
    tabs = await readTabs(page);
    const labels = (tabs?.slots || []).map((s) => s.label);
    R.ok('no Ask slot for someone the menu does not offer Ask SILO to',
      !labels.includes('Ask'), JSON.stringify(labels));
    const dead = await page.evaluate(() => {
      const hrefs = new Set(Array.from(document.querySelectorAll('#siloSbNav a[href]')).map((a) => a.getAttribute('href')));
      return Array.from(document.querySelectorAll('[data-silo-tabbar] a[href]'))
        .map((a) => a.getAttribute('href'))
        .filter((h) => h !== '#' && !hrefs.has(h));
    });
    R.ok('every tab href is a link the sidebar itself renders', dead.length === 0, JSON.stringify(dead));
    await page.close();

    /* ── 3 · a table as list rows ───────────────────────────────────── */
    console.log('\n── phone, /v2/tasks.html: the table reads as rows ──');
    page = await suite.open('/v2/tasks.html', TASK_TABLES(), { cachedCompany: COMPANY, ready: tasksReady });
    await page.waitForTimeout(500);
    let t = await readTable(page);

    R.ok('the table lays out as blocks, not as a table', t.tableDisplay === 'block', t.tableDisplay);
    R.ok('its header row is hidden (each cell carries its own column name)', t.headerHidden, String(t.headerHidden));
    R.ok('the table no longer scrolls sideways', t.overflow <= 0 && t.scrollerOverflow <= 0,
      JSON.stringify({ table: t.overflow, scroller: t.scrollerOverflow }));

    // Every row carries one cell per declared column in BOTH views now
    // (tasks.html used to omit the Order cell off My tasks, which left the row
    // one short of its own <thead> and shifted every label by one).
    const shown = t.cells.filter((c) => c.display !== 'none');
    R.ok('the row has one cell per declared column, so labels can be trusted',
      t.cells.length === 11, String(t.cells.length));
    R.ok('the identity line is the task title, not the hidden Order cell',
      shown[0] && shown[0].head && shown[0].text.includes('Stage the retail window'),
      JSON.stringify(shown[0]));
    R.ok('each label is that cell\'s OWN column, not the one before it',
      (() => {
        const by = (needle) => shown.find((c) => c.text.includes(needle));
        return by('Alex Rivera')?.label === 'Assignee' && by('normal')?.label === 'Priority'
          && by('Ops')?.label === 'Type' && by('Evergreen')?.label === 'Attached to';
      })(),
      JSON.stringify(shown.map((c) => [c.label, c.text.slice(0, 16)])));
    // The last column's header is empty (it holds the Edit button), so that
    // cell carries no label -- a nameless column names nothing.
    R.ok('every NAMED column labels its cell, and the nameless one does not',
      shown.slice(1, -1).every((c) => !!c.label) && !shown[shown.length - 1].label,
      JSON.stringify(shown.map((c) => [c.text.slice(0, 12), c.label])));
    R.ok('the column name is what the cell actually renders before its value',
      shown.filter((c) => c.label).every((c) => c.beforeLabel && c.beforeLabel.includes(c.label)),
      JSON.stringify(shown.map((c) => [c.label, c.beforeLabel])));

    // The guard itself: a row that does NOT match its head is left unlabelled
    // rather than labelled one column out, which would read as real data.
    const unaligned = await page.evaluate(async () => {
      const body = document.querySelector('#tasksTable tbody');
      const tr = body.rows[0];
      tr.deleteCell(0);
      for (const c of tr.cells) c.removeAttribute('data-label');
      body.appendChild(document.createComment('poke'));
      await new Promise((r) => setTimeout(r, 250));
      return Array.from(tr.cells).filter((c) => c.hasAttribute('data-label')).length;
    });
    R.ok('a row whose cell count does not match the head is left unlabelled',
      unaligned === 0, String(unaligned));

    // The one v2 page whose tables carry their own width floor: po-report sets
    // min-width 850px (products) and 1400px (lines), which a block table still
    // obeys -- every value would sit off screen behind a sideways scroll.
    await page.close();
    page = await suite.open('/v2/tasks.html', TASK_TABLES(), { cachedCompany: COMPANY, ready: tasksReady });
    await page.waitForTimeout(300);
    const floor = await page.evaluate(() => {
      const table = document.querySelector('#tasksTable');
      table.classList.add('po-rpt-table', 'po-rpt-table--lines');
      table.style.setProperty('min-width', '1400px');       // the page's own floor
      const t = getComputedStyle(table);
      return { minWidth: t.minWidth, width: table.getBoundingClientRect().width, win: window.innerWidth };
    });
    R.ok("the phone layer overrides a page's own table width floor",
      floor.minWidth === '0px' && floor.width <= floor.win + 1, JSON.stringify(floor));

    // tasks.html clips its title cell inline at 240px with an ellipsis, and an
    // inline style beats a stylesheet: on a phone the row IS the width.
    const clip = await page.evaluate(() => {
      const cell = document.querySelector('#tasksTable tbody tr td[data-mobile-row-head]');
      const cs = getComputedStyle(cell);
      return { whiteSpace: cs.whiteSpace, maxWidth: cs.maxWidth, overflow: cs.overflow };
    });
    R.ok('the identity line is not clipped by the page\'s inline max-width',
      clip.whiteSpace === 'normal' && clip.maxWidth === 'none', JSON.stringify(clip));

    // A page repaints its rows from its own query; the labels must follow the
    // DOM, not the load.
    const relabelled = await page.evaluate(async () => {
      const body = document.querySelector('#tasksTable tbody');
      const clone = body.rows[0].cloneNode(true);
      for (const cell of clone.cells) { cell.removeAttribute('data-label'); cell.removeAttribute('data-mobile-row-head'); }
      body.appendChild(clone);
      await new Promise((r) => setTimeout(r, 250));
      const last = body.rows[body.rows.length - 1];
      return Array.from(last.cells).filter((c) => c.hasAttribute('data-label')).length;
    });
    R.ok('a row the page adds after load gets its labels too', relabelled > 0, String(relabelled));
    await page.close();

    /* ── 4 · a page that needs a computer ───────────────────────────── */
    console.log('\n── phone, /v2/po-builder.html: open on a computer ──');
    page = await suite.open('/v2/po-builder.html',
      { ...who({ role: 'owner', department: 'exec', membership: 'owner_admin', entity: 'test-company' }),
        purchase_orders: [], factories: [], products: [] },
      { cachedCompany: COMPANY, ready: () => !!document.querySelector('.silo-desktop-only, .po-builder-main') });
    await page.waitForTimeout(700);
    const gate = await page.evaluate(() => {
      const card = document.querySelector('.silo-desktop-only');
      const work = document.querySelector('.po-builder-main');
      return {
        card: card && { visible: !!card.offsetParent, title: card.querySelector('h2')?.textContent.trim(),
          action: card.querySelector('a.bcn-btn')?.getAttribute('href'),
          actionHeight: card.querySelector('a.bcn-btn')?.getBoundingClientRect().height },
        workspaceInDom: !!work,
        workspaceVisible: !!(work && work.offsetParent),
        workspaceHiddenByAttribute: !!(work && work.closest('[data-silo-desktop-hidden]')),
        headerVisible: !!document.querySelector('header.bcn-header')?.offsetParent,
      };
    });
    R.ok('the page says it needs a computer', gate.card && gate.card.visible && /computer/i.test(gate.card.title),
      JSON.stringify(gate.card));
    R.ok('and offers the one thing that works on a phone: the PO list',
      gate.card && gate.card.action === '/v2/po-report.html' && gate.card.actionHeight >= 44,
      JSON.stringify(gate.card));
    R.ok('the page title stays, so the phone shows where it is', gate.headerVisible, String(gate.headerVisible));
    R.ok('the workspace is still in the DOM, hidden by attribute — widening the window brings it back',
      gate.workspaceInDom && gate.workspaceHiddenByAttribute && !gate.workspaceVisible, JSON.stringify(gate));

    // The page's write paths still run (boot() follows ?fromConcept= and
    // creates a PO), so the one element that reports what happened must
    // survive the sweep -- and the header's own action controls must not.
    const sweep = await page.evaluate(() => {
      const status = document.querySelector('.silo-main > .bcn-status');
      const actions = document.querySelector('header.bcn-header .bcn-header-actions');
      // Something the page appends later: the suite strip repaints itself
      // from the company/role reconciliation.
      const late = document.createElement('div');
      late.className = 'po-late-block';
      late.textContent = 'late';
      document.querySelector('.silo-main').appendChild(late);
      return new Promise((done) => setTimeout(() => done({
        statusInDom: !!status,
        statusSwept: !!(status && status.hasAttribute('data-silo-desktop-hidden')),
        actionsSwept: !!(actions && actions.hasAttribute('data-silo-desktop-hidden')),
        actionsVisible: !!(actions && actions.offsetParent),
        lateSwept: !!document.querySelector('.po-late-block[data-silo-desktop-hidden]'),
      }), 200));
    });
    R.ok('the status line survives the sweep — a hidden write path must still be able to report',
      sweep.statusInDom && !sweep.statusSwept, JSON.stringify(sweep));
    R.ok('the kept header\'s action buttons are swept (Apply prior FOB rewrites every line cost)',
      sweep.actionsSwept && !sweep.actionsVisible, JSON.stringify(sweep));
    R.ok('a block the page appends later is swept too, while the gate is up',
      sweep.lateSwept, JSON.stringify(sweep));

    // The same page, same DOM, at desktop width: everything back.
    await page.setViewportSize(DESKTOP);
    await page.waitForTimeout(150);
    const wide = await page.evaluate(() => ({
      card: !!document.querySelector('.silo-desktop-only')?.offsetParent,
      workspace: !!document.querySelector('.po-builder-main')?.offsetParent,
      tabbar: !!document.querySelector('[data-silo-tabbar]')?.offsetParent,
    }));
    R.ok('at 1280px the workspace is drawn and the gate card is gone',
      wide.workspace && !wide.card, JSON.stringify(wide));
    R.ok('and there is no tab bar on the desktop', !wide.tabbar, JSON.stringify(wide));
    await page.close();

    /* ── 5 · the desktop is untouched ───────────────────────────────── */
    console.log('\n── desktop 1280x900: nothing new on screen ──');
    page = await suite.open('/v2/tasks.html', TASK_TABLES(), { cachedCompany: COMPANY, ready: tasksReady });
    await page.setViewportSize(DESKTOP);
    await page.waitForTimeout(200);
    const desk = await page.evaluate(() => {
      const table = document.querySelector('#tasksTable');
      return {
        tabbar: !!document.querySelector('[data-silo-tabbar]')?.offsetParent,
        tableDisplay: getComputedStyle(table).display,
        headerShown: getComputedStyle(table.tHead).display !== 'none',
        firstCellBefore: getComputedStyle(table.querySelector('tbody td'), '::before').content,
      };
    });
    R.ok('no tab bar at desktop width', !desk.tabbar, String(desk.tabbar));
    R.ok('the adopted table is still a real table with its header row',
      desk.tableDisplay === 'table' && desk.headerShown, JSON.stringify(desk));
    R.ok('and no column name is painted into a desktop cell',
      !desk.firstCellBefore || desk.firstCellBefore === 'none' || desk.firstCellBefore === 'normal',
      String(desk.firstCellBefore));
    await page.close();
  } catch (err) {
    R.ok('suite ran without throwing', false, err && err.stack);
  } finally {
    await suite.close();
  }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
