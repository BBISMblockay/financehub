/* The Buy plan tab -- the CATEGORY view -- driven in Chromium on the REAL
 * v2/inventory.html against fixture answers from the real read path.
 *
 * The unit suite proves which section a category lands in and what its
 * sentence claims. This one proves the tab is wired to that: that opening it
 * by URL does not pay for the Stock tab's 68,000-row walk, that a category
 * name written by a person reaches the screen as text, that the phone gets the
 * list and the desktop the table, that the sections a buyer needs are there,
 * that Settings writes the workspace's own numbers, and that the per-title
 * view it replaced is still reachable whole.
 */
'use strict';

const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

/* ---- mutations: each breaks one guarantee in the served files ---------- */
const MUTATIONS = {
  // A category name -- a person's own text -- reaches the page as markup.
  rawtype: ['/v2/buy-plan.js', "'<div class=\"bp-item-h\"><b>' + esc(r.product_type) + '</b>'",
    "'<div class=\"bp-item-h\"><b>' + r.product_type + '</b>'"],
  // Units past their ETA stop being called out, so a buyer orders again
  // against stock that is already paid for and in flight.
  nolate: ['/v2/buy-plan.js', "(S.tab === 'buy' && t.late", "(false && t.late"],
  // The buy list stops leading with the biggest shortfall.
  nosort: ['/v2/buy-plan.js',
    '    buy.sort(function (a, b) { return num(b.open_to_buy) - num(a.open_to_buy); });\n', ''],
  // A category nobody stocks is offered as something to order.
  unstockedbuys: ['/v2/buy-plan.js',
    '      if (r.not_planned || !r.is_stocked || !r.has_plan) { quiet.push(r); return; }',
    '      if (r.not_planned) { quiet.push(r); return; }'],
  // The per-title view is dropped instead of kept as a section.
  notitles: ['/v2/buy-plan.js', '    if (window.SiloDemandPlan && window.SiloDemandPlan.mount) {',
    '    if (false) {'],
  // The phone gets the desktop's table as well as the list, which is the
  // fault the tab this replaced was rejected for.
  bothlayouts: ['/v2/buy-plan.css', '.bp-card--table { display: none; }', '.bp-card--table { display: block; }'],
  // The phone loses Settings: the narrow-screen rule hides the card CLASS, so
  // the settings panels go with the table and a phone gets a Settings section
  // containing nothing.
  hidesettings: ['/v2/buy-plan.js', '<div class="bcn-card bp-card bp-card--table">',
    '<div class="bcn-card bp-card">'],
  // Settings stops being saved against the workspace, so a write lands
  // wherever the insert backstop puts it.
  nocompanysave: ['/v2/buy-plan.js', '      if (co && co.id) row.company_entity_id = co.id;', ''],
  // A location NAME -- a person's own text, from their own store setup --
  // reaches the page as markup.
  rawlocation: ['/v2/buy-plan.js',
    "'<div class=\"bp-item-h\"><b>' + esc(r.location_name || r.location_tag) + '</b>'",
    "'<div class=\"bp-item-h\"><b>' + (r.location_name || r.location_tag) + '</b>'"],
  // The locations section stops leading with the stock standing still.
  locnosort: ['/v2/buy-plan.js',
    '      return (locRank(b) - locRank(a)) || (locStuck(b) - locStuck(a)) ||\n        (num(b.on_hand) - num(a.on_hand));',
    '      return 0;'],
  // A location cannot be opened, so the section is a list with no way into
  // the categories that are stranded there.
  nolocdrill: ['/v2/buy-plan.js',
    "        openLocation(el.getAttribute('data-bploc'));", ''],
  // The wide screen's only press target goes back to being a clickable row,
  // which a keyboard-only buyer cannot reach at all once the list of buttons
  // is hidden.
  rowclickonly: ['/v2/buy-plan.js',
    "'<td><button type=\"button\" class=\"bp-rowbtn\" data-bploc=\"' + esc(r.location_tag) + '\">' +\n          esc(r.location_name || r.location_tag) + '</button>' +",
    "'<td>' + esc(r.location_name || r.location_tag) +"],
  // The drill-down's percentages go back to a label that reads as a share of
  // what the LOCATION holds rather than of the category.
  sharemislabel: ['/v2/buy-plan.js', "'% of this category\\u2019s stock is here, '", "'% of the stock here, '"],
  // A product TITLE -- a person's own text from their own catalog -- reaches
  // the page as markup.
  rawtitle: ['/v2/buy-plan.js',
    "          esc(r.product_title) + '</button></td>' +",
    "          r.product_title + '</button></td>' +"],
  // A category cannot be opened, so the page is a list of categories with no
  // way into the titles inside them.
  nocatdrill: ['/v2/buy-plan.js', "        openCategory(el.getAttribute('data-bpcat'));", ''],
  // A title cannot be opened, so the sizes -- where 43% of what is on order
  // sat in one size on production -- cannot be reached.
  nosizedrill: ['/v2/buy-plan.js', "        openTitle(el.getAttribute('data-bptitle'));", ''],
  // The drill-down leads with the shortfall rather than the quantity to
  // order, so a title light inside a covered category reads as units to buy.
  coveredoffersunits: ['/v2/buy-plan.js',
    "      var lead = num(r.buy_units) > 0 ? fmt(r.buy_units) : '—';",
    '      var lead = fmt(r.gap_units);'],
  // BACK jumps all the way out of the drill-down, losing the category a buyer
  // was reading.
  backjumpsout: ['/v2/buy-plan.js',
    "        if (S.titleOpen) S.titleOpen = '';\n        else if (S.catOpen) S.catOpen = '';\n        else S.locOpen = '';",
    "        S.titleOpen = ''; S.catOpen = ''; S.locOpen = '';"],
  // The exclusion is shown as saved and never written, so stock a workspace
  // told the plan to ignore goes on covering it.
  excludenotsaved: ['/v2/buy-plan.js',
    "    if (pane.querySelector('[data-bpexclude]')) row.excluded_location_tags = excluded;", ''],
};
const MUT = process.env.BUY_PLAN_PAGE_MUTATION || '';
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }
const stale = (name, rel) => {
  console.error(`mutation ${name}: pattern missing in ${rel} -- the mutation is stale, not caught`);
  process.exit(3);
};
const transform = (rel, source) => {
  if (!MUT) {
    for (const [name, [file, from]] of Object.entries(MUTATIONS)) {
      if (rel.endsWith(file) && !source.includes(from)) stale(name, rel);
    }
    return source;
  }
  if (!rel.endsWith(MUTATIONS[MUT][0])) return source;
  const [, from, to] = MUTATIONS[MUT];
  if (!source.includes(from)) stale(MUT, rel);
  return source.split(from).join(to);
};

