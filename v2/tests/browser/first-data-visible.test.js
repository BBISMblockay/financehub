'use strict';
// A store connected minutes ago has to SEE its data, on the real pages.
//
// Walking the App Store reviewer's path on the live site found two pages that
// had the data and showed none of it. Sales Overview reads a nightly summary
// that covers complete days only, so orders placed today were invisible: an
// empty page for a new store, an old day for a quiet one. Products opened on
// an empty Pipeline while the imported products sat in Catalog.
//
// Mutations (each must fail an assertion):
//   FIRST_DATA_MUTATION=no-newer-day     the summary is all there is, as before
//   FIRST_DATA_MUTATION=always-newer     a current summary is replaced too
//   FIRST_DATA_MUTATION=no-so-far        a day still running reads as finished
//   FIRST_DATA_MUTATION=no-catalog       Products opens on the empty Pipeline
//   FIRST_DATA_MUTATION=always-catalog   a company with a pipeline loses its landing tab
//   FIRST_DATA_MUTATION=variant-named-no-sku  a real SKU is hidden by its variant's name
//   FIRST_DATA_MUTATION=sku-count        products with no SKU are counted as SKUs
//   FIRST_DATA_MUTATION=title-as-sku     a product with no SKU shows its title as one
//   FIRST_DATA_MUTATION=dark-total       the Total row's name is dark on dark
//   FIRST_DATA_MUTATION=empty-catalog    nothing synced, and it still opens on Catalog
const assert = require('node:assert/strict');
const { startSuite } = require('../lib/harness');

const SALES = 'v2/bi-sales-overview.html';
const PRODUCTS = 'v2/products.html';
const MUTATIONS = {
  'no-newer-day': [SALES, '    await loadNewerDay();\n', ''],
  'always-newer': [SALES, 'if (asOf >= yesterday) return;', ''],
  'no-so-far': [SALES, 'state.partialDay = newest >= today;', ''],
  'no-catalog': [PRODUCTS, 'await openOnCatalog();', '{}'],
  'always-catalog': [PRODUCTS, '!allTrackerItems.length && !allSamples.length && ', ''],
  'variant-named-no-sku': [PRODUCTS, ' && r.sku===r.product_title', ''],
  'sku-count': [PRODUCTS, 'ctRows.filter(ctSku).length', 'ctRows.length'],
  'title-as-sku': [PRODUCTS, "r.variant_title==='No SKU' && r.sku===r.product_title ? null : (r.sku||null)", 'r.sku||null'],
  'dark-total': [SALES, '    .ov-tbl tbody tr.ov-total td.m-store strong { color:var(--bcn-band-ink); }\n', ''],
  'empty-catalog': [PRODUCTS, 'if(error||!data?.length) return;\n    // Someone', '// Someone'],
};
const mutation = process.env.FIRST_DATA_MUTATION || '';
assert.ok(!mutation || mutation in MUTATIONS, `Unknown mutation ${mutation}`);
const transform = (rel, source) => {
  if (!mutation) return source;
  const [file, from, to] = MUTATIONS[mutation];
  if (!`/${rel}`.endsWith(`/${file}`)) return source;
  assert.ok(source.includes(from), `mutation ${mutation}: pattern missing`);
  return source.split(from).join(to);
};

const CO = 'test-company';
const TODAY = '2026-12-29';
const comp = (asOf, total, qty) => ({
  company_entity_id: CO, location_tag: 'shopify_silo_dev', as_of_date: asOf, py_as_of_date: null,
  cur_day_total: total, cur_day_qty: qty, cur_mtd_total: total, cur_ytd_total: total,
  refreshed_at: '2026-12-29T18:00:00Z',
});

