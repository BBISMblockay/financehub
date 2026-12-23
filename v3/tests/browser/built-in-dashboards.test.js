/* SILO's five built-in dashboards as the migration defines them, on the real
 * page: what a person sees, what a click opens, and what is not there when a
 * source was never connected.
 *
 * The tiles and labels are READ FROM the migration, so a board edited there is
 * the board tested here.
 *
 * V3_SHOT_DIR writes the screenshots used to compare the page with its mockup. */
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const { startSuite, PERSIST_FAKE_DB, REPO_ROOT } = require('../lib/harness');

const SHOTS = process.env.V3_SHOT_DIR;
const MIGRATION = fs.readFileSync(path.join(REPO_ROOT, 'supabase/migrations/20261223090000_built_in_dashboards_rebuilt.sql'), 'utf8');

const text = (s) => (s === 'null' ? null : s.slice(1, -1).replace(/''/g, "'"));
const STR = "'(?:[^']|'')*'";
const BOARDS = [...MIGRATION.matchAll(new RegExp(`^\\('([0-9a-f-]{36})', null, null, (${STR}), (${STR}), 'company', (${STR})::jsonb, 'system'\\)`, 'gm'))]
  .map((m) => ({ id: m[1], name: text(m[2]), description: text(m[3]), filter_state: JSON.parse(text(m[4])) }));
const TILES = [...MIGRATION.matchAll(new RegExp(`^\\('([0-9a-f-]{36})', '([0-9a-f-]{36})', null, null, (null|${STR}), (\\d), (${STR}), '(\\w+)', (${STR})::jsonb, (${STR})::jsonb, (\\d+)\\)`, 'gm'))]
  .map((m) => ({ id: m[1], dashboard_id: m[2], report_id: text(m[3]), query_index: Number(m[4]), title: text(m[5]), visual_type: m[6], visual_config: JSON.parse(text(m[7])), layout: JSON.parse(text(m[8])), sort_order: Number(m[9]) }));