/* ---- the fixture plan -------------------------------------------------- */
/* Shaped on production, measured 2026-12-10: in aggregate 2.2x the quarter on
 * hand and on order, only a handful of categories actually short, most of the
 * plan resting on a run rate rather than the frozen forecast, and one service
 * line that was the largest "order now" on the page until it was excluded. */

const CAT = {
  as_of: '2026-12-10', horizon_days: 90, mix_window_days: 90,
  has_plan: true, plan_source: 'hybrid', projection_days: 21, history_days: 69,
  mix_share_pct: 8.5, mix_source: 'actuals', price_per_unit: 24,
  history_basis: 'run rate', forecast_method: null, forecast_cutoff: null,
  on_order_late: 0, is_stocked: true, lead_days: 92, lead_source: 'company median',
  lead_basis: 'received', launches_in_window: 0, next_launch_date: null,
  not_planned: false, not_planned_because: null, units_window: 900,
  units_prior: 700, momentum_pct: 28.6,
};
const cat = (over) => Object.assign({}, CAT, over);

// Deliberately NOT in the order the page claims to show them in: a fixture
// that arrives sorted cannot tell a working sort from a missing one.
const CATEGORIES = [
  cat({ product_type: 'Toddler', plan_units: 900, projection_units: 200, history_units: 700,
        on_hand: 330, on_order: 0, position_units: 330, on_hand_retail: 6000,
        open_to_buy: 570, cover_x: 0.37, cover_days: 33, order_by_date: '2027-02-01' }),
  cat({ product_type: 'Youth Boxers', plan_units: 1200, projection_units: 300, history_units: 900,
        on_hand: 400, on_order: 82, position_units: 482, on_hand_retail: 9600,
        open_to_buy: 718, cover_x: 0.4, cover_days: 36, order_by_date: '2026-12-10' }),
  // A product type is a person's own text, and this one is markup.
  cat({ product_type: '<img src=x onerror="window.__PWNED__=1">', plan_units: 500,
        projection_units: 100, history_units: 400, on_hand: 100, on_order: 0,
        position_units: 100, on_hand_retail: 1000, open_to_buy: 400, cover_x: 0.2,
        cover_days: 18, order_by_date: '2026-12-10' }),
  // Units already past their ETA, which COUNT as cover and are chased, not
  // deducted: on production they were 46% of everything on order.
  cat({ product_type: 'Late Hoodie', plan_units: 800, projection_units: 200, history_units: 600,
        on_hand: 100, on_order: 300, on_order_late: 220, position_units: 400,
        on_hand_retail: 4000, open_to_buy: 400, cover_x: 0.5, cover_days: 45,
        order_by_date: '2026-12-10' }),
  // Four times its quarter on hand, and the frozen forecast behind it.
  cat({ product_type: 'Tee', plan_units: 1000, projection_units: 250, history_units: 750,
        history_basis: 'frozen forecast', forecast_method: 'ratio_v1', forecast_cutoff: '2026-12-01',
        on_hand: 6000, on_order: 0, position_units: 6000, on_hand_retail: 120000,
        open_to_buy: 0, cover_x: 6, cover_days: 540, order_by_date: '2027-06-01' }),
  // A launch inside the window, which no method has ever seen.
  cat({ product_type: 'Headband', plan_units: 600, projection_units: 150, history_units: 450,
        on_hand: 186, on_order: 0, position_units: 186, on_hand_retail: 1500,
        open_to_buy: 414, cover_x: 0.31, cover_days: 28, order_by_date: '2026-12-10',
        launches_in_window: 2, next_launch_date: '2027-01-09' }),
  // No stock row and never on a purchase order: a checkout service line.
  cat({ product_type: 'Package Protection', has_plan: false, is_stocked: false,
        plan_source: 'not stocked', plan_units: 38699, projection_units: 8699,
        history_units: 30000, on_hand: 0, on_order: 0, position_units: 0,
        on_hand_retail: 0, open_to_buy: null, cover_x: null, cover_days: null,
        order_by_date: null }),
  cat({ product_type: 'Giveaway', has_plan: false, not_planned: true,
        plan_source: 'not planned', plan_units: null, projection_units: 0, history_units: 0,
        on_hand: 900, on_order: 0, position_units: 900, on_hand_retail: 0,
        open_to_buy: null, cover_x: null, cover_days: null, order_by_date: null,
        not_planned_because: 'free with purchase, never bought' }),
];

/* ---- the locations fixture -------------------------------------------- */
/* Production, measured 2026-12-10: 21 location tags, one of them 92% of the
 * units sold, three holding 125,388 units against 591 sales between them, and
 * one holding 78,556 with no sales in the series at all. Deliberately NOT in
 * the order the page claims to show them in. */

const LOC = {
  as_of: '2026-12-10', horizon_days: 90, mix_window_days: 90,
  stock_rows: 400, is_excluded: false,
};
const loc = (over) => Object.assign({}, LOC, over);

