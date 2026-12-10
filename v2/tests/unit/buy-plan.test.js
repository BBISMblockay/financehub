/* The Buy plan tab on /v2/inventory.html -- the CATEGORY view.
 *
 * What is asserted here is the part a screenshot cannot check: which section a
 * category lands in, what the sentence under its name claims, and -- more to
 * the point -- what the page refuses to say. The tab this replaced judged
 * every title against its own reorder point, so the only sentence it could
 * form was "restock what ran out": it never added anything up, and on
 * production it asked for $1.44M of stock in categories already covered for
 * the quarter. The totals and the three sections below are that fix, so a
 * total that counts the wrong rows is the fault worth catching.
 *
 * Every rule has a mutation beside it (BUY_PLAN_PAGE_MUTATION=<name>) that
 * breaks it in the module's source and must make this suite fail. A mutation
 * that passes means the fixture cannot tell the difference.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createReporter } = require('../lib/assert');
const { REPO_ROOT } = require('../lib/load');

const r = createReporter('buy-plan');
const MODULE = path.join(REPO_ROOT, 'v2', 'buy-plan.js');
const PAGE = path.join(REPO_ROOT, 'v2', 'inventory.html');
const CSS = path.join(REPO_ROOT, 'v2', 'buy-plan.css');
const MUT = process.env.BUY_PLAN_PAGE_MUTATION || '';

let source = fs.readFileSync(MODULE, 'utf8');

/** Replace text in the module's source, refusing a pattern that no longer
 *  matches: a mutation whose target has been renamed proves nothing, and in
 *  silence it reads exactly like a mutation the tests caught. */
function mutate(find, replace) {
  const next = source.replace(find, replace);
  if (next === source) throw new Error(`mutation ${MUT} matched nothing; its pattern is stale`);
  source = next;
}

