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
    mutate("'<div class=\"bcn-card bp-card bp-card--table\"><div class=\"bcn-matrix-scroll\">'",
           "'<div class=\"bcn-card bp-card\"><div class=\"bcn-matrix-scroll\">'");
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

(async () => {
  console.log('\n── the read path, awaited ──');
  for (const read of READS) await read();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})();
