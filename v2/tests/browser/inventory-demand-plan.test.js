/* The per-title view, driven in Chromium on the REAL v2/inventory.html
 * against fixture answers from the real read path.
 *
 * Since 20261210060000 the tab is called Buy plan and the CATEGORY view is the
 * page; this per-title view is its Titles section, mounted into a child of the
 * same pane. So every block below opens the tab and then presses Titles --
 * `titles(page)` -- and nothing else about what it proves has changed.
 *
 * The unit suite proves which decisions the module makes. This one proves the
 * tab is wired to them: that opening it by URL does not pay for the stock
 * walk, that the honesty pills and the variant SKU rows reach the screen, that
 * a selection spanning two factories is refused instead of writing a PO that
 * cannot exist, and that START PO writes a Draft header with one line per SKU
 * and hands over to the PO Builder.
 */
'use strict';

const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

/* ---- mutations: each breaks one guarantee in the served files ---------- */
const MUTATIONS = {
  // The stock walk runs even when the visitor asked for the plan.
  eagerstock: ['/v2/inventory.html',
    'if (PANES.active() === "stock") await loadAll();', 'await loadAll();'],
  // One PO for titles from two different factories.
  anyfactory: ['/v2/demand-plan.js',
    "      note('A purchase order goes to one factory. Select titles from one factory at a time.', 'warn');\n      return;\n",
    ''],
  // Lines keyed by the variant NAME, which one SKU carries several of.
  linebyname: ['/v2/demand-plan.js',
    'sku_snapshot: v ? v.variant_sku : null', 'sku_snapshot: v ? v.variant_title : null'],
  // Where the lead times came from is read on open, for a section nobody
  // has asked for yet.
  eagerleads: ['/v2/demand-plan.js',
    "if (S.tab === 'settings' && S.leads === null) loadLeads();", 'loadLeads();'],
  // A factory name reaches the page as markup.
  rawfactory: ['/v2/demand-plan.js',
    "esc(names.length ? names.join(', ') : 'no factory')",
    "(names.length ? names.join(', ') : 'no factory')"],
  // "Not now" becomes a one-way door.
  noundo: ['/v2/demand-plan.js', "r.status === 'excluded'\n                ?", "false\n                ?"],
  // A rejected line leaves its empty Draft PO behind.
  orphanheader: ['/v2/demand-plan.js',
    "          await S.db.from('po_headers').delete().eq('id', made.data.id);\n", ''],
  // A PO with no factory behind it is refused instead of asking for one.
  nofactoryask: ['/v2/demand-plan.js', '      await askFactory(titles, unknown, ids[0] || null);',
    "      note('These titles have no factory on any past PO.', 'warn');"],
  // A title with no factory counts as a second factory, so a mixed selection
  // is refused as a conflict instead of asking for the missing one.
  missingisconflict: ['/v2/demand-plan.js',
    'if (id) factories[id] = true; else unknown.push(r.product_title);',
    "factories[id || ''] = true; if (!id) unknown.push(r.product_title);"],
  // The lead time stops saying where it came from.
  nobasis: ['/v2/demand-plan.js', "+ basisPill(r) + '</td>'", "+ '' + '</td>'"],
};
const MUT = process.env.DEMAND_PLAN_PAGE_MUTATION || '';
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

const TITLE = {
  product_type: 'T-Shirt', status: 'order_now', confidence: 'measured',
  on_order: 0, on_order_past_due: 0, next_arrival: null, on_hand_retail: 9000,
  reorder_point: 2000, order_by_date: '2026-12-10', arrival_date: '2027-02-26',
  price_per_unit: 28, lead_days: 78, lead_source: "this factory's receipts",
  lead_basis: 'received', has_year_of_history: true, window_units_last_year: 1440,
  window_start: '2027-01-27', window_end: '2027-03-28', days_with_sales: 80,
  last_sold_date: '2026-12-09', excluded_reason: null, not_planned_because: null,
  as_of: '2026-12-10',
};
const row = (over) => Object.assign({}, TITLE, over);