switch (MUT) {
  case '':
    break;
  // A category with no plan behind it is counted into the plan total, so the
  // page compares the position against a number it did not forecast.
  case 'unplannedcounts':
    mutate("      if (r.not_planned || !r.is_stocked || !r.has_plan) return;\n", '');
    break;
  // A category nobody stocks is offered as something to order.
  case 'notstockedbuys':
    mutate("      if (r.not_planned || !r.is_stocked || !r.has_plan) { quiet.push(r); return; }",
           '      if (r.not_planned) { quiet.push(r); return; }');
    break;
  // The buy list stops leading with the biggest shortfall.
  case 'unsorted':
    mutate('    buy.sort(function (a, b) { return num(b.open_to_buy) - num(a.open_to_buy); });\n', '');
    break;
  // A buy row stops saying what it is short against, which is the whole
  // difference between this page and the per-title list it replaced.
  case 'nobasis':
    mutate("      bits.push('plan ' + fmt(r.plan_units) + ' · have ' + fmt(r.position_units));\n      if (r.order_by_date) bits.push('order by ' + orderByText(r));",
           '      if (r.order_by_date) bits.push(\'order by \' + orderByText(r));');
    break;
  // A plan from a 90-day run rate is presented as the company's own forecast.
  case 'runrateisforecast':
    mutate("        ? 'forecast ' + (r.forecast_method ? String(r.forecast_method).replace(/_v1$/, '') : '')\n        : 'run rate'",
           "        ? 'forecast'\n        : 'forecast'");
    break;
  // A launch inside the window stops being flagged, so a category is judged
  // on a forecast that has never seen the product about to go on sale.
  case 'nolaunchflag':
    mutate("    if (!num(r.launches_in_window)) return '';", '    return \'\';');
    break;
  // Everything due is treated as due this week, so no date is urgent.
  case 'alldue':
    mutate('    return (b - a) / 86400000 <= 7;', '    return true;');
    break;
  // A full page of rows is treated as the whole answer, so a total is wrong
  // and nothing says so.
  // The phone loses Settings: hiding the card CLASS hides the settings panels
  // too, which is the fault this page was rebuilt for, on the same tab.
  case 'hidesettings':
    // Every table card, not the first: the Locations section has two of its
    // own, and leaving one behind made this mutation pass.
    mutate(/bcn-card bp-card bp-card--table/g, 'bcn-card bp-card');
    break;
  // The locations section stops leading with the stock that is standing
  // still, so a location holding eight years of its own demand is somewhere
  // down a list of twenty-one.
  case 'locunsorted':
    mutate(`  function sortLocations(rows) {
    return rows.slice().sort(function (a, b) {
      return (locRank(b) - locRank(a)) || (locStuck(b) - locStuck(a)) ||
        (num(b.on_hand) - num(a.on_hand));
    });
  }`, '  function sortLocations(rows) { return rows.slice(); }');
    break;
  // The section stops saying that what is on order belongs to no location,
  // which is the one thing a reader would otherwise assume it had divided.
  case 'locnoonorder':
    mutate(' units on order are company-wide. Purchase orders carry no destination, so none of it is counted at a location.</div>',
           ' units on order.</div>');
    break;
  // A location that sells nothing is treated as holding nothing over, so the
  // 106,032 units standing where there are no sales count as zero.
  case 'locstuckgap':
    mutate("    if (LOC_STUCK.indexOf(String(r.placement || '')) >= 0) return num(r.on_hand);\n", '');
    break;
  // A locations read that fails takes the whole tab down with it, so a page
  // deployed a minute before its migration applies shows no plan at all
  // rather than a plan without its new section.
  case 'locfatal':
    mutate('      S.locError = err.message || String(err);', '      throw err;');
    break;
  // The drill-down stops leading with what there is to order.
  case 'drillunsorted':
    mutate("        (num(b.buy_units) - num(a.buy_units)) ||\n", '');
    break;
  // A title line stops saying what share of the category's sales it is, which
  // is the only reason its quantity is what it is.
  case 'drillnoshare':
    mutate("        bits.push(pct(r.share_pct) + '% of the mix');\n", '');
    break;
  // The drill-down leads with the gap instead of the quantity to order, so a
  // title short of its share inside a covered category reads as units to buy.
  case 'drillbuyalways':
    mutate("      var lead = num(r.buy_units) > 0 ? fmt(r.buy_units) : '—';",
           '      var lead = fmt(r.gap_units);');
    break;
  // The gap loses its sign, so holding three times a share reads the same as
  // being short of it.
  case 'gapunsigned':
    mutate("    return '<span class=\"' + (g > 0 ? 'bp-neg' : 'bp-warn') + '\">' +\n      (g > 0 ? '+' : '') + fmt(g) + '</span>';",
           "    return '<span class=\"bp-neg\">' + fmt(Math.abs(g)) + '</span>';");
    break;
  // The titles read drops its category filter, so opening one category reads
  // every title in the workspace.
  case 'drillnofilter':
    mutate("        ' from public.buy_plan_titles_v where product_type = ' + lit(type) +\n",
           "        ' from public.buy_plan_titles_v where true + ' + \"''\" +\n");
    break;
  // The wide-screen table loses its button, leaving a clickable row and no
  // keyboard route into the sizes.
  case 'drillrowclickonly':
    mutate("        '<td><button type=\"button\" class=\"bp-rowbtn\" data-bptitle=\"' + esc(r.product_title) + '\">' +\n          esc(r.product_title) + '</button></td>' +",
           "        '<td>' + esc(r.product_title) + '</td>' +");
    break;
  // BACK jumps all the way out, losing the category a buyer was reading.
  case 'backjumpsout':
    mutate("        if (S.titleOpen) S.titleOpen = '';\n        else if (S.catOpen) S.catOpen = '';\n        else S.locOpen = '';",
           "        S.titleOpen = ''; S.catOpen = ''; S.locOpen = '';");
    break;
  case 'fullpageok':
    mutate("    if (r.data.length >= 1000) throw new Error('Too many categories to plan from');\n", '');
    break;
  default:
    throw new Error(`unknown mutation ${MUT}`);
}

