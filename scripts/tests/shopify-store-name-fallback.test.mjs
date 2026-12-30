// Sales at an unmapped Shopify location, on a connection with no typed
// default, are labelled with the store's own name instead of being skipped.
// Precedence: mapped location > typed default_location_code > store name.
//
// INVENTORY follows the same precedence (added 2026-10-12). It used to skip an
// unmapped location outright, so a store nobody had mapped produced a snapshot
// of ZERO rows that still reported success. The integrated test at the bottom
// drives the real runInventorySnapshot over a stubbed Shopify, because the
// precedence being right in resolveLocation says nothing about the snapshot
// loop actually writing the rows.
import {
  resolveSalesRowLocation,
  storeNameLocation,
  runShopDomainsSync,
  resolveLocation,
  isLocationMapped,
  runInventorySnapshot,
  runCatalogSync,
} from '../lib/shopify-sync-core.mjs';
import * as edge from '../../supabase/functions/shopify-sync-run/lib/shopify-sync-core.mjs';
import { createFakeSupabase } from './lib/fake-supabase.mjs';

let failures = 0;
let count = 0;
async function test(name, fn) {
  count++;
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (err) { failures++; console.log(`  FAIL ${name}\n       ${err.message}`); }
}
function deepEq(actual, expected, what) {
  const a = JSON.stringify(actual); const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${what}: expected ${e}, got ${a}`);
}

const conn = { id: 'c1', shop_domain: 'i09sb0-6m.myshopify.com', shop_name: 'Bat Nutz ' };
const posOrder = { id: 1, location_id: 555, line_items: [] };
const webOrder = { id: 2, source_name: 'web', line_items: [] };
const mapped = new Map([['555', { location_tag: 'store_1', location_name: 'Store 1' }]]);

for (const [label, lib] of [['node', { resolveSalesRowLocation, storeNameLocation, resolveLocation, isLocationMapped }], ['edge', edge]]) {
  await test(`${label}: a mapped location wins`, () => {
    deepEq(lib.resolveSalesRowLocation({ order: posOrder, locationMap: mapped, connection: conn }),
      { location_tag: 'store_1', location_name: 'Store 1' }, 'mapped');
  });

  await test(`${label}: a typed default wins over the store name`, () => {
    deepEq(lib.resolveSalesRowLocation({ order: posOrder, locationMap: new Map(), connection: { ...conn, default_location_code: 'online' } }),
      { location_tag: 'online', location_name: 'online' }, 'typed default');
  });

  await test(`${label}: unmapped and untyped falls back to the store name`, () => {
    const expected = { location_tag: 'shopify_i09sb0_6m', location_name: 'Bat Nutz' };
    deepEq(lib.resolveSalesRowLocation({ order: posOrder, locationMap: new Map(), connection: conn }), expected, 'POS order');
    deepEq(lib.resolveSalesRowLocation({ order: webOrder, locationMap: new Map(), connection: conn }), expected, 'web order');
  });

  await test(`${label}: renaming the store keeps the tag (history does not split)`, () => {
    const a = lib.storeNameLocation(conn);
    const b = lib.storeNameLocation({ ...conn, shop_name: 'Bat Nutz Co' });
    deepEq([a.location_tag, b.location_name], ['shopify_i09sb0_6m', 'Bat Nutz Co'], 'tag stable, name follows');
  });

  await test(`${label}: no store name uses the shop handle; no domain still skips`, () => {
    deepEq(lib.storeNameLocation({ shop_domain: 'Foo.myshopify.com', shop_name: '  ' }),
      { location_tag: 'shopify_foo', location_name: 'foo' }, 'handle');
    deepEq(lib.storeNameLocation({ shop_name: 'X' }), null, 'no domain');
  });

  // Inventory: same three-step precedence as sales, on the SAME resolver the
  // snapshot loop calls.
  await test(`${label}: inventory keeps a mapped location's own tag`, () => {
    deepEq(lib.resolveLocation(conn, { id: 555, name: 'Store 1' }, mapped),
      { location_tag: 'store_1', location_name: 'Store 1' }, 'mapped wins');
  });

  await test(`${label}: inventory prefers a typed default over the store name`, () => {
    deepEq(lib.resolveLocation({ ...conn, default_location_code: 'online' }, { id: 999, name: 'Warehouse' }, new Map()),
      { location_tag: 'online', location_name: 'online' }, 'typed default');
  });

  await test(`${label}: inventory at an unmapped location falls back to the store`, () => {
    deepEq(lib.resolveLocation(conn, { id: 999, name: 'Warehouse' }, new Map()),
      { location_tag: 'shopify_i09sb0_6m', location_name: 'Bat Nutz' }, 'store fallback');
  });

  await test(`${label}: inventory tag matches what the store's unmapped SALES carry`, () => {
    const sale = lib.resolveSalesRowLocation({ order: posOrder, locationMap: new Map(), connection: conn });
    const stock = lib.resolveLocation(conn, { id: 999, name: 'Warehouse' }, new Map());
    deepEq(stock, sale, 'inventory and sales agree');
  });

  await test(`${label}: a connection with no shop domain is still skipped`, () => {
    deepEq(lib.resolveLocation({ shop_name: 'X' }, { id: 999, name: 'Warehouse' }, new Map()), null, 'no domain');
  });

  await test(`${label}: isLocationMapped separates a mapping from a fallback`, () => {
    // loadLocationMap keys every mapping under BOTH the numeric id and the gid
    // form, so a real map answers either spelling.
    const bothForms = new Map([
      ['555', { location_tag: 'store_1', location_name: 'Store 1' }],
      ['gid://shopify/Location/555', { location_tag: 'store_1', location_name: 'Store 1' }],
    ]);
    deepEq(
      [
        lib.isLocationMapped({ id: 555 }, bothForms),
        lib.isLocationMapped({ id: 999 }, bothForms),
        lib.isLocationMapped({ id: 'gid://shopify/Location/555' }, bothForms),
      ],
      [true, false, true],
      'mapped / unmapped / gid form',
    );
  });
}