const BUY = [
  row({ product_title: 'YOUTH TEE', factory_id: 'f1', factory_name: 'FACTORY ONE',
        on_hand: 1450, weekly_velocity: 490, days_of_cover: 21,
        suggested_order_qty: 5260, risk_30d: 58000 }),
  row({ product_title: 'MENS CAP', factory_id: 'f1', factory_name: 'FACTORY ONE',
        on_hand: 0, weekly_velocity: 140, days_of_cover: 0,
        suggested_order_qty: 2300, risk_30d: 31000 }),
  // A factory name is a person's own text. This one is markup.
  row({ product_title: 'ODD FACTORY TEE', factory_id: 'f3',
        factory_name: '<img src=x onerror="window.__PWNED__=1">',
        on_hand: 10, weekly_velocity: 20, days_of_cover: 3,
        suggested_order_qty: 300, risk_30d: 1200 }),
  // No past PO names a factory for this one, which is most of the 953.
  row({ product_title: 'NO FACTORY TEE', factory_id: null, factory_name: null,
        on_hand: 0, weekly_velocity: 60, days_of_cover: 0,
        suggested_order_qty: 1290, risk_30d: 800 }),
  row({ product_title: 'NEW HOODIE', factory_id: 'f2', factory_name: 'FACTORY TWO',
        on_hand: 60, weekly_velocity: 70, days_of_cover: 6,
        suggested_order_qty: 900, risk_30d: 12000,
        confidence: 'first year, no window history', has_year_of_history: false,
        lead_source: 'company median', lead_basis: 'planned', lead_days: 78 }),
];
const RISK = [
  row({ product_title: 'INFLIGHT TEE', status: 'at_risk', factory_id: 'f1',
        factory_name: 'FACTORY ONE', on_hand: 140, on_order: 600,
        next_arrival: '2027-01-20', weekly_velocity: 90, days_of_cover: 11,
        suggested_order_qty: 400, risk_30d: 22000 }),
];
const DONT = [
  row({ product_title: 'TAKEN OUT', status: 'excluded', factory_id: 'f1',
        factory_name: 'FACTORY ONE', on_hand: 300, weekly_velocity: 40,
        days_of_cover: 52, suggested_order_qty: null, risk_30d: 4000,
        excluded_reason: 'not now, from the demand plan' }),
  row({ product_title: 'HALLOWEEN BAG', status: 'out_of_season', factory_id: 'f1',
        factory_name: 'FACTORY ONE', on_hand: 800, weekly_velocity: 20,
        days_of_cover: 280, suggested_order_qty: null, would_have_ordered_qty: 15368, risk_30d: 900,
        window_units_last_year: 0 }),
  row({ product_title: 'DEAD STOCK', status: 'no_demand', factory_id: 'f1',
        factory_name: 'FACTORY ONE', on_hand: 4000, weekly_velocity: 0,
        days_of_cover: null, suggested_order_qty: null, risk_30d: null,
        on_hand_retail: 120000 }),
];

/* The measured size case: one SKU per size, YM thin while YS is covered. */
const sizes = {
  'YOUTH TEE': [
    { variant_sku: 'YS-1', variant_title: 'YS', locations: 20, on_hand: 801, on_order: 1175, units_window: 1790, daily_velocity: 20, velocity_matched: true, demand_share_pct: 30, days_of_cover: 40, suggested_order_qty: 1578 },
    { variant_sku: 'YM-1', variant_title: 'YM', locations: 20, on_hand: 90, on_order: 1955, units_window: 1752, daily_velocity: 19, velocity_matched: true, demand_share_pct: 29, days_of_cover: 5, suggested_order_qty: 1525 },
    { variant_sku: 'YL-1', variant_title: 'YL', locations: 20, on_hand: 158, on_order: 1020, units_window: 1725, daily_velocity: 19, velocity_matched: true, demand_share_pct: 28, days_of_cover: 8, suggested_order_qty: 1472 },
    { variant_sku: 'YXL-1', variant_title: 'YXL', locations: 20, on_hand: 401, on_order: 385, units_window: 793, daily_velocity: 8, velocity_matched: true, demand_share_pct: 13, days_of_cover: 50, suggested_order_qty: 685 },
  ],
  'MENS CAP': [
    { variant_sku: 'CAP-OS', variant_title: 'OS', locations: 12, on_hand: 0, on_order: 0, units_window: 1800, daily_velocity: 20, velocity_matched: true, demand_share_pct: 100, days_of_cover: 0, suggested_order_qty: 2300 },
  ],
};