function load() {
  const g = {};
  g.window = g;
  g.globalThis = g;
  g.console = console;
  g.Object = Object; g.Math = Math; g.Number = Number; g.String = String;
  g.Array = Array; g.JSON = JSON; g.Date = Date; g.Error = Error;
  g.parseFloat = parseFloat; g.isNaN = isNaN; g.isFinite = isFinite;
  g.setTimeout = setTimeout; g.clearTimeout = clearTimeout;
  g.document = { querySelector: () => null, createElement: () => ({}) };
  vm.createContext(g);
  vm.runInContext(source, g, { filename: MODULE });
  if (!g.SiloBuyPlan) throw new Error('buy-plan.js did not publish window.SiloBuyPlan');
  return g.SiloBuyPlan;
}

const BP = load();
// The page learns today from the rows it read, so the one piece of state the
// pure functions need is seeded here the way a load seeds it.
BP._internals.state.asOf = '2026-12-10';

/* ---- the fixture ------------------------------------------------------- */
/* Shaped on what production actually holds (measured 2026-12-10): 143
 * categories, 2.2x the quarter on hand and on order in aggregate, only 18
 * short, 55 with a frozen forecast behind them and the rest on their own run
 * rate, and one service line that was the largest "order now" on the page
 * until it was excluded. */

const row = (over) => Object.assign({
  product_type: 'A CATEGORY',
  as_of: '2026-12-10',
  horizon_days: 90,
  mix_window_days: 90,
  has_plan: true,
  plan_units: 1000,
  plan_source: 'hybrid',
  projection_days: 21,
  history_days: 69,
  projection_units: 300,
  history_units: 700,
  mix_share_pct: 12.5,
  mix_source: 'actuals',
  price_per_unit: 20,
  history_basis: 'run rate',
  forecast_method: null,
  forecast_cutoff: null,
  on_hand: 400,
  on_order: 200,
  on_order_late: 0,
  position_units: 600,
  on_hand_retail: 8000,
  is_stocked: true,
  open_to_buy: 400,
  cover_x: 0.6,
  cover_days: 54,
  lead_days: 90,
  lead_source: 'company median',
  lead_basis: 'received',
  order_by_date: '2026-12-10',
  units_window: 900,
  units_prior: 450,
  momentum_pct: 100,
  launches_in_window: 0,
  next_launch_date: null,
  not_planned: false,
  not_planned_because: null
}, over || {});

const SHORT = row({ product_type: 'Toddler', open_to_buy: 718, cover_x: 0.3, order_by_date: '2026-12-10' });
const BIGGER_SHORT = row({ product_type: 'Youth Boxers', open_to_buy: 1200, cover_x: 0.2, order_by_date: '2027-03-01' });
const COVERED = row({
  product_type: 'Tee', plan_units: 1000, position_units: 6000, on_hand: 6000, on_order: 0,
  open_to_buy: 0, cover_x: 6, cover_days: 540, order_by_date: '2027-06-01'
});
const NOT_STOCKED = row({
  product_type: 'Package Protection', has_plan: false, is_stocked: false, plan_source: 'not stocked',
  plan_units: 38699, open_to_buy: null, on_hand: 0, on_order: 0, position_units: 0,
  cover_x: null, cover_days: null, order_by_date: null
});
const NOT_PLANNED = row({
  product_type: 'Giveaway', has_plan: false, not_planned: true, plan_source: 'not planned',
  plan_units: null, open_to_buy: null, not_planned_because: 'free with purchase, never bought'
});

/* ---- the three sections ------------------------------------------------ */

console.log('\n── which section a category lands in ──');

r.test('short categories are the buy list, biggest shortfall first', () => {
  const g = BP.split([COVERED, SHORT, BIGGER_SHORT, NOT_STOCKED, NOT_PLANNED]);
  r.eq(g.buy.map((x) => x.product_type).join(','), 'Youth Boxers,Toddler');
  r.eq(g.over.map((x) => x.product_type).join(','), 'Tee');
});