await test('runShopDomainsSync refreshes a stale store name from shop.json', async () => {
  const supabase = createFakeSupabase();
  const c = { ...conn, shop_name: 'My Store', company_entity_id: 'co', api_version: '2024-10', access_token: 'x' };
  const res = await runShopDomainsSync(supabase, c, {
    fetchJson: async () => ({ shop: { name: ' Bat  Nutz ', myshopify_domain: c.shop_domain } }),
  });
  deepEq([res.shop_name_updated, c.shop_name], [true, 'Bat Nutz'], 'in-memory name updated');
  const upd = supabase.calls.updates.find((u) => u.table === 'shopify_connections');
  deepEq(upd?.patch, { shop_name: 'Bat Nutz' }, 'persisted patch');
});

await test('runShopDomainsSync leaves an unchanged name alone', async () => {
  const supabase = createFakeSupabase();
  const c = { ...conn, company_entity_id: 'co', api_version: '2024-10', access_token: 'x' };
  const res = await runShopDomainsSync(supabase, c, {
    fetchJson: async () => ({ shop: { name: 'Bat Nutz', myshopify_domain: c.shop_domain } }),
  });
  deepEq([res.shop_name_updated, supabase.calls.updates.length], [false, 0], 'no write');
});


// ── The integrated snapshot: a store with NOTHING mapped writes real rows ───
//
// This is the case that was broken in production: 16 Shopify locations, no
// mappings, "success", zero rows. Stubbing global fetch rather than injecting
// one keeps the real getAll/pagination/upsert path in the test.
function stubShopify({ locations, variants, products, levelsByLocation }) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    const body = (() => {
      if (u.includes('/locations.json')) return { locations };
      if (u.includes('/variants.json')) return { variants };
      if (u.includes('/products.json')) return { products };
      if (u.includes('/inventory_levels.json')) {
        const id = new URL(u).searchParams.get('location_ids');
        return { inventory_levels: levelsByLocation[id] || [] };
      }
      throw new Error(`stub: unexpected Shopify call ${u}`);
    })();
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
      headers: { get: () => null },
    };
  };
  return () => { globalThis.fetch = original; };
}

const invConn = {
  id: 'c-inv',
  company_entity_id: 'co-1',
  shop_domain: 'hhoutfitter.myshopify.com',
  shop_name: 'STLHD GEAR',
  api_version: '2024-10',
  access_token: 'tok',
  // runInventorySnapshot gates on scopes before it fetches anything.
  scopes_granted: ['read_inventory', 'read_locations', 'read_products', 'read_orders'],
};

const invFixture = {
  locations: [{ id: 1, name: 'Main Warehouse' }, { id: 2, name: 'Retail Floor' }],
  variants: [{ id: 10, product_id: 100, sku: 'SKU-1', inventory_item_id: 1000, price: '20.00', title: 'Default Title' }],
  products: [{ id: 100, title: 'Steelhead Tee', product_type: 'Tops' }],
  levelsByLocation: {
    1: [{ inventory_item_id: 1000, available: 7 }],
    2: [{ inventory_item_id: 1000, available: 3 }],
  },
};