const SUMMARY = [
  { status: 'order_now', n: 938, risk: 1630000, over_threshold: 510, retail: 4000000, as_of: '2026-12-10', arrival_date: '2027-02-26' },
  { status: 'order_soon', n: 72, risk: 42000, over_threshold: 19, retail: 500000, as_of: '2026-12-10', arrival_date: '2027-02-26' },
  { status: 'at_risk', n: 36, risk: 378000, over_threshold: 30, retail: 300000, as_of: '2026-12-10', arrival_date: '2027-02-26' },
  { status: 'no_demand', n: 3912, risk: 0, over_threshold: 0, retail: 3085939, as_of: '2026-12-10', arrival_date: '2027-02-26' },
];

const FIX = {
  summary: SUMMARY, buy: BUY, risk: RISK, dont: DONT, sizes: sizes,
  arrivals: [{ po_name: 'PO-LATE-9', factory_name: 'FACTORY ONE', status: 'In Transit', eta: '2026-11-02', days_late: 38, units: 4200, titles: 7 }],
  leads: [
    { scope: 'factory', scope_key: 'FACTORY ONE', received_pos: 9, planned_pos: 11, received_median_days: 92, planned_median_days: 73 },
    { scope: 'company', scope_key: 'company', received_pos: 41, planned_pos: 60, received_median_days: 92, planned_median_days: 78 },
  ],
  settings: [{ velocity_days: 90, review_days: 30, safety_days: 28, risk_threshold: 500, seasonal_window_days: 30 }],
};

/* One answer per read, chosen by what the query asks for. The fixture is baked
 * into the function's source below, because the tab reads its plan during
 * boot: a fixture handed over afterwards would arrive too late to answer. */
function planRpc(args) {
  const q = String((args && args.query) || '');
  const F = window.__PLAN_FIXTURE__;
  if (q.includes('group by status')) return F.summary;
  if (q.includes('demand_plan_variants_v')) {
    const m = /product_title = '([^']*)'/.exec(q);
    return (F.sizes[m ? m[1] : ''] || []);
  }
  if (q.includes('demand_lead_time_v')) return F.leads;
  if (q.includes('velocity_days, review_days')) return F.settings;
  if (q.includes('po_headers h')) return F.arrivals;
  if (q.includes("status = 'at_risk'")) return F.risk;
  if (q.includes('out_of_season')) return F.dont;
  if (q.includes("status in ('order_now','order_soon')")) return F.buy;
  return [];
}
const planRpcSrc = String(planRpc).replace('window.__PLAN_FIXTURE__', JSON.stringify(FIX));

const r = createReporter('inventory-demand-plan');

/* The Buy plan page's Titles section, which is where this view now lives. Its
 * own strip is data-bptab; the per-title strip inside it is data-tab. */