r.test('a covered category is listed most-covered first, not biggest first', () => {
  const deep = row({ product_type: 'Deep', plan_units: 100, position_units: 2000, open_to_buy: 0, cover_x: 20 });
  const g = BP.split([COVERED, deep]);
  r.eq(g.over[0].product_type, 'Deep');
});

r.test('a category nobody stocks is never something to order', () => {
  const g = BP.split([NOT_STOCKED]);
  r.eq(g.buy.length, 0);
  r.eq(g.quiet.length, 1);
  r.has(BP.reasonLine(NOT_STOCKED, 'quiet'), 'never on a purchase order');
});

r.test('a category taken out of planning says who took it out and why', () => {
  const g = BP.split([NOT_PLANNED]);
  r.eq(g.quiet.length, 1);
  r.has(BP.reasonLine(NOT_PLANNED, 'quiet'), 'free with purchase, never bought');
});

/* ---- the totals -------------------------------------------------------- */

console.log('\n── the totals, which are the point of the page ──');

r.test('the plan total counts only the categories that have a plan', () => {
  const t = BP.totals([SHORT, COVERED, NOT_STOCKED, NOT_PLANNED]);
  r.eq(t.plan, 2000, 'two planned categories at 1,000 each; 38,699 unstocked units are not a plan');
  r.eq(t.position, 6600);
  r.eq(t.otb, 718);
  r.eq(t.shortCats, 1);
});

r.test('over-bought categories are counted, which is what 2.2x looked like', () => {
  const t = BP.totals([SHORT, COVERED]);
  r.eq(t.over, 1, 'one category holding more than twice its window');
});

r.test('an order due inside the week is counted, one due in March is not', () => {
  const t = BP.totals([SHORT, BIGGER_SHORT]);
  r.eq(t.due, 1);
});

r.test('late units on order are totalled so they can be chased', () => {
  const late = row({ product_type: 'Late', on_order: 300, on_order_late: 100, position_units: 700 });
  const t = BP.totals([late]);
  r.eq(t.late, 100);
});

/* ---- what the sentence under a name claims ---------------------------- */

console.log('\n── the sentence under a category name ──');

r.test('a buy row says what it is short against, and by when', () => {
  const line = BP.reasonLine(SHORT, 'buy');
  r.has(line, '0.3× covered');
  r.has(line, 'plan 1,000 · have 600');
  r.has(line, 'order by today');
});

r.test('a covered row says how long the stock lasts, not how much to buy', () => {
  const line = BP.reasonLine(COVERED, 'over');
  r.has(line, 'plan 1,000 · have 6,000');
  r.has(line, '540 days of cover');
  r.not(line, 'order by');
});

r.test('momentum is stated as a change against the previous window', () => {
  r.has(BP.reasonLine(SHORT, 'buy'), '+100% on last period');
  r.has(BP.reasonLine(row({ momentum_pct: -40 }), 'buy'), '-40% on last period');
});

r.test('a run rate is never presented as the company’s own forecast', () => {
  const html = sourceOf(row({ plan_source: 'history', history_basis: 'run rate' }));
  r.has(html, 'run rate');
  r.not(html, 'forecast');
  const frozen = sourceOf(row({ plan_source: 'history', history_basis: 'frozen forecast', forecast_method: 'ratio_v1' }));
  r.has(frozen, 'forecast ratio');
});

r.test('a hybrid plan shows both halves of its own window', () => {
  const html = sourceOf(row({ plan_source: 'hybrid', projection_days: 21, history_days: 69 }));
  r.has(html, '21d projection');
  r.has(html, '69d run rate');
});

r.test('a launch inside the window is flagged on its category', () => {
  r.has(launchOf(row({ launches_in_window: 2, next_launch_date: '2027-01-09' })), '2 launches not in the forecast');
  r.has(launchOf(row({ launches_in_window: 1 })), '1 launch not in the forecast');
  r.eq(launchOf(row({ launches_in_window: 0 })), '');
});

/* The pills carry the words a buyer reads the plan's honesty off, so they are
 * exported and asserted here rather than only in a browser. */
