/* The Demand plan tab on /v2/inventory.html.
 *
 * What is asserted here is the part of the tab a browser screenshot cannot
 * check: which decisions it makes from a plan, and -- more to the point --
 * which ones it REFUSES to make. The page's job is to turn 953 flagged titles
 * into a handful of sentences, so a decision it invents is worse than one it
 * leaves out.
 *
 * Every rule below has a mutation beside it (DEMAND_PLAN_MUTATION=<name>),
 * which breaks that one rule in the module's source and must make this suite
 * fail. A mutation that passes means the fixture cannot tell the difference.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createReporter } = require('../lib/assert');
const { REPO_ROOT } = require('../lib/load');

const r = createReporter('demand-plan');
const MODULE = path.join(REPO_ROOT, 'v2', 'demand-plan.js');
const PAGE = path.join(REPO_ROOT, 'v2', 'inventory.html');
const MUT = process.env.DEMAND_PLAN_MUTATION || '';

/* ---- the module, loaded against a stand-in global ---------------------- */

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
  // An order decision with no quantity behind it.
  case 'qtyless':
    mutate('      if (!qty) return;\n', '');
    break;
  // A size thin on cover but a sliver of demand is still called out.
  case 'anyshare':
    mutate('num(v.demand_share_pct) >= 15', 'num(v.demand_share_pct) >= 0');
    break;
  // A title whose every size is thin reads as a mix problem.
  case 'nofatsize':
    mutate('if (!thin.length || !fat.length) return;', 'if (!thin.length) return;');
    break;
  // A title that simply is not selling is called a seasonal miss.
  case 'deadisseasonal':
    mutate("return r.status === 'out_of_season';", "return r.status === 'out_of_season' || r.status === 'no_demand';");
    break;
  // Next week's order is presented as this week's.
  case 'soonisnow':
    mutate("return r.status === 'order_now';", "return r.status === 'order_now' || r.status === 'order_soon';");
    break;
  // The screen stops being a handful of decisions and becomes the plan again.
  case 'everybuy':
    mutate('buy.slice(0, 2)', 'buy.slice(0, 40)');
    break;
  // A quote in a product title is no longer escaped.
  case 'rawquote':
    mutate('value.replace(/\'/g, "\'\'")', 'value');
    break;
  // A cover figure at or below zero is printed as a negative day count.
  case 'negativedays':
    mutate("    if (d <= 0) return 'is out of stock now';\n", '');
    break;
  // A buy row shows its cover without the lead time that makes it a buy.
  case 'coverwithoutlead':
    mutate("if (lead && num(r.days_of_cover) < lead) cover += ' against a ' + fmt(lead) + '-day lead';", '');
    break;
  // The arrival phrase reads the real clock instead of the plan's own as-of
  // date, so "lands tomorrow" becomes "lands today" the moment the calendar
  // catches up -- which is how this suite went red on 2026-12-11.
  case 'clockasof':
    mutate('var today = asOf ||', 'var today = \'\' ||');
    break;
  // A full page of rows is treated as the whole answer.
  case 'fullpageok':
    mutate("if (r.data.length >= 1000) throw new Error('Too many rows to plan from');\n", '');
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
  g.document = { querySelector: () => null };
  vm.createContext(g);
  vm.runInContext(source, g, { filename: MODULE });
  if (!g.SiloDemandPlan) throw new Error('demand-plan.js did not publish window.SiloDemandPlan');
  return g.SiloDemandPlan;
}

const DP = load();

/* ---- the fixture ------------------------------------------------------- */
/* Shaped on what production actually holds (measured 2026-12-09): the risk is
 * concentrated in a few titles, most suggestions rest on one company-wide lead
 * time, and the seasonal nonsense is a Halloween bag ordered in December. */

const title = (over) => Object.assign({
  product_title: 'A TITLE',
  product_type: 'T-Shirt',
  factory_id: 'f1',
  factory_name: 'FACTORY ONE',
  status: 'order_now',
  confidence: 'measured',
  on_hand: 0,
  on_order: 0,
  next_arrival: null,
  weekly_velocity: 70,
  days_of_cover: 0,
  reorder_point: 1000,
  suggested_order_qty: 1000,
  risk_30d: 10000,
  lead_days: 78,
  lead_source: "this factory's receipts",
  lead_basis: 'received',
  has_year_of_history: true,
  arrival_date: '2027-02-26',
  window_start: '2027-01-27',
  window_end: '2027-03-28'
}, over || {});