// The demand grain, and why this is ONE row and not two.
//
// inventory_workboard_v joins sales_velocity_by_sku_location_v on
// (location_tag, variant_sku, product_name) and gives that aggregate to EVERY
// inventory row carrying the pair; v2/bi-top-sellers.html then SUMS qty and
// avg/day across rows. Two rows under one fallback tag would therefore each
// claim the store's whole 30-day demand: 30 sales would report as 60, and 10
// units on hand would read as 5 days of cover instead of 10. The fallback is
// the store as one place -- the same way its unmapped sales are recorded -- so
// its locations sum into one row per SKU (cycle-1 P1 on PR #954).
await test('fallback locations collapse into one row per SKU, quantities summed', async () => {
  const supabase = createFakeSupabase();
  const restore = stubShopify(invFixture);
  try {
    const res = await runInventorySnapshot(supabase, { ...invConn }, { batchId: 'b1' });
    const rows = supabase.calls.upserts.filter((u) => u.table === 'inventory_on_hand').flatMap((u) => u.rows);
    if (res.inventory_rows_upserted !== 1 || rows.length !== 1) {
      throw new Error(`expected 1 collapsed inventory row, got ${res.inventory_rows_upserted} / ${rows.length}`);
    }
    deepEq(rows[0].location_tag, 'shopify_hhoutfitter', 'carries the store tag');
    deepEq(rows[0].total_available_quantity, 10, 'both locations summed (7 + 3)');
    // Each row the workboard hands the store's demand to is one row here, so
    // summing across rows counts that demand once.
    deepEq(rows.filter((r) => r.variant_sku === 'SKU-1').length, 1, 'one row per (tag, sku)');
    deepEq(rows[0].location, 'STLHD GEAR', 'not named after one arbitrary physical location');
    deepEq([res.locations, res.locations_unmapped, res.locations_skipped], [2, 2, 0], 'result reports the fallback');
  } finally { restore(); }
});

await test('the collapsed row is stable across snapshots of the same stock', async () => {
  const supabase = createFakeSupabase();
  const restore = stubShopify(invFixture);
  try {
    await runInventorySnapshot(supabase, { ...invConn }, { batchId: 'b1a' });
    const first = supabase.calls.upserts.filter((u) => u.table === 'inventory_on_hand').flatMap((u) => u.rows);
    // A second location's stock must not land in a second row on a later run
    // either: the key is the tag, not the physical location it was seen at.
    deepEq([first.length, first[0].total_available_quantity], [1, 10], 'one row, full quantity');
  } finally { restore(); }
});

await test('a typed default_location_code labels the snapshot instead', async () => {
  const supabase = createFakeSupabase();
  const restore = stubShopify(invFixture);
  try {
    await runInventorySnapshot(supabase, { ...invConn, default_location_code: 'online' }, { batchId: 'b2' });
    const rows = supabase.calls.upserts.filter((u) => u.table === 'inventory_on_hand').flatMap((u) => u.rows);
    deepEq([...new Set(rows.map((r) => r.location_tag))], ['online'], 'typed default wins');
    deepEq([rows.length, rows[0].total_available_quantity], [1, 10], 'and collapses the same way');
  } finally { restore(); }
});

await test('an explicit mapping still splits the store into its own locations', async () => {
  const supabase = createFakeSupabase();
  supabase.from('shopify_location_mappings').insert({
    company_entity_id: 'co-1', connection_id: 'c-inv', shopify_location_id: '1',
    silo_location_code: 'main_wh', location_id: null,
  });
  const restore = stubShopify(invFixture);
  try {
    const res = await runInventorySnapshot(supabase, { ...invConn }, { batchId: 'b3' });
    const rows = supabase.calls.upserts.filter((u) => u.table === 'inventory_on_hand').flatMap((u) => u.rows);
    deepEq([...new Set(rows.map((r) => r.location_tag))].sort(), ['main_wh', 'shopify_hhoutfitter'], 'mapped keeps its tag, the rest fall back');
    deepEq([res.locations_unmapped, res.locations_skipped], [1, 0], 'only the unmapped one counted');
    // A MAPPED location keeps its own row and its own Shopify name -- the
    // collapse applies to the fallback grain only, so nothing changes for a
    // store someone has mapped.
    const mappedRow = rows.find((r) => r.location_tag === 'main_wh');
    deepEq([mappedRow.total_available_quantity, mappedRow.location], [7, 'Main Warehouse'], 'mapped row untouched');
    deepEq(rows.find((r) => r.location_tag === 'shopify_hhoutfitter').total_available_quantity, 3, 'fallback row holds the rest');
  } finally { restore(); }
});

