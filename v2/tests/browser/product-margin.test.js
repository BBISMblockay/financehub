/* /v2/product-margin.html — margin is only worth reading if it says what it
 * does not know.
 *
 * The numbers on this page are easy to make look right and easy to make
 * dishonest: the tempting bug is to fall back to another SKU's cost, or to a
 * zero, so that every row has a margin and the totals look complete. On
 * production (6 Dec 2026) that would have turned 42.3% cost coverage into a
 * page claiming 100%. So what is asserted here is mostly what the page
 * REFUSES to do.
 *
 * What this proves:
 *   A  a SKU with no cost shows a dash in every money column, never a zero,
 *      and is not counted into COGS or margin
 *   B  the costed-revenue KPI is the one the page leads with, and it reports
 *      what the summary says rather than deriving a cheerier number
 *   C  landed cost with no freight allocated says so on the row, instead of
 *      calling a factory price "landed"
 *   D  the filter chips ask the database (so counts and rows cannot drift),
 *      and the search is debounced into the same call
 *   E  picking a cost calls set_product_cost with the source and the push
 *      flag, and a bulk apply makes one call per SKU rather than one call
 *      that half-succeeds
 *   F  the store and period controls reach the RPCs as arguments
 *
 * Mutations (CI runs each and requires this suite to FAIL):
 *   PRODUCT_MARGIN_MUTATION=zerocost    a missing cost becomes 0 instead of a dash
 *   PRODUCT_MARGIN_MUTATION=nofreight   the "no freight" qualifier is dropped
 *   PRODUCT_MARGIN_MUTATION=localfilter filtering is done in the browser, not the database
 *   PRODUCT_MARGIN_MUTATION=nopush      the push flag is never sent with a pick
 *   PRODUCT_MARGIN_MUTATION=nowarm      the page never asks for a cost-cache rebuild
 */
'use strict';

const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

const MUTATIONS = {
  zerocost: ['/product-margin.html',
    'const dash = (txt) => (txt == null ? \'<span class="pm-dash">—</span>\' : esc(txt));',
    'const dash = (txt) => (txt == null ? \'$0\' : esc(txt));'],
  nofreight: ['/product-margin.html',
    "r.cost_source === 'landed' && !r.freight_included ?",
    'false ?'],
  localfilter: ['/product-margin.html',
    'p_from: state.from, p_to: state.to, p_filter: state.filter,',
    'p_from: state.from, p_to: state.to, p_filter: null,'],
  nopush: ['/product-margin.html',
    "p_push: el('rlPush').checked, p_note: null,",
    'p_push: false, p_note: null,'],
  nowarm: ['/product-margin.html',
    "db.rpc('refresh_product_cost_cache').then(() => {}, () => {});",
    ''],
};
const MUT = process.env.PRODUCT_MARGIN_MUTATION || '';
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

const r = createReporter('product-margin');