function sourceOf(one) { return BP.pills.source(one); }
function launchOf(one) { return BP.pills.launch(one); }

/* ---- locations: where the stock is against where it sells -------------- */

/* Shaped on production, measured 2026-12-10: 21 location tags, one of them
 * 92% of the units sold, and three holding 125,388 units against 591 sales
 * between them. */

const lrow = (over) => Object.assign({
  location_tag: 'a_tag',
  location_name: 'A Place',
  as_of: '2026-12-10',
  horizon_days: 90,
  mix_window_days: 90,
  units_window: 1000,
  net_window: 20000,
  share_units_pct: 10,
  share_net_pct: 10,
  stock_rows: 50,
  on_hand: 1000,
  on_hand_retail: 20000,
  plan_units: 1000,
  gap_units: 0,
  cover_days: 90,
  is_excluded: false,
  placement: 'balanced'
}, over || {});

const BUSY = lrow({
  location_tag: 'online', location_name: 'Online store', units_window: 370347,
  share_units_pct: 91.8, on_hand: 278021, plan_units: 370347, gap_units: -92326,
  cover_days: 68, placement: 'light'
});
const STRANDED = lrow({
  location_tag: 'cooperstown', location_name: 'Cooperstown', units_window: 591,
  share_units_pct: 0.1, on_hand: 19356, plan_units: 591, gap_units: 18765,
  cover_days: 2948, placement: 'stranded'
});
const NO_SALES = lrow({
  location_tag: 'cws', location_name: 'College World Series', units_window: 0,
  share_units_pct: 0, on_hand: 27476, plan_units: null, gap_units: null,
  cover_days: null, placement: 'no sales'
});
const HEAVY = lrow({
  location_tag: 'scottsdale', location_name: 'Scottsdale', units_window: 4192,
  share_units_pct: 1, on_hand: 14097, plan_units: 4192, gap_units: 9905,
  cover_days: 303, placement: 'heavy'
});

console.log('\n── where the stock is against where it sells ──');

r.test('the stock standing still comes first, then too much of it', () => {
  const order = BP.locations.sort([BUSY, HEAVY, STRANDED, NO_SALES])
    .map((x) => x.location_tag).join(',');
  // no sales and stranded rank together; the bigger pile of the two leads.
  r.eq(order, 'cws,cooperstown,scottsdale,online');
});

r.test('a location that sells nothing is holding ALL of it over', () => {
  r.eq(BP.locations.stuck(NO_SALES), 27476);
  r.eq(BP.locations.stuck(STRANDED), 19356);
  // Somewhere that sells is only holding its surplus over.
  r.eq(BP.locations.stuck(HEAVY), 9905);
  r.eq(BP.locations.stuck(BUSY), 0, 'a location short of its own window holds nothing over');
});

r.test('standing still is a total of the stock, not of the locations', () => {
  const t = BP.locations.totals([BUSY, HEAVY, STRANDED, NO_SALES]);
  r.eq(t.stuck, 19356 + 27476);
  r.eq(t.stuckAt, 2);
  r.eq(t.onHand, 278021 + 14097 + 19356 + 27476);
});

r.test('an excluded location counts as stock standing still', () => {
  const vault = lrow({ location_tag: 'vault', on_hand: 78556, units_window: 0, placement: 'excluded', is_excluded: true });
  r.eq(BP.locations.stuck(vault), 78556);
  r.eq(BP.locations.totals([vault]).stuck, 78556);
});

r.test('a location line says what it sold, how long it is covered and its share', () => {
  const line = BP.locations.line(STRANDED);
  r.has(line, '591 sold in 90d');
  r.has(line, '2,948 days of cover');
  r.has(line, '18,765 more than its window needs');
  r.has(line, '0.1% of demand');
});

r.test('a location with no sales claims no cover and no gap', () => {
  const line = BP.locations.line(NO_SALES);
  r.has(line, 'nothing sold here in 90 days');
  r.not(line, 'days of cover');
  r.not(line, 'more than its window needs');
});