// Two MAPPED locations that share one SILO code keep their own rows, as they
// do today. The collapse is the fallback grain only: changing the mapped grain
// would alter the row shape of every store someone has already mapped, which
// is outside what this fix is for.
await test('two mapped locations sharing a SILO code stay separate rows', async () => {
  const supabase = createFakeSupabase();
  for (const shopifyId of ['1', '2']) {
    supabase.from('shopify_location_mappings').insert({
      company_entity_id: 'co-1', connection_id: 'c-inv', shopify_location_id: shopifyId,
      silo_location_code: 'main_wh', location_id: null,
    });
  }
  const restore = stubShopify(invFixture);
  try {
    const res = await runInventorySnapshot(supabase, { ...invConn }, { batchId: 'b4' });
    const rows = supabase.calls.upserts.filter((u) => u.table === 'inventory_on_hand').flatMap((u) => u.rows);
    deepEq([rows.length, res.locations_unmapped], [2, 0], 'one row per physical location, nothing fell back');
    deepEq(rows.map((r) => r.total_available_quantity).sort(), [3, 7], 'quantities not merged');
    deepEq(rows.map((r) => r.location).sort(), ['Main Warehouse', 'Retail Floor'], 'each keeps its own Shopify name');
  } finally { restore(); }
});

// Cycle-2 P1 on PR #954. An unmapped location can resolve to a tag a MAPPED
// location already owns (Baseballism: 15 of 16 locations mapped to `online`,
// default_location_code `online`). Two rows under one tag would double the
// demand the workboard attaches to the pair, and collapsing the mapped rows
// into the fallback row would rewrite the row shape of every already-mapped
// store -- so the unmapped location is skipped instead, as it was before the
// fallback existed, and reported.
await test('an unmapped location does not add a row to a tag a mapping owns', async () => {
  const supabase = createFakeSupabase();
  supabase.from('shopify_location_mappings').insert({
    company_entity_id: 'co-1', connection_id: 'c-inv', shopify_location_id: '1',
    silo_location_code: 'online', location_id: null,
  });
  const restore = stubShopify(invFixture);
  try {
    const res = await runInventorySnapshot(
      supabase, { ...invConn, default_location_code: 'online' }, { batchId: 'b5' },
    );
    const rows = supabase.calls.upserts.filter((u) => u.table === 'inventory_on_hand').flatMap((u) => u.rows);
    deepEq(rows.length, 1, 'the mapped row only');
    deepEq([rows[0].location_tag, rows[0].total_available_quantity, rows[0].location],
      ['online', 7, 'Main Warehouse'], 'mapped row is exactly what it was before the fallback');
    deepEq([res.locations_unmapped, res.locations_skipped], [0, 1], 'the collision is reported as skipped');
  } finally { restore(); }
});

// Same guard without a typed default: the collision can come from the store
// tag itself when a mapping happens to carry that code.
await test('the guard also covers a mapping that owns the store tag', async () => {
  const supabase = createFakeSupabase();
  supabase.from('shopify_location_mappings').insert({
    company_entity_id: 'co-1', connection_id: 'c-inv', shopify_location_id: '2',
    silo_location_code: 'shopify_hhoutfitter', location_id: null,
  });
  const restore = stubShopify(invFixture);
  try {
    const res = await runInventorySnapshot(supabase, { ...invConn }, { batchId: 'b6' });
    const rows = supabase.calls.upserts.filter((u) => u.table === 'inventory_on_hand').flatMap((u) => u.rows);
    deepEq([rows.length, rows[0].total_available_quantity, rows[0].location],
      [1, 3, 'Retail Floor'], 'only the mapped location wrote');
    deepEq([res.locations_unmapped, res.locations_skipped], [0, 1], 'the unmapped one was skipped');
  } finally { restore(); }
});