(async () => {
  const suite = await startSuite({ viewport: { width: 1500, height: 940 }, secureContext: true, transform });
  const page = await suite.open('/v2/product-margin.html', {
    product_cost_decisions: [],
    product_cost_pushes: [],
  }, {
    rpc: {
      product_margin_shops: () => [{ shop_domain: 'shop-one.myshopify.com', net_sales: 200000 },
        { shop_domain: 'shop-two.myshopify.com', net_sales: 84814 }],
      // The rpc stubs are stringified into the page, so they close over
      // nothing: the numbers live inside them.
      product_margin_summary: () => [{
        skus_sold: 3, net_sales: 284814, costed_skus: 2, costed_net_sales: 83233,
        cogs: 30990.4, margin: 52242.6, margin_pct: 62.77, costed_pct: 29.22,
        no_cost_skus: 1, disagree_skus: 2, stale_skus: 0, chosen_skus: 0, negative_skus: 0,
      }],
      product_margin_rows: (args) => {
        const all = [
          { sku: 'AAA-1', product_title: 'Mesh Short — YM', units: 2485, net_sales: 54915, cost_unit: 10, cost_source: 'landed', cost_is_chosen: false, landed_unit: 10, fob_unit: 10, shopify_unit: 12.4, silo_unit: null, freight_included: false, agreement: 'disagree', decision_stale: false, decided_at: null, cogs: 24850, margin: 30065, margin_pct: 54.75 },
          { sku: 'BBB-2', product_title: 'Fan Cap', units: 1428, net_sales: 28318, cost_unit: 4.3, cost_source: 'fob', cost_is_chosen: false, landed_unit: null, fob_unit: 4.3, shopify_unit: 7.95, silo_unit: null, freight_included: false, agreement: 'disagree', decision_stale: false, decided_at: null, cogs: 6140.4, margin: 22177.6, margin_pct: 78.3 },
          { sku: 'x-redo', product_title: 'Package Protection', units: 48455, net_sales: 201581, cost_unit: null, cost_source: 'none', cost_is_chosen: false, landed_unit: null, fob_unit: null, shopify_unit: null, silo_unit: null, freight_included: false, agreement: 'none', decision_stale: false, decided_at: null, cogs: null, margin: null, margin_pct: null },
        ];
        // The database is what filters. A page that filtered locally would
        // still look right here -- so the suite checks the ARGUMENT below as
        // well as the rows.
        if (args && args.p_filter === 'no_cost') return all.filter((x) => x.cost_unit == null);
        return all;
      },
      set_product_cost: () => ({ id: 'dec-1' }),
      refresh_product_cost_cache: () => 0,
    },
    ready: () => document.querySelectorAll('#pmRows tr').length > 0,
  });

  const calls = () => page.evaluate(() => (window.__QUERIES__ || [])
    .filter((q) => String(q.table || '').startsWith('rpc:'))
    .map((q) => ({ name: String(q.table).slice(4), args: q.args })));

  // ── warm. the page asks for the cost-cache rebuild, first ──────────────
  // 20261208100000 stores the resolved cost of record; both reads below fall
  // back to the live resolution when it is stale, so the page is correct
  // either way -- which is exactly why nothing but this assertion would notice
  // the call going missing and every load paying the ~980ms resolution twice.
  // What it does NOT prove is that the call is not awaited: these rpc stubs
  // answer synchronously, so a zero-latency stub cannot tell "fired" from
  // "awaited". The order below is what it pins.
  const warmCalls = (await calls()).map((c) => c.name);
  r.ok('the page asks for a cost-cache rebuild', warmCalls.includes('refresh_product_cost_cache'));
  r.ok('it asks before it reads, not after',
    warmCalls.indexOf('refresh_product_cost_cache') < warmCalls.indexOf('product_margin_summary'),
    warmCalls.join(', '));

  // ── A. a SKU with no cost is a dash, not a zero ────────────────────────
  const cells = await page.$$eval('#pmRows tr', (trs) => trs.map((tr) => ({
    sku: tr.dataset.sku,
    text: [...tr.children].map((td) => td.textContent.trim()),
  })));
  const noCost = cells.find((c) => c.sku === 'x-redo');
  r.ok('the uncosted SKU is listed, not hidden', !!noCost);
  // 4 cost used, 7 ticket, 8 COGS, 9 margin, 10 margin %
  r.ok('its cost, ticket, COGS, margin and margin % are all dashes',
    noCost && [4, 7, 8, 9, 10].every((i) => noCost.text[i] === '—'));
  r.ok('and nothing on that row reads as a zero cost',
    noCost && !/\$0(\.00)?$/.test(noCost.text[4]));
  r.ok('its revenue is still shown', noCost && /201,581/.test(noCost.text[3]));

  // ── B. the trust KPI leads, and reports the summary's own number ───────
  r.test('costed revenue is the summary\'s number', async () => r.eq(
    (await page.textContent('#kTrust')).trim(), '29.2%'));
  r.ok('and the uncosted revenue is named beside it',
    /\$202k|\$201/.test((await page.textContent('#kTrustS')) || ''));
  r.test('margin % is the counted base, not the whole', async () => r.eq(
    (await page.textContent('#kPct')).trim(), '62.8%'));
  const foot = await page.textContent('#pmFootNote');
  r.ok('the table says what the totals counted', /2 SKUs that have a cost/.test(foot));
  r.ok('...and that this is not ledger COGS', /not ledger COGS/i.test(foot));

  // ── C. landed with no freight says so ──────────────────────────────────
  const landedCell = await page.$eval('#pmRows tr[data-sku="AAA-1"] td:nth-child(6)', (td) => td.textContent.trim());
  r.ok('the landed row is labelled landed', /Landed/.test(landedCell));
  r.ok('and qualified, because no freight is allocated to it', /no freight/i.test(landedCell));

  // ── D. the database filters, not the browser ───────────────────────────
  await page.click('[data-filter="no_cost"]');
  await page.waitForTimeout(350);
  const afterFilter = await calls();
  const filtered = afterFilter.filter((c) => c.name === 'product_margin_rows').pop();
  r.test('the filter is sent to the RPC', () => r.eq(filtered.args.p_filter, 'no_cost'));
  r.test('and only the uncosted SKU comes back', async () => r.eq(
    (await page.$$('#pmRows tr')).length, 1));

  await page.click('[data-filter="all"]');
  await page.waitForTimeout(350);
  await page.fill('#pmSearch', 'Fan');
  await page.waitForTimeout(500);
  const searched = (await calls()).filter((c) => c.name === 'product_margin_rows').pop();
  r.test('the search is an argument too', () => r.eq(searched.args.p_search, 'Fan'));
  await page.fill('#pmSearch', '');
  await page.waitForTimeout(500);

  // ── F. period and store reach the RPCs ─────────────────────────────────
  await page.selectOption('#pmPeriod', '30');
  await page.waitForTimeout(400);
  const period = (await calls()).filter((c) => c.name === 'product_margin_summary').pop();
  const days = Math.round((Date.parse(period.args.p_to) - Date.parse(period.args.p_from)) / 86400000);
  r.test('a 30-day period asks for 30 days', () => r.eq(days, 30));

  await page.selectOption('#pmShop', 'shop-two.myshopify.com');
  await page.waitForTimeout(400);
  const scoped = (await calls()).filter((c) => c.name === 'product_margin_rows').pop();
  r.test('the store filter is an argument, as an array', () => r.eq(
    JSON.stringify(scoped.args.p_shop_domains), JSON.stringify(['shop-two.myshopify.com'])));
  await page.selectOption('#pmShop', '');
  await page.waitForTimeout(400);

  // ── E. picking a cost ──────────────────────────────────────────────────
  await page.click('#pmRows tr[data-sku="AAA-1"]');
  await page.waitForTimeout(250);
  r.ok('the rail opens on the row', await page.$eval('#pmRail', (el) => !el.hidden));
  r.test('it names the SKU', async () => r.eq((await page.textContent('#rlSku')).trim(), 'AAA-1'));

  const cands = await page.$$eval('#rlCands [data-cand]', (els) => els.map((el) => ({
    key: el.dataset.cand, disabled: el.disabled, pressed: el.getAttribute('aria-pressed'),
    text: el.textContent.replace(/\s+/g, ' ').trim(),
  })));
  r.test('all four candidates are offered', () => r.eq(cands.length, 4));
  r.ok('the one with no number cannot be chosen', cands.find((c) => c.key === 'silo').disabled);
  r.ok('the cost in use starts selected', cands.find((c) => c.key === 'landed').pressed === 'true');
  r.ok('the landed candidate explains itself only where it must',
    /no freight/i.test(cands.find((c) => c.key === 'landed').text));
  r.ok('Shopify\'s own number is on the row too',
    /12\.40/.test((await page.textContent('#pmRows tr[data-sku="AAA-1"]')) || ''));

  await page.click('#rlCands [data-cand="shopify"]');
  await page.click('#rlUse');
  await page.waitForTimeout(400);
  const pick = (await calls()).filter((c) => c.name === 'set_product_cost').pop();
  r.ok('the pick is written', !!pick);
  r.test('with the SKU', () => r.eq(pick.args.p_sku, 'AAA-1'));
  r.test('and the source chosen', () => r.eq(pick.args.p_source, 'shopify'));
  r.test('and the push the person asked for', () => r.eq(pick.args.p_push, true));

  // Bulk: one call per SKU, so one SKU without that cost cannot take the
  // others down with it.
  await page.evaluate(() => {
    document.querySelectorAll('#pmRows input[data-pick]').forEach((cb) => {
      cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true }));
    });
  });
  const before = (await calls()).filter((c) => c.name === 'set_product_cost').length;
  await page.click('[data-bulk="landed"]');
  await page.click('#pmBulkApply');
  await page.waitForTimeout(700);
  const after = (await calls()).filter((c) => c.name === 'set_product_cost');
  r.test('a bulk apply is one call per selected SKU', () => r.eq(after.length - before, 3));
  r.ok('each carrying the same source', after.slice(before).every((c) => c.args.p_source === 'landed'));

  // ── nothing threw on the way ───────────────────────────────────────────
  r.ok('the page is still standing', await page.$('#pmTable') !== null);

  await page.close();
  await suite.close();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