const LOCATIONS = [
  loc({ location_tag: 'online', location_name: 'Online store', units_window: 370347,
        net_window: 7730619, share_units_pct: 91.8, share_net_pct: 93.1, on_hand: 278021,
        on_hand_retail: 5600000, plan_units: 370347, gap_units: -92326, cover_days: 68,
        placement: 'light' }),
  loc({ location_tag: 'scottsdale', location_name: 'Scottsdale', units_window: 4192,
        net_window: 112452, share_units_pct: 1.0, share_net_pct: 1.4, on_hand: 14097,
        on_hand_retail: 280000, plan_units: 4192, gap_units: 9905, cover_days: 303,
        placement: 'heavy' }),
  loc({ location_tag: 'cooperstown', location_name: 'Cooperstown', units_window: 591,
        net_window: 16736, share_units_pct: 0.1, share_net_pct: 0.2, on_hand: 19356,
        on_hand_retail: 380000, plan_units: 591, gap_units: 18765, cover_days: 2948,
        placement: 'stranded' }),
  loc({ location_tag: 'cws', location_name: 'College World Series', units_window: 0,
        net_window: 0, share_units_pct: 0, share_net_pct: 0, on_hand: 27476,
        on_hand_retail: 540000, plan_units: null, gap_units: null, cover_days: null,
        placement: 'no sales' }),
  // The workspace told the plan not to count this one.
  loc({ location_tag: 'wholesale', location_name: 'Wholesale', units_window: 0,
        net_window: 0, share_units_pct: 0, share_net_pct: 0, on_hand: 78556,
        on_hand_retail: 1500000, plan_units: null, gap_units: null, cover_days: null,
        is_excluded: true, placement: 'excluded' }),
  // A location NAME is a person's own text, and this one is markup.
  loc({ location_tag: 'pwn', location_name: '<img src=x onerror="window.__PWNED_LOC__=1">',
        units_window: 10, net_window: 100, share_units_pct: 0, share_net_pct: 0,
        on_hand: 12, on_hand_retail: 100, plan_units: 10, gap_units: 2, cover_days: 108,
        placement: 'heavy' }),
];

const LOC_CATS = {
  cooperstown: [
    { location_tag: 'cooperstown', product_type: 'Tees', units_window: 190, net_window: 5000,
      on_hand: 4310, on_hand_retail: 86000, plan_units: 190, gap_units: 4120,
      cover_days: 2041, category_units_window: 40000, category_on_hand: 60000,
      stock_share_pct: 7.2, sales_share_pct: 0.5 },
    { location_tag: 'cooperstown', product_type: 'Ornament', units_window: 0, net_window: 0,
      on_hand: 9000, on_hand_retail: 27000, plan_units: null, gap_units: null,
      cover_days: null, category_units_window: 120, category_on_hand: 9400,
      stock_share_pct: 95.7, sales_share_pct: 0 },
    { location_tag: 'cooperstown', product_type: 'Youth Boxers', units_window: 46, net_window: 900,
      on_hand: 12, on_hand_retail: 240, plan_units: 46, gap_units: -34, cover_days: 23,
      category_units_window: 900, category_on_hand: 412, stock_share_pct: 2.9,
      sales_share_pct: 5.1 },
  ],
};

/* ---- the drill-down fixture ------------------------------------------- */
/* Youth Boxers is 718 short as a category. Its titles divide that 718 by
 * their share of its sales -- and the shortfalls do NOT add up to it, which is
 * the whole point: on production the title-level shortfalls came to 119,269
 * units against a category open to buy of 4,736. Tee is covered six times
 * over, so none of its titles is handed anything at all. Deliberately not in
 * the order the page claims to show them in. */

const TITLE = {
  horizon_days: 90, mix_window_days: 90, share_basis: 'net', has_plan: true,
  plan_source: 'hybrid', on_hand_excluded: 0, on_order_late: 0,
  momentum_pct: 10, last_sold_date: '2026-12-09', price_per_unit: 24,
};
const ttl = (over) => Object.assign({}, TITLE, over);

const TITLES = {
  'Youth Boxers': [
    ttl({ product_type: 'Youth Boxers', product_title: 'Boxer Classic', units_window: 540,
          net_window: 12960, share_pct: 60, on_hand: 300, on_order: 82, position_units: 382,
          plan_units: 720, gap_units: 338, buy_units: 431, cover_x: 0.53, cover_days: 48,
          category_plan_units: 1200, category_allocated_units: 1200, category_open_to_buy: 718,
          stance: 'light' }),
    ttl({ product_type: 'Youth Boxers', product_title: 'Boxer Pack', units_window: 270,
          net_window: 6480, share_pct: 30, on_hand: 100, on_order: 0, position_units: 100,
          plan_units: 360, gap_units: 260, buy_units: 215, cover_x: 0.28, cover_days: 25,
          stance: 'light' }),
    // Sold nothing in the window and holding stock: the units count for the
    // category and the row is never a quantity.
    ttl({ product_type: 'Youth Boxers', product_title: 'Boxer Retired', units_window: 0,
          net_window: 0, share_pct: 0, on_hand: 1, on_order: 0, position_units: 1,
          plan_units: 0, gap_units: -1, buy_units: 0, cover_x: null, cover_days: null,
          last_sold_date: '2026-02-01', stance: 'no sales' }),
    // A title name is a person's own text, and this one is markup.
    ttl({ product_type: 'Youth Boxers', product_title: '<img src=x onerror="window.__PWNED_TITLE__=1">',
          units_window: 90, net_window: 2160, share_pct: 10, on_hand: 0, on_order: 0,
          position_units: 0, plan_units: 120, gap_units: 120, buy_units: 72,
          cover_x: 0, cover_days: 0, stance: 'light' }),
  ],
  Tee: [
    ttl({ product_type: 'Tee', product_title: 'Tee Heavy', units_window: 800, net_window: 19200,
          share_pct: 90, on_hand: 6000, on_order: 0, position_units: 6000, plan_units: 900,
          gap_units: -5100, buy_units: null, cover_x: 6.7, cover_days: 600,
          category_plan_units: 1000, category_allocated_units: 1000, category_open_to_buy: 0,
          stance: 'stranded' }),
    // Light, inside a category that is covered six times over. Its 90 units
    // of shortfall are a mix reading and must not be offered as an order.
    ttl({ product_type: 'Tee', product_title: 'Tee Light', units_window: 89, net_window: 2133,
          share_pct: 10, on_hand: 0, on_order: 0, position_units: 0, plan_units: 100,
          gap_units: 100, buy_units: null, cover_x: 0, cover_days: 0,
          category_plan_units: 1000, category_allocated_units: 1000, category_open_to_buy: 0,
          stance: 'light' }),
  ],
};