const variant = (over) => Object.assign({
  variant_sku: 'SKU',
  variant_title: 'YS',
  locations: 20,
  on_hand: 100,
  on_order: 0,
  units_window: 1000,
  daily_velocity: 11,
  velocity_matched: true,
  demand_share_pct: 25,
  days_of_cover: 9,
  suggested_order_qty: 250
}, over || {});

/* The measured size case: 43% of what is on order is YM while YS has 40 days
 * of cover, which is the one suggestion a title row cannot carry. */
const SIZES = [
  variant({ variant_sku: 'YS-1', variant_title: 'YS', on_hand: 801, units_window: 1790, daily_velocity: 20, demand_share_pct: 30, days_of_cover: 40 }),
  variant({ variant_sku: 'YM-1', variant_title: 'YM', on_hand: 90, units_window: 1752, daily_velocity: 19, demand_share_pct: 29, days_of_cover: 5 }),
  variant({ variant_sku: 'YL-1', variant_title: 'YL', on_hand: 158, units_window: 1725, daily_velocity: 19, demand_share_pct: 28, days_of_cover: 8 }),
  variant({ variant_sku: 'YXL-1', variant_title: 'YXL', on_hand: 401, units_window: 793, daily_velocity: 8, demand_share_pct: 13, days_of_cover: 50 })
];

/** A plan as the page holds it. `asOf` is a DEFAULT, not decoration: without
 *  one, arrivalPhrase falls back to the real clock and any fixture naming an
 *  arrival date starts reading "tomorrow", then "today", then "already past"
 *  as the calendar reaches it -- which is how this suite went red on
 *  2026-12-11. Every fixture gets a fixed as-of date unless it names its own. */
function state(over) {
  return Object.assign({
    rows: { buy: [], risk: [], dont: [], arrivals: [] },
    variants: {},
    summary: [],
    asOf: '2026-12-10'
  }, over || {});
}

/* ---- the decisions ----------------------------------------------------- */

console.log('\n── the decisions it makes ──');

r.test('the biggest buy is stated as a quantity, a factory and the money behind it', () => {
  const d = DP.decisionsFor(state({
    rows: {
      buy: [
        title({ product_title: 'BIG', risk_30d: 48000, suggested_order_qty: 3200 }),
        title({ product_title: 'SMALL', risk_30d: 600, suggested_order_qty: 120 })
      ],
      risk: [], dont: [], arrivals: []
    }
  }));
  r.truthy(d.length >= 1, 'at least one decision');
  r.eq(d[0].kind, 'order');
  r.has(d[0].title, 'Order 3,200 BIG');
  r.has(d[0].title, 'FACTORY ONE');
  r.has(d[0].why, '$48k at risk over 30 days');
  r.has(d[0].why, 'nothing on order');
});

r.test('a title with no factory on any past PO says so instead of naming one', () => {
  const d = DP.decisionsFor(state({
    rows: { buy: [title({ factory_id: null, factory_name: null })], risk: [], dont: [], arrivals: [] }
  }));
  r.has(d[0].title, 'no factory on any past PO');
});

r.test('the size mix is a decision of its own, from the SKU rows', () => {
  const s = state({
    rows: { buy: [title({ product_title: 'YOUTH TEE' })], risk: [], dont: [], arrivals: [] }
  });
  s.variants['YOUTH TEE'] = SIZES;
  const d = DP.decisionsFor(s);
  const sizes = d.find((x) => x.kind === 'sizes');
  r.truthy(sizes, 'a size decision');
  r.has(sizes.title, 'YOUTH TEE is coming back in the wrong sizes');
  r.has(sizes.why, 'YM');
  r.has(sizes.why, 'of demand');
  r.has(sizes.why, 'YS');
});

r.test('a title that runs dry before its own PO lands names the arrival', () => {
  const d = DP.decisionsFor(state({
    rows: {
      buy: [],
      risk: [title({ product_title: 'INFLIGHT', status: 'at_risk', days_of_cover: 11, on_order: 600, next_arrival: '2027-01-20', risk_30d: 22000 })],
      dont: [], arrivals: []
    }
  }));
  const risk = d.find((x) => x.kind === 'risk');
  r.truthy(risk, 'a risk decision');
  r.has(risk.title, 'INFLIGHT runs out in 11 days');
  r.has(risk.title, '600 units land 2027-01-20');
});