(async () => {
  const suite = await startSuite({ transform });
  let passed = 0;
  const check = async (name, fn) => { await fn(); passed += 1; console.log('PASS ' + name); };

  const sales = async (summary, days) => {
    const page = await suite.open('/v2/bi-sales-overview.html', {
      locations: [],
      sales_verification_store_comp_summary: summary,
      sales_by_day: days.map((d, i) => ({ id: `s${i}`, company_entity_id: CO, day_date: d })),
    }, {
      rpc: {
        silo_business_today: new Function(`return () => ${JSON.stringify(TODAY)}`)(),
        sales_comp_as_of: new Function(`return (a) => [Object.assign(${JSON.stringify(comp('x', 125.5, 3))}, { as_of_date: a.p_as_of_date })]`)(),
      },
      ready: () => /Loaded|failed/.test(document.getElementById('statusText').textContent),
    });
    return page.evaluate(() => ({
      total: document.getElementById('kpiDayNet').textContent,
      label: document.getElementById('kpiDayLabel').textContent,
      pill: document.getElementById('lastRefreshPill').textContent,
      rows: document.getElementById('rowCount').textContent,
      totalInk: [...document.querySelectorAll('tr.ov-total td.m-store, tr.ov-total td.m-store strong')].map((n) => getComputedStyle(n).color),
    }));
  };

  const products = async (over, query = '') => {
    const page = await suite.open(`/v2/products.html${query}`, {
      po_headers: [], factories: [], launch_calendar: [], profiles: [], product_samples: [],
      product_tracker: [], product_sample_tracker_links: [], v_launch_po_product_lookup: [],
      sample_notification_log_v: [], product_sample_activity: [], launch_product_readiness: [],
      products_master: [{ id: 'pm-1', company_entity_id: CO, sku: 'TEE', product_title: 'Dev Tee',
        product_type: 'T-Shirt', tags: [], updated_at: '2026-12-29' }],
      ...over,
    }, { ready: () => { const n = document.getElementById('ptKpiTotal'); return n && n.textContent !== '—'; } });
    await page.waitForTimeout(500);
    return page.evaluate(() => ({
      tab: document.querySelector('.bcn-tab--active[data-tab]').dataset.tab,
      body: document.getElementById('ctBody').textContent,
      skus: document.getElementById('ctKpiSkus').textContent,
    }));
  };

  try {
    await check("a new store's orders from today are on Sales Overview", async () => {
      const s = await sales([], [TODAY]);
      assert.equal(s.total, '$125.50');
      assert.equal(s.label, 'Dec 29 Total so far');
      assert.match(s.pill, /2026-12-29/);
      assert.equal(s.rows, '1 location');
      assert.equal(s.totalInk[1], s.totalInk[0], 'the Total label is readable on its band');
    });
    await check('a store with only older sales in the summary shows today too', async () => {
      const s = await sales([comp('2026-12-14', 2360.75, 5)], ['2026-12-14', TODAY]);
      assert.equal(s.total, '$125.50');
      assert.match(s.pill, /2026-12-29/);
    });
    await check('a day that is over is not called "so far"', async () => {
      const s = await sales([comp('2026-12-14', 2360.75, 5)], ['2026-12-14', '2026-12-27']);
      assert.equal(s.label, 'Dec 27 Total');
    });
    await check('a current summary stays on the last complete day', async () => {
      const s = await sales([comp('2026-12-28', 900, 9)], ['2026-12-28', TODAY]);
      assert.equal(s.total, '$900.00');
      assert.equal(s.label, 'Dec 28 Total');
    });
    await check('no later sales leaves the summary as it was', async () => {
      const s = await sales([comp('2026-12-14', 2360.75, 5)], ['2026-12-14']);
      assert.equal(s.total, '$2,360.75');
      assert.equal(s.label, 'Dec 14 Total');
    });

    await check('imported products and an empty pipeline open on Catalog', async () => {
      const p = await products({});
      assert.equal(p.tab, 'catalog');
      assert.match(p.body, /Dev Tee/);
    });
    await check('a product with no SKU says it has none; a SKU that reads like its title is shown', async () => {
      const row = (id, title, extra) => ({ id, company_entity_id: CO, sku: title, product_title: title, tags: [], updated_at: '2026-12-29', ...extra });
      const p = await products({ products_master: [
        row('pm-2', 'Ski Wax', { variant_title: 'No SKU' }),
        row('pm-3', 'TEE-9', { variant_title: null }),
        row('pm-4', 'Mixed Cap', { variant_title: 'No SKU' }),
        row('pm-6', 'Odd Tee', { sku: 'ODD-1', variant_title: 'No SKU' }),
        row('pm-5', 'Mixed Cap', { sku: 'CAP-1', variant_title: 'Red' }),
      ] });
      const times = (text) => p.body.split(text).length - 1;
      assert.equal(p.tab, 'catalog');
      assert.equal(times('Ski Wax'), 1);
      assert.equal(times('TEE-9'), 2);
      assert.equal(times('ODD-1'), 1, 'a variant that is really called No SKU keeps its SKU');
      assert.equal(p.skus, '3', 'only real SKUs are counted');
      assert.equal(times('CAP-1'), 1, 'one real SKU is named, not counted as two');
    });
    await check('a company with a pipeline still opens on it', async () => {
      const p = await products({ product_tracker: [{ id: 't1', product_title: 'New cap', photo_complete: 'pending' }] });
      assert.equal(p.tab, 'tracker');
    });
    await check('nothing synced yet stays on Pipeline', async () => {
      assert.equal((await products({ products_master: [] })).tab, 'tracker');
    });
    await check('a link that names a tab is kept', async () => {
      assert.equal((await products({}, '?tab=pipeline')).tab, 'tracker');
      assert.equal((await products({}, '?tab=samples')).tab, 'samples');
    });

    console.log(`\n${passed} passed`);
  } finally {
    await suite.close();
  }
})().catch((e) => { console.error(e && e.message ? e.message : e); process.exit(1); });