const SIZE = { window_days: 90, on_hand_excluded: 0, on_order_late: 0, last_sold_date: '2026-12-09' };
const sz = (over) => Object.assign({}, SIZE, over);

const SIZES = {
  'Boxer Classic': [
    sz({ product_title: 'Boxer Classic', variant_sku: 'YB-S', variant_title: 'YS',
         variant_labels: 2, units_window: 270, share_pct: 50, on_hand: 240, on_order: 0,
         position_units: 240, plan_units: 360, gap_units: 120, buy_units: 216,
         cover_days: 80, title_buy_units: 431, stance: 'light' }),
    sz({ product_title: 'Boxer Classic', variant_sku: 'YB-M', variant_title: 'YM',
         variant_labels: 1, units_window: 216, share_pct: 40, on_hand: 60, on_order: 82,
         position_units: 142, plan_units: 288, gap_units: 146, buy_units: 172,
         cover_days: 59, title_buy_units: 431, stance: 'light' }),
    // A size nothing in stock knows about: it exists only on an open PO.
    sz({ product_title: 'Boxer Classic', variant_sku: 'YB-L', variant_title: 'YL',
         variant_labels: 0, units_window: 54, share_pct: 10, on_hand: 0, on_order: 0,
         position_units: 0, plan_units: 72, gap_units: 72, buy_units: 43,
         cover_days: 0, title_buy_units: 431, stance: 'light' }),
  ],
};

const FIX = {
  categories: CATEGORIES,
  titles: TITLES,
  sizes: SIZES,
  settings: [{ horizon_days: 90, mix_window_days: 90, excluded_location_tags: ['wholesale'] }],
  locations: LOCATIONS,
  locCats: LOC_CATS,
};

/* One answer per read, chosen by what the query asks for. Baked into the
 * function's source below, because the tab reads its plan during boot: a
 * fixture handed over afterwards would arrive too late to answer. */
function planRpc(args) {
  const q = String((args && args.query) || '');
  const F = window.__PLAN_FIXTURE__;
  if (q.includes('buy_plan_settings')) return F.settings;
  if (q.includes('buy_plan_titles_v')) {
    var t = q.match(/product_type = '([^']*)'/);
    return (t && F.titles[t[1]]) || [];
  }
  if (q.includes('buy_plan_sizes_v')) {
    var z = q.match(/product_title = '([^']*)'/);
    return (z && F.sizes[z[1]]) || [];
  }
  if (q.includes('buy_plan_location_categories_v')) {
    var m = q.match(/location_tag = '([^']*)'/);
    return (m && F.locCats[m[1]]) || [];
  }
  if (q.includes('buy_plan_locations_v')) return F.locations;
  if (q.includes('buy_plan_v')) return F.categories;
  return [];
}
const planRpcSrc = String(planRpc).replace('window.__PLAN_FIXTURE__', JSON.stringify(FIX));