r.test('a title already out of stock is never "-1 days"', () => {
  const d = DP.decisionsFor(state({
    rows: {
      buy: [],
      risk: [title({ product_title: 'GONE', status: 'at_risk', on_hand: -5, days_of_cover: -1, on_order: 9275, next_arrival: '2026-12-11', risk_30d: 50000 })],
      dont: [], arrivals: []
    },
    asOf: '2026-12-10'
  }));
  const risk = d.find((x) => x.kind === 'risk');
  r.truthy(risk, 'a risk decision');
  r.has(risk.title, 'GONE is out of stock now');
  r.not(risk.title, '-1', 'no negative day count');
  // The day it lands is the day a buyer acts on, so tomorrow says tomorrow.
  r.has(risk.title, '9,275 units land tomorrow');
});

r.test('a buy row with cover left says what makes it a buy', () => {
  const d = DP.decisionsFor(state({
    rows: {
      buy: [title({ product_title: 'COVERED', status: 'order_now', on_hand: 642, days_of_cover: 77, lead_days: 90, weekly_velocity: 58, suggested_order_qty: 605, risk_30d: 31000 })],
      risk: [], dont: [], arrivals: []
    }
  }));
  const order = d.find((x) => x.kind === 'order');
  r.truthy(order, 'an order decision');
  r.has(order.why, '642 on hand, 77 days of cover against a 90-day lead');
});

r.test('the seasonal refusal is one line over every title it covers', () => {
  const d = DP.decisionsFor(state({
    rows: {
      buy: [], risk: [],
      dont: [
        title({ product_title: 'HALLOWEEN BAG', status: 'out_of_season', suggested_order_qty: null, would_have_ordered_qty: 15368, lead_days: 78 }),
        title({ product_title: 'CHRISTMAS TEE', status: 'out_of_season', suggested_order_qty: null, would_have_ordered_qty: 900 })
      ],
      arrivals: []
    }
  }));
  const season = d.find((x) => x.kind === 'season');
  r.truthy(season, 'a seasonal decision');
  r.has(season.title, 'Don’t reorder 2 titles');
  r.has(season.why, '78-day lead time lands 2027-02-26');
  r.has(season.why, 'none sold in that window a year ago');
  r.has(season.why, '16,268 units');
});

console.log('\n── the decisions it refuses to make ──');

r.test('a title with no quantity behind it is not an order decision', () => {
  const d = DP.decisionsFor(state({
    rows: { buy: [title({ suggested_order_qty: null })], risk: [], dont: [], arrivals: [] }
  }));
  r.eq(d.filter((x) => x.kind === 'order').length, 0);
});

r.test('order_soon is not presented as this week’s order', () => {
  const d = DP.decisionsFor(state({
    rows: { buy: [title({ status: 'order_soon' })], risk: [], dont: [], arrivals: [] }
  }));
  r.eq(d.filter((x) => x.kind === 'order').length, 0);
});

r.test('a title not selling at all is never called a seasonal miss', () => {
  const d = DP.decisionsFor(state({
    rows: {
      buy: [], risk: [],
      dont: [title({ product_title: 'DEAD STOCK', status: 'no_demand', on_hand: 4000, suggested_order_qty: null })],
      arrivals: []
    }
  }));
  r.eq(d.filter((x) => x.kind === 'season').length, 0);
});

r.test('a size that is a sliver of demand is not a mix problem', () => {
  const s = state({ rows: { buy: [title({ product_title: 'SPREAD' })], risk: [], dont: [], arrivals: [] } });
  s.variants.SPREAD = [
    variant({ variant_sku: 'A', variant_title: 'S', demand_share_pct: 92, days_of_cover: 60, units_window: 9200 }),
    variant({ variant_sku: 'B', variant_title: 'XXL', demand_share_pct: 8, days_of_cover: 3, units_window: 800 })
  ];
  r.eq(DP.sizeMismatch(s), null);
});

