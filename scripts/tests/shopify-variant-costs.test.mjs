// scripts/tests/shopify-variant-costs.test.mjs
//
// The Shopify variant-cost pass that fills shopify_product_skus.unit_cost.
//
// Two things make this worth a test. First, cost is the one field here where
// a zero and a blank mean opposite things: "this product is free" versus "no
// cost is set in Shopify", and the second is the common case. Writing 0 for
// an unset cost would put a 100% margin on every untouched product. Second,
// reading unitCost needs read_inventory on top of read_products, and a shop
// that has not granted it must still get its CATALOG -- this pass may never
// take the catalog sync down with it.
//
// The mutation coverage for this feature is in
// scripts/tests/product-cost-margin-database.test.mjs (the SQL) and
// v2/tests/browser/product-margin.test.js (the page); both mutate a FILE they
// read. This suite imports the module directly, so it asserts behaviour
// instead: each case below is one way the pass could be wrong in production.

import assert from 'node:assert/strict';
import {
  buildVariantCostRows,
  variantCostScopesMissing,
  syncVariantUnitCosts,
} from '../lib/shopify-sync-core.mjs';

const fail = [];
let passed = 0;
const t = async (name, fn) => {
  try { await fn(); passed += 1; } catch (e) { fail.push(`${name}: ${e.message}`); }
};

const NOW = '2026-12-06T04:00:00.000Z';
const CO = '11111111-1111-1111-1111-111111111111';
const conn = { company_entity_id: CO, shop_domain: 'shop-one.myshopify.com', access_token: 'x' };

const node = (id, sku, amount, product = '555') => ({
  id: `gid://shopify/ProductVariant/${id}`,
  sku,
  product: { id: `gid://shopify/Product/${product}` },
  inventoryItem: amount == null ? { unitCost: null } : { unitCost: { amount, currencyCode: 'USD' } },
});

// A fake upsert that records what it was handed. The real one is PostgREST.
function fakeSupabase(recorder) {
  return {
    from(table) {
      return {
        upsert(rows, opts) {
          recorder.push({ table, rows, opts });
          return { select: () => ({ data: rows, error: null }), data: rows, error: null };
        },
      };
    },
  };
}

await t('a variant with no cost in Shopify is dropped, not written as zero', () => {
  const rows = buildVariantCostRows(
    [node(1, 'A', '10.00'), node(2, 'B', null), node(3, 'C', '0.00')],
    { companyEntityId: CO, shopDomain: conn.shop_domain, now: NOW },
  );
  assert.equal(rows.length, 2, 'only the two with a number');
  assert.ok(!rows.some((r) => r.sku === 'B'), 'the unset one is absent, so the column stays NULL');
  // A real zero IS a cost and is kept: a free gift-with-purchase costs 0.
  assert.equal(rows.find((r) => r.sku === 'C').unit_cost, 0);
});

await t('ids are stored numerically, the way the mapping rows store them', () => {
  const [r] = buildVariantCostRows([node(42, 'A', '3.50', '777')],
    { companyEntityId: CO, shopDomain: conn.shop_domain, now: NOW });
  assert.equal(r.shopify_variant_id, '42');
  assert.equal(r.shopify_product_id, '777');
  assert.equal(r.unit_cost, 3.5);
  assert.equal(r.unit_cost_currency, 'USD');
  assert.equal(r.unit_cost_seen_at, NOW);
});

await t('a cost that is not a number is not a cost', () => {
  const rows = buildVariantCostRows(
    [node(1, 'A', ''), node(2, 'B', 'n/a'), node(3, 'C', '-4.00'), node(4, 'D', '9.99')],
    { companyEntityId: CO, shopDomain: conn.shop_domain, now: NOW },
  );
  assert.deepEqual(rows.map((r) => r.sku), ['D']);
});

await t('the pass is gated on read_inventory, and says so when it skips', async () => {
  assert.deepEqual(variantCostScopesMissing(['read_products']), ['read_inventory']);
  assert.deepEqual(variantCostScopesMissing(['read_products', 'read_inventory']), []);
  const calls = [];
  const out = await syncVariantUnitCosts(fakeSupabase(calls), conn, {
    granted: ['read_products'],
    gql: () => { throw new Error('must not be called without the scope'); },
  });
  assert.equal(out.skipped, true);
  assert.deepEqual(out.missing, ['read_inventory']);
  assert.equal(calls.length, 0, 'nothing is written when the scope is missing');
});

await t('it pages to the end', async () => {
  const pages = [
    { productVariants: { pageInfo: { hasNextPage: true, endCursor: 'c1' }, nodes: [node(1, 'A', '1.00')] } },
    { productVariants: { pageInfo: { hasNextPage: true, endCursor: 'c2' }, nodes: [node(2, 'B', '2.00')] } },
    { productVariants: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [node(3, 'C', '3.00')] } },
  ];
  const seenCursors = [];
  const calls = [];
  const out = await syncVariantUnitCosts(fakeSupabase(calls), conn, {
    granted: ['read_products', 'read_inventory'],
    now: NOW,
    gql: (_c, _q, vars) => { seenCursors.push(vars.cursor); return pages[seenCursors.length - 1]; },
  });
  assert.equal(out.pages, 3);
  assert.equal(out.variants_with_cost, 3);
  assert.equal(out.truncated, false);
  assert.deepEqual(seenCursors, [null, 'c1', 'c2']);
  assert.equal(calls[0].table, 'shopify_product_skus');
  assert.equal(calls[0].opts.onConflict, 'company_entity_id,shop_domain,shopify_variant_id');
});

await t('a page ceiling truncates loudly rather than looping forever', async () => {
  const out = await syncVariantUnitCosts(fakeSupabase([]), conn, {
    granted: ['read_products', 'read_inventory'],
    maxPages: 2,
    gql: () => ({ productVariants: { pageInfo: { hasNextPage: true, endCursor: 'c' }, nodes: [node(1, 'A', '1.00')] } }),
  });
  assert.equal(out.truncated, true);
  assert.equal(out.pages, 2);
});

await t('a transport failure is recorded, never raised', async () => {
  const out = await syncVariantUnitCosts(fakeSupabase([]), conn, {
    granted: ['read_products', 'read_inventory'],
    gql: () => { throw new Error('Shopify GraphQL: Internal error'); },
  });
  assert.equal(out.failed, true);
  assert.match(out.error, /Internal error/);
});

await t('nothing is written when the shop holds no costs at all', async () => {
  const calls = [];
  const out = await syncVariantUnitCosts(fakeSupabase(calls), conn, {
    granted: ['read_products', 'read_inventory'],
    gql: () => ({ productVariants: { pageInfo: { hasNextPage: false }, nodes: [node(1, 'A', null)] } }),
  });
  assert.equal(out.variants_with_cost, 0);
  assert.equal(out.rows_upserted, 0);
  assert.equal(calls.length, 0);
});

console.log(`\n  shopify-variant-costs: ${passed}/${passed + fail.length} passed`);
for (const f of fail) console.error(`  FAIL ${f}`);
process.exit(fail.length ? 1 : 0);