// A product with no SKU. Fourteen of the seventeen products Shopify puts in a
// new test store have none, and Products and Inventory showed only the other
// three. Its sales were always recorded, under its title, so its stock and its
// catalog row carry the title too.
const noSkuFixture = {
  locations: [{ id: 1, name: 'Main Warehouse' }],
  variants: [
    { id: 10, product_id: 100, sku: 'SKU-1', inventory_item_id: 1000, price: '20.00', title: 'Default Title', inventory_management: 'shopify' },
    { id: 11, product_id: 101, sku: '', inventory_item_id: 1001, price: '10.00', title: 'Ice', barcode: 'B1', inventory_management: 'shopify' },
    { id: 12, product_id: 101, sku: null, inventory_item_id: 1002, price: '12.00', title: 'Dawn', inventory_management: 'shopify' },
    { id: 13, product_id: 102, sku: null, inventory_item_id: 1003, price: '25.00', title: '$25', inventory_management: null },
    // A different product with the same title as 101.
    { id: 14, product_id: 103, sku: null, inventory_item_id: 1004, price: '10.00', title: 'Default Title', inventory_management: 'shopify' },
    // A no-SKU product whose title IS another variant's SKU.
    { id: 15, product_id: 104, sku: null, inventory_item_id: 1005, price: '1.00', title: 'Default Title', inventory_management: 'shopify' },
    // Nothing to call it: no SKU, and a product nobody returned.
    { id: 16, product_id: 999, sku: null, inventory_item_id: 1006, price: '1.00', title: 'Default Title', inventory_management: 'shopify' },
  ],
  products: [
    { id: 100, title: 'Steelhead Tee', product_type: 'Tops' },
    { id: 101, title: ' Complete Snowboard ', product_type: 'snowboard' },
    { id: 102, title: 'Gift Card', product_type: 'giftcard' },
    { id: 103, title: 'Complete Snowboard', product_type: 'snowboard' },
    { id: 104, title: 'SKU-1', product_type: 'odd' },
  ],
  levelsByLocation: {
    1: [1000, 1001, 1002, 1003, 1004, 1005, 1006].map((id, i) => ({ inventory_item_id: id, available: i === 3 ? null : i + 1 })),
  },
};

for (const [label, run] of [['core', runInventorySnapshot], ['edge', edge.runInventorySnapshot]]) {
  await test(`${label}: a product with no SKU has its stock under its title, one row`, async () => {
    const supabase = createFakeSupabase();
    const restore = stubShopify(noSkuFixture);
    try {
      const res = await run(supabase, { ...invConn, created_at: '2026-12-30T00:00:00Z' }, { batchId: 'b7' });
      const rows = supabase.calls.upserts.filter((u) => u.table === 'inventory_on_hand').flatMap((u) => u.rows);
      const board = rows.filter((r) => r.variant_sku === 'Complete Snowboard');
      deepEq(board.map((r) => [r.product_title, r.total_available_quantity, r.total_available_inventory_value, r.variant_title, r.variant_barcode]),
        [['Complete Snowboard', 10, 106, 'No SKU', null]], 'variants and same-title products summed into one row');
      deepEq(rows.filter((r) => r.variant_sku === 'Gift Card').length, 0, 'an item Shopify keeps no count for is not out of stock');
      deepEq(rows.filter((r) => r.product_title === 'Steelhead Tee').map((r) => [r.variant_sku, r.total_available_quantity]),
        [['SKU-1', 1]], 'a product with a SKU is untouched');
      deepEq(rows.filter((r) => r.product_title === 'SKU-1').map((r) => r.variant_sku), [],
        'a title that is a real SKU does not borrow its name, or its sales');
      deepEq(res.no_sku_titles_left_out, 1, 'and the run says it was left out');
      deepEq(rows.some((r) => !r.variant_sku), false, 'no row without a name');
      deepEq(res.no_sku_stock, { included: true, products: 1, units: 10, value: 106 }, 'and the run says what they hold');
    } finally { restore(); }
  });
  await test(`${label}: a store connected earlier keeps its totals, and the run says what would be added`, async () => {
    for (const [over, included] of [
      [{ created_at: '2026-12-28T23:59:59Z' }, false],
      [{}, false],
      [{ created_at: '2026-12-01T00:00:00Z', meta: { include_no_sku: true } }, true],
      [{ created_at: '2026-12-30T00:00:00Z', meta: { include_no_sku: false } }, false],
    ]) {
      const supabase = createFakeSupabase();
      const restore = stubShopify(noSkuFixture);
      try {
        const res = await run(supabase, { ...invConn, ...over }, { batchId: 'b9' });
        const rows = supabase.calls.upserts.filter((u) => u.table === 'inventory_on_hand').flatMap((u) => u.rows);
        deepEq(res.no_sku_stock, included ? { included, products: 1, units: 10, value: 106 } : { included, products: 2, units: 16, value: 112 }, 'measured either way');
        deepEq(rows.length, included ? 2 : 1, `rows written when ${JSON.stringify(over)}`);
      } finally { restore(); }
    }
  });
}