r.test('a location short of its own window says so, in units', () => {
  r.has(BP.locations.line(BUSY), '92,326 short of its own window');
});

r.test('inside a location the biggest surplus leads, and a never-sold category is all surplus', () => {
  const cat = (over) => Object.assign({
    location_tag: 'cooperstown', product_type: 'C', units_window: 100, on_hand: 200,
    plan_units: 100, gap_units: 100, cover_days: 180, category_units_window: 1000,
    category_on_hand: 2000, stock_share_pct: 10, sales_share_pct: 10
  }, over || {});
  const order = BP.locations.sortCats([
    cat({ product_type: 'Small', gap_units: 10, on_hand: 20 }),
    cat({ product_type: 'Never sold', units_window: 0, plan_units: null, gap_units: null, on_hand: 4310 }),
    cat({ product_type: 'Big', gap_units: 2870, on_hand: 2990 })
  ]).map((x) => x.product_type).join(',');
  r.eq(order, 'Never sold,Big,Small');
});

r.test('the section says once that what is on order belongs to no location', () => {
  r.has(source, 'units on order are company-wide');
  r.has(source, 'Purchase orders carry no destination');
  // And it never reads a per-location number for it, because there is none.
  const locCols = source.split('var LOC_COLUMNS = [')[1].split('].join')[0];
  r.not(locCols, 'on_order');
  r.not(locCols, 'open_to_buy');
  r.has(locCols, 'on_hand');
});

r.test('locations are a section of this page, not a filter over it', () => {
  r.has(source, "tab('locations', 'Locations', S.locations.length)");
  r.has(source, 'buy_plan_locations_v');
  r.has(source, 'buy_plan_location_categories_v');
});

r.test('the exclusion setting is about stock, and says so', () => {
  r.has(source, 'Stock not counted as coverage');
  r.has(source, 'excluded_location_tags');
  // Clearing every box has to be a save of "count everything", not a no-op.
  r.has(source, "if (pane.querySelector('[data-bpexclude]')) row.excluded_location_tags = excluded;");
});

/* ---- the drill-down: a category into its titles, a title into its sizes -- */

/* The quantity question is settled here. A title's plan minus what it holds is
 * a MIX reading and summing those is what the rejected per-title page did: on
 * production they add up to 119,269 units against a category open to buy of
 * 4,736. So the only number this page may present as an order is buy_units. */

const trow = (over) => Object.assign({
  product_type: 'Tee',
  product_title: 'A Title',
  horizon_days: 90,
  mix_window_days: 90,
  units_window: 900,
  share_pct: 80,
  share_basis: 'net',
  on_hand: 100,
  on_hand_excluded: 0,
  on_order: 200,
  on_order_late: 0,
  position_units: 300,
  has_plan: true,
  plan_units: 1080,
  gap_units: 780,
  buy_units: 696,
  cover_days: 25,
  stance: 'light'
}, over || {});

const T_ORDER = trow({ product_title: 'To order', buy_units: 696, gap_units: 780, stance: 'light' });
const T_STUCK = trow({
  product_title: 'Standing still', units_window: 10, share_pct: 1,
  on_hand: 9000, on_order: 0, position_units: 9000, plan_units: 13,
  gap_units: -8987, buy_units: null, cover_days: 62000, stance: 'stranded'
});
const T_LIGHT_COVERED = trow({
  product_title: 'Light in a covered category', on_hand: 0, on_order: 0,
  position_units: 0, plan_units: 90, gap_units: 90, buy_units: null, stance: 'light'
});
const T_QUIET = trow({
  product_title: 'Nothing sold', units_window: 0, share_pct: 0, plan_units: 0,
  gap_units: -100, buy_units: 0, cover_days: null, stance: 'no sales',
  on_hand: 100, on_order: 0, position_units: 100
});

console.log('\n── a category into its titles, a title into its sizes ──');

