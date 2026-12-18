import test from 'node:test';
import assert from 'node:assert/strict';
import { readCatalogSku, readInventorySku } from '../../v2/beacon-product-reads.mjs';

const sku = 'SKU-1%_';
function fixture(rows, { actor = 'u', workspace = 'a', error } = {}) {
  const calls = [];
  const db = {
    auth: { getSession: async () => ({ data: { session: actor ? { user: { id: actor } } : null } }) },
    from(table) { calls.push(table); return this; },
    select(columns) { calls.push(columns); return this; },
    eq(key, value) { calls.push([key, value]); return this; },
    async limit(n) { calls.push(n); return { data: rows, error }; }
  };
  return { db, sku, resolveCompany: async () => ({ id: workspace }), calls };
}

test('Catalog returns SKU-level native merchandising fields, no raw notes, IDs, or action', async () => {
  const f = fixture([{ sku, company_entity_id: 'a', product_title: 'Cap', subcategory: 'Fitted',
    department: 'Headwear', tags: ['summer'], notes: 'not disclosed', id: 'not disclosed' }]);
  const r = await readCatalogSku(f);
  assert.equal(r.state, 'found');
  assert.deepEqual(r.product, { title:'Cap', category:null, vendor:null, subcategory:'Fitted',
    department:'Headwear', tags:['summer'] });
  assert.equal(f.calls[0], 'products_master');
  assert.deepEqual(f.calls.slice(2), [['company_entity_id','a'],['sku',sku],2]);
});

test('Catalog does not infer missing or ambiguous records', async () => {
  assert.equal((await readCatalogSku(fixture([]))).state, 'not_found');
  const row = { sku, company_entity_id:'a' };
  assert.equal((await readCatalogSku(fixture([row,row]))).state, 'ambiguous');
});

test('Workboard reads exact SKU and projects per-location known and unknown quantities without merging stores', async () => {
  const base = { variant_sku:sku, company_entity_id:'a', location_name:'Warehouse' };
  const f = fixture([{ ...base, shop_domain:'b', total_available_quantity:null }, {
    ...base, shop_domain:'a', total_available_quantity:'0', snapshot_at:'2026-12-01T10:00:00Z'
  }]);
  const r = await readInventorySku(f);
  assert.equal(f.calls[0], 'inventory_workboard_v');
  assert.deepEqual(f.calls.slice(2), [['company_entity_id','a'],['variant_sku',sku],101]);
  assert.deepEqual(r.locations.map(row => [row.available,row.asOf]), [[0,'2026-12-01T10:00:00Z'],[null,null]]);
  assert.equal(r.href, '/v2/inventory.html?q=SKU-1%25_');
});

test('Workboard does not show unordered partial coverage as all locations', async () => {
  const f = fixture(Array.from({ length:101 }, () => ({ variant_sku:sku, company_entity_id:'a' })));
  assert.equal((await readInventorySku(f)).state, 'too_many_rows');
});

test('No auth, tenant change, foreign rows, and query errors fail closed', async () => {
  const anonymous = fixture([], { actor:null });
  await assert.rejects(readCatalogSku(anonymous), /Sign in/);
  assert.deepEqual(anonymous.calls, []);
  const f = fixture([]);
  let calls=0;
  await assert.rejects(readInventorySku({ ...f, resolveCompany:async () => ({ id:++calls===1?'a':'b' }) }), /Workspace or session changed/);
  await assert.rejects(readInventorySku(fixture([{ variant_sku:sku, company_entity_id:'b' }])), /verify the SKU/);
  await assert.rejects(readCatalogSku(fixture(null,{error:true})), /Could not read/);
});