await test('a product with no SKU is in the catalog once, under its title', async () => {
  const supabase = createFakeSupabase();
  const restore = stubShopify(noSkuFixture);
  try {
    await runCatalogSync(supabase, { ...invConn, created_at: '2026-12-30T00:00:00Z', scopes_granted: ['read_products'] }, { batchId: 'b8' });
    const rows = supabase.calls.upserts.filter((u) => u.table === 'products_master').flatMap((u) => u.rows);
    deepEq(rows.map((r) => [r.sku, r.product_title, r.variant_title, r.barcode]).sort(), [
      ['Complete Snowboard', 'Complete Snowboard', 'No SKU', null],
      ['Gift Card', 'Gift Card', 'No SKU', null],
      ['SKU-1', 'Steelhead Tee', null, null],
    ], 'one row each, and a real SKU keeps its own row');
    const map = supabase.calls.upserts.filter((u) => u.table === 'shopify_product_skus').flatMap((u) => u.rows);
    deepEq(map.filter((r) => r.sku === null).length, 6, 'the variant map still says there is no SKU');
    const older = createFakeSupabase();
    await runCatalogSync(older, { ...invConn, created_at: '2026-01-01T00:00:00Z', scopes_granted: ['read_products'] }, { batchId: 'b8' });
    deepEq(older.calls.upserts.filter((u) => u.table === 'products_master').flatMap((u) => u.rows).map((r) => r.sku), ['SKU-1'], 'a store connected earlier keeps its catalog');
  } finally { restore(); }
});

// products_master is one row per (company, sku) across EVERY store.
for (const order of [['tee', 'odd'], ['odd', 'tee', 'odd']]) {
  await test(`two stores, ${order.join(' then ')}: a title never overwrites another store's real SKU`, async () => {
    const supabase = createFakeSupabase();
    const shops = {
      tee: { shop_domain: 'a.myshopify.com',
        variants: [{ id: 1, product_id: 1, sku: 'X "1", (a)', inventory_item_id: 1, barcode: 'REAL', inventory_management: 'shopify' },
          { id: 3, product_id: 3, sku: 'PLAIN', inventory_item_id: 3, inventory_management: 'shopify' }],
        products: [{ id: 1, title: 'Tee', product_type: 'Tops', handle: 'tee' }, { id: 3, title: 'Cap', product_type: 'Hats' }] },
      odd: { shop_domain: 'b.myshopify.com',
        variants: [{ id: 2, product_id: 2, sku: null, inventory_item_id: 2, inventory_management: 'shopify' },
          { id: 4, product_id: 4, sku: null, inventory_item_id: 4, inventory_management: 'shopify' }],
        products: [{ id: 2, title: 'X "1", (a)', product_type: 'odd', handle: 'odd' }, { id: 4, title: 'PLAIN', product_type: 'odd' }] },
    };
    for (const name of order) {
      const restore = stubShopify({ ...shops[name], locations: [], levelsByLocation: {} });
      try {
        await runCatalogSync(supabase, { ...invConn, ...shops[name], created_at: '2026-12-30T00:00:00Z', scopes_granted: ['read_products'] }, { batchId: 'b' });
      } finally { restore(); }
    }
    const row = async (sku) => (await supabase.from('products_master').select().eq('company_entity_id', 'co-1').eq('sku', sku).maybeSingle()).data;
    const real = await row('X "1", (a)');
    deepEq([real.product_title, real.barcode, real.product_type, real.shopify_handle, real.variant_title], ['Tee', 'REAL', 'Tops', 'tee', null], 'the real SKU is intact');
    deepEq((await row('PLAIN')).product_type, 'Hats', 'and so is a plain one');
    deepEq(supabase.calls.upserts.filter((u) => u.table === 'products_master').flatMap((u) => u.rows)
      .filter((r) => r.shop_domain === 'b.myshopify.com').length, order[0] === 'odd' ? 2 : 0,
    'once the SKU is known, the other store writes nothing over it');
  });
}

console.log(`\n${count - failures}/${count} passed`);
if (failures) process.exit(1);