r.test('what there is to order leads, then what is standing still', () => {
  // A big shortfall and a small share: its category has almost nothing left
  // to spend, so the quantity to order decides the order of the rows and the
  // size of the shortfall does not.
  const SMALL_ORDER = trow({
    product_title: 'Smaller order', buy_units: 50, plan_units: 5100,
    gap_units: 5000, position_units: 100, on_hand: 100, on_order: 0
  });
  const order = BP.drill.sort([T_QUIET, SMALL_ORDER, T_STUCK, T_LIGHT_COVERED, T_ORDER])
    .map((one) => one.product_title);
  // Two titles to order: the bigger quantity leads.
  r.eq(order[0], 'To order');
  r.eq(order[1], 'Smaller order');
  // Standing still comes before being light: 9,000 units nobody is selling is
  // a bigger finding than a title that is 90 short inside a covered category.
  r.eq(order[2], 'Standing still');
  r.eq(order[3], 'Nothing sold');
  r.eq(order[4], 'Light in a covered category');
});

r.test('a title line says what it sold, its share of the mix and what it is over or under by', () => {
  const line = BP.drill.line(T_ORDER, 90);
  r.has(line, '900 sold in 90d');
  r.has(line, '80% of the mix');
  r.has(line, 'plan 1,080');
  r.has(line, 'have 300');
  r.has(line, '780 under its share');
  // A title holding more than its share reads as over it, never as a minus
  // number to order.
  r.has(BP.drill.line(T_STUCK, 90), '8,987 over it');
  r.has(BP.drill.line(T_QUIET, 90), 'nothing sold in 90 days');
});

r.test('stock a workspace excluded is named on the row it belongs to', () => {
  r.has(BP.drill.line(trow({ on_hand_excluded: 500 }), 90), '500 not counted');
  r.not(BP.drill.line(trow({ on_hand_excluded: 0 }), 90), 'not counted');
});

r.test('the gap keeps its sign in both directions', () => {
  r.has(BP.drill.gapCell(T_ORDER), '+780');
  r.has(BP.drill.gapCell(T_STUCK), '-8,987');
  r.eq(BP.drill.gapCell(trow({ gap_units: 0 })), '0');
  r.eq(BP.drill.gapCell(trow({ gap_units: null })), '—');
});

r.test('only the quantity to order is ever shown as one', () => {
  // The lead number on a row is buy_units or nothing: a title light inside a
  // covered category has no buy_units, and its shortfall must not stand in.
  r.has(source, "var lead = num(r.buy_units) > 0 ? fmt(r.buy_units) : '—';");
  r.has(source, "(num(r.buy_units) > 0 ? '<b>' + fmt(r.buy_units) + '</b>' : '—')");
  r.has(source, 'Nothing to order here: the category is covered');
});

r.test('each level reads only what was opened', () => {
  r.has(source, "' from public.buy_plan_titles_v where product_type = ' + lit(type) +");
  r.has(source, "' from public.buy_plan_sizes_v where product_type = ' + lit(type) +");
  r.has(source, "' and product_title = ' + lit(title) +");
});

r.test('a category name is a button in both views, so the keyboard can open it', () => {
  r.has(source, "data-bpcat=\"' +\n        esc(r.product_type)");
  r.has(source, "'<td><button type=\"button\" class=\"bp-rowbtn\" data-bpcat=\"'");
  r.has(source, "'<td><button type=\"button\" class=\"bp-rowbtn\" data-bptitle=\"'");
});

r.test('BACK leaves one level at a time', () => {
  r.has(source, "if (S.titleOpen) S.titleOpen = '';");
  r.has(source, "else if (S.catOpen) S.catOpen = '';");
});

r.test('the sizes say which window they were weighted over, and when a SKU has two names', () => {
  r.has(source, 'the nearest window the stock series keeps per SKU');
  r.has(source, "num(r.variant_labels) > 1");
});

/* ---- the page and its wiring ------------------------------------------ */

console.log('\n── the page it lives on ──');

const page = fs.readFileSync(PAGE, 'utf8');
const css = fs.readFileSync(CSS, 'utf8');

