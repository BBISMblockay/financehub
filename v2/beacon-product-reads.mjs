// Browser-only: use the existing signed-in Supabase client and its workspace
// resolver. Do not use a service client, arbitrary SQL, or a user/model tenant.
const SKU = /^[^\u0000-\u001f\u007f]{1,150}$/u;
const CATALOG = 'company_entity_id,sku,product_title,product_type,vendor_original,subcategory,department,tags';
const INVENTORY = 'company_entity_id,variant_sku,product_title,variant_title,location_name,location_tag,location,shop_domain,total_available_quantity,snapshot_at';

async function scope(db, resolveCompany) {
  const { data, error } = await db.auth.getSession();
  if (error || !data?.session?.user?.id) throw new Error('Sign in to continue');
  const company = await resolveCompany(db);
  if (!company?.id || company._staleReconcile) throw new Error('Current workspace could not be verified');
  return { actor: data.session.user.id, company: company.id };
}

async function exactRows({ db, resolveCompany, sku, table, key, fields, cap }) {
  if (typeof sku !== 'string' || !SKU.test(sku.trim())) throw new Error('Enter an exact SKU');
  sku = sku.trim();
  const before = await scope(db, resolveCompany);
  const response = await db.from(table).select(fields).eq('company_entity_id', before.company).eq(key, sku).limit(cap);
  const after = await scope(db, resolveCompany);
  if (before.actor !== after.actor || before.company !== after.company) throw new Error('Workspace or session changed. Refresh to retry.');
  if (response.error || !Array.isArray(response.data)) throw new Error('Could not read this SKU in this workspace');
  if (response.data.some(r => r?.company_entity_id !== before.company || r[key] !== sku)) {
    throw new Error('Could not verify the SKU rows');
  }
  return { sku, rows: response.data };
}

export async function readCatalogSku(input) {
  const { sku, rows } = await exactRows({ ...input, table: 'products_master', key: 'sku', fields: CATALOG, cap: 2 });
  const href = '/v2/products.html?tab=catalog';
  if (!rows.length) return { state: 'not_found', sku, href };
  if (rows.length !== 1) return { state: 'ambiguous', sku, href };
  const r = rows[0];
  return { state: 'found', sku, href, searchInCatalog: sku, product: {
    title: r.product_title ?? null, category: r.product_type ?? null, vendor: r.vendor_original ?? null,
    subcategory: r.subcategory ?? null, department: r.department ?? null,
    tags: Array.isArray(r.tags) ? r.tags.filter(t => typeof t === 'string') : null
  }, note: 'Exact SKU evidence. Catalog edits stay in Products and may apply across its product group.' };
}

function available(value) {
  if (value == null || (typeof value !== 'number' && (typeof value !== 'string' || !value.trim()))) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export async function readInventorySku(input) {
  const { sku, rows } = await exactRows({ ...input, table: 'inventory_workboard_v', key: 'variant_sku', fields: INVENTORY, cap: 101 });
  const href = '/v2/inventory.html?q=' + encodeURIComponent(sku);
  if (!rows.length) return { state: 'not_found', sku, href };
  // Avoid presenting an unordered partial set as all locations.
  if (rows.length >= 101) return { state: 'too_many_rows', sku, href };
  return { state: 'found', sku, href, locations: rows.map(r => ({
    product: r.product_title ?? null, variant: r.variant_title ?? null, store: r.shop_domain ?? null,
    location: r.location_name || r.location_tag || r.location || null,
    available: available(r.total_available_quantity), asOf: r.snapshot_at ?? null
  })).sort((a, b) => String(a.store ?? '').localeCompare(String(b.store ?? '')) ||
    String(a.location ?? '').localeCompare(String(b.location ?? ''))),
  note: 'Recorded available inventory at each store/location snapshot; not a live count or a combined stock total.' };
}