r.test('a title thin in every size is a quantity problem, not a mix problem', () => {
  const s = state({ rows: { buy: [title({ product_title: 'ALL THIN' })], risk: [], dont: [], arrivals: [] } });
  s.variants['ALL THIN'] = [
    variant({ variant_sku: 'A', variant_title: 'S', demand_share_pct: 50, days_of_cover: 4 }),
    variant({ variant_sku: 'B', variant_title: 'M', demand_share_pct: 50, days_of_cover: 6 })
  ];
  r.eq(DP.sizeMismatch(s), null);
});

r.test('a title with one SKU gets no size verdict', () => {
  const s = state({ rows: { buy: [title({ product_title: 'ONE SKU' })], risk: [], dont: [], arrivals: [] } });
  s.variants['ONE SKU'] = [variant({ days_of_cover: 2, demand_share_pct: 100 })];
  r.eq(DP.sizeMismatch(s), null);
});

r.test('a plan of any size still comes out as at most five decisions', () => {
  // 953 titles were flagged on production the day this was built. The screen
  // is two buys, the size mix, the one that runs dry and the seasonal
  // refusal -- never a list that grows with the plan.
  const many = [];
  for (let i = 0; i < 40; i += 1) many.push(title({ product_title: 'T' + i, risk_30d: 90000 - i }));
  const s = state({
    rows: {
      buy: many,
      risk: many.map((t) => Object.assign({}, t, { status: 'at_risk' })),
      dont: many.map((t) => Object.assign({}, t, { status: 'out_of_season' })),
      arrivals: []
    }
  });
  many.forEach((t) => { s.variants[t.product_title] = SIZES; });
  const d = DP.decisionsFor(s);
  r.truthy(d.length <= 5, 'at most five, got ' + d.length);
  r.truthy(d.filter((x) => x.kind === 'order').length <= 2, 'at most two buys');
  r.eq(d.filter((x) => x.kind === 'risk').length, 1);
  r.eq(d.filter((x) => x.kind === 'season').length, 1);
  r.eq(d.filter((x) => x.kind === 'sizes').length, 1);
});

console.log('\n── the weakest input is a note, not a decision ──');

r.test('the lead-time note counts the company median against real receipts', () => {
  const note = DP.leadNoteFor(state({
    rows: {
      buy: [
        title({ lead_source: 'company median', lead_basis: 'planned' }),
        title({ lead_source: 'company median', lead_basis: 'planned' }),
        title({ lead_source: "this title's own receipts", lead_basis: 'received' })
      ],
      risk: [], dont: [], arrivals: []
    }
  }));
  r.has(note, '2 of 3 use the company lead time');
  r.has(note, '1 rest on real receipts');
});

/* ---- the read path ----------------------------------------------------- */

console.log('\n── the read path ──');

r.test('a product title with a quote in it is escaped, not interpolated', () => {
  r.eq(DP._internals.lit("Kid's Tee"), "'Kid''s Tee'");
});

r.test('a control character in a title is refused outright', () => {
  let threw = false;
  try { DP._internals.lit('bad\u0000title'); } catch (e) { threw = true; }
  r.truthy(threw, 'must throw');
});

/** r.test() does not await, so an async body ran as an unhandled promise and
 *  counted as a pass whatever it did -- which is how two mutations of the read
 *  path first went unnoticed. These are awaited explicitly. */
async function atest(name, fn) {
  try { await fn(); r.ok(name, true); }
  catch (err) { r.ok(name, false, (err && err.message) || String(err)); }
}

const READS = [
  () => atest('a full page of rows is refused rather than read as the whole answer', async () => {
    DP._internals.useDb({ rpc: async () => ({ data: new Array(1000).fill({ variant_sku: 'X' }) }) });
    await DP._internals.loadVariants('TITLE');
    // loadVariants swallows its own error by design (a tab that cannot read
    // one title's sizes still shows the title), so the empty result IS the
    // refusal -- and anything else means a truncated page was believed.
    r.eq(DP._internals.state.variants.TITLE, []);
  }),
  () => atest('a short page is read normally', async () => {
    DP._internals.useDb({ rpc: async () => ({ data: [variant(), variant({ variant_sku: 'B' })] }) });
    await DP._internals.loadVariants('TITLE');
    r.eq(DP._internals.state.variants.TITLE.length, 2);
  }),
  () => atest('a variant read is one SELECT, by title, through the report engine', async () => {
    let sent = null;
    DP._internals.useDb({
      rpc: async (fn, args) => { sent = { fn, args }; return { data: [variant()] }; }
    });
    await DP._internals.loadVariants("Kid's Tee");
    r.eq(sent.fn, 'chat_run_readonly_query');
    r.truthy(sent.args.query.includes('from public.demand_plan_variants_v'), 'the variant view');
    r.truthy(sent.args.query.includes("product_title = 'Kid''s Tee'"), 'escaped title, got ' + sent.args.query);
    r.truthy(sent.args.query.includes('limit 200'), 'a bounded read');
  })
];