r.test('the tab is called Buy plan and loads this module', () => {
  r.has(page, 'href="buy-plan.css"');
  r.has(page, 'src="buy-plan.js"');
  r.has(page, '>Buy plan<');
  r.has(page, 'window.SiloBuyPlan.mount({ pane: panes.demand, supabaseClient: SUPABASE })');
});

r.test('the per-title view is kept, as a section of this one', () => {
  r.has(source, 'window.SiloDemandPlan.mount');
  r.has(source, "tab('titles', 'Titles', null)");
  // The per-title module inside the Titles section has its own strip of
  // data-tab buttons in this same pane, so this page's strip is data-bptab.
  r.has(source, 'data-bptab');
  r.not(source, '\' data-tab="\'');
});

r.test('every read goes through the shared report engine, SELECT only', () => {
  r.has(source, "rpc('chat_run_readonly_query'");
  r.not(source, '.from(\'buy_plan_v\')');
});

r.test('the phone gets the list and the desktop gets the table, never both', () => {
  r.has(css, '.bp-card--table { display: none; }');
  r.has(css, '@media (min-width: 760px)');
  r.has(css, '.bp-list { display: none; }');
  // Only the TABLE's card is hidden. Hiding every .bp-card took Settings with
  // it, so a phone had a Settings section containing nothing.
  r.not(css, '\n.bp-card { display: none; }');
  r.has(source, 'bp-card bp-card--table');
});

r.test('no company, entity key or id is written into the page', () => {
  r.not(source, 'baseballism');
  r.not(source, 'Baseballism');
  r.not(source, 'entity_key');
  r.eq(source.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g), null);
});

r.test('no new CSS variable is invented', () => {
  r.eq(css.match(/^\s*--(?!bcn-)[a-z-]+\s*:/gm), null);
});

/* ---- the read path, awaited ------------------------------------------- */
/* r.test() does NOT await, so an async body would run as an unhandled promise
 * and count as a pass whatever it did. These are awaited explicitly. */

const READS = [];
const check = (name, fn) => READS.push(async () => {
  try { await fn(); r.ok(name, true); }
  catch (err) { r.ok(name, false, err && err.message ? err.message : String(err)); }
});

const fakeDb = (data) => ({ rpc: async () => ({ data: data, error: null }) });

check('a full page of categories is refused rather than totalled as the whole answer', async () => {
  BP._internals.useDb(fakeDb(new Array(1000).fill(row())));
  let message = '';
  try { await BP._internals.query('select 1'); } catch (err) { message = String(err.message || err); }
  if (!/Too many categories/.test(message)) {
    throw new Error(`a 1,000-row page was accepted as complete: ${message || '(no error)'}`);
  }
});

check('a page under the limit is returned', async () => {
  BP._internals.useDb(fakeDb([row(), row()]));
  const got = await BP._internals.query('select 1');
  if (got.length !== 2) throw new Error(`got ${got.length} rows`);
});

check('a locations view that is not there yet does not take the plan down with it', async () => {
  // The static page deploys on the same merge that applies the migration, so
  // for a few minutes the location views may not exist.
  BP._internals.useDb({
    rpc: async (name, args) => {
      const q = String((args && args.query) || '');
      if (q.includes('buy_plan_locations_v')) {
        return { data: null, error: { message: 'relation "public.buy_plan_locations_v" does not exist' } };
      }
      if (q.includes('buy_plan_settings')) return { data: [{ horizon_days: 90, mix_window_days: 90 }], error: null };
      return { data: [row()], error: null };
    },
  });
  await BP._internals.loadAll();
  const S = BP._internals.state;
  if (S.error) throw new Error(`the plan itself failed: ${S.error}`);
  if (!S.loaded || S.rows.length !== 1) throw new Error('the plan did not load');
  if (!/does not exist/.test(String(S.locError))) {
    throw new Error(`the locations section says nothing about why: ${S.locError}`);
  }
  if (S.locations.length !== 0) throw new Error('locations were invented');
});

(async () => {
  console.log('\n── the read path, awaited ──');
  for (const read of READS) await read();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})();