const REPORTS = [...MIGRATION.matchAll(/^\('([0-9a-f-]{36})', null, null, ('(?:[^']|'')*'), [\s\S]*?array\[\n([\s\S]*?)\n\],\n\$j\$(.*)\$j\$::jsonb,\n\$j\$(.*)\$j\$::jsonb, 'system'/gm)]
  .map((m) => ({ id: m[1], title: text(m[2]), queries: [...m[3].matchAll(/\$q\$([\s\S]*?)\$q\$/g)].map((x) => x[1]), parameters: JSON.parse(m[4]), columns_metadata: JSON.parse(m[5]) }));
assert.equal(BOARDS.length, 5); assert.equal(REPORTS.length, 5); assert.ok(TILES.length > 45);

const board = (name) => BOARDS.find((b) => b.name === name);
const on = (name) => TILES.filter((t) => t.dashboard_id === board(name).id);
const rows = (columns, list) => list.map((r) => Object.fromEntries(columns.split(' ').map((c, i) => [c, r[i] === undefined ? null : r[i]])));

// ── Rows shaped like a real company's ──────────────────────────────────────
const DAYS = Array.from({ length: 28 }, (_, i) => new Date(Date.UTC(2026, 10, 24 + i)).toISOString().slice(0, 10));
const wave = (i) => [150, 170, 210, 610, 420, 300, 560, 180, 120, 110, 105, 100, 130, 125, 100, 95, 98, 105, 120, 140, 118, 102, 96, 90, 84, 80, 72, 66][i] * 1000;
const LINE = DAYS.map((day_date, i) => ({ day_date, net_sales: wave(i), net_sales_ly: Math.round(wave((i + 1) % 28) * 1.1) }));
const SELLERS = rows('product_title product_type net_sales units_sold units_on_hand', [
  ['Baseballism Flag Man 1 Turf Trainer - Dirt and Sky Limited', 'Shoes', 108759, 903, 471], ['Doubles and Bubbles Diamond Air Mesh Shorts - Youth', 'Youth Shorts', 87348, 4207, -40],
  ['Fishing Club Angler Camo Shorts - Youth', 'Youth Shorts', 86571, 3589, 363], ['Bubbles and Doubles T-Shirt - Youth', 'Youth', 52354, 4210, 1216],
  ['Duck Camo Shorts - Youth', 'Youth Shorts', 50147, 1753, 226], ['Pitchers That Paint Shorts - Youth', 'Youth Shorts', 45170, 1716, 2249], ['Gone Hittin’ Lure Shorts - Youth', 'Youth Shorts', 41000, 1500, 154], ['Taylor Glove Leather Backpack', 'Bags', 39000, 97, 0]]);
const NEXT = rows('po_name factory_name arrives units cost', [
  ['Incotexco-485', 'Incotexco (Acrilan Colombia T-Shirts)', '2026-12-24', 3570, 23637], ['Incotexco-497', 'Incotexco (Acrilan Colombia T-Shirts)', '2026-12-24', 1495, 1000], ['KCMTar-60', 'KCM Tar', '2026-12-25', 15300, 124172],
  ['ArtiGifts-58', 'ArtiGifts Premium Co., Ltd. (Pins)', '2026-12-25', 4100, 3060], ['ArtiGifts-56', 'ArtiGifts Premium Co., Ltd. (Pins)', '2026-12-25', 2400, 2073], ['Incotexco-496', 'Incotexco (Acrilan Colombia T-Shirts)', '2026-12-25', 875, null], ['ShaoxingTianyun-120', 'Shaoxing Tianyun Garment-Making Co.,Ltd', '2026-12-31', 545, 1908], ['MasterCap-103', 'MasterCap', '2027-01-01', 3555, 17522]]);
const [OV, SA, MK, ST, PO] = REPORTS.map((r) => r.id);
const RESULTS = {
  [OV]: [rows('net_sales net_sales_ly orders orders_ly average_order average_order_ly', [[4407852.63, 4881293.05, 59337, 58440, 74.28, 83.53]]), LINE,
    rows('headline detail figure board_id', [
      ['91 orders are late', '148,900 units, oldest 173 days', '$1,140,034', board('Purchasing').id], ['41 best sellers have nothing on order', 'They sell out before a reorder can land', '$114,448 a week', board('Inventory').id],
      ['Site conversion is down', '2.97% now, 4.26% last year', '-1.29 pts', board('Marketing').id], ['Ads return less', '$3.33 online sales per ad dollar, $4.80 last year', '-31%', board('Marketing').id],
      ['125,032 units sold nothing in 90 days', '1,059 products', '', board('Inventory').id]]), SELLERS, NEXT],
  [SA]: [rows('gross_sales gross_sales_ly discounts discounts_ly refunds refunds_ly net_sales net_sales_ly discount_share refund_share', [[5017553, 5532000, 479900, 492000, 129800, 160400, 4407852.63, 4881293.05, '9.6% of gross, 8.9% last year', '2.6% of gross, 2.9% last year']]),
    rows('orders orders_ly', [[59337, 58440]]), LINE, rows('step amount', [['Gross', 5017553], ['Discounts', -479900], ['Refunds', -129800], ['Net', 4407852.63]]),
    rows('store net_sales net_sales_ly change_pct', [['Scottsdale', 42222, 41382, 0.02], ['Ontario', 31975, 61153, -0.477], ['Mission Viejo', 22868, 36064, -0.366], ['Texas', 19121, 24263, -0.212], ['Atlanta', 18106, 17273, 0.048], ['Allen', 9837, 17780, -0.447], ['Field of Dreams', 7337, 4494, 0.633]]),
    rows('channel orders order_value average_order', [['Online Store', 43890, 4011178, 91.39], ['Retail (POS)', 2811, 158045, 56.22], ['Shop App', 1375, 89756, 65.28], ['Amazon', 2597, 85893, 33.07], ['TikTok Shop', 4770, 60540, 12.69], ['AfterSell Upsell', 1629, 45064, 27.66], ['Faire (Wholesale)', 128, 35522, 277.52], ['Draft Orders', 1534, 33384, 21.76]]), SELLERS],
  [MK]: [rows('ad_spend ad_spend_ly online_net_sales online_net_sales_ly sales_per_ad_dollar sales_per_ad_dollar_ly', [[1276749, 969900, 4250748, 4652160, 3.33, 4.8]]),
    rows('sessions sessions_ly site_conversion site_conversion_ly', [[1540362, 1185366, 0.02966, 0.04259]]), DAYS.map((day_date, i) => ({ day_date, ad_spend: 45000, online_net_sales: wave(i), sales_per_ad_dollar: Math.round(wave(i) / 450) / 100 })),
    rows('platform spend spend_before credited ad_return', [['Meta', 897266, 659193, 3316918, 3.7], ['Google', 174277, 97266, 690630, 3.96], ['TikTok', 134976, 36505, 748974, 5.55], ['Snapchat', 61848, null, 399712, 6.46], ['Amazon', 8382, 3011, 49843, 5.95]]),
    rows('product_title spend credited ad_return units_on_hand weeks_left units_on_order arrives', [
      ['Bubbles and Doubles Shorts - Youth', 16223, 70584, 4.35, 2053, 9.4, null, null], ['Full-Time Dad T-Shirt - Black', 14675, 40754, 2.78, 376, 2.9, 2950, '2027-03-19'], ['Your Favorite Player - Griffey', 11535, 30204, 2.62, 3708, 30.6, null, null], ['Hercules', 10647, 51816, 4.87, 767, 12.5, 600, '2027-02-05'],
      ['Gone Hittin’ T-Shirt', 10057, 28873, 2.87, 1478, 11, null, null], ['Beast - Youth Royal', 9466, 43748, 4.62, 1222, 9.1, 1540, '2026-12-24'], ['Your Favorite Player Hoodie - Griffey', 8352, 22398, 2.68, 502, 7.7, null, null], ['Duck Camo Shorts - Youth', 6100, 38000, 6.23, 226, 1.1, null, null]])],
  [ST]: [rows('units_on_hand running_short running_short_note units_not_selling units_not_selling_note', [[487568, 77, 'of 100 best sellers, 41 with nothing on order', 125032, '1,059 products, no sale in 90 days']]),
    rows('product_title weekly_sales units_on_hand weeks_left units_on_order arrives lead_weeks', [
      ['Baseballism Flag Man 1 Turf Trainer - Dirt and Sky Limited', 16838.86, 471, 3, null, null, 11], ['Taylor Glove Leather Backpack', 9457.72, 0, 0, 200, null, 11], ['Youth Mystery Pack (Limited Supply)', 8333, 0, 0, null, null, 11], ['Alison Tote Bag and Clutch Bag', 7680.76, 61, 0.9, 250, null, 11],
      ['Gone Hittin’ AeroFleece Short Sleeve Hoodie - Youth', 6527.29, 16, 0.1, 400, null, 11], ['Gone Hittin’ Lure Diamond Air Mesh Shorts - Youth', 6386.81, 154, 1, null, null, 11], ['Doubles and Bubbles Diamond Air Mesh Shorts - Youth', 6005.53, 0, 0, 2488, '2027-02-17', 11], ['Mathewson Glove Leather Messenger Bag - Pine Tar Brown', 5232.72, 21, 0.5, 150, null, 11]]),
    rows('product_title product_type units_on_hand units_90d', [['Flag Man Crest Drawstring Bag', 'Draw String Bag', 74161, 762], ['Omaha Drawstring Bag', 'Draw String Bag', 14000, 0], ['Flagman Poster Tube', 'Packaging', 9227, 0], ['FM Navy Draw String Gift Bag', 'Draw String Bag', 5000, 0], ['Operation Play Catch 2023 - Baseball Giveaway', 'Giveaway', 4694, 0], ['Coop Team Tour Pin 2026', 'Pin', 4005, 0], ['Is This Heaven (Black) - Pin', 'Pin', 3120, 64]]),
    rows('product_type weekly_units units_on_hand units_on_order weeks_on_hand weeks_with_incoming', [['Youth', 6216, 57086, 89863, 9.2, 23.6], ['T-Shirts', 4773, 72122, 43221, 15.1, 24.2], ['Youth Shorts', 3798, 46264, 62377, 12.2, 28.6], ['Cap', 1961, 41503, 36340, 21.2, 39.7], ['Youth Sweatshirt', 1080, 9135, 26357, 8.5, 32.9], ['Shorts', 848, 21540, 10615, 25.4, 37.9],
      ['Sweatshirt', 770, 13844, 13081, 18, 35], ['Giveaway', 516, 10453, null, 20.2, 20.2], ['Youth Cap', 472, 10280, 13840, 21.8, 51.1], ['Draw String Bag', 376, 96787, null, 257.1, 257.1], ['Women', 321, 7257, null, 22.6, 22.6], ['Stickers', 309, 12113, 13000, 39.2, 81.3]]),
    rows('weeks_of_cover weeks_of_cover_note', [[28.8, '17.1 without what is on order']])],
  [PO]: [rows('open_orders units_open open_orders_note cost_open cost_open_note late_orders late_note due_soon due_soon_note', [[184, 357393, '357,393 units', 2202476, '19 orders have no cost', 91, '148,900 units, $1,140,034', 35, '95,612 units, $574,227']]),
    rows('arrival late_units upcoming_units', [['Late', 148900, null], ['Dec 2026', null, 28285], ['Jan 2027', null, 84942], ['Feb 2027', null, 58156], ['Mar 2027', null, 36810], ['No date', null, 300]]),
    rows('factory_name late_units upcoming_units', [['KCM Tar', 7820, 85145], ['Creytex (Colombia Clothes)', 42692, 18559], ['Incotexco (Acrilan Colombia T-Shirts)', 3469, 42385], ['Shaoxing Tianyun Garment-Making Co.,Ltd', 24740, 17765], ['MasterCap', 12480, 20475], ['Super Crown', 6435, 10790], ['Healong', 13008, 1060], ['ArtiGifts Premium Co., Ltd. (Pins)', 6700, 6500], ['StickerGiant', 13000, 0], ['Ningbo Everbest Stationery And Promotional Co', 11000, 0]]),
    rows('po_name factory_name arrives days_late units cost', [['LovejoyStudio-1', 'Lovejoy Studio', '2026-10-22', 61, 1751, 78532], ['KCMTar-61', 'KCM Tar', '2026-12-17', 5, 7820, 68136], ['Creytex-343', 'Creytex (Colombia Clothes)', '2026-10-23', 60, 5939, 61542], ['Creytex-337', 'Creytex (Colombia Clothes)', '2026-09-25', 88, 2505, 51027], ['Creytex-348', 'Creytex (Colombia Clothes)', '2026-10-30', 53, 2991, 36169], ['Creytex-341', 'Creytex (Colombia Clothes)', '2026-10-08', 75, 2060, 34869], ['Healong-7', 'Healong', '2026-09-18', 95, 2500, 33400]]), NEXT],
};
const KEPT = { 'c3000000-0000-4000-a000-000000000009': [LINE.map((r) => ({ day_date: r.day_date, attributed_revenue: r.net_sales / 9 }))],
  'c3000000-0000-4000-a000-000000000008': [rows('message channel sends attributed_orders attributed_revenue', [['Cyber Monday last call', 'Email', 212000, 1900, 151000], ['Back in stock', 'SMS', 41000, 610, 47000]])] };

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 1000 } });
  let n = 0;
  const ok = (name, cond, extra) => { assert.ok(cond, name + (extra === undefined ? '' : ` — got ${JSON.stringify(extra)}`)); n += 1; console.log('  ok   ' + name); };
  const keptIds = [...new Set(TILES.map((t) => t.report_id).filter((id) => id && !RESULTS[id]))];
  // A query is known by the comment it starts with; the tokens stay in it, so
  // the page builds the filters the real SQL would give it.
  const reports = REPORTS.map((r) => ({ id: r.id, title: r.title, parameters: r.parameters, columns_metadata: r.columns_metadata,
    queries_run: r.queries.map((sql, i) => `select '${r.id}#${i}' ${[...new Set(sql.match(/\{\{\w+\}\}/g) || [])].join(' ')}`) }))
    .concat(keptIds.map((id) => ({ id, title: `Kept ${id}`, parameters: [], columns_metadata: {}, queries_run: [`select '${id}#0'`, `select '${id}#1'`] })));

  async function open(name, { results = { ...RESULTS, ...KEPT }, viewport, mine } = {}) {
    const { page, errors } = await suite.newPage();
    if (viewport) await page.setViewportSize(viewport);
    page.setDefaultTimeout(8000);
    await page.addInitScript(PERSIST_FAKE_DB);
    await page.addInitScript((all) => {
      window.__QUERIES__ = [];
      window.__FAKE_RPC_HANDLERS__ = Object.assign(window.__FAKE_RPC_HANDLERS__ || {}, {
        chat_run_readonly_query: async (args) => {
          const m = /^select '([^#]+)#(\d)'/.exec(String(args.query).trim());
          window.__QUERIES__.push(String(args.query));
          return m ? { data: (all[m[1]] || [])[Number(m[2])] || [], error: null } : undefined;
        },
      });
    }, results);
    await page.goto(`${suite.BASE}/v3/dashboard.html?id=D1`);
    await page.waitForFunction(() => window.__siloDashboard);
    await page.evaluate(({ boards, tiles, reports: list, own }) => {
      const db = window.__FAKE_DB__;
      const base = db.silo_chat_saved_reports.find((r) => r.id === 'R1');
      for (const r of list) db.silo_chat_saved_reports.push({ ...base, ...r, source: 'system', company_entity_id: null, created_by: null });
      const like = db.dashboards.find((d) => d.id === 'D1');
      for (const b of boards) db.dashboards.push({ ...like, ...b, visibility: 'company', ...(own ? {} : { source: 'system', company_entity_id: null, created_by: null }) });
      db.dashboard_widgets = tiles;
      db.silo_report_options = [{ source: 'factory', value: 'KCM Tar', label: 'KCM Tar' }, { source: 'platform', value: 'meta_ads', label: 'Meta' }];
      sessionStorage.setItem('__FAKE_DB_STATE__', JSON.stringify({ dashboards: db.dashboards, dashboard_widgets: db.dashboard_widgets, silo_chat_saved_reports: db.silo_chat_saved_reports,
        dashboard_filter_views: db.dashboard_filter_views, silo_report_options: db.silo_report_options }));
    }, { boards: BOARDS, tiles: TILES, reports, own: !!mine });
    await page.goto(`${suite.BASE}/v3/dashboard.html?id=${board(name).id}`);
    await page.waitForFunction(() => window.__siloDashboard);
    await page.waitForFunction(() => document.querySelectorAll('.grid-stack-item').length && ![...document.querySelectorAll('.dw-skeleton, .dw-loading')].some((e) => e.offsetParent));
    await page.waitForTimeout(700);
    return { page, errors };
  }
  const shot = async (page, name) => {
    if (!SHOTS) return;
    await page.evaluate(() => { for (const e of [document.body, ...document.querySelectorAll('.silo-app,.silo-main,.v3-canvas')]) { e.style.height = 'auto'; e.style.overflow = 'visible'; } });
    await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true, animations: 'disabled' });
  };
  const titles = (page) => page.evaluate(() => [...document.querySelectorAll('.grid-stack-item')].filter((e) => e.offsetParent !== null && e.getBoundingClientRect().height > 0)
    .map((e) => (e.querySelector('.dw-title, .dw-section-title') || {}).textContent.trim()));
  const boxes = (page, ids) => page.evaluate((list) => list.map((id) => { const r = document.querySelector(`[gs-id="${id}"]`).getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width) }; }), ids);

  try {
    for (const b of BOARDS) {
      console.log(`\n── ${b.name} ──`);
      const { page, errors } = await open(b.name);
      await shot(page, b.name.toLowerCase());
      const shown = await titles(page);
      const expected = on(b.name).filter((t) => t.visual_type !== 'section' && (RESULTS[t.report_id] || KEPT[t.report_id])).map((t) => t.title);
      for (const t of expected) assert.ok(shown.includes(t), `${b.name} shows ${t}: ${shown}`);
      ok(`all ${expected.length} tiles are on the board`, true);
      const empty = await page.evaluate(() => [...document.querySelectorAll('.grid-stack-item .dw-empty, .grid-stack-item .dw-error')].filter((e) => e.offsetParent).map((e) => e.textContent.trim()));
      ok('none is empty or broken', empty.length === 0, empty);
      const clipped = await page.evaluate(() => [...document.querySelectorAll('.dw-kpi-value, .dw-kpi-detail, .dw-kpi-delta-note')].filter((e) => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent));
      ok('no headline number is cut off', clipped.length === 0, clipped);
      ok('no page errors', errors.length === 0, errors);
      await page.close();
    }

    console.log('\n── reading ──');
    {
      const { page } = await open('Overview');
      const kpis = on('Overview').filter((t) => t.visual_type === 'kpi').map((t) => t.id);
      const b = await boxes(page, kpis);
      ok('five numbers share one row in equal widths', new Set(b.map((r) => r.y)).size === 1 && Math.max(...b.map((r) => r.w)) - Math.min(...b.map((r) => r.w)) <= 1, b);
      const mixed = await page.evaluate(() => {
        const r = window.__siloDashboard.runtime;
        const all = r.getWidgets();
        const five = all.filter((w) => w.visual_type === 'kpi').slice(0, 5);
        const chart = all.find((w) => w.visual_type !== 'kpi' && w.visual_type !== 'section');
        const was = [...five, chart].map((w) => [w, w.layout]);
        five.forEach((w, i) => { w.layout = { x: i * 2, y: 0, w: 2, h: 2 }; });
        chart.layout = { x: 10, y: 1, w: 2, h: 4 };
        r.setEditable(true); r.setEditable(false);
        const marked = document.querySelectorAll('.dw-fifth').length;
        for (const [w, l] of was) w.layout = l;
        r.setEditable(true); r.setEditable(false);
        return [marked, document.querySelectorAll('.dw-fifth').length];
      });
      ok('five numbers beside another tile keep their own widths', mixed[0] === 0 && mixed[1] === 5, mixed);
      ok('Overview filters by date alone', !(await page.locator('#filterBar, .v3-filterbar, .bcn-filter-bar').allTextContents()).join(' ').match(/Location|Channel|Factory|Platform/));
      const first = page.locator('a[data-record="dashboard"]').first();
      ok('each attention line links to its board', (await page.locator('a[data-record="dashboard"]').count()) === 5);
      await first.click();
      await page.waitForURL((u) => u.href.includes(board('Purchasing').id));
      ok('and opens it', true);
      await page.close();
    }
    {
      const { page } = await open('Overview');
      const links = await page.evaluate(() => ({ po: document.querySelector('a[data-record="po"]').getAttribute('href'), product: document.querySelector('a[data-record="product"]').getAttribute('href') }));
      ok('an order and a product open their record', links.po === '/v2/po-report.html?q=Incotexco-485' && links.product.startsWith('/v2/inventory.html?q=Baseballism%20Flag%20Man'), links);
      await page.close();
    }
    {
      const { page } = await open('Purchasing');
      const tones = await page.evaluate((id) => { const o = window.echarts.getInstanceByDom(document.querySelector(`[gs-id="${id}"] .dw-chart`)).getOption(); return { colours: o.series.map((s) => s.itemStyle.color || null), first: o.xAxis[0].data }; }, on('Purchasing').find((t) => /arrival month/.test(t.title)).id);
      ok('late is its own colour and leads the months', tones.colours[0] && !tones.colours[1] && tones.first[0] === 'Late', tones);
      await page.waitForFunction(() => [...document.querySelectorAll('select option, [role=option]')].some((o) => o.textContent === 'KCM Tar'));
      ok('Factory offers the company\'s factories', true);
      await page.close();
    }

    console.log('\n── sources nobody connected ──');
    {
      const { page } = await open('Marketing', { results: RESULTS });
      const shown = await titles(page);
      ok('no email or search section', !shown.some((t) => /Email|Search|Klaviyo|Messages/.test(t)), shown);
      ok('the ad tables are still there', shown.includes('Products getting the most ad spend'));
      await page.close();
    }
    {
      const { page } = await open('Marketing');
      const shown = await titles(page);
      ok('Redo shows once it has rows, the others stay away', shown.includes('Email and SMS, Redo') && !shown.some((t) => /Klaviyo|Search/.test(t)), shown);
      const last = on('Marketing').find((t) => t.title === 'Products getting the most ad spend').id;
      const section = on('Marketing').find((t) => t.title === 'Email and SMS, Redo').id;
      const [a, s] = await boxes(page, [last, section]);
      ok('below the ad tables', s.y > a.y, { a, s });
      await page.close();
    }
    {
      const klaviyo = 'c9000000-0000-4000-a000-000000000004';
      const { page } = await open('Marketing', { results: { ...RESULTS, [klaviyo]: [rows('sends attributed_revenue attributed_orders delivery_rate', [[1000, 500, 5, 98.5]])] } });
      const shown = await titles(page);
      ok('one source of three: its section closes the gap the others leave', shown.includes('Email and SMS, Klaviyo') && !shown.some((t) => /Redo|Search/.test(t)), shown);
      const tile = (t) => on('Marketing').find((x) => x.title === t).id;
      const gap = await page.evaluate(([a, b]) => { const r = (id) => document.querySelector(`[gs-id="${id}"]`).getBoundingClientRect(); return Math.round(r(b).top - r(a).bottom); }, [tile('Products getting the most ad spend'), tile('Email and SMS, Klaviyo')]);
      ok('with no hole above it', gap >= -1 && gap < 30, gap);
      await page.close();
    }

    {
      const { page, errors } = await open('Marketing', { results: RESULTS, mine: true });
      const hidden = (list) => !list.some((t) => /Email|Search|Klaviyo/.test(t));
      const before = await titles(page);
      const order = on('Marketing').map((t) => t.id);
      ok('a copy reads the same', hidden(before), before);
      await page.evaluate(() => window.__siloDashboard.runtime.setReportLayout(true));
      ok('and so does its report view', hidden(await titles(page)));
      await page.evaluate(() => { const r = window.__siloDashboard.runtime; r.setReportLayout(false); r.setEditable(true); });
      await page.waitForTimeout(500);
      const editing = await titles(page);
      ok('editing it brings every section back', editing.length === order.length, [editing, order.length]);
      const at = await page.evaluate(() => [...window.__siloDashboard.runtime.layout()].map(([id, l]) => [id, l.x, l.y, l.w, l.h]));
      const saved = Object.fromEntries(on('Marketing').map((t) => [t.id, t.layout]));
      ok('where the board put them, so Save changes nothing', at.every(([id, x, y, w, h]) => ['x', 'y', 'w', 'h'].every((k, i) => saved[id][k] === [x, y, w, h][i])), at.filter(([id, x, y, w, h]) => JSON.stringify([x, y, w, h]) !== JSON.stringify(['x', 'y', 'w', 'h'].map((k) => saved[id][k]))));
      await page.evaluate(() => window.__siloDashboard.runtime.setEditable(false));
      await page.waitForTimeout(300);
      ok('and leaving takes the empty ones away again', hidden(await titles(page)));
      ok('no page errors', errors.length === 0, errors);
      await page.close();
    }
    {
      const { page } = await open('Marketing', { results: { ...RESULTS, ...KEPT } });
      const redo = on('Marketing').find((t) => t.title === 'Email and SMS, Redo').id;
      const chart = on('Marketing').find((t) => t.title === 'Credited sales by day').id;
      await page.evaluate(() => { window.__EMPTY__ = true; const h = window.__FAKE_RPC_HANDLERS__; const real = h.chat_run_readonly_query; h.chat_run_readonly_query = async (a) => (/c3000000/.test(a.query) ? { data: [], error: null } : real(a)); return window.__siloDashboard.runtime.refresh(); });
      await page.waitForTimeout(400);
      ok('a source that stops leaves after a refresh', !(await titles(page)).includes('Email and SMS, Redo'));
      await page.evaluate(() => { const h = window.__FAKE_RPC_HANDLERS__; h.chat_run_readonly_query = async (a) => (/c3000000/.test(a.query) ? { data: null, error: { message: 'permission denied' } } : { data: [], error: null }); return window.__siloDashboard.runtime.refresh(); });
      await page.waitForTimeout(400);
      const shown = await page.evaluate((ids) => ids.map((id) => !document.querySelector(`[gs-id="${id}"]`).hidden), [redo, chart]);
      ok('one that fails is shown failing, never hidden', shown.every(Boolean), shown);
      await page.close();
    }

    console.log('\n── a phone ──');
    {
      const { page, errors } = await open('Overview', { viewport: { width: 390, height: 844 } });
      await shot(page, 'overview-phone');
      const b = await boxes(page, on('Overview').filter((t) => t.visual_type === 'kpi').map((t) => t.id));
      ok('the five numbers stack at full width', b.every((r) => r.x === b[0].x && r.w > 300), b);
      ok('nothing runs off the side', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
      ok('no page errors', errors.length === 0, errors);
      await page.close();
    }
    console.log(`\n${n} checks passed`);
  } finally {
    await suite.close();
  }
})().catch((e) => { console.error('\nFAILED:', e.message); process.exit(1); });