const titles = async (page) => {
  await page.waitForFunction(() => !!document.querySelector('#demandPane [data-bptab="titles"]'),
    null, { timeout: 15000 });
  await page.click('#demandPane [data-bptab="titles"]');
  await page.waitForFunction(() => !!document.querySelector('#demandPane .dp-tabs'),
    null, { timeout: 15000 });
};

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 980 }, transform });
  // Straight to the plan by URL, which is the path a bookmark or a link takes.
  const page = await suite.open('/v2/inventory.html#demand-plan', {
    inventory_workboard_v: [],
    product_tags: [],
    products_master: [
      { id: 'p1', sku: 'YS-1', product_type: 'T-Shirt', product_title: 'YOUTH TEE', variant_title: 'YS', upc: '1', barcode: '1', msrp: 28, unit_cost: 6 },
      { id: 'p2', sku: 'YM-1', product_type: 'T-Shirt', product_title: 'YOUTH TEE', variant_title: 'YM', upc: '2', barcode: '2', msrp: 28, unit_cost: 6 },
      { id: 'p3', sku: 'YL-1', product_type: 'T-Shirt', product_title: 'YOUTH TEE', variant_title: 'YL', upc: '3', barcode: '3', msrp: 28, unit_cost: 6 },
      { id: 'p4', sku: 'YXL-1', product_type: 'T-Shirt', product_title: 'YOUTH TEE', variant_title: 'YXL', upc: '4', barcode: '4', msrp: 28, unit_cost: 6 },
      { id: 'p5', sku: 'CAP-OS', product_type: 'Cap', product_title: 'MENS CAP', variant_title: 'OS', upc: '5', barcode: '5', msrp: 32, unit_cost: 7 },
    ],
  }, {
    rpc: {
      chat_run_readonly_query: planRpcSrc,
      generate_next_po_name: () => 'PO-FIXTURE-001',
    },
    ready: () => !!document.querySelector('#demandPane [data-bptab="titles"]'),
  });
  await titles(page);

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
  r.ok('the stock load never started', statusLine === '\u2014', JSON.stringify(statusLine));
  r.ok('the plan was read through the report engine',
    tables.includes('rpc:chat_run_readonly_query'), JSON.stringify(tables));
  r.ok('and never as a direct table read',
    !tables.some((t) => /^(demand_plan_v|demand_plan_variants_v|demand_lead_time_v)$/.test(t)),
    JSON.stringify(tables));

  /* ---- 2. three numbers and a handful of decisions --------------------- */
  console.log('\n── the shape of the screen ──');
  // Scoped to this view's own band: the category page it sits inside has a
  // KPI band of its own in the same pane.
  const kpis = await page.$$eval('#demandPane .dp-kpis .bcn-kpi', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
  r.ok('there are three KPIs, not a wall', kpis.length === 3, JSON.stringify(kpis));
  r.ok('the first is the money to buy', /\$1\.63M/.test(kpis[0]), kpis[0]);
  r.ok('it says how many titles are over the threshold', /510 titles/.test(kpis[0]), kpis[0]);
  r.ok('the dead stock is retail value', /\$3\.09M/.test(kpis[2]), kpis[2]);

  const decisions = await page.$$eval('#demandPane .dp-dec', (els) => els.map((e) => ({
    title: e.querySelector('.dp-dec-t').textContent.trim(),
    why: e.querySelector('.dp-dec-w').textContent.trim(),
    acts: [...e.querySelectorAll('button')].map((b) => b.textContent.trim()),
  })));
  r.ok('there are at most five decisions', decisions.length <= 5, JSON.stringify(decisions.map((d) => d.title)));
  r.ok('the biggest buy leads', /Order 5,260 YOUTH TEE from FACTORY ONE/.test(decisions[0].title), decisions[0].title);
  r.ok('it carries its reason in data terms', /490\/wk/.test(decisions[0].why) && /\$58k at risk/.test(decisions[0].why), decisions[0].why);
  r.ok('it offers one primary action', decisions[0].acts.includes('START PO'), JSON.stringify(decisions[0].acts));
  r.ok('the size mix is its own decision',
    decisions.some((d) => /wrong sizes/.test(d.title) && /YM/.test(d.why)),
    JSON.stringify(decisions.map((d) => d.title + ' :: ' + d.why)));
  r.ok('the seasonal refusal is there',
    decisions.some((d) => /Don.t reorder HALLOWEEN BAG/.test(d.title)),
    JSON.stringify(decisions.map((d) => d.title)));
  r.ok('the title that is simply not selling is not called seasonal',
    !decisions.some((d) => /DEAD STOCK/.test(d.title)),
    JSON.stringify(decisions.map((d) => d.title)));

  /* ---- 3. the table says where its lead time came from ----------------- */
  console.log('\n── the buy list ──');
  const groups = await page.$$eval('#demandPane .dp-group', (els) => els.map((e) => e.textContent.trim()));
  r.ok('rows are grouped by factory', groups.some((g) => /FACTORY ONE/.test(g)) && groups.some((g) => /FACTORY TWO/.test(g)), JSON.stringify(groups));

  const pills = await page.$$eval('#demandPane .dp-pill', (els) => els.map((e) => e.textContent.trim()));
  r.ok('a measured lead time names its source',
    pills.some((p) => /this factory's receipts · 78d/.test(p)), JSON.stringify(pills));
  r.ok('a first-year title says it has no window history',
    pills.some((p) => /first year · no window history/.test(p)), JSON.stringify(pills));

  const note = await page.$eval('#demandPane .dp-foot-note', (e) => e.textContent.trim());
  r.ok('the weakest input is a quiet note', /use the company lead time/.test(note), note);

  /* ---- 4. a title opens into its SKUs ---------------------------------- */
  console.log('\n── title, then variant SKUs ──');
  await page.click('#demandPane .dp-row .dp-title');
  await page.waitForFunction(() => !!document.querySelector('#demandPane .dp-varrow'), null, { timeout: 10000 });
  const vars = await page.$$eval('#demandPane .dp-varrow', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
  r.ok('the four sizes are on screen', vars.length === 4, JSON.stringify(vars));
  r.ok('each carries its share of demand', vars.every((v) => /% of demand/.test(v)), JSON.stringify(vars));
  r.ok('the thin size shows its cover', vars.some((v) => /YM/.test(v) && /5d/.test(v)), JSON.stringify(vars));

  /* ---- 4b. a factory name is text, not markup -------------------------- */
  console.log('\n── a factory name is somebody\u2019s own text ──');
  await page.evaluate(() => {
    const c = document.querySelector('#demandPane [data-pick="ODD FACTORY TEE"]');
    c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(150);
  const oddFoot = await page.$eval('#demandPane .dp-foot-note', (e) => e.textContent.trim());
  r.ok('the name is shown literally', /<img src=x onerror=/.test(oddFoot), oddFoot);
  r.ok('and nothing it contains ran',
    await page.evaluate(() => !window.__PWNED__ && !document.querySelector('#demandPane img')));
  await page.evaluate(() => {
    const c = document.querySelector('#demandPane [data-pick="ODD FACTORY TEE"]');
    c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(100);

  /* ---- 5. a PO cannot span two factories ------------------------------- */
  console.log('\n── a purchase order goes to one factory ──');
  await page.evaluate(() => {
    document.querySelectorAll('#demandPane [data-pick]').forEach((c) => {
      const t = c.getAttribute('data-pick');
      if (t === 'YOUTH TEE' || t === 'NEW HOODIE') { c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); }
    });
  });
  await page.waitForTimeout(100);
  await page.evaluate(() => { window.__QUERIES__.length = 0; });
  await page.click('#demandPane [data-startsel]');
  await page.waitForTimeout(300);
  const refusal = await page.$eval('#demandPane #dpStatus', (e) => e.textContent.trim()).catch(() => '');
  const wrote = await page.evaluate(() => window.__QUERIES__.filter((q) => q._op === 'insert').map((q) => q.table));
  r.ok('it says a PO goes to one factory', /one factory/.test(refusal), refusal);
  r.ok('and writes nothing', wrote.length === 0, JSON.stringify(wrote));

  /* ---- 6. START PO writes a draft and hands over ----------------------- */
  console.log('\n── START PO ──');
  await page.evaluate(() => {
    document.querySelectorAll('#demandPane [data-pick]').forEach((c) => {
      const t = c.getAttribute('data-pick');
      const want = t === 'YOUTH TEE' || t === 'MENS CAP';
      if (c.checked !== want) { c.checked = want; c.dispatchEvent(new Event('change', { bubbles: true })); }
    });
  });
  await page.waitForTimeout(100);
  const foot = await page.$eval('#demandPane .dp-foot-note', (e) => e.textContent.trim());
  r.ok('the footer counts the selection in units', /2 selected/.test(foot) && /7,560 units/.test(foot), foot);

  // Writes are mirrored into sessionStorage, which survives the handover to
  // the PO Builder; window.__QUERIES__ does not.
  await page.evaluate(() => {
    const push = window.__QUERIES__.push.bind(window.__QUERIES__);
    const seen = [];
    window.__QUERIES__.push = (q) => {
      try { seen.push(JSON.parse(JSON.stringify(q))); sessionStorage.setItem('__writes__', JSON.stringify(seen)); } catch (e) { /* circular */ }
      return push(q);
    };
  });
  await page.click('#demandPane [data-startsel]');
  await page.waitForURL(/po-builder\.html\?po_id=/, { timeout: 15000 });
  r.ok('it hands over to the PO Builder with the new PO', /po_id=fixture-inserted-id/.test(page.url()), page.url());

  const writes = JSON.parse(await page.evaluate(() => sessionStorage.getItem('__writes__') || '[]'));
  const header = writes.find((q) => q.table === 'po_headers' && q._op === 'insert');
  const lines = writes.find((q) => q.table === 'po_lines' && q._op === 'insert');
  r.ok('the header is a Draft on one factory', !!header && header.rows.status === 'Draft' && header.rows.factory_id === 'f1', JSON.stringify(header && header.rows));
  r.ok('it carries the generated PO name', !!header && header.rows.po_name === 'PO-FIXTURE-001', JSON.stringify(header && header.rows));
  r.ok('every line is a SKU, not a size name',
    !!lines && lines.rows.length === 5 && lines.rows.every((l) => /-1$|CAP-OS/.test(l.sku_snapshot)),
    JSON.stringify(lines && lines.rows.map((l) => l.sku_snapshot)));
  r.ok('the quantities are the per-SKU split',
    !!lines && lines.rows.reduce((t, l) => t + l.qty, 0) === 7560,
    JSON.stringify(lines && lines.rows.map((l) => l.qty)));
  r.ok('each line carries its catalog product and cost',
    !!lines && lines.rows.every((l) => l.product_master_id && l.unit_cost > 0),
    JSON.stringify(lines && lines.rows.map((l) => [l.product_master_id, l.unit_cost])));

  /* ---- 7. the Stock tab still works, and loads on demand --------------- */
  console.log('\n── back to Stock ──');
  const page2 = await suite.open('/v2/inventory.html', {
    inventory_workboard_v: [
      { id: 1, product_title: 'YOUTH TEE', product_type: 'T-Shirt', variant_sku: 'YS-1', variant_title: 'YS', location_name: 'HQ', avail_qty: 801, sold_30: 500, company_entity_id: 'test-company', snapshot_at: '2026-12-10T00:00:00Z' },
    ],
    product_tags: [],
    factories: [
      { id: 'f1', factory_name: 'FACTORY ONE', short_code: 'F1', company_entity_id: 'test-company' },
      { id: 'f9', factory_name: 'KCM TAR', short_code: 'KCM', company_entity_id: 'test-company' },
    ],
  }, { rpc: { chat_run_readonly_query: planRpcSrc, generate_next_po_name: () => 'PO-FIXTURE-002' },
       ready: () => !!document.getElementById('tabDemand') });
  await page2.waitForFunction(() => document.querySelectorAll('#tbody tr').length > 0, null, { timeout: 20000 });
  r.ok('the stock table is what a plain visit shows', !(await page2.$eval('#stockPane', (el) => el.hidden)));
  await page2.click('#tabDemand');
  await page2.waitForFunction(() => !!document.querySelector('#demandPane [data-bptab="titles"]'), null, { timeout: 15000 });
  r.ok('and the plan opens from the tab', !(await page2.$eval('#demandPane', (el) => el.hidden)));
  await titles(page2);
  await page2.click('#tabStock');
  await page2.waitForTimeout(150);
  r.ok('Stock comes back', !(await page2.$eval('#stockPane', (el) => el.hidden)));
  r.ok('the hash follows the tab', /#(buy|demand)-plan/.test(await page2.evaluate(() => location.hash)) === false,
    await page2.evaluate(() => location.hash));

  /* ---- 8. the other sections ------------------------------------------- */
  console.log('\n── the other sections ──');
  await page2.click('#tabDemand');
  await page2.waitForTimeout(200);
  await titles(page2);
  await page2.click('#demandPane [data-tab="dont"]');
  await page2.waitForTimeout(150);
  const whys = await page2.$$eval('#demandPane .dp-why', (els) => els.map((e) => e.textContent.trim()));
  r.ok('the don’t-buy rows say why in the plan’s own terms',
    whys.some((w) => /sold nothing between/.test(w)) && whys.some((w) => /no sale in the last 90 days/.test(w)),
    JSON.stringify(whys));

  r.ok('the settings came from their own table, not from the plan',
    await page2.evaluate(() => window.__QUERIES__.some((q) => q.args
      && /from public\.demand_plan_settings/.test(String(q.args.query)))));

  console.log('\n── \u201cnot now\u201d is not a one-way door ──');
  await page2.click('#demandPane [data-tab="dont"]');
  await page2.waitForTimeout(150);
  const undo = await page2.$('#demandPane [data-include="TAKEN OUT"]');
  r.ok('an excluded title carries the press that puts it back', !!undo);
  await page2.evaluate(() => { window.__QUERIES__.length = 0; });
  await page2.click('#demandPane [data-include="TAKEN OUT"]');
  await page2.waitForTimeout(400);
  const deletes = await page2.evaluate(() => window.__QUERIES__
    .filter((q) => q._op === 'delete').map((q) => ({ t: q.table, f: q.filters })));
  r.ok('and the press deletes its exclusion row',
    deletes.length === 1 && deletes[0].t === 'demand_plan_exclusions', JSON.stringify(deletes));
  r.ok('scoped to the title and the workspace',
    JSON.stringify(deletes[0].f || []).includes('TAKEN OUT')
    && JSON.stringify(deletes[0].f || []).includes('company_entity_id'),
    JSON.stringify(deletes[0].f));

  console.log('\n── a PO that cannot be written is not left half-made ──');
  await page2.click('#demandPane [data-tab="buy"]');
  await page2.waitForTimeout(150);
  await page2.evaluate(() => {
    window.__FAIL_WRITES__ = [{ table: 'po_lines', code: '23502', message: 'injected line failure' }];
    const c = document.querySelector('#demandPane [data-pick="MENS CAP"]');
    c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page2.waitForTimeout(150);
  await page2.evaluate(() => { window.__QUERIES__.length = 0; });
  await page2.click('#demandPane [data-startsel]');
  await page2.waitForTimeout(600);
  const after = await page2.evaluate(() => window.__QUERIES__
    .filter((q) => q._op === 'insert' || q._op === 'delete')
    .map((q) => q.table + '.' + q._op));
  r.ok('the header it had already written is taken back',
    after.includes('po_headers.insert') && after.includes('po_headers.delete'), JSON.stringify(after));
  r.ok('it stays on the plan and says what failed',
    /Could not start the PO/.test(await page2.$eval('#demandPane #dpStatus', (e) => e.textContent).catch(() => ''))
    && !/po-builder/.test(page2.url()), page2.url());
  await page2.evaluate(() => {
    window.__FAIL_WRITES__ = [];
    const c = document.querySelector('#demandPane [data-pick="MENS CAP"]');
    if (c) { c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true })); }
  });
  await page2.waitForTimeout(100);

  const leadsBefore = await page2.evaluate(() => window.__QUERIES__
    .filter((q) => q.args && /demand_lead_time_v/.test(String(q.args.query))).length);
  r.ok('where the lead times came from is not read until it is asked for',
    leadsBefore === 0, String(leadsBefore));
  await page2.click('#demandPane [data-tab="settings"]');
  await page2.waitForTimeout(400);
  const leadsAfter = await page2.evaluate(() => window.__QUERIES__
    .filter((q) => q.args && /demand_lead_time_v/.test(String(q.args.query))).length);
  r.ok('opening Settings reads it once', leadsAfter === 1, String(leadsAfter));
  await page2.fill('#demandPane [data-setting="risk_threshold"]', '2500');
  await page2.evaluate(() => { window.__QUERIES__.length = 0; });
  await page2.click('#demandPane [data-savesettings]');
  await page2.waitForTimeout(400);
  const saved = await page2.evaluate(() => window.__QUERIES__.filter((q) => q._op === 'upsert').map((q) => ({ t: q.table, rows: q.rows })));
  r.ok('the settings are a per-workspace row, not a constant',
    saved.length === 1 && saved[0].t === 'demand_plan_settings' && Number(saved[0].rows.risk_threshold) === 2500,
    JSON.stringify(saved));

  /* ---- 9. a PO for a title no past PO gives a factory for -------------- */
  console.log('\n── a buy with no factory asks for one ──');
  await page2.click('#demandPane [data-tab="buy"]');
  await page2.waitForTimeout(150);
  await page2.evaluate(() => {
    document.querySelectorAll('#demandPane [data-pick]').forEach((c) => {
      const want = c.getAttribute('data-pick') === 'NO FACTORY TEE';
      if (c.checked !== want) { c.checked = want; c.dispatchEvent(new Event('change', { bubbles: true })); }
    });
  });
  await page2.waitForTimeout(100);
  await page2.evaluate(() => { window.__QUERIES__.length = 0; });
  await page2.click('#demandPane [data-startsel]');
  await page2.waitForTimeout(500);
  const picker = await page2.$('#demandPane .dp-pickfac');
  r.ok('it asks for a factory instead of refusing', !!picker);
  const opts = await page2.$$eval('#demandPane [data-factorysel] option', (els) => els.map((e) => e.textContent.trim()));
  r.ok('the workspace’s own factories are offered', opts.some((o) => /KCM TAR/.test(o)), JSON.stringify(opts));
  const wroteNone = await page2.evaluate(() => window.__QUERIES__.filter((q) => q._op === 'insert').map((q) => q.table));
  r.ok('and nothing is written before the pick', wroteNone.length === 0, JSON.stringify(wroteNone));
  r.ok('the factory list is the workspace’s, scoped by company',
    await page2.evaluate(() => window.__QUERIES__.some((q) => q.table === 'factories'
      && JSON.stringify(q.filters || []).includes('company_entity_id'))));

  // One known factory and one title with no factory is the ordinary mixed
  // case, not two conflicting factories: it asks, and offers the known one.
  await page2.evaluate(() => {
    document.querySelectorAll('#demandPane [data-pick]').forEach((c) => {
      const t = c.getAttribute('data-pick');
      const want = t === 'NO FACTORY TEE' || t === 'YOUTH TEE';
      if (c.checked !== want) { c.checked = want; c.dispatchEvent(new Event('change', { bubbles: true })); }
    });
  });
  await page2.waitForTimeout(100);
  await page2.click('#demandPane [data-startsel]');
  await page2.waitForTimeout(400);
  const mixedRefusal = await page2.$eval('#demandPane #dpStatus', (e) => e.textContent.trim()).catch(() => '');
  r.ok('a missing factory is not refused as a second one', !/one factory/.test(mixedRefusal), mixedRefusal);
  const mixedBar = await page2.$('#demandPane .dp-pickfac');
  r.ok('it asks for the missing factory instead', !!mixedBar);
  r.ok('the sentence names only the title that has none',
    /NO FACTORY TEE has no factory/.test(await page2.$eval('#demandPane .dp-pickfac-b span', (e) => e.textContent)),
    await page2.$eval('#demandPane .dp-pickfac-b span', (e) => e.textContent));
  r.ok('the factory the rest of the selection already uses is offered first',
    await page2.$eval('#demandPane [data-factorysel]', (e) => e.value) === 'f1');

  await page2.click('#demandPane [data-factorycancel]');
  await page2.waitForTimeout(150);
  await page2.evaluate(() => {
    document.querySelectorAll('#demandPane [data-pick]').forEach((c) => {
      const want = c.getAttribute('data-pick') === 'NO FACTORY TEE';
      if (c.checked !== want) { c.checked = want; c.dispatchEvent(new Event('change', { bubbles: true })); }
    });
  });
  await page2.waitForTimeout(100);
  await page2.click('#demandPane [data-startsel]');
  await page2.waitForTimeout(400);

  // Pressing with nothing picked writes nothing: the page asks again.
  await page2.evaluate(() => { window.__QUERIES__.length = 0; });
  await page2.click('#demandPane [data-factorygo]');
  await page2.waitForTimeout(300);
  const blank = await page2.evaluate(() => window.__QUERIES__.filter((q) => q._op === 'insert').length);
  r.ok('an empty pick writes nothing', blank === 0, String(blank));

  await page2.selectOption('#demandPane [data-factorysel]', 'f9');
  await page2.evaluate(() => {
    const push = window.__QUERIES__.push.bind(window.__QUERIES__);
    const seen = [];
    window.__QUERIES__.push = (q) => {
      try { seen.push(JSON.parse(JSON.stringify(q))); sessionStorage.setItem('__writes2__', JSON.stringify(seen)); } catch (e) { /* circular */ }
      return push(q);
    };
  });
  await page2.click('#demandPane [data-factorygo]');
  await page2.waitForURL(/po-builder\.html\?po_id=/, { timeout: 15000 });
  const w2 = JSON.parse(await page2.evaluate(() => sessionStorage.getItem('__writes2__') || '[]'));
  const h2 = w2.find((q) => q.table === 'po_headers' && q._op === 'insert');
  r.ok('the PO is written against the factory the person picked',
    !!h2 && h2.rows.factory_id === 'f9', JSON.stringify(h2 && h2.rows));

  await page.close();
  await page2.close();
  await suite.close();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
