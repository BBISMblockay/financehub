/* /v2/product-margin.html — a cost at or above the selling price, on the page.
 *
 * The database refuses such a cost (scripts/tests/cost-above-price-database.test.mjs).
 * What is left for the page is the part a person acts on: a row that lost its
 * cost has to SAY which number was refused and what it was judged against,
 * the refused number has to stay visible rather than disappear, and a person
 * has to be able to overrule the guard on a SKU they know about. A page that
 * quietly showed "No cost" would send someone to look for a cost that is
 * already there and wrong.
 *
 * What this proves:
 *   A  a row whose only candidate was refused reads "Cost above price", shows
 *      the ticket price it was judged against, and has no COGS or margin
 *   B  the refused number is still on the row, struck through, not hidden
 *   C  the KPI, the chip count and the footnote all come from the summary,
 *      and the chip asks the DATABASE for those rows
 *   D  the rail names the ticket price and the refused source, and the
 *      refused candidate is still choosable, so a person can overrule it
 *   E  a pick that kept such a cost reads "Chosen above price", is NOT drawn
 *      as excluded anywhere, and is counted apart from the refused ones --
 *      "above price" and "not used" are different numbers (review cycle 1)
 *   F  a SKU sold below a real cost keeps its negative margin and carries no
 *      mark -- the guard must not swallow a genuine loss
 *
 * Mutations (CI runs each and requires this suite to FAIL):
 *   MARGIN_GUARD_MUTATION=nomark      the row never says a candidate was refused
 *   MARGIN_GUARD_MUTATION=nostrike    the refused number is shown as if it were in use
 *   MARGIN_GUARD_MUTATION=chipblind   the chip count is not the summary's
 *   MARGIN_GUARD_MUTATION=railquiet   the rail does not name the ticket price
 *   MARGIN_GUARD_MUTATION=pickblocked a person cannot overrule the guard
 *   MARGIN_GUARD_MUTATION=strikechosen a cost in use is drawn as excluded anyway
 *   MARGIN_GUARD_MUTATION=keptunsaid   the KPI calls a chosen cost unused
 */
'use strict';

const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

const MUTATIONS = {
  nomark: ['/product-margin.html',
    'const refused = (r) => (Array.isArray(r.rejected_sources) ? r.rejected_sources : []);',
    'const refused = () => [];'],
  nostrike: ['/product-margin.html',
    "refusedNotInUse(r).includes('shopify') ? 'pm-strike' : ''",
    "false ? 'pm-strike' : ''"],
  chipblind: ['/product-margin.html',
    "n('nAll', s.skus_sold); n('nNoCost', s.no_cost_skus); n('nAbove', s.above_price_skus);",
    "n('nAll', s.skus_sold); n('nNoCost', s.no_cost_skus); n('nAbove', 0);"],
  railquiet: ['/product-margin.html',
    `    el('rlTicket').innerHTML = r.price_ref == null`,
    `    el('rlTicket').innerHTML = '';
    if (false) el('rlTicket').innerHTML = r.price_ref == null`],
  pickblocked: ['/product-margin.html',
    "const lock = v == null ? 'disabled' : '';",
    "const lock = (v == null || bad) ? 'disabled' : '';"],
  strikechosen: ['/product-margin.html',
    'const refusedNotInUse = (r) => refused(r).filter((src) => !(r.cost_above_price && src === r.cost_source));',
    'const refusedNotInUse = (r) => refused(r);'],
  keptunsaid: ['/product-margin.html',
    "      : kept ? `${kept.toLocaleString()} kept by a pick`",
    "      : kept ? 'not used as a cost'"],
};
const MUT = process.env.MARGIN_GUARD_MUTATION || '';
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

const r = createReporter('product-margin-guard');