/* ---- the module and the page it rides on ------------------------------- */

console.log('\n── the module and the page ──');

const js = fs.readFileSync(MODULE, 'utf8');
/* Comments stripped for the "is it absent" checks: the comment explaining that
 * no company name or entity key may appear here necessarily names both, and a
 * guard that fires on its own rationale is a guard nobody keeps. */
const code = js.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const page = fs.readFileSync(PAGE, 'utf8');

r.test('every read goes through the shared report engine', () => {
  const rpcs = [...js.matchAll(/\.rpc\('([a-z_]+)'/g)].map((m) => m[1]);
  r.eq([...new Set(rpcs)].sort(), ['chat_run_readonly_query', 'generate_next_po_name']);
  r.not(js, ".from('demand_plan_v')");
  r.not(js, ".from('demand_plan_variants_v')");
});

r.test('the only writes are the draft PO, the exclusion and the settings row', () => {
  // Both deletes are undos: the exclusion a person puts back, and the header
  // of a PO whose lines could not be written.
  const writes = [...js.matchAll(/\.from\('([a-z_]+)'\)\s*\.(insert|update|upsert|delete)/g)]
    .map((m) => `${m[1]}.${m[2]}`);
  r.eq([...new Set(writes)].sort(), [
    'demand_plan_exclusions.delete',
    'demand_plan_exclusions.insert',
    'demand_plan_settings.upsert',
    'po_headers.delete',
    'po_headers.insert',
    'po_lines.insert'
  ]);
});

r.test('a write stamps the active company read server-side, not a cached one', () => {
  r.has(js, 'ensureActiveCompany');
  r.not(js, 'getActiveCompany');
});

r.test('PO lines are keyed by SKU, which is how the plan splits a quantity', () => {
  r.has(js, 'sku_snapshot: v ? v.variant_sku : null');
});

r.test('no company, entity key or id is named anywhere in the module', () => {
  r.not(code.toLowerCase(), 'baseballism');
  r.not(code, 'entity_key');
  r.eq(code.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g), null);
});

/* The tab is called Buy plan since 20261210060000: the category view is the
 * page and this per-title module is one of its sections. The page still loads
 * and still carries this module; what mounts it moved. */
r.test('the tab is on the inventory page with its module and its styles', () => {
  r.has(page, 'href="demand-plan.css"');
  r.has(page, 'src="demand-plan.js"');
  r.has(page, 'id="tabStock"');
  r.has(page, 'id="tabDemand"');
  r.has(page, '>Buy plan<');
  r.has(page, 'id="stockPane"');
  r.has(page, 'id="demandPane"');
});

r.test('opening the tab by URL does not pay for the stock load', () => {
  r.has(page, 'if (PANES.active() === "stock") await loadAll();');
  // #demand-plan still opens the tab: it was live and bookmarked before the
  // rename, so the page answers to both hashes.
  r.has(page, 'isPlanHash(location.hash)');
  r.has(page, 'h === "#buy-plan" || h === "#demand-plan"');
});

r.test('the plan mounts once, with the page’s own client', () => {
  r.has(page, 'window.SiloBuyPlan.mount({ pane: panes.demand, supabaseClient: SUPABASE })');
  r.has(page, 'demandMounted = true;');
  // This module is now mounted by the category page, into a child of its own.
  r.has(fs.readFileSync(path.join(REPO_ROOT, 'v2', 'buy-plan.js'), 'utf8'),
    'window.SiloDemandPlan.mount');
});

(async () => {
  console.log('\n── the read path, awaited ──');
  for (const read of READS) await read();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})();