const r = createReporter('inventory-buy-plan');

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 980 }, transform });
  // Straight to the plan by URL, which is the path a bookmark or a link takes.
  const page = await suite.open('/v2/inventory.html#buy-plan', {
    inventory_workboard_v: [],
    product_tags: [],
    products_master: [],
  }, {
    rpc: { chat_run_readonly_query: planRpcSrc },
    ready: () => !!document.querySelector('#demandPane .bp-item'),
  });

  /* ---- 1. the tab opens without the stock walk ------------------------- */
  console.log('\n── opening the plan does not pay for the stock walk ──');

  const tables = await page.evaluate(() => window.__QUERIES__.map((q) => q.table));
  r.ok('the plan is on screen', !(await page.$eval('#demandPane', (el) => el.hidden)));
  r.ok('the stock tab is hidden', await page.$eval('#stockPane', (el) => el.hidden));
  r.ok('the 68,000-row workboard was never read',
    !tables.includes('inventory_workboard_v'), JSON.stringify(tables));
  // The row cache (#1489) can serve a second visit with no request at all, so
  // the absence of a query is not on its own proof the load was skipped. The
  // stock header line is: it is only written by the stock load.
  const statusLine = await page.$eval('#statusLine', (e) => e.textContent.trim());
  r.ok('the stock load never started', statusLine === '—', JSON.stringify(statusLine));
  r.ok('the plan was read through the report engine',
    tables.includes('rpc:chat_run_readonly_query'), JSON.stringify(tables));
  r.ok('and never as a direct table read',
    !tables.some((t) => /^buy_plan_v$/.test(t)), JSON.stringify(tables));

  /* ---- 2. the three numbers the page exists to give -------------------- */
  console.log('\n── the plan, the position and the gap ──');
  const kpis = await page.$$eval('#demandPane .bp-kpis .bcn-kpi',
    (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
  r.ok('three numbers, not a wall', kpis.length === 3, JSON.stringify(kpis));
  r.ok('the first is the plan over the workspace’s own window', /Plan, next 90 days/.test(kpis[0]), kpis[0]);
  r.ok('the second compares the position with it', /× the plan/.test(kpis[1]), kpis[1]);
  r.ok('the third is the open to buy', /Open to buy/.test(kpis[2]), kpis[2]);
  r.ok('and says how many are due this week', /to order this week/.test(kpis[2]), kpis[2]);

  /* ---- 3. the buy list ------------------------------------------------- */
  console.log('\n── the buy list ──');
  const items = await page.$$eval('#demandPane .bp-list .bp-item', (els) => els.map((e) => ({
    name: e.querySelector('b').textContent.trim(),
    n: e.querySelector('.bp-item-n').textContent.trim(),
    why: e.querySelector('.bp-item-w').textContent.replace(/\s+/g, ' ').trim(),
    pills: Array.from(e.querySelectorAll('.bp-pill')).map((p) => p.textContent.trim()),
  })));
  r.ok('the biggest shortfall leads', items[0] && items[0].name === 'Youth Boxers',
    JSON.stringify(items.map((i) => i.name)));
  r.ok('and it is stated as units', items[0] && items[0].n === '718', items[0] && items[0].n);
  r.ok('every row says what it is short against',
    items.every((i) => /plan [\d,]+ · have [\d,]+/.test(i.why)),
    JSON.stringify(items.map((i) => i.why)));
  r.ok('a row due today says today', items.some((i) => /order by today/.test(i.why)),
    JSON.stringify(items.map((i) => i.why)));
  r.ok('neither the unstocked nor the unplanned category is on the buy list',
    !items.some((i) => /Package Protection|Giveaway/.test(i.name)),
    JSON.stringify(items.map((i) => i.name)));
  r.ok('the plan source is on the row',
    items.some((i) => i.pills.some((p) => /21d projection \+ 69d run rate/.test(p))),
    JSON.stringify(items.map((i) => i.pills)));
  r.ok('a launch no method has seen is flagged',
    items.some((i) => i.pills.some((p) => /2 launches not in the forecast/.test(p))),
    JSON.stringify(items.map((i) => i.pills)));
  r.ok('units past their ETA are called out as cover to chase',
    /past their ETA/.test(await page.$eval('#demandPane .bp-late', (e) => e.textContent)));

  /* A product type is a person's own text. */
  r.ok('a category name that is markup reaches the page as text',
    (await page.$$eval('#demandPane .bp-card--table button[data-bpcat]',
      (els) => els.filter((e) => e.querySelector('*')).length)) === 0,
    'a category built an element inside its own button');
  r.ok('and no script of its own ran',
    (await page.evaluate(() => window.__PWNED__)) === undefined);
  r.ok('and is shown, not swallowed',
    items.some((i) => /<img src=x/.test(i.name)), JSON.stringify(items.map((i) => i.name)));

  /* ---- 4. the other sections ------------------------------------------- */
  console.log('\n── covered, and what it cannot plan ──');
  await page.click('#demandPane [data-bptab="over"]');
  await page.waitForTimeout(150);
  const covered = await page.$$eval('#demandPane .bp-list .bp-item', (els) => els.map((e) => ({
    name: e.querySelector('b').textContent.trim(),
    n: e.querySelector('.bp-item-n').textContent.trim(),
    why: e.querySelector('.bp-item-w').textContent.replace(/\s+/g, ' ').trim(),
    pills: Array.from(e.querySelectorAll('.bp-pill')).map((p) => p.textContent.trim()),
  })));
  r.ok('the most covered leads', covered[0] && covered[0].name === 'Tee',
    JSON.stringify(covered.map((c) => c.name)));
  r.ok('it is stated as cover, not as an order', covered[0] && covered[0].n === '6×', covered[0] && covered[0].n);
  r.ok('and in days as well', /540 days of cover/.test(covered[0].why), covered[0].why);
  // The pill names the frozen forecast where there is one and the run rate
  // where there is not, which is the one distinction a buyer judges the
  // number on: 103 of 149 categories on production have no frozen forecast.
  r.ok('the frozen forecast behind it is named, never read as a run rate',
    covered[0].pills.some((p) => /69d forecast/.test(p)), JSON.stringify(covered[0].pills));
  r.ok('and a category without one says run rate',
    items.some((i) => i.pills.some((p) => /69d run rate/.test(p))),
    JSON.stringify(items.map((i) => i.pills)));

  await page.click('#demandPane [data-bptab="quiet"]');
  await page.waitForTimeout(150);
  const quiet = await page.$$eval('#demandPane .bp-list .bp-item', (els) => els.map((e) => ({
    name: e.querySelector('b').textContent.trim(),
    why: e.querySelector('.bp-item-w').textContent.replace(/\s+/g, ' ').trim(),
  })));
  r.ok('a category nobody stocks says so rather than carrying a quantity',
    quiet.some((q) => /Package Protection/.test(q.name) && /never on a purchase order/.test(q.why)),
    JSON.stringify(quiet));
  r.ok('one taken out of planning says who took it out and why',
    quiet.some((q) => /Giveaway/.test(q.name) && /free with purchase/.test(q.why)),
    JSON.stringify(quiet));

  /* ---- 4b. where the stock is against where it sells ------------------ */
  console.log('\n── locations ──');
  await page.click('#demandPane [data-bptab="locations"]');
  await page.waitForTimeout(200);

  const onOrderNote = await page.$eval('#demandPane .bp-late', (e) => e.textContent.replace(/\s+/g, ' ').trim());
  r.ok('the section says once that what is on order belongs to no location',
    /company-wide/.test(onOrderNote) && /no destination/.test(onOrderNote), onOrderNote);
  r.ok('and the number it refuses to divide is the plan\u2019s own total',
    /382/.test(onOrderNote), onOrderNote);

  const locs = await page.$$eval('#demandPane .bp-list .bp-item', (els) => els.map((e) => ({
    name: e.querySelector('b').textContent.trim(),
    n: e.querySelector('.bp-item-n').textContent.trim(),
    why: e.querySelector('.bp-item-w').textContent.replace(/\s+/g, ' ').trim(),
    pills: Array.from(e.querySelectorAll('.bp-pill')).map((p) => p.textContent.trim()),
  })));
  r.ok('every location with stock or sales is listed', locs.length === 6,
    JSON.stringify(locs.map((l) => l.name)));
  r.ok('the stock standing still leads, biggest pile first',
    locs[0] && /Wholesale/.test(locs[0].name), JSON.stringify(locs.map((l) => l.name)));
  r.ok('a location that sold nothing says so, and claims no cover',
    locs.some((l) => /College World Series/.test(l.name)
      && /nothing sold here in 90 days/.test(l.why) && !/days of cover/.test(l.why)),
    JSON.stringify(locs.map((l) => l.why)));
  r.ok('one holding years of its own demand says how much over it is',
    locs.some((l) => /Cooperstown/.test(l.name) && /18,765 more than its window needs/.test(l.why)),
    JSON.stringify(locs.map((l) => l.why)));
  r.ok('a share under half a percent is not rounded away',
    locs.some((l) => /Cooperstown/.test(l.name) && /0\.1% of demand/.test(l.why)),
    JSON.stringify(locs.map((l) => l.why)));
  r.ok('the one the workspace excluded says so on its row',
    locs.some((l) => /Wholesale/.test(l.name) && l.pills.includes('excluded')),
    JSON.stringify(locs.map((l) => l.pills)));
  r.ok('no row offers a per-location number to order',
    !locs.some((l) => /open to buy|on order/i.test(l.why)), JSON.stringify(locs.map((l) => l.why)));

  /* A location name comes from a person's own store setup. */
  r.ok('a location name that is markup reaches the page as text',
    (await page.$$eval('#demandPane .bp-card--table button[data-bploc]',
      (els) => els.filter((e) => e.querySelector('*')).length)) === 0,
    'a location built an element inside its own button');
  r.ok('and no script of its own ran',
    (await page.evaluate(() => window.__PWNED_LOC__)) === undefined);
  r.ok('and is shown, not swallowed',
    locs.some((l) => /<img src=x/.test(l.name)), JSON.stringify(locs.map((l) => l.name)));

  /* ---- 4c. one location opened --------------------------------------- */
  console.log('\n── inside one location ──');
  // On a wide screen the press target is the table row; the phone presses the
  // list button, which is checked at the end of this file.
  r.ok('the narrow screen\u2019s own press target is there too',
    !!(await page.$('#demandPane .bp-list button[data-bploc="cooperstown"]')));
  await page.click('#demandPane .bp-card--table button[data-bploc="cooperstown"]');
  await page.waitForFunction(() => !!document.querySelector('#demandPane .bp-drill-head'),
    null, { timeout: 15000 });
  const drillTables = await page.evaluate(() => window.__QUERIES__.length);
  const drill = await page.$$eval('#demandPane .bp-list .bp-item', (els) => els.map((e) => ({
    name: e.querySelector('b').textContent.trim(),
    n: e.querySelector('.bp-item-n').textContent.trim(),
    why: e.querySelector('.bp-item-w').textContent.replace(/\s+/g, ' ').trim(),
  })));
  r.ok('the location is named at the top',
    /Cooperstown/.test(await page.$eval('#demandPane .bp-drill-head', (e) => e.textContent)));
  r.ok('its categories are there, biggest surplus first',
    drill[0] && drill[0].name === 'Ornament', JSON.stringify(drill.map((d) => d.name)));
  r.ok('a category it has never sold is counted as all surplus',
    drill[0] && drill[0].n === '+9,000', drill[0] && drill[0].n);
  // Whose share of what: the number is this location's share of the
  // CATEGORY, and "95.7% of the stock here" read as the other one.
  r.ok('a row says whose share of what the percentages are',
    drill.some((d) => /95\.7% of this category\u2019s stock is here, 0% of its sales/.test(d.why)),
    JSON.stringify(drill.map((d) => d.why)));
  r.ok('and so do the table\u2019s headers',
    /Share of category stock/.test(await page.$eval('#demandPane .bp-card--table thead', (e) => e.textContent))
    && !/Stock here/.test(await page.$eval('#demandPane .bp-card--table thead', (e) => e.textContent)));
  r.ok('and a category short HERE is still shown as short',
    drill.some((d) => /Youth Boxers/.test(d.name) && d.n === '-34'),
    JSON.stringify(drill.map((d) => d.n)));
  r.ok('the drill-down was read for that location alone',
    drillTables > 0 && (await page.evaluate(() => window.__QUERIES__
      .filter((q) => q.table === 'rpc:chat_run_readonly_query').length)) >= 3);
  await page.click('#demandPane [data-bpback]');
  await page.waitForTimeout(150);
  r.ok('and BACK returns to the locations',
    !(await page.$('#demandPane .bp-drill-head')) && !!(await page.$('#demandPane [data-bploc]')));

  // At this width the list of buttons is hidden, so the table row is the only
  // way in -- and a <tr> with a click handler cannot be reached by keyboard.
  await page.focus('#demandPane .bp-card--table button[data-bploc="scottsdale"]');
  const focused = await page.evaluate(() => {
    const el = document.activeElement;
    return { tag: el && el.tagName, tag2: el && el.getAttribute('data-bploc') };
  });
  r.ok('the wide screen\u2019s press target is a real button, and it takes focus',
    focused.tag === 'BUTTON' && focused.tag2 === 'scottsdale', JSON.stringify(focused));
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !!document.querySelector('#demandPane .bp-drill-head'),
    null, { timeout: 15000 });
  r.ok('and Enter opens that location',
    /Scottsdale/.test(await page.$eval('#demandPane .bp-drill-head', (e) => e.textContent)));
  await page.click('#demandPane [data-bpback]');
  await page.waitForTimeout(150);

  /* ---- 4d. one category opened, and one title inside it --------------- */
  console.log('\n── inside one category, and one title ──');
  await page.click('#demandPane [data-bptab="buy"]');
  await page.waitForTimeout(150);
  r.ok('a category can be opened from the phone\u2019s list too',
    !!(await page.$('#demandPane .bp-list button[data-bpcat="Youth Boxers"]')));
  await page.click('#demandPane .bp-card--table button[data-bpcat="Youth Boxers"]');
  await page.waitForFunction(() => !!document.querySelector('#demandPane .bp-drill-head'),
    null, { timeout: 15000 });
  const catHead = await page.$eval('#demandPane .bp-drill-head', (e) => e.textContent.replace(/\s+/g, ' ').trim());
  r.ok('the category is named at the top, with what it plans and holds',
    /Youth Boxers/.test(catHead) && /1,200 planned/.test(catHead) && /482 held/.test(catHead), catHead);
  const otbNote = await page.$eval('#demandPane .bp-late', (e) => e.textContent.replace(/\s+/g, ' ').trim());
  r.ok('the quantity to order is the category\u2019s own, split by share',
    /718 to order in this category/.test(otbNote) && /share of its sales/.test(otbNote), otbNote);

  const tRows = await page.$$eval('#demandPane .bp-list .bp-item', (els) => els.map((e) => ({
    name: e.querySelector('b').textContent.trim(),
    n: e.querySelector('.bp-item-n').textContent.trim(),
    why: e.querySelector('.bp-item-w').textContent.replace(/\s+/g, ' ').trim(),
    pills: Array.from(e.querySelectorAll('.bp-pill')).map((x) => x.textContent.trim()),
  })));
  r.ok('its titles are there, the biggest quantity to order first',
    tRows[0] && tRows[0].name === 'Boxer Classic', JSON.stringify(tRows.map((t) => t.name)));
  r.ok('and the number on the row is that quantity, not its shortfall',
    tRows[0] && tRows[0].n === '431', tRows[0] && tRows[0].n);
  r.ok('the row says what share of the category\u2019s sales earned it',
    /60% of the mix/.test(tRows[0].why), tRows[0].why);
  r.ok('and what it is under its share by, which is a different number',
    /338 under its share/.test(tRows[0].why), tRows[0].why);
  r.ok('the titles asked for exactly the category\u2019s open to buy',
    tRows.reduce((sum, t) => sum + Number(String(t.n).replace(/[^\d]/g, '') || 0), 0) === 718,
    JSON.stringify(tRows.map((t) => t.n)));
  r.ok('a title that sold nothing says so and carries no quantity',
    tRows.some((t) => /Boxer Retired/.test(t.name) && /nothing sold in 90 days/.test(t.why)
      && t.n === '—'), JSON.stringify(tRows.map((t) => [t.name, t.n, t.why])));

  /* A product title is a person's own text. */
  // Asserted on the DOM rather than only on whether the injected script RAN:
  // an onerror fires after the browser has tried to fetch the image, so a
  // check that only reads window.__PWNED_TITLE__ can be read before the
  // fetch fails and let an unescaped title through on a slow runner. An
  // element inside the button is there the moment the row renders.
  r.ok('a title that is markup reaches the page as text',
    (await page.$$eval('#demandPane .bp-card--table button[data-bptitle]',
      (els) => els.filter((e) => e.querySelector('*')).length)) === 0,
    'a title built an element inside its own button');
  r.ok('and no script of its own ran',
    (await page.evaluate(() => window.__PWNED_TITLE__)) === undefined);
  r.ok('and is shown, not swallowed',
    tRows.some((t) => /<img src=x/.test(t.name)), JSON.stringify(tRows.map((t) => t.name)));

  // The size level, and the keyboard route to it.
  await page.focus('#demandPane .bp-card--table button[data-bptitle="Boxer Classic"]');
  const tFocus = await page.evaluate(() => {
    const el = document.activeElement;
    return { tag: el && el.tagName, title: el && el.getAttribute('data-bptitle') };
  });
  r.ok('a title\u2019s press target is a real button, and it takes focus',
    tFocus.tag === 'BUTTON' && tFocus.title === 'Boxer Classic', JSON.stringify(tFocus));
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => {
    const head = document.querySelector('#demandPane .bp-drill-head');
    return !!head && /Boxer Classic/.test(head.textContent);
  }, null, { timeout: 15000 });
  // One head, one BACK: with the category's head left above the title's, the
  // first BACK a selector or a keyboard reaches would jump out of the title.
  r.ok('the title replaces the category at the top, and names it',
    (await page.$$eval('#demandPane .bp-drill-head', (els) => els.length)) === 1
    && /Youth Boxers/.test(await page.$eval('#demandPane .bp-drill-head', (e) => e.textContent)),
    await page.$eval('#demandPane .bp-drill-head', (e) => e.textContent.replace(/\s+/g, ' ').trim()));
  const sizeNote = await page.$eval('#demandPane .bp-late', (e) => e.textContent.replace(/\s+/g, ' ').trim());
  r.ok('the sizes say which window they were weighted over',
    /90 days/.test(sizeNote) && /per SKU/.test(sizeNote), sizeNote);
  const sRows = await page.$$eval('#demandPane .bp-list .bp-item', (els) => els.map((e) => ({
    name: e.querySelector('b').textContent.trim(),
    n: e.querySelector('.bp-item-n').textContent.trim(),
    why: e.querySelector('.bp-item-w').textContent.replace(/\s+/g, ' ').trim(),
  })));
  r.ok('the sizes are there, biggest quantity first',
    sRows.length === 3 && sRows[0].name.indexOf('YS') === 0, JSON.stringify(sRows.map((x) => x.name)));
  r.ok('one SKU arriving under two labels says how many it collapsed',
    /2 labels/.test(sRows[0].name), sRows[0].name);
  r.ok('and the sizes asked for exactly what the title was given',
    sRows.reduce((sum, x) => sum + Number(String(x.n).replace(/[^\d]/g, '') || 0), 0) === 431,
    JSON.stringify(sRows.map((x) => x.n)));
  const skus = await page.$$eval('#demandPane .bp-card--table tbody tr td:nth-child(2)',
    (els) => els.map((e) => e.textContent.trim()));
  r.ok('the table carries the SKU to order against', skus.includes('YB-S'), JSON.stringify(skus));

  await page.click('#demandPane [data-bpback]');
  await page.waitForTimeout(200);
  r.ok('BACK returns to the titles, not out of the category',
    /Youth Boxers/.test(await page.$eval('#demandPane .bp-drill-head', (e) => e.textContent))
    && !!(await page.$('#demandPane [data-bptitle]')));
  await page.click('#demandPane [data-bpback]');
  await page.waitForTimeout(200);
  r.ok('and BACK again returns to the categories',
    !(await page.$('#demandPane .bp-drill-head')) && !!(await page.$('#demandPane [data-bpcat]')));

  /* A covered category hands out nothing, however light one of its titles. */
  await page.click('#demandPane [data-bptab="over"]');
  await page.waitForTimeout(150);
  await page.click('#demandPane .bp-card--table button[data-bpcat="Tee"]');
  await page.waitForFunction(() => {
    const head = document.querySelector('#demandPane .bp-drill-head');
    return !!head && /Tee/.test(head.textContent);
  }, null, { timeout: 15000 });
  const coveredNote = await page.$eval('#demandPane .bp-late', (e) => e.textContent.replace(/\s+/g, ' ').trim());
  r.ok('a covered category says there is nothing to order here',
    /Nothing to order here/.test(coveredNote) && /mix, not quantities/.test(coveredNote), coveredNote);
  const cRows = await page.$$eval('#demandPane .bp-list .bp-item', (els) => els.map((e) => ({
    name: e.querySelector('b').textContent.trim(),
    n: e.querySelector('.bp-item-n').textContent.trim(),
    why: e.querySelector('.bp-item-w').textContent.replace(/\s+/g, ' ').trim(),
  })));
  r.ok('and no title inside it carries a quantity to order',
    cRows.length === 2 && cRows.every((x) => x.n === '—'),
    JSON.stringify(cRows.map((x) => [x.name, x.n])));
  r.ok('while the one that is light still says it is light',
    cRows.some((x) => /Tee Light/.test(x.name) && /100 under its share/.test(x.why)),
    JSON.stringify(cRows.map((x) => x.why)));
  await page.click('#demandPane [data-bpback]');
  await page.waitForTimeout(150);

  /* ---- 5. the per-title view is kept whole ---------------------------- */
  console.log('\n── the titles underneath ──');
  await page.click('#demandPane [data-bptab="titles"]');
  await page.waitForFunction(() => !!document.querySelector('#demandPane .dp-tabs'),
    null, { timeout: 15000 });
  r.ok('the per-title view is a section of this one, not a thing that was lost',
    !!(await page.$('#demandPane .dp-tabs')));

  /* ---- 6. the workspace's own numbers -------------------------------- */
  console.log('\n── settings ──');
  await page.click('#demandPane [data-bptab="settings"]');
  await page.waitForTimeout(150);
  await page.$eval('#demandPane [data-setting="horizon_days"]', (el) => { el.value = '120'; });
  // The exclusion a workspace already set is shown as set, and another is
  // added beside it.
  const already = await page.$eval('#demandPane [data-bpexclude="wholesale"]', (el) => el.checked);
  r.ok('a location already excluded is shown as excluded', already === true);
  await page.click('#demandPane [data-bpexclude="cws"]');
  await page.click('#demandPane [data-savesettings]');
  await page.waitForTimeout(400);
  const wrote = await page.evaluate(() => window.__QUERIES__
    .filter((q) => q.table === 'buy_plan_settings' && q._op === 'upsert')
    .map((q) => q.rows));
  r.ok('the plan window is saved against the workspace',
    wrote.length === 1 && Number(wrote[0].horizon_days) === 120
      && typeof wrote[0].company_entity_id === 'string' && wrote[0].company_entity_id.length > 0,
    JSON.stringify(wrote));
  r.ok('and so is the stock a workspace says not to count',
    wrote.length === 1 && Array.isArray(wrote[0].excluded_location_tags)
      && wrote[0].excluded_location_tags.slice().sort().join(',') === 'cws,wholesale',
    JSON.stringify(wrote));

  /* ---- 7. the phone, which is what this page was rebuilt for ---------- */
  console.log('\n── on a phone ──');
  // The context's viewport is set once when the suite starts, so the phone is
  // this page resized -- which is also how the fault was first seen.
  const phone = await suite.open('/v2/inventory.html#buy-plan', {
    inventory_workboard_v: [], product_tags: [], products_master: [],
  }, {
    rpc: { chat_run_readonly_query: planRpcSrc },
    ready: () => !!document.querySelector('#demandPane .bp-item'),
  });
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.waitForTimeout(150);
  const layout = await phone.evaluate(() => {
    const list = document.querySelector('#demandPane .bp-list');
    const table = document.querySelector('#demandPane .bp-card');
    const seen = (el) => !!el && getComputedStyle(el).display !== 'none';
    return { list: seen(list), table: seen(table), width: document.documentElement.clientWidth };
  });
  r.ok('the phone gets the list', layout.list === true, JSON.stringify(layout));
  r.ok('and not the desktop’s table', layout.table === false, JSON.stringify(layout));
  // Settings is a card too. Hiding the card class on a narrow screen left a
  // phone tapping Settings and seeing nothing at all -- the same fault, on the
  // same tab, that this page was rebuilt for.
  await phone.click('#demandPane [data-bptab="settings"]');
  await phone.waitForTimeout(200);
  const settingsOnPhone = await phone.evaluate(() => {
    const field = document.querySelector('#demandPane [data-setting="horizon_days"]');
    const save = document.querySelector('#demandPane [data-savesettings]');
    const shown = (el) => !!el && !!el.getClientRects().length;
    return { field: shown(field), save: shown(save) };
  });
  r.ok('Settings is usable on the phone, not hidden with the table',
    settingsOnPhone.field === true && settingsOnPhone.save === true, JSON.stringify(settingsOnPhone));
  await phone.click('#demandPane [data-bptab="locations"]');
  await phone.waitForTimeout(250);
  const locsOnPhone = await phone.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('#demandPane .bp-list .bp-item'));
    const table = document.querySelector('#demandPane .bp-card--table');
    return {
      rows: rows.length,
      pressable: rows.filter((e) => e.tagName === 'BUTTON' && e.hasAttribute('data-bploc')).length,
      table: !!table && getComputedStyle(table).display !== 'none',
    };
  });
  r.ok('the phone gets the locations as a list', locsOnPhone.rows === 6, JSON.stringify(locsOnPhone));
  r.ok('and every one of them can be opened by thumb',
    locsOnPhone.pressable === 6, JSON.stringify(locsOnPhone));
  r.ok('without the desktop\u2019s table underneath', locsOnPhone.table === false, JSON.stringify(locsOnPhone));
  await phone.click('#demandPane [data-bptab="buy"]');
  await phone.waitForTimeout(200);

  r.ok('nothing is wider than the phone',
    await phone.evaluate(() => document.querySelector('#demandPane').scrollWidth
      <= document.documentElement.clientWidth + 1),
    JSON.stringify(await phone.evaluate(() => [document.querySelector('#demandPane').scrollWidth,
      document.documentElement.clientWidth])));

  await suite.close();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