(async () => {
  const suite = await startSuite({ viewport: { width: 1500, height: 940 }, secureContext: true, transform });
  const page = await suite.open('/v2/product-margin.html', {
    product_cost_decisions: [],
    product_cost_pushes: [],
  }, {
    rpc: {
      product_margin_shops: () => [{ shop_domain: 'shop-one.myshopify.com', net_sales: 200000 }],
      product_margin_summary: () => [{
        skus_sold: 4, net_sales: 36533, costed_skus: 2, costed_net_sales: 7780,
        cogs: 2390, margin: 5390, margin_pct: 69.28, costed_pct: 21.3,
        no_cost_skus: 2, disagree_skus: 0, stale_skus: 0, chosen_skus: 1, negative_skus: 1,
        above_price_skus: 3, above_price_kept_skus: 1,
      }],
      product_margin_rows: (args) => {
        const all = [
          // Only candidate refused: the shape production actually had.
          { sku: 'SHORTS-YM', product_title: 'Mesh Short — YM', units: 100, net_sales: 2353,
            cost_unit: null, cost_source: 'none', cost_is_chosen: false,
            landed_unit: null, fob_unit: null, shopify_unit: 49, silo_unit: null,
            freight_included: false, agreement: 'none', decision_stale: false, decided_at: null,
            price_ref: 29, rejected_sources: ['shopify'], cost_above_price: false,
            cogs: null, margin: null, margin_pct: null },
          // Refused, but a person chose it anyway.
          { sku: 'TEE-YS', product_title: 'Doubles Tee — YS', units: 20, net_sales: 560,
            cost_unit: 29, cost_source: 'shopify', cost_is_chosen: true,
            landed_unit: null, fob_unit: null, shopify_unit: 29, silo_unit: null,
            freight_included: false, agreement: 'none', decision_stale: false, decided_at: '2026-12-07T00:00:00Z',
            price_ref: 29, rejected_sources: ['shopify'], cost_above_price: true,
            cogs: 580, margin: -20, margin_pct: -3.6 },
          // Refused Shopify number, but the factory cost answered.
          { sku: 'CAP-OS', product_title: 'Fan Cap', units: 50, net_sales: 1400,
            cost_unit: 6, cost_source: 'fob', cost_is_chosen: false,
            landed_unit: 49, fob_unit: 6, shopify_unit: null, silo_unit: null,
            freight_included: false, agreement: 'single', decision_stale: false, decided_at: null,
            price_ref: 29, rejected_sources: ['landed'], cost_above_price: false,
            cogs: 300, margin: 1100, margin_pct: 78.6 },
          // A real cost on something sold below it: no mark, loss intact.
          { sku: 'CREW-CLR', product_title: 'Ballpark Crewneck — clearance', units: 100, net_sales: 1890,
            cost_unit: 21.4, cost_source: 'landed', cost_is_chosen: false,
            landed_unit: 21.4, fob_unit: 20, shopify_unit: null, silo_unit: null,
            freight_included: true, agreement: 'agree', decision_stale: false, decided_at: null,
            price_ref: 68, rejected_sources: [], cost_above_price: false,
            cogs: 2140, margin: -250, margin_pct: -13.2 },
        ];
        // The database is what filters; the argument is asserted below too.
        if (args && args.p_filter === 'above_price') {
          return all.filter((x) => (x.rejected_sources || []).length > 0);
        }
        return all;
      },
      set_product_cost: () => ({ id: 'dec-1' }),
    },
    ready: () => document.querySelectorAll('#pmRows tr').length > 0,
  });

  const calls = () => page.evaluate(() => (window.__QUERIES__ || [])
    .filter((q) => String(q.table || '').startsWith('rpc:'))
    .map((q) => ({ name: String(q.table).slice(4), args: q.args })));

  const row = async (sku) => page.$eval(`#pmRows tr[data-sku="${sku}"]`, (tr) => ({
    cells: [...tr.children].map((td) => td.textContent.replace(/\s+/g, ' ').trim()),
    html: tr.innerHTML,
  }));

  // ── A. the row says what happened ──────────────────────────────────────
  const shorts = await row('SHORTS-YM');
  r.ok('the refused row reads "Cost above price", not a bare "No cost"',
    /Cost above price/i.test(shorts.cells[11]));
  r.ok('and it is marked on the basis cell too', /above price/i.test(shorts.cells[5]));
  r.test('the ticket price it was judged against is on the row', () => r.eq(shorts.cells[7], '$29.00'));
  r.ok('with no cost, COGS or margin invented', shorts.cells[4] === '—' && shorts.cells[8] === '—' && shorts.cells[9] === '—');

  // ── B. the refused number stays visible ────────────────────────────────
  r.ok('the refused Shopify cost is still shown', /49\.00/.test(shorts.cells[6]));
  r.ok('struck through, so it does not read as the cost in use',
    /pm-strike/.test(shorts.html));

  // ── C. the count comes from the summary, and the chip asks the database ─
  r.test('the KPI carries the summary\'s count', async () => r.eq(
    (await page.textContent('#kAbove')).trim(), '3'));
  r.test('and so does the chip', async () => r.eq(
    (await page.textContent('#nAbove')).trim(), '3'));
  const foot = await page.textContent('#pmFootNote');
  r.ok('the table footnote names the count once', /3 SKUs carry a cost at or above their own selling price/.test(foot));
  // Review cycle 1: one of the three IS in use, because a person chose it.
  r.ok('and does not call the chosen one unused',
    /not used on 2 of them, and in use on 1 a person chose/.test(foot));
  r.ok('the KPI says how many a person kept',
    /1 kept by a pick/.test((await page.textContent('#kAboveS')) || ''));

  await page.click('[data-filter="above_price"]');
  await page.waitForTimeout(400);
  const filtered = (await calls()).filter((c) => c.name === 'product_margin_rows').pop();
  r.test('the chip is sent to the RPC as a filter', () => r.eq(filtered.args.p_filter, 'above_price'));
  r.test('and only the refused SKUs come back', async () => r.eq(
    (await page.$$('#pmRows tr')).length, 3));
  await page.click('[data-filter="all"]');
  await page.waitForTimeout(400);

  // ── D. the rail, and a person's right to overrule it ───────────────────
  await page.click('#pmRows tr[data-sku="SHORTS-YM"]');
  await page.waitForTimeout(250);
  const ticketNote = (await page.textContent('#rlTicket') || '').replace(/\s+/g, ' ').trim();
  r.ok('the rail names the ticket price', /29\.00/.test(ticketNote));
  r.ok('and which candidate was refused', /shopify/i.test(ticketNote));
  const cands = await page.$$eval('#rlCands [data-cand]', (els) => els.map((el) => ({
    key: el.dataset.cand, disabled: el.disabled, off: el.className.includes('pm-cand--off'),
    text: el.textContent.replace(/\s+/g, ' ').trim(),
  })));
  const shop = cands.find((c) => c.key === 'shopify');
  r.ok('the refused candidate is marked', shop && shop.off && /above price/i.test(shop.text));
  r.ok('its number is still offered', shop && /49\.00/.test(shop.text));
  r.ok('and a person can still choose it', shop && shop.disabled === false);
  await page.click('#rlCands [data-cand="shopify"]');
  await page.click('#rlUse');
  await page.waitForTimeout(400);
  const pick = (await calls()).filter((c) => c.name === 'set_product_cost').pop();
  r.ok('choosing it writes the pick', !!pick);
  r.test('with the source the person pressed', () => r.eq(pick.args.p_source, 'shopify'));

  // ── E / F. the two rows that must not be confused ──────────────────────
  const tee = await row('TEE-YS');
  r.ok('a kept-anyway cost reads "Chosen above price"', /Chosen above price/i.test(tee.cells[11]));
  r.ok('and it is counted, not dropped', /580/.test(tee.cells[8]));
  // Review cycle 1: it is the cost of record on this row, so it must not be
  // drawn as excluded while the COGS beside it is built from it.
  r.ok('its number is not struck through', !/pm-strike/.test(tee.html));
  await page.click('#pmRows tr[data-sku="TEE-YS"]');
  await page.waitForTimeout(250);
  const teeNote = (await page.textContent('#rlTicket') || '').replace(/\s+/g, ' ').trim();
  r.ok('the rail says it is above the price and in use', /above it and in use, because it was chosen/.test(teeNote));
  r.ok('and does not also say it was not used', !/not used as a cost/.test(teeNote));
  const teeCands = await page.$$eval('#rlCands [data-cand]', (els) => els.map((el) => ({
    key: el.dataset.cand, off: el.className.includes('pm-cand--off'),
    text: el.textContent.replace(/\s+/g, ' ').trim(),
  })));
  const teeShop = teeCands.find((c) => c.key === 'shopify');
  r.ok('the chosen candidate is still marked above price', teeShop && /above price/i.test(teeShop.text));
  r.ok('but is not drawn as excluded', teeShop && teeShop.off === false);

  const crew = await row('CREW-CLR');
  r.ok('a real cost on a clearance sale carries no mark', !/above price/i.test(crew.cells[5]));
  r.ok('its loss is reported', /-?\$?250/.test(crew.cells[9].replace('−', '-')));
  r.ok('and its ticket price is shown for comparison', /68\.00/.test(crew.cells[7]));

  const cap = await row('CAP-OS');
  r.ok('a row saved by another source still says one candidate was refused',
    /above price/i.test(cap.cells[5]));
  r.ok('and reads as costed, not as a problem', /FOB/i.test(cap.cells[5]));

  r.ok('the page is still standing', await page.$('#pmTable') !== null);

  await page.close();
  await suite.close();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
