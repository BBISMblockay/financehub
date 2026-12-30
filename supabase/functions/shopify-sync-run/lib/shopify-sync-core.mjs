// Shared Shopify sync logic for the shopify-sync-run edge function.
// Mirrors scripts/lib/shopify-sync-core.mjs but uses Web Crypto instead of node:crypto.

import { scopesMissingForJob } from './shopify-scopes.mjs';
import { upsertOrderFact } from './shopify-order-fact-keys.mjs';

export const SOURCE = 'shopify_api';
export const DEFAULT_API_VERSION = '2025-01';
export const DEFAULT_CHUNK_DAYS = 30;
/** Smaller windows for Integrations UI / edge functions (CPU limit ~30s). */
export const DEFAULT_UI_CHUNK_DAYS = 7;

/** Shopify variant.price (string dollars) → unit retail for inventory value. */
export function variantUnitPrice(variant) {
  const n = Number(variant?.price);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

async function sha256Hex(parts) {
  const text = parts.map((p) => String(p ?? '')).join('|');
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** Written as the variant's title on a no-SKU row, so a page can tell one from
 *  a product whose real SKU reads the same as its title. */
export const NO_SKU_LABEL = 'No SKU';

/** The name a variant is filed under: its SKU, or its product's title when the
 *  merchant never gave it one.
 *
 *  The title is not a new convention. A sold line with no SKU is already
 *  recorded in sales_by_day under its title, so stock and catalog use the same
 *  name and the two sides meet. Every no-SKU variant of a product shares it, so
 *  those variants are ONE row and their stock is summed.
 *
 *  Unless that title is somebody's SKU (`realSkus`, from skusAmongTitles).
 *  Sharing it would overwrite that product in products_master and hand its
 *  sales to this one, and any other name would lose this one's own sales. The
 *  tables are keyed by SKU and cannot hold both, so it is left out and counted. */
export function variantKey(variant, product, realSkus = null) {
  if (variant?.sku) return { sku: variant.sku, standIn: false };
  const title = (product?.title || '').trim();
  if (!title || realSkus?.has(title)) return null;
  return { sku: title, standIn: true };
}

/** Which titles of this store's no-SKU products are real SKUs anywhere in the
 *  company. products_master is one row per (company, sku) across every store,
 *  so this store's own variants cannot answer it. */
export async function skusAmongTitles(supabase, connection, variants, productById) {
  const found = new Set();
  const titles = new Set();
  const own = new Set(variants.map((v) => v?.sku).filter(Boolean));
  for (const v of variants) {
    const key = v && !v.sku ? variantKey(v, productById.get(String(v.product_id))) : null;
    if (!key) continue;
    if (own.has(key.sku)) found.add(key.sku);
    else titles.add(key.sku);
  }
  // supabase-js does not escape a double quote inside an in() list.
  const plain = [...titles].filter((t) => !/["\\]/.test(t));
  const lookups = [...titles].filter((t) => /["\\]/.test(t)).map((t) => (q) => q.eq('sku', t));
  for (let i = 0; i < plain.length; i += 50) lookups.push((q) => q.in('sku', plain.slice(i, i + 50)));
  for (const narrow of lookups) {
    const { data, error } = await narrow(supabase.from('shopify_product_skus').select('sku')
      .eq('company_entity_id', connection.company_entity_id));
    if (error) throw new Error(`could not check no-SKU titles against the company's SKUs: ${error.message}`);
    for (const row of data ?? []) found.add(row.sku);
  }
  return found;
}

/** Whether this store's no-SKU products are listed and stocked.
 *
 *  A store connected before this existed has totals people already rely on, so
 *  it keeps them until its connection says otherwise (meta.include_no_sku);
 *  runInventorySnapshot reports what including them would add. */
export const NO_SKU_INCLUDED_SINCE = '2026-12-29T00:00:00Z';
export function includesNoSku(connection) {
  const set = connection?.meta?.include_no_sku;
  if (typeof set === 'boolean') return set;
  return Date.parse(connection?.created_at) >= Date.parse(NO_SKU_INCLUDED_SINCE);
}

export async function hashRow(parts) {
  return sha256Hex(parts);
}

export function chunk(arr, size = 500) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export function maxIso(a, b) {
  if (!a) return b || null;
  if (!b) return a || null;
  return new Date(a) > new Date(b) ? a : b;
}

export function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'unknown';
}

function normalizeShopifyLocationId(id) {
  const raw = String(id || '');
  if (raw.startsWith('gid://')) return raw;
  return raw;
}

function shopifyLocationKeys(id) {
  const raw = String(id || '');
  return [raw, `gid://shopify/Location/${raw}`];
}

export function normalizeLocationTag(connection, locationName) {
  const prefix = connection.location_tag_prefix
    ? `${slugify(connection.location_tag_prefix)}_`
    : '';
  const shopSlug = String(connection.shop_domain || '')
    .replace(/\.myshopify\.com$/i, '')
    .replace(/[^a-z0-9]+/gi, '_');
  return `${shopSlug}_${prefix}${slugify(locationName)}`.replace(/__+/g, '_');
}

export function grantedScopes(connection) {
  const raw = connection.scopes_granted;
  return Array.isArray(raw) ? raw : [];
}

export function readMeta(connection) {
  return connection.meta && typeof connection.meta === 'object' ? connection.meta : {};
}

export function isoDateOnly(d) {
  return d.toISOString().slice(0, 10);
}

export function addDays(date, days) {
  const d = new Date(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function fetchWithRetry(url, opts = {}, tries = 5) {
  for (let i = 0; i < tries; i++) {
    const res = await fetch(url, opts);
    if (res.status !== 429) return res;
    const retryAfter = Number(res.headers.get('retry-after')) || 2;
    await sleep(retryAfter * 1000);
  }
  return fetch(url, opts);
}

/** A refused Shopify call, in words. An Error built from an EMPTY non-OK
 *  body has no message and prints as the bare word "Error", which is all the
 *  Shopify reviewer's failed payouts call reported on 2026-12-11. Mirrors
 *  scripts/lib/shopify-sync-core.mjs. */
export async function shopifyHttpError(res, url) {
  let body = '';
  try { body = (await res.text() || '').slice(0, 300); } catch (_) { /* no body */ }
  let where = '';
  try { where = new URL(url).pathname; } catch (_) { where = ''; }
  const err = new Error(`${res.status} ${res.statusText || ''}`.trim()
    + (where ? ` on ${where}` : '')
    + `: ${body || '(empty response body)'}`);
  err.status = res.status;
  return err;
}

/** One temporary 5xx used to abandon the whole store for the run: on
 *  2026-12-22 a single 503 on orders.json skipped the largest store.
 *  fetchWithRetry leaves a 5xx alone on purpose, because it also carries
 *  POSTs, which are not safe to repeat. getAll only ever reads, so it waits
 *  and asks again: four attempts in all, then the refusal is thrown as
 *  before. Retry-After is honoured, capped so a store cannot hold a run. */
const SERVER_ERROR_WAITS_MS = [2_000, 5_000, 15_000];
const RETRYABLE_STATUS = new Set([500, 502, 503, 504]);

async function getPage(headers, url, { wait, waits }) {
  for (let i = 0; ; i += 1) {
    const res = await fetchWithRetry(url, { headers });
    if (!RETRYABLE_STATUS.has(res.status) || i >= waits.length) return res;
    const asked = Number(res.headers.get('retry-after')) * 1000 || 0;
    // Let the connection go; nothing reads this body.
    await res.body?.cancel?.().catch(() => {});
    await wait(Math.min(Math.max(waits[i], asked), 15_000));
  }
}

export async function getAll(headers, url, { wait = sleep, waits = SERVER_ERROR_WAITS_MS } = {}) {
  let out = [];
  let nextUrl = url;

  while (nextUrl) {
    const res = await getPage(headers, nextUrl, { wait, waits });
    if (!res.ok) throw await shopifyHttpError(res, nextUrl);

    const data = await res.json();
    const firstKey = Object.keys(data || {})[0];
    const arr = firstKey ? data[firstKey] : [];
    out = out.concat(Array.isArray(arr) ? arr : []);

    const link = res.headers.get('link');
    const next = link?.split(',').find((l) => l.includes('rel="next"'));
    nextUrl = next?.match(/<([^>]+)>/)?.[1] || null;
  }

  return out;
}

function getShopifyItemType(li) {
  return (li?.properties || []).find((p) => p?.name === '_shopify_item_type')?.value || null;
}

function sumDiscountForLine(li) {
  return (li?.discount_allocations || []).reduce(
    (sum, d) => sum + Number(d?.amount || 0),
    0,
  );
}

function sumTaxForLine(li) {
  return (li?.tax_lines || []).reduce(
    (sum, t) => sum + Number(t?.price || 0),
    0,
  );
}

function moneyAmount(priceSet) {
  return Number(priceSet?.shop_money?.amount || 0);
}

function firstOrderMoney(order, ...keys) {
  for (const key of keys) {
    const amount = moneyAmount(order?.[key]);
    if (amount) return amount;
  }
  return 0;
}

/** Refund subtotal + tax per line_item_id from order.refunds */
export function buildLineItemRefundMap(order) {
  const map = new Map();
  for (const refund of order?.refunds || []) {
    for (const rli of refund?.refund_line_items || []) {
      const id = String(rli.line_item_id);
      const prev = map.get(id) || { subtotal: 0, tax: 0 };
      prev.subtotal += Number(rli.subtotal || 0);
      prev.tax += Number(rli.total_tax || 0);
      map.set(id, prev);
    }
  }
  return map;
}

function allocatePerLine(orderAmount, lineCount) {
  const count = Math.max(Number(lineCount) || 1, 1);
  return Number(orderAmount || 0) / count;
}

function computeTotalSales({
  grossSales,
  discountAmount,
  refundAmount,
  shippingAmount,
  dutiesAmount,
  additionalFeesAmount,
  taxAmount,
}) {
  const net =
    Number(grossSales || 0)
    - Number(discountAmount || 0)
    - Number(refundAmount || 0);
  return (
    net
    + Number(shippingAmount || 0)
    + Number(dutiesAmount || 0)
    + Number(additionalFeesAmount || 0)
    + Number(taxAmount || 0)
  );
}

export function computeSinceISO(now, lastSyncAt, daysBack) {
  if (lastSyncAt) {
    const d = new Date(lastSyncAt);
    d.setDate(d.getDate() - 2);
    return d.toISOString();
  }
  const d = new Date(now);
  d.setDate(d.getDate() - Number(daysBack || 2));
  return d.toISOString();
}

export function computeHistoryRange(now, historyDays) {
  const end = new Date(now);
  const start = new Date(now);
  start.setUTCDate(start.getUTCDate() - Number(historyDays || 90));
  return {
    range_start: isoDateOnly(start),
    range_end: isoDateOnly(end),
  };
}

/** Transient DB failures (statement/lock timeouts under concurrent load)
 * used to kill multi-hour history imports on a single failed chunk --
 * a 3.5h 730-day online rebuild died at 95% on exactly this. Retry each
 * chunk with backoff, splitting it in half on the final attempts so a
 * temporarily-contended table gets smaller, faster statements. */
const TRANSIENT_DB_ERROR = /statement timeout|lock timeout|canceling statement|deadlock detected|connection/i;

export async function upsertInChunks(supabase, table, rows, onConflict, chunkSize = 500) {
  if (!rows.length) return 0;

  for (const group of chunk(rows, chunkSize)) {
    let lastMessage = null;
    let done = false;
    for (let attempt = 0; attempt < 4 && !done; attempt++) {
      const pieces = attempt < 2 ? [group] : chunk(group, Math.ceil(group.length / 2));
      lastMessage = null;
      for (const piece of pieces) {
        const { error } = await supabase.from(table).upsert(piece, { onConflict });
        if (error) { lastMessage = error.message; break; }
      }
      if (!lastMessage) { done = true; break; }
      if (!TRANSIENT_DB_ERROR.test(lastMessage)) break;
      await sleep(2000 * (attempt + 1));
    }
    if (!done) throw new Error(`${table} upsert failed: ${lastMessage}`);
  }

  return rows.length;
}

export async function loadLocationMap(supabase, companyEntityId) {
  const byShopifyId = new Map();

  // Primary source: shopify_location_mappings (set via integrations UI)
  const { data: mappings, error: mappingsError } = await supabase
    .from('shopify_location_mappings')
    .select('shopify_location_id, silo_location_code, location_id')
    .eq('company_entity_id', companyEntityId);

  if (mappingsError) throw new Error(`shopify_location_mappings load failed: ${mappingsError.message}`);

  // Fetch location names for mapped location_ids
  const locationIds = [...new Set((mappings || []).map((m) => m.location_id).filter(Boolean))];
  const nameById = new Map();
  if (locationIds.length) {
    const { data: locs, error: locsError } = await supabase
      .from('locations')
      .select('id, location_name')
      .in('id', locationIds);
    if (locsError) throw new Error(`locations name load failed: ${locsError.message}`);
    for (const l of locs || []) nameById.set(l.id, l.location_name);
  }

  for (const m of mappings || []) {
    const tag = slugify(m.silo_location_code);
    const entry = {
      location_tag: tag,
      location_name: nameById.get(m.location_id) || m.silo_location_code || tag,
    };
    for (const key of shopifyLocationKeys(m.shopify_location_id)) {
      byShopifyId.set(normalizeShopifyLocationId(key), entry);
    }
  }

  // Fallback: locations.shopify_location_id (legacy direct mapping)
  const { data, error } = await supabase
    .from('locations')
    .select('location_code, location_name, shopify_location_id')
    .eq('company_entity_id', companyEntityId)
    .not('shopify_location_id', 'is', null);

  if (error) throw new Error(`locations load failed: ${error.message}`);

  for (const row of data || []) {
    const tag = slugify(row.location_code || row.location_name);
    const entry = {
      location_tag: tag,
      location_name: row.location_name || row.location_code || tag,
    };
    for (const key of shopifyLocationKeys(row.shopify_location_id)) {
      if (!byShopifyId.has(normalizeShopifyLocationId(key))) {
        byShopifyId.set(normalizeShopifyLocationId(key), entry);
      }
    }
  }

  return byShopifyId;
}

/** SILO locations explicitly linked via locations.shopify_location_id */
export async function loadSiloMappedLocations(supabase, companyEntityId) {
  const { data, error } = await supabase
    .from('locations')
    .select('location_code, location_name, shopify_location_id')
    .eq('company_entity_id', companyEntityId)
    .not('shopify_location_id', 'is', null);

  if (error) throw new Error(`locations load failed: ${error.message}`);

  return (data || []).map((row) => {
    const tag = slugify(row.location_code || row.location_name);
    return {
      location_tag: tag,
      location_name: row.location_name || row.location_code || tag,
      shopify_location_id: String(row.shopify_location_id),
    };
  });
}

function buildSiloMappedByShopifyId(siloMappedLocations) {
  const map = new Map();
  for (const entry of siloMappedLocations || []) {
    for (const key of shopifyLocationKeys(entry.shopify_location_id)) {
      map.set(normalizeShopifyLocationId(key), entry);
    }
  }
  return map;
}

/** Shopify location ids present on an order payload (no extra API calls). */
export function shopifyLocationIdsOnOrder(order) {
  const ids = [];
  const add = (id) => {
    const raw = id != null && id !== '' ? String(id) : null;
    if (raw && !ids.includes(raw)) ids.push(raw);
  };

  add(order?.location_id);
  for (const f of order?.fulfillments || []) add(f?.location_id);
  for (const li of order?.line_items || []) add(li?.location_id);

  return ids;
}

/**
 * Resolve SILO location_tag/name for sales_by_day aggregation only.
 * Uses Shopify location ids when present, then SILO shopify_location_id mapping.
 * Does not alter product/order metadata fields.
 */
export function resolveSalesRowLocation({
  order,
  lineItem,
  locationMap,
  connection,
}) {
  const candidateIds = [];
  if (lineItem?.location_id) candidateIds.push(String(lineItem.location_id));
  for (const id of shopifyLocationIdsOnOrder(order)) {
    if (!candidateIds.includes(id)) candidateIds.push(id);
  }

  for (const id of candidateIds) {
    for (const key of shopifyLocationKeys(id)) {
      const hit = locationMap.get(normalizeShopifyLocationId(key));
      if (hit) return { location_tag: hit.location_tag, location_name: hit.location_name };
    }
  }

  // No location_id on order — if exactly one mapping exists for this connection, use it
  if (!candidateIds.length && locationMap.size === 1) {
    const hit = [...locationMap.values()][0];
    return { location_tag: hit.location_tag, location_name: hit.location_name };
  }

  // Fall back to the connection's default_location_code (set per-store in shopify_connections)
  if (connection?.default_location_code) {
    const tag = slugify(connection.default_location_code);
    return { location_tag: tag, location_name: connection.default_location_code };
  }

  // Nothing mapped and nothing typed: label the sale with the Shopify store's
  // own name rather than dropping it.
  return storeNameLocation(connection);
}

/**
 * Last-resort sales location: the Shopify store itself. The TAG comes from the
 * myshopify domain, which never changes, so renaming the store in Shopify
 * relabels its rows instead of splitting its history across two tags. The NAME
 * is the store's name (refreshed from shop.json by runShopDomainsSync), falling
 * back to the domain. No locations row is created, so these sales report as an
 * unclassified channel until someone maps the real location.
 */
export function storeNameLocation(connection) {
  const domain = String(connection?.shop_domain || '').trim().toLowerCase();
  if (!domain) return null;
  const handle = domain.replace(/\.myshopify\.com$/, '');
  const name = String(connection?.shop_name || '').replace(/\s+/g, ' ').trim();
  return { location_tag: slugify(`shopify_${handle}`), location_name: name || handle };
}

/** Remove shopify_api sales for one shop only (safe for multi-store companies).
 *
 * `from`/`to` BOUND the delete to one date range, inclusive of both ends.
 * A history import must pass the range it is about to re-import: without a
 * bound this walks from the shop's oldest row to today and deletes everything,
 * so a 60-day re-import used to erase nine years of sales and restore two
 * months. Only a caller that genuinely means "every shopify_api row for this
 * shop" omits the range.
 *
 * `keepRefunds` spares rows with `total_orders = 0`. A history window fetches
 * orders by created_at, but a refund row is dated by the REFUND -- which is
 * why runHistoryChunk keeps refund rows regardless of the window they land in.
 * An order created six months ago and refunded yesterday has its refund row
 * inside a 60-day window while its parent order is outside the fetch, so
 * deleting it loses it for good and overstates net sales. `total_orders` is
 * nullable, so `neq(0)` also spares a null row: sparing one stale row is the
 * cheaper mistake of the two.
 *
 * Returns the range it deleted, or null when there was nothing to delete.
 */
export async function purgeShopifySalesForShop(supabase, companyEntityId, shopDomain, {
  from = null,
  to = null,
  keepRefunds = false,
} = {}) {
  // High-volume shops (main store: ~400k rows) exceed the API statement
  // timeout on a single DELETE — walk the date range in 60-day slices.
  const { data: oldest, error: boundsError } = await supabase
    .from('sales_by_day')
    .select('day_date')
    .eq('company_entity_id', companyEntityId)
    .eq('shop_domain', shopDomain)
    .eq('source', SOURCE)
    .order('day_date', { ascending: true })
    .limit(1);
  if (boundsError) throw new Error(`sales_by_day purge failed: ${boundsError.message}`);
  if (!oldest?.length) return null;

  // Start no earlier than `from`, so rows older than the window survive even
  // though the shop has them; end at `to`, so rows newer than the window do.
  let cursor = from && from > oldest[0].day_date ? from : oldest[0].day_date;
  const end = to || isoDateOnly(addDays(new Date(), 2));
  if (cursor > end) return null;
  const purged = { from: cursor, to: end };
  while (cursor <= end) {
    const sliceEnd = isoDateOnly(addDays(new Date(`${cursor}T00:00:00Z`), 60));
    let q = supabase
      .from('sales_by_day')
      .delete()
      .eq('company_entity_id', companyEntityId)
      .eq('shop_domain', shopDomain)
      .eq('source', SOURCE)
      .gte('day_date', cursor)
      .lte('day_date', sliceEnd < end ? sliceEnd : end);
    if (keepRefunds) q = q.neq('total_orders', 0);
    const { error } = await q;
    if (error) throw new Error(`sales_by_day purge failed: ${error.message}`);
    if (sliceEnd >= end) break;
    cursor = isoDateOnly(addDays(new Date(`${sliceEnd}T00:00:00Z`), 1));
  }
  return purged;
}

/** @deprecated Prefer purgeShopifySalesForShop — company-wide purge breaks multi-store imports. */
export async function purgeShopifySalesForCompany(supabase, companyEntityId) {
  const { error } = await supabase
    .from('sales_by_day')
    .delete()
    .eq('company_entity_id', companyEntityId)
    .eq('source', SOURCE);

  if (error) throw new Error(`sales_by_day purge failed: ${error.message}`);
}

export async function purgeShopifyInventoryForConnection(supabase, companyEntityId, shopDomain) {
  const { error } = await supabase
    .from('inventory_on_hand')
    .delete()
    .eq('company_entity_id', companyEntityId)
    .eq('shop_domain', shopDomain)
    .eq('source', SOURCE);

  if (error) throw new Error(`inventory_on_hand purge failed: ${error.message}`);
}

/** Does an explicit mapping exist for this Shopify location? Distinguishes a
 *  tag that came from a mapping from one resolveLocation fell back to. */
export function isLocationMapped(shopifyLoc, dbMap) {
  for (const key of shopifyLocationKeys(shopifyLoc?.id)) {
    if (dbMap.get(normalizeShopifyLocationId(key))) return true;
  }
  return false;
}

/**
 * Resolve SILO location_tag/name for a Shopify location, with the SAME
 * precedence the sales path uses (resolveSalesRowLocation): an explicit
 * mapping, then the connection's typed default_location_code, then the store
 * itself.
 *
 * This used to return null for an unmapped location, and runInventorySnapshot
 * skipped it. For a store nobody had mapped yet that meant EVERY location was
 * skipped, so the snapshot wrote zero rows and still reported success -- a
 * newly connected store showed no inventory at all until someone mapped its
 * locations one at a time in Integrations (hhoutfitter.myshopify.com, 16
 * locations, 0 rows, 2026-10-12; i09sb0-6m, 52 "successful" snapshots, 0 rows).
 * Sales never had that hole: an unmapped sale is labelled with the store
 * rather than dropped. Inventory now does the same, so mapping is an override
 * that splits a store into its real locations rather than a precondition for
 * having any inventory at all.
 *
 * null is still possible, and still means skip: a connection with no
 * shop_domain has nothing to name the fallback after.
 */
export function resolveLocation(connection, shopifyLoc, dbMap) {
  for (const key of shopifyLocationKeys(shopifyLoc.id)) {
    const hit = dbMap.get(normalizeShopifyLocationId(key));
    if (hit) return hit;
  }

  // Fall back to the connection's default_location_code (set per-store in
  // shopify_connections), exactly as the sales path does.
  if (connection?.default_location_code) {
    const tag = slugify(connection.default_location_code);
    return { location_tag: tag, location_name: connection.default_location_code };
  }

  // Nothing mapped and nothing typed: label the stock with the Shopify store
  // itself rather than dropping it. Same tag the store's unmapped SALES carry,
  // so the two tie out.
  return storeNameLocation(connection);
}

export async function buildSalesRow({
  companyEntityId,
  locationTag,
  locationName,
  shopDomain,
  orderDate,
  sku,
  productName,
  productType,
  vendorOriginal,
  qty,
  grossSales,
  discountAmount,
  refundAmount,
  taxAmount,
  shippingAmount,
  dutiesAmount = 0,
  additionalFeesAmount = 0,
  totalSales,
  syncedAt,
  batchId,
}) {
  const rowHash = await hashRow([
    companyEntityId,
    locationTag,
    orderDate,
    sku || '',
    productName || '',
    shopDomain || '',
    SOURCE,
  ]);

  const netSales =
    Number(grossSales || 0)
    - Number(discountAmount || 0)
    - Number(refundAmount || 0);
  const resolvedTotalSales = totalSales ?? computeTotalSales({
    grossSales,
    discountAmount,
    refundAmount,
    shippingAmount,
    dutiesAmount,
    additionalFeesAmount,
    taxAmount,
  });

  return {
    company_entity_id: companyEntityId,
    location_tag: locationTag,
    location_name: locationName,
    source: SOURCE,
    day_date: orderDate,
    product_name: productName || null,
    sku: sku || null,
    product_type: productType || null,
    vendor_original: vendorOriginal || null,
    total_quantity_sold: qty || 0,
    total_orders: 1,
    total_gross_sales: grossSales || 0,
    total_discounts: discountAmount || 0,
    total_refunds: refundAmount || 0,
    total_net_sales: netSales,
    taxes: taxAmount || 0,
    shipping: shippingAmount || 0,
    total_sales: resolvedTotalSales,
    shop_domain: shopDomain,
    sync_batch_id: batchId,
    synced_at: syncedAt,
    row_hash: rowHash,
  };
}

/**
 * Negative row for a refund, dated by the refund's processed date (Shopify
 * sales-report / Better Reports parity). Hashed per order + date + sku:
 * refunds are immutable in Shopify, so these rows are additive-only — they
 * are marked total_orders = 0 and exempted from day-rebuild deletes.
 */
export async function buildRefundRow({
  companyEntityId,
  locationTag,
  locationName,
  shopDomain,
  refundDate,
  sku,
  productName,
  productType,
  vendorOriginal,
  orderId,
  qtyDelta,
  refundAmount,
  taxDelta,
  shippingDelta,
  netDelta,
  totalDelta,
  syncedAt,
  batchId,
}) {
  const rowHash = await hashRow([
    companyEntityId,
    locationTag,
    refundDate,
    sku || '',
    productName || '',
    shopDomain || '',
    String(orderId ?? ''),
    'refund',
    SOURCE,
  ]);

  return {
    company_entity_id: companyEntityId,
    location_tag: locationTag,
    location_name: locationName,
    source: SOURCE,
    day_date: refundDate,
    product_name: productName || null,
    sku: sku || null,
    product_type: productType || null,
    vendor_original: vendorOriginal || null,
    total_quantity_sold: qtyDelta || 0,
    total_orders: 0,
    total_gross_sales: 0,
    total_discounts: 0,
    total_refunds: refundAmount || 0,
    total_net_sales: netDelta || 0,
    taxes: taxDelta || 0,
    shipping: shippingDelta || 0,
    total_sales: totalDelta || 0,
    shop_domain: shopDomain,
    sync_batch_id: batchId,
    synced_at: syncedAt,
    row_hash: rowHash,
  };
}

/**
 * Drop the copies of these refunds that an earlier sync filed under another
 * location.
 *
 * A refund row is exempt from the day swap and is written by row_hash, and its
 * hash carries the location tag. So when a location is mapped or renamed and
 * the order is fetched again, the refund is INSERTED under the new tag and
 * nothing removes the old one: it is subtracted twice for ever.
 *
 * The rows hold no order id, so which row is an old copy is decided in the
 * database by recomputing the hash with this order's id and the row's own tag
 * (shopify_drop_retagged_refunds, 20261229170000). Called AFTER the rows are
 * written; it removes nothing unless every current row of the refund is there.
 */
export async function dropRetaggedRefunds(supabase, connection, refundKeys = []) {
  let dropped = 0;
  for (let i = 0; i < refundKeys.length; i += 500) {
    const { data, error } = await supabase.rpc('shopify_drop_retagged_refunds', {
      p_company: connection.company_entity_id,
      p_shop: connection.shop_domain,
      p_source: SOURCE,
      p_refunds: refundKeys.slice(i, i + 500),
    });
    // This code is live the moment it merges and the migration applies minutes
    // later. A function that is not there yet is the old behaviour, not a
    // failed sync; anything else is loud.
    if (error?.code === 'PGRST202') return dropped;
    if (error) throw new Error(`sales_by_day refund cleanup failed: ${error.message}`);
    dropped += Number(data) || 0;
  }
  return dropped;
}

export function collapseSalesRows(rows) {
  const byHash = new Map();

  for (const row of rows) {
    const existing = byHash.get(row.row_hash);
    if (!existing) {
      byHash.set(row.row_hash, { ...row });
      continue;
    }

    existing.total_quantity_sold += row.total_quantity_sold || 0;
    existing.total_orders += row.total_orders || 0;
    existing.total_gross_sales += Number(row.total_gross_sales || 0);
    existing.total_discounts += Number(row.total_discounts || 0);
    existing.total_refunds += Number(row.total_refunds || 0);
    existing.total_net_sales += Number(row.total_net_sales || 0);
    existing.taxes += Number(row.taxes || 0);
    existing.shipping += Number(row.shipping || 0);
    existing.total_sales += Number(row.total_sales || 0);
  }

  return [...byHash.values()];
}

/** Used only by loadSkuMeta below, which labels historical sales with a
 * product name/type regardless of whether the product is still sellable
 * today — active-only would mismatch a variant to no product once its
 * parent is archived/unpublished on this store, silently falling back to
 * the SKU as the "name" for every sale of it from then on. */
const PRODUCT_STATUSES_FOR_LABELING = ['active', 'archived', 'draft'];

export async function loadSkuMeta(headers, base) {
  const [variants, ...productsByStatus] = await Promise.all([
    getAll(headers, `${base}/variants.json?limit=250`),
    ...PRODUCT_STATUSES_FOR_LABELING.map((status) => getAll(headers, `${base}/products.json?limit=250&status=${status}`)),
  ]);
  const productById = new Map();
  for (const products of productsByStatus) {
    for (const p of products) productById.set(String(p.id), p);
  }
  const skuMeta = new Map();

  for (const v of variants) {
    if (!v?.sku) continue;
    const p = productById.get(String(v.product_id)) || {};
    skuMeta.set(v.sku, {
      product_title: (p.title || '').trim() || v.sku,
      product_type:
        p.product_type ||
        p.product_category?.product_taxonomy_node?.full_name ||
        null,
      vendor_original: p.vendor || null,
    });
  }

  return skuMeta;
}

export function serializeSkuMetaCache(skuMeta) {
  if (!skuMeta || !(skuMeta instanceof Map)) return null;
  return Object.fromEntries(skuMeta);
}

export function deserializeSkuMetaCache(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return new Map(Object.entries(raw));
}

/** Recompute window counts from cursor (accurate after retries / CPU-limit interrupts). */
export function computeBackfillProgress(state) {
  if (!state?.range_start || !state?.range_end) return state;
  const chunkDays = state.chunk_days || DEFAULT_CHUNK_DAYS;
  const windows = planHistoryWindows(state.range_start, state.range_end, chunkDays);
  const windowsTotal = windows.length;
  let windowsDone = 0;
  const cursor = state.cursor;
  if (cursor) {
    for (const win of windows) {
      if (win.window_end <= cursor) windowsDone += 1;
      else break;
    }
  }
  return {
    ...state,
    windows_total: windowsTotal,
    windows_done: windowsDone,
  };
}

export async function fetchShopifyLocations(connection) {
  const apiVersion = connection.api_version || DEFAULT_API_VERSION;
  const base = `https://${connection.shop_domain}/admin/api/${apiVersion}`;
  const headers = {
    'X-Shopify-Access-Token': connection.access_token,
    'Content-Type': 'application/json',
  };
  const locations = await getAll(headers, `${base}/locations.json?limit=250`);
  return (locations || []).map((loc) => ({
    id: String(loc.id),
    name: loc.name || '',
    active: loc.active !== false,
    address1: loc.address1 || null,
    city: loc.city || null,
    province: loc.province || null,
    country: loc.country || null,
  }));
}

async function loadLocationContext(supabase, connection, headers, base) {
  const [dbLocationMap, siloMappedLocations] = await Promise.all([
    loadLocationMap(supabase, connection.company_entity_id),
    loadSiloMappedLocations(supabase, connection.company_entity_id),
  ]);
  const siloMappedByShopifyId = buildSiloMappedByShopifyId(siloMappedLocations);
  const locations = await getAll(headers, `${base}/locations.json?limit=250`);
  const locationById = new Map();
  const locationInfoById = new Map();

  for (const loc of locations) {
    const info = resolveLocation(connection, loc, dbLocationMap);
    if (!info) {
      console.warn(`[inventory] Cannot name Shopify location "${loc.name}" (${loc.id}) — no mapping, no default and no shop domain, skipping`);
      continue;
    }
    locationById.set(String(loc.id), info.location_tag);
    locationInfoById.set(String(loc.id), info);
  }

  return {
    locations,
    locationById,
    locationInfoById,
    siloMappedLocations,
    siloMappedByShopifyId,
    dbLocationMap,
  };
}

/* ── Test orders, and the one kind of store where they are the only orders ──
 * A Shopify DEVELOPMENT store cannot take a real payment, so every order it
 * has is a test order and dropping them imports nothing -- which is what
 * Shopify's App Store reviewer saw on 2026-12-11 (requirement 2.1.4). The
 * store itself says which kind it is; that answer is cached on the connection
 * as data, and unknown means "a real store". Mirrors
 * scripts/lib/shopify-sync-core.mjs, which carries the full note. */
export const DEV_STORE_PLAN_NAMES = new Set([
  'partner_test', 'affiliate', 'staff', 'staff_business', 'plus_partner_sandbox', 'dev_preview',
]);

export function includesTestOrders(connection) {
  return connection?.meta?.shop_plan?.partner_development === true;
}

/** REST only here: this copy has no GraphQL client. plan_name is the same
 *  fact `shop.plan.partnerDevelopment` reports. */
export async function readShopPlan(connection, { fetchJson = null } = {}) {
  const apiVersion = connection.api_version || DEFAULT_API_VERSION;
  const base = `https://${connection.shop_domain}/admin/api/${apiVersion}`;
  const headers = {
    'X-Shopify-Access-Token': connection.access_token,
    'Content-Type': 'application/json',
  };
  try {
    let shop;
    if (fetchJson) {
      shop = (await fetchJson(`${base}/shop.json`, headers))?.shop;
    } else {
      // One attempt: an optional probe must not sit on the default retry
      // ladder ahead of the import that matters.
      const res = await fetchWithRetry(`${base}/shop.json`, { headers }, 1);
      if (!res.ok) throw await shopifyHttpError(res, `${base}/shop.json`);
      shop = (await res.json())?.shop;
    }
    const planName = shop?.plan_name ? String(shop.plan_name) : null;
    if (!planName) return null;
    return {
      partner_development: DEV_STORE_PLAN_NAMES.has(planName),
      display_name: shop?.plan_display_name || null,
      plan_name: planName,
      source: 'rest',
      read_at: new Date().toISOString(),
    };
  } catch (_) {
    return null;
  }
}

export const SHOP_PLAN_TTL_MS = 24 * 60 * 60 * 1000;

export async function ensureShopPlan(supabase, connection, opts = {}) {
  const stored = connection?.meta?.shop_plan;
  const readAt = stored?.read_at ? Date.parse(stored.read_at) : NaN;
  if (stored && Number.isFinite(readAt) && Date.now() - readAt < SHOP_PLAN_TTL_MS) return stored;

  const plan = await readShopPlan(connection, opts);
  if (!plan) {
    const keeping = stored
      ? (stored.partner_development === true
        ? ', keeping the stored answer: it is still treated as a development store, from a reading that is now out of date'
        : ', keeping the stored answer: it is still treated as a real store, from a reading that is now out of date')
      : '. With no stored answer it is treated as a real store, so test orders are not imported';
    console.warn(`[warn] ${connection.shop_domain}: Shopify would not say which kind of store this is`
      + `${keeping}.`);
    return stored || null;
  }
  if (stored?.partner_development === true && plan.partner_development === false) {
    console.warn(`[warn] ${connection.shop_domain} is no longer a Shopify development store. Orders`
      + ' imported while it was one were its test orders and are still in SILO; start a fresh'
      + ' history import for this store to replace them.');
  }

  // This run uses it whether or not the row can be written. While a backfill
  // is RUNNING nothing is written at all: `meta` also carries
  // history_backfill, and writing the whole column back is the stomp
  // history-chunk-persist.mjs exists to prevent -- the answer is held in
  // memory for this import instead. Mirrors scripts/lib/shopify-sync-core.mjs.
  const backfillRunning = connection?.meta?.history_backfill?.status === 'running';
  if (connection.id && supabase && !backfillRunning) {
    const { data: fresh } = await supabase
      .from('shopify_connections').select('meta').eq('id', connection.id).maybeSingle();
    const base = fresh?.meta && typeof fresh.meta === 'object' ? fresh.meta : (connection.meta || {});
    const merged = { ...base, shop_plan: plan };
    await supabase.from('shopify_connections').update({ meta: merged }).eq('id', connection.id);
    connection.meta = merged;
    return plan;
  }
  connection.meta = { ...(connection.meta || {}), shop_plan: plan };
  return plan;
}

export async function ordersToSalesRows({
  orders,
  connection,
  locationMap,
  skuMeta,
  syncedAt,
  batchId,
}) {
  const domain = connection.shop_domain;
  const dayMap = new Map();
  const refundRows = [];
  // Every tag THIS fetch files one refund under, so dropRetaggedRefunds() can
  // tell a copy an earlier sync left behind from a row that belongs.
  const refundKeys = new Map();
  const addRefund = async (args) => {
    const row = await buildRefundRow(args);
    refundRows.push(row);
    const id = JSON.stringify([row.day_date, row.sku, row.product_name, String(args.orderId ?? '')]);
    const key = refundKeys.get(id) || {
      day: row.day_date, sku: row.sku, product_name: row.product_name, order_id: String(args.orderId ?? ''), keep: [],
    };
    if (!key.keep.includes(row.row_hash)) key.keep.push(row.row_hash);
    refundKeys.set(id, key);
  };
  let newestOrderStamp = null;
  let newestUpdatedStamp = null;
  const skipped = { cancelled_orders: 0, gift_card_lines: 0, no_location_lines: 0, test_orders: 0 };
  const keepTestOrders = includesTestOrders(connection);

  for (const order of orders) {
    newestUpdatedStamp = maxIso(newestUpdatedStamp, order.updated_at || order.created_at);

    // Shopify sales reports INCLUDE cancelled orders: the sale stays on the
    // books and any cancellation refund shows up as a Return dated when it
    // was processed. Skipping them hid $24.3k gross / $23.0k discounts of
    // cancelled TikTok-Shop "Seller discount" orders on 2026-06-07 alone —
    // the bulk of the BI-vs-Shopify report variance. Only test orders are
    // excluded. cancelled_orders is still counted for observability.
    if (order.test) {
      if (!keepTestOrders) { skipped.test_orders += 1; continue; }
    }
    if (order.cancelled_at) skipped.cancelled_orders += 1;

    newestOrderStamp = maxIso(newestOrderStamp, order.created_at);

    const orderDate = (order.created_at || '').slice(0, 10);

    // Gift card sales are liabilities, not sales, in Shopify reporting.
    skipped.gift_card_lines += (order.line_items || []).filter((li) => li?.gift_card).length;
    const lineItems = (order.line_items || []).filter((li) => !li?.gift_card && (li?.sku || li?.title || Number(li?.price) > 0 || getShopifyItemType(li)));
    const lineCount = lineItems.length || 1;

    // total_shipping_price_set is the PRE-discount shipping charge. Shopify
    // sales reports show shipping net of shipping discounts (e.g. a 100%-off
    // "Baseballism Fast Pass" code books as $0, not $9.99), and that discount
    // lives only on shipping_lines[].discounted_price(_set) — no refund object
    // is created. Refunded shipping stays separate: it's booked as negative
    // [Shipping] rows on the refund's processed date below.
    const shippingLines = Array.isArray(order.shipping_lines) ? order.shipping_lines : [];
    const orderShippingGross = shippingLines.length
      ? shippingLines.reduce((sum, sl) => {
        const set = sl?.discounted_price_set || sl?.price_set;
        return sum + (set ? moneyAmount(set) : Number(sl?.discounted_price ?? sl?.price ?? 0));
      }, 0)
      : firstOrderMoney(order, 'total_shipping_price_set', 'current_total_shipping_price_set');
    const orderDuties = firstOrderMoney(
      order,
      'original_total_duties_set',
      'total_duties_set',
      'current_total_duties_set',
    );
    const orderAdditionalFees = firstOrderMoney(
      order,
      'original_total_additional_fees_set',
      'current_total_additional_fees_set',
    );

    // Tax charged on shipping lives on shipping_lines[].tax_lines, never on a
    // line_item — Shopify's Taxes column includes it, so allocate it per line
    // alongside the shipping charge itself.
    const orderShippingTax = (order.shipping_lines || []).reduce(
      (sum, sl) => sum + (sl?.tax_lines || []).reduce((s, t) => s + Number(t?.price || 0), 0),
      0,
    );

    const shippingShare = allocatePerLine(orderShippingGross, lineCount);
    const shippingTaxShare = allocatePerLine(orderShippingTax, lineCount);
    const dutiesShare = allocatePerLine(orderDuties, lineCount);
    const feesShare = allocatePerLine(orderAdditionalFees, lineCount);

    for (const li of lineItems) {
      const qty = Number(li.quantity || 0);
      const price = Number(li.price || 0);
      const discount = sumDiscountForLine(li);
      // Refunds are NOT netted into the sale day — they're booked as negative
      // rows on the refund's processed date below (Shopify report parity).
      const refundAmount = 0;
      const tax = sumTaxForLine(li) + shippingTaxShare;

      const resolvedLoc = resolveSalesRowLocation({
        order,
        lineItem: li,
        locationMap,
        connection,
      });
      if (!resolvedLoc) {
        skipped.no_location_lines += 1;
        continue;
      }
      const { location_tag: locationTag, location_name: locationName } = resolvedLoc;

      const grossSales = price * qty;
      const totalSales = computeTotalSales({
        grossSales,
        discountAmount: discount,
        refundAmount,
        shippingAmount: shippingShare,
        dutiesAmount: dutiesShare,
        additionalFeesAmount: feesShare,
        taxAmount: tax,
      });
      const shopifyItemType = getShopifyItemType(li);
      const effectiveSku = li.sku || li.title || shopifyItemType || 'None';
      const metaSku = (li.sku && skuMeta.get(li.sku)) || {};
      // li.title is the real per-order-line product name. skuMeta is keyed by
      // SKU alone and silently picks one arbitrary product's title/type when
      // two Shopify listings share a SKU (a renamed/relisted product, or a
      // duplicate never-launched variant) -- see the 2026-08-21 "Doubles and
      // Bubbles Cap - Toddler" misattribution, where a never-launched product
      // sharing a SKU with the real Youth cap collected its sales. Preferring
      // li.title, and folding it into the merge key below, keeps same-SKU
      // products as separate sales_by_day rows instead of one merged row
      // stamped with whichever title happened to win the catalog lookup.
      const productName = li.title || metaSku.product_title || null;

      const key = [orderDate, locationTag, effectiveSku, productName].join('||');
      const cur = dayMap.get(key);

      if (!cur) {
        dayMap.set(
          key,
          await buildSalesRow({
            companyEntityId: connection.company_entity_id,
            locationTag,
            locationName,
            shopDomain: domain,
            orderDate,
            sku: effectiveSku,
            productName,
            productType: metaSku.product_type || shopifyItemType || null,
            vendorOriginal: metaSku.vendor_original || null,
            qty,
            grossSales,
            discountAmount: discount,
            refundAmount,
            taxAmount: tax,
            shippingAmount: shippingShare,
            dutiesAmount: dutiesShare,
            additionalFeesAmount: feesShare,
            totalSales,
            syncedAt,
            batchId,
          }),
        );
      } else {
        cur.total_quantity_sold += qty;
        cur.total_orders += 1;
        cur.total_gross_sales += grossSales;
        cur.total_discounts += discount;
        cur.total_refunds += refundAmount;
        cur.total_net_sales += grossSales - discount - refundAmount;
        cur.taxes += tax;
        cur.shipping += shippingShare;
        cur.total_sales += totalSales;
      }
    }

    // Returns: negative rows dated by the refund's processed date, matching
    // Shopify sales reports / Better Reports (which book money-out on the day
    // it happened, not as a restatement of the original order day).
    const lineItemById = new Map((order.line_items || []).map((li) => [String(li.id), li]));

    for (const refund of order.refunds || []) {
      const refundDate = (refund.processed_at || refund.created_at || '').slice(0, 10);
      if (!refundDate) continue;

      for (const rli of refund.refund_line_items || []) {
        const li = lineItemById.get(String(rli.line_item_id));
        if (li?.gift_card) continue;

        const resolvedLoc = resolveSalesRowLocation({ order, lineItem: li, locationMap, connection });
        if (!resolvedLoc) {
          skipped.no_location_lines += 1;
          continue;
        }

        const subtotal = Number(rli.subtotal || 0);
        const taxRefund = Number(rli.total_tax || 0);
        const shopifyItemType = getShopifyItemType(li);
        const effectiveSku = li?.sku || li?.title || shopifyItemType || 'None';
        const metaSku = (li?.sku && skuMeta.get(li.sku)) || {};

        await addRefund({
          companyEntityId: connection.company_entity_id,
          locationTag: resolvedLoc.location_tag,
          locationName: resolvedLoc.location_name,
          shopDomain: domain,
          refundDate,
          sku: effectiveSku,
          productName: li?.title || metaSku.product_title || null,
          productType: metaSku.product_type || shopifyItemType || null,
          vendorOriginal: metaSku.vendor_original || null,
          orderId: order.id,
          qtyDelta: -Number(rli.quantity || 0),
          refundAmount: subtotal,
          taxDelta: -taxRefund,
          shippingDelta: 0,
          netDelta: -subtotal,
          totalDelta: -(subtotal + taxRefund),
          syncedAt,
          batchId,
        });
      }

      // Order-level pieces: refunded shipping and refund discrepancies.
      let shippingRefund = 0;
      let shippingTax = 0;
      let discrepancy = 0;
      let discrepancyTax = 0;
      for (const rsl of refund.refund_shipping_lines || []) {
        shippingRefund += moneyAmount(rsl.subtotal_amount_set) || Number(rsl.subtotal || 0);
      }
      for (const adj of refund.order_adjustments || []) {
        const kind = String(adj?.kind || '').toLowerCase();
        if (kind.includes('shipping')) {
          shippingRefund += Math.abs(Number(adj.amount || 0));
          shippingTax += Math.abs(Number(adj.tax_amount || 0));
        } else {
          // adjustment amounts are negative when money is returned
          discrepancy += Number(adj.amount || 0);
          discrepancyTax += Number(adj.tax_amount || 0);
        }
      }

      if (shippingRefund || shippingTax || discrepancy || discrepancyTax) {
        const resolvedLoc = resolveSalesRowLocation({ order, lineItem: null, locationMap, connection });
        if (!resolvedLoc) {
          skipped.no_location_lines += 1;
        } else {
          if (shippingRefund || shippingTax) {
            await addRefund({
              companyEntityId: connection.company_entity_id,
              locationTag: resolvedLoc.location_tag,
              locationName: resolvedLoc.location_name,
              shopDomain: domain,
              refundDate,
              sku: '[Shipping]',
              productName: '[Shipping]',
              productType: null,
              vendorOriginal: null,
              orderId: order.id,
              qtyDelta: 0,
              refundAmount: 0,
              taxDelta: -shippingTax,
              shippingDelta: -shippingRefund,
              netDelta: 0,
              totalDelta: -(shippingRefund + shippingTax),
              syncedAt,
              batchId,
            });
          }
          if (discrepancy || discrepancyTax) {
            await addRefund({
              companyEntityId: connection.company_entity_id,
              locationTag: resolvedLoc.location_tag,
              locationName: resolvedLoc.location_name,
              shopDomain: domain,
              refundDate,
              sku: '[Refund discrepancy]',
              productName: '[Refund discrepancy]',
              productType: null,
              vendorOriginal: null,
              orderId: order.id,
              qtyDelta: 0,
              refundAmount: -discrepancy,
              taxDelta: discrepancyTax,
              shippingDelta: 0,
              netDelta: discrepancy,
              totalDelta: discrepancy + discrepancyTax,
              syncedAt,
              batchId,
            });
          }
        }
      }
    }
  }

  return {
    salesRows: collapseSalesRows([...dayMap.values(), ...refundRows]),
    refundKeys: [...refundKeys.values()],
    newestOrderStamp,
    newestUpdatedStamp,
    skipped,
  };
}

/**
 * Order-level and line-item-level facts, derived from the same order
 * objects ordersToSalesRows() flattens into sales_by_day -- see
 * 20260817210000_shopify_order_level_analytics.sql for why this exists
 * alongside (not instead of) the flattened aggregate. No extra Shopify API
 * calls: `orders` here is the exact array already fetched for sales rows.
 * Mirrors scripts/lib/shopify-sync-core.mjs (kept in sync by hand, same as
 * the rest of this file).
 */
export function ordersToOrderRows({ orders, connection, skuMeta, syncedAt, batchId }) {
  const domain = connection.shop_domain;
  const orderRows = [];
  const lineRows = [];
  const keepTestOrders = includesTestOrders(connection);

  for (const order of orders) {
    if (order.test && !keepTestOrders) continue;

    const customer = order.customer || {};
    const customerName = [customer.first_name, customer.last_name].filter(Boolean).join(' ') || null;
    const lineItems = order.line_items || [];

    orderRows.push({
      company_entity_id: connection.company_entity_id,
      connection_id: connection.id,
      shop_domain: domain,
      order_id: String(order.id),
      order_number: order.name || (order.order_number != null ? String(order.order_number) : null),
      source_name: order.source_name || null,
      financial_status: order.financial_status || null,
      fulfillment_status: order.fulfillment_status || null,
      cancelled_at: order.cancelled_at || null,
      cancel_reason: order.cancel_reason || null,
      customer_id: customer.id != null ? String(customer.id) : null,
      customer_email: order.email || customer.email || null,
      customer_name: customerName,
      currency: order.currency || null,
      subtotal_price: Number(order.subtotal_price || 0),
      total_discounts: Number(order.total_discounts || 0),
      total_tax: Number(order.total_tax || 0),
      total_shipping: firstOrderMoney(order, 'total_shipping_price_set', 'current_total_shipping_price_set'),
      total_price: Number(order.total_price || 0),
      tags: order.tags || null,
      location_id: order.location_id != null ? String(order.location_id) : null,
      line_item_count: lineItems.length,
      shopify_created_at: order.created_at || null,
      shopify_processed_at: order.processed_at || null,
      shopify_updated_at: order.updated_at || null,
      synced_at: syncedAt,
      sync_batch_id: batchId || null,
    });

    for (const li of lineItems) {
      const metaSku = (li?.sku && skuMeta.get(li.sku)) || {};
      lineRows.push({
        company_entity_id: connection.company_entity_id,
        connection_id: connection.id,
        shop_domain: domain,
        order_id: String(order.id),
        line_item_id: String(li.id),
        sku: li.sku || null,
        product_id: li.product_id != null ? String(li.product_id) : null,
        variant_id: li.variant_id != null ? String(li.variant_id) : null,
        title: li.title || null,
        variant_title: li.variant_title || null,
        quantity: Number(li.quantity || 0),
        price: Number(li.price || 0),
        discount_allocated: sumDiscountForLine(li),
        tax_allocated: sumTaxForLine(li),
        fulfillable_quantity: Number(li.fulfillable_quantity || 0),
        fulfillment_status: li.fulfillment_status || null,
        gift_card: !!li.gift_card,
        vendor: metaSku.vendor_original || li.vendor || null,
        product_type: metaSku.product_type || getShopifyItemType(li) || null,
        synced_at: syncedAt,
        sync_batch_id: batchId || null,
      });
    }
  }

  return { orderRows, lineRows };
}

/**
 * Writes ordersToOrderRows() output. Orders are plain upserts (current state
 * simply replaces the prior row). Line items additionally need a delete pass
 * first, scoped to the touched order ids: unlike orders, a line item can
 * disappear entirely from an edited order, and upsert alone can't remove a
 * row that's no longer in the incoming set.
 */
export async function upsertOrderFacts(supabase, connection, { orders, skuMeta, syncedAt, batchId }) {
  const { orderRows, lineRows } = ordersToOrderRows({ orders, connection, skuMeta, syncedAt, batchId });
  if (!orderRows.length) return { orders_upserted: 0, order_lines_upserted: 0 };

  const orderIds = [...new Set(orderRows.map((r) => r.order_id))];
  for (const group of chunk(orderIds, 500)) {
    const { error } = await supabase
      .from('shopify_order_lines')
      .delete()
      .eq('company_entity_id', connection.company_entity_id)
      .eq('shop_domain', connection.shop_domain)
      .in('order_id', group);
    if (error) throw new Error(`shopify_order_lines rebuild delete failed: ${error.message}`);
  }

  const ordersUpserted = await upsertOrderFact(upsertInChunks, supabase, 'shopify_orders', orderRows);
  const linesUpserted = await upsertOrderFact(upsertInChunks, supabase, 'shopify_order_lines', lineRows);

  return { orders_upserted: ordersUpserted, order_lines_upserted: linesUpserted };
}

/** Sorted unique YYYY-MM-DD dates → contiguous [{start, end}] runs. */
export function contiguousDateRuns(dates) {
  const runs = [];
  for (const d of dates) {
    const last = runs[runs.length - 1];
    if (last && isoDateOnly(addDays(new Date(`${last.end}T00:00:00Z`), 1)) === d) {
      last.end = d;
    } else {
      runs.push({ start: d, end: d });
    }
  }
  return runs;
}

export function planHistoryWindows(rangeStart, rangeEnd, chunkDays) {
  const windows = [];
  let cursor = rangeStart;
  while (cursor < rangeEnd) {
    const winStart = cursor;
    const winEnd = isoDateOnly(addDays(new Date(`${cursor}T00:00:00Z`), chunkDays));
    const cappedEnd = winEnd > rangeEnd ? rangeEnd : winEnd;
    windows.push({ window_start: winStart, window_end: cappedEnd });
    if (cappedEnd === rangeEnd) break;
    cursor = cappedEnd;
  }
  return windows;
}

/** Shopify answers only the last 60 days of orders without `read_all_orders`,
 *  and returns HTTP 200 while doing it. */
export const NO_ALL_ORDERS_HISTORY_DAYS = 60;

/** The whole days of that cap a plan may claim.
 *
 * Shopify's limit is a TIMESTAMP, not a date: 60 days back lands mid-day, so
 * the earliest calendar date in a 60-day window is only partly answerable.
 * One recent order makes that window's response non-empty, and purging the
 * whole earliest date would then delete the hours Shopify would not return.
 * So a clamped plan takes the 59 days it can read end to end.
 */
export const READABLE_WHOLE_DAYS = NO_ALL_ORDERS_HISTORY_DAYS - 1;

/** The history window this connection's token can actually read.
 *
 * A self-installed app rarely has `read_all_orders`, and the integrations UI
 * offers to "import the last 60 days anyway" but used to send the original
 * 365 or 730 unchanged. With the import deleting each window it rebuilds, a
 * plan longer than the token can read is a plan to delete days Shopify will
 * never return -- so the window is clamped where the plan is made, not where
 * it is confirmed.
 *
 * Scopes that have never been recorded (no Re-test yet) are not evidence that
 * the scope is missing, so an unknown set is left unclamped; the per-window
 * purge in runHistoryChunk is what bounds that case, since it deletes nothing
 * for a window Shopify answered with no orders.
 */
export function effectiveHistoryDays(connection, requestedDays) {
  const requested = Math.max(1, Math.trunc(Number(requestedDays) || 0) || 1);
  const granted = grantedScopes(connection);
  const known = Array.isArray(granted) && granted.length > 0;
  if (!known || granted.includes('read_all_orders') || requested <= NO_ALL_ORDERS_HISTORY_DAYS) {
    return { days: requested, clamped: false };
  }
  return { days: READABLE_WHOLE_DAYS, clamped: true, requested };
}

/** Is every day of this window one Shopify will answer for in full?
 *
 * Only a fully readable window may be purged, and then it is purged whether
 * or not it came back with orders:
 *
 *  - EMPTY AND READABLE is authoritative. The last order in that period was
 *    deleted in Shopify, and leaving the old row behind overstates revenue
 *    for good. (Skipping the purge for every empty window, as the first
 *    version of this fix did, traded one silent error for another.)
 *  - NOT READABLE is not evidence of anything, empty or not. Without
 *    `read_all_orders` Shopify answers a window older than the cap with HTTP
 *    200 and no orders, and a window straddling the cap with only the part it
 *    will admit to -- so deleting the window would replace real days with
 *    nothing. This is also what protects a plan made while the scope was
 *    granted and resumed after it was revoked.
 *
 * Scopes nobody has recorded cannot establish readability either, so an
 * unknown set is treated as the capped case.
 */
export function windowFullyReadable(connection, windowStart, now = new Date()) {
  const granted = grantedScopes(connection);
  if (Array.isArray(granted) && granted.includes('read_all_orders')) return true;
  return String(windowStart) >= isoDateOnly(addDays(now, -READABLE_WHOLE_DAYS));
}

export function initHistoryBackfillState({
  historyDays,
  chunkDays = DEFAULT_CHUNK_DAYS,
  now = new Date(),
}) {
  const { range_start, range_end } = computeHistoryRange(now, historyDays);
  const windows = planHistoryWindows(range_start, range_end, chunkDays);
  return {
    status: 'running',
    target_days: historyDays,
    chunk_days: chunkDays,
    range_start,
    range_end,
    cursor: range_start,
    windows_done: 0,
    windows_total: windows.length,
    orders_total: 0,
    sales_rows_total: 0,
    started_at: now.toISOString(),
  };
}

export function nextHistoryWindow(state) {
  if (!state || state.status !== 'running') return null;
  const { cursor, range_end, chunk_days: chunkDays } = state;
  if (!cursor || cursor >= range_end) return null;

  const windowStart = cursor;
  const rawEnd = isoDateOnly(addDays(new Date(`${cursor}T00:00:00Z`), chunkDays || DEFAULT_CHUNK_DAYS));
  const windowEnd = rawEnd > range_end ? range_end : rawEnd;
  return { window_start: windowStart, window_end: windowEnd };
}

export async function fetchOrdersInWindow(headers, base, windowStart, windowEnd) {
  const minIso = new Date(`${windowStart}T00:00:00Z`).toISOString();
  const maxIsoStr = new Date(`${windowEnd}T23:59:59Z`).toISOString();
  return getAll(
    headers,
    `${base}/orders.json?status=any&created_at_min=${encodeURIComponent(minIso)}&created_at_max=${encodeURIComponent(maxIsoStr)}&limit=250`,
  );
}

export async function runHistoryChunk(supabase, connection, {
  batchId,
  skuMetaCache = null,
  locationContextCache = null,
} = {}) {
  const granted = grantedScopes(connection);
  const missing = scopesMissingForJob(granted, 'history_import');
  if (missing.length) {
    return { skipped: true, missing };
  }

  const meta = readMeta(connection);
  const state = meta.history_backfill;
  if (!state || state.status !== 'running') {
    throw new Error('No active history backfill on this connection');
  }

  // Which kind of store this is decides whether its test orders are its only
  // orders (includesTestOrders). Before the first window is fetched, after the
  // check above, so a call with no backfill to run costs no Shopify calls.
  await ensureShopPlan(supabase, connection);

  const win = nextHistoryWindow(state);
  if (!win) {
    return { done: true, state: { ...state, status: 'complete', completed_at: new Date().toISOString() } };
  }

  const apiVersion = connection.api_version || DEFAULT_API_VERSION;
  const base = `https://${connection.shop_domain}/admin/api/${apiVersion}`;
  const headers = {
    'X-Shopify-Access-Token': connection.access_token,
    'Content-Type': 'application/json',
  };
  const syncedAt = new Date().toISOString();

  const locationContext = locationContextCache || await loadLocationContext(supabase, connection, headers, base);
  const skuMeta = skuMetaCache || await loadSkuMeta(headers, base);

  // Windows are fetched on UTC bounds but rows are bucketed by the order's
  // shop-local date, so a boundary date straddles two windows. Over-fetch one
  // day on each side, then keep only the dates this window fully covers —
  // otherwise the next window's partial aggregate overwrites (via row_hash
  // upsert) the complete aggregate written by this one.
  const fetchStart = isoDateOnly(addDays(new Date(`${win.window_start}T00:00:00Z`), -1));
  const orders = await fetchOrdersInWindow(headers, base, fetchStart, win.window_end);
  const { salesRows, refundKeys, newestOrderStamp } = await ordersToSalesRows({
    orders,
    connection,
    locationMap: locationContext.dbLocationMap,
    skuMeta,
    syncedAt,
    batchId,
  });

  // Refund rows (total_orders = 0) are keyed per order + refund date and may
  // land outside the window's date range — keep them regardless; the upsert
  // is idempotent per refund.
  const isFinalWindow = win.window_end >= state.range_end;
  const keepRows = salesRows.filter((r) =>
    r.total_orders === 0
    || (r.day_date >= win.window_start
      && (isFinalWindow ? r.day_date <= win.window_end : r.day_date < win.window_end)));

  // Only a window Shopify will answer for IN FULL is purged, and such a
  // window is purged even when it came back empty: that emptiness is the
  // answer, and keeping the old rows would overstate revenue for ever. A
  // window beyond what the token can read is never purged, whether it came
  // back empty or with the fraction Shopify admits to -- deleting it would
  // replace real days with nothing. windowFullyReadable carries the reasoning.
  //
  // The range mirrors keepRows exactly: a non-final window owns up to the day
  // BEFORE its end (the boundary date belongs to the next window, which
  // over-fetches a day to complete it), so purging through window_end would
  // delete a day this window does not rewrite.
  const purgeTo = isFinalWindow
    ? win.window_end
    : isoDateOnly(addDays(new Date(`${win.window_end}T00:00:00Z`), -1));
  let purgedWindow = null;
  const readable = windowFullyReadable(connection, win.window_start);
  if (readable && purgeTo >= win.window_start) {
    purgedWindow = await purgeShopifySalesForShop(
      supabase,
      connection.company_entity_id,
      connection.shop_domain,
      { from: win.window_start, to: purgeTo, keepRefunds: true },
    );
  }

  const upserted = await upsertInChunks(supabase, 'sales_by_day', keepRows, 'row_hash');
  await dropRetaggedRefunds(supabase, connection, refundKeys);
  const orderFacts = await upsertOrderFacts(supabase, connection, { orders, skuMeta, syncedAt, batchId });

  const nextState = computeBackfillProgress({
    ...state,
    cursor: win.window_end,
    windows_done: (state.windows_done || 0) + 1,
    orders_total: (state.orders_total || 0) + orders.length,
    sales_rows_total: (state.sales_rows_total || 0) + upserted,
    last_window: win,
    last_newest_order_stamp: newestOrderStamp,
    updated_at: syncedAt,
  });

  if (nextState.cursor >= nextState.range_end) {
    nextState.status = 'complete';
    nextState.completed_at = syncedAt;
  }

  return {
    done: nextState.status === 'complete',
    state: nextState,
    chunk: {
      window_start: win.window_start,
      window_end: win.window_end,
      orders_fetched: orders.length,
      sales_rows_upserted: upserted,
      ...(purgedWindow ? { purged_range: purgedWindow } : {}),
      ...(readable ? {} : { not_purged: 'window beyond what this token can read' }),
      orders_upserted: orderFacts.orders_upserted,
      order_lines_upserted: orderFacts.order_lines_upserted,
    },
    caches: { locationContext, skuMeta },
  };
}

/**
 * Shopify Payments payouts → shopify_payouts. Feeds the Accounting Export
 * (deposit register for bank rec + monthly processing-fee journal entry).
 * Payout ids are globally unique, so duplicate connections to the same shop
 * converge on the same rows via the payout_id upsert.
 */
export async function runPayoutsSync(supabase, connection, { batchId } = {}) {
  const granted = grantedScopes(connection);
  const missing = scopesMissingForJob(granted, 'payouts_sync');
  if (missing.length) {
    return { skipped: true, missing };
  }

  const apiVersion = connection.api_version || DEFAULT_API_VERSION;
  const base = `https://${connection.shop_domain}/admin/api/${apiVersion}`;
  const headers = {
    'X-Shopify-Access-Token': connection.access_token,
    'Content-Type': 'application/json',
  };
  const syncedAt = new Date().toISOString();

  // First run pulls the full books year; after that, re-fetch a trailing
  // window so status transitions (scheduled → in_transit → paid) and late
  // adjustments update the stored rows.
  const { data: newest, error: newestError } = await supabase
    .from('shopify_payouts')
    .select('payout_date')
    .eq('company_entity_id', connection.company_entity_id)
    .eq('shop_domain', connection.shop_domain)
    .order('payout_date', { ascending: false })
    .limit(1);
  if (newestError) throw new Error(`shopify_payouts read failed: ${newestError.message}`);

  const since = newest?.length
    ? isoDateOnly(addDays(new Date(`${newest[0].payout_date}T00:00:00Z`), -14))
    : '2026-01-01';

  let payouts;
  try {
    payouts = await getAll(
      headers,
      `${base}/shopify_payments/payouts.json?limit=250&date_min=${since}`,
    );
  } catch (err) {
    // Three different facts, and only 404 is "this store has nothing here":
    // 404 the endpoint is absent (no Shopify Payments, the standing state of a
    // development store); 403 Shopify refused, which can mean the live token's
    // scopes no longer match SILO's stored copy; 402 the SHOP IS FROZEN over
    // an unpaid Shopify bill -- a real store whose payouts are merely
    // unreadable today. The decision is the STATUS, never the message, which
    // now carries Shopify's response body. Mirrors
    // scripts/lib/shopify-sync-core.mjs, which carries the full note.
    const status = err?.status;
    const text = String(err?.message || err);
    if (status === 404) {
      return { skipped: true, reason: 'no_shopify_payments', detail: text.slice(0, 200) };
    }
    if (status === 403) {
      return { skipped: true, reason: 'payouts_refused_by_shopify', detail: text.slice(0, 200) };
    }
    if (status === 402) {
      return { skipped: true, reason: 'shop_frozen_unpaid_shopify_bill', detail: text.slice(0, 200) };
    }
    throw err;
  }

  const money = (v) => Number(v || 0);
  const rows = payouts.map((p) => ({
    company_entity_id: connection.company_entity_id,
    connection_id: connection.id,
    shop_domain: connection.shop_domain,
    payout_id: String(p.id),
    payout_date: p.date,
    status: p.status || null,
    currency: p.currency || null,
    amount_net: money(p.amount),
    charges_gross: money(p.summary?.charges_gross_amount),
    charges_fee: money(p.summary?.charges_fee_amount),
    refunds_gross: money(p.summary?.refunds_gross_amount),
    refunds_fee: money(p.summary?.refunds_fee_amount),
    adjustments_gross: money(p.summary?.adjustments_gross_amount),
    adjustments_fee: money(p.summary?.adjustments_fee_amount),
    reserved_funds_gross: money(p.summary?.reserved_funds_gross_amount),
    reserved_funds_fee: money(p.summary?.reserved_funds_fee_amount),
    retried_payouts_gross: money(p.summary?.retried_payouts_gross_amount),
    retried_payouts_fee: money(p.summary?.retried_payouts_fee_amount),
    synced_at: syncedAt,
    sync_batch_id: batchId || null,
  }));

  const upserted = await upsertOrderFact(upsertInChunks, supabase, 'shopify_payouts', rows);
  return { payouts_upserted: upserted, since };
}

export async function runInventorySnapshot(supabase, connection, { batchId } = {}) {
  const granted = grantedScopes(connection);
  const missing = scopesMissingForJob(granted, 'inventory_snapshot');
  if (missing.length) {
    return { skipped: true, missing };
  }

  const snapshotAt = new Date().toISOString();
  const apiVersion = connection.api_version || DEFAULT_API_VERSION;
  const domain = connection.shop_domain;
  const base = `https://${domain}/admin/api/${apiVersion}`;
  const headers = {
    'X-Shopify-Access-Token': connection.access_token,
    'Content-Type': 'application/json',
  };

  const [dbLocationMap, locations, variants, ...productsByStatus] = await Promise.all([
    loadLocationMap(supabase, connection.company_entity_id),
    getAll(headers, `${base}/locations.json?limit=250`),
    getAll(headers, `${base}/variants.json?limit=250`),
    ...PRODUCT_STATUSES_FOR_LABELING.map((status) => getAll(headers, `${base}/products.json?limit=250&status=${status}`)),
  ]);
  const productById = new Map();
  for (const products of productsByStatus) {
    for (const p of products) productById.set(String(p.id), p);
  }

  // Keyed by inventory_item_id -- Shopify's real 1:1-with-variant identifier
  // -- not by SKU. Two DIFFERENT products/variants can carry the identical
  // SKU string (a renamed/relisted product, or a duplicate never-launched
  // listing left pointed at the same SKU as the real one -- see the
  // 2026-08-21 "Doubles and Bubbles Cap - Toddler" misattribution, where a
  // never-launched product shared the real Youth cap's SKU and picked up
  // its sales and on-hand qty). Resolving metadata per inventory_item_id
  // keeps each variant's own correct title/type instead of both variants
  // racing to overwrite one SKU-keyed lookup.
  const invItemById = new Map();
  const withNoSku = includesNoSku(connection);
  const realSkus = withNoSku ? await skusAmongTitles(supabase, connection, variants, productById) : null;
  const noSkuTitles = new Set();
  const noSkuStock = { included: withNoSku, products: 0, units: 0, value: 0 };

  for (const v of variants) {
    const p = productById.get(String(v?.product_id)) || {};
    const key = variantKey(v, p, realSkus);
    if (!key) continue;
    // Shopify keeps no count for this one (a gift card, a warranty). Filed
    // under a title it would only read as a product that is out of stock.
    if (key.standIn && v.inventory_management === null) continue;
    const imageUrl =
      p.image?.src || (Array.isArray(p.images) && p.images[0]?.src) || null;
    const unitPrice = variantUnitPrice(v);

    invItemById.set(String(v.inventory_item_id), {
      sku: key.sku,
      stand_in: key.standIn,
      // Demand for a no-SKU product is recorded per title, and attaches to
      // every stock row carrying it, so two products sharing a title are one row.
      product_id: !key.standIn && v.product_id != null ? String(v.product_id) : null,
      unit_price: unitPrice,
      product_title: (p.title || '').trim() || key.sku,
      variant_title: key.standIn ? NO_SKU_LABEL : v.title && v.title !== 'Default Title' ? v.title : null,
      product_type:
        p.product_type ||
        p.product_category?.product_taxonomy_node?.full_name ||
        null,
      variant_barcode: (!key.standIn && v.barcode) || null,
      product_image_url: imageUrl,
    });
  }

  // Collapse by (locId, sku, product_id) for a MAPPED location — the same
  // product can legitimately have more than one inventory item tracking the
  // same SKU at a location (those should sum), but two DIFFERENT products
  // sharing a SKU must not: including product_id keeps them as separate rows
  // instead of one merged, mislabeled row.
  //
  // A location resolved by FALLBACK collapses by (location_tag, sku,
  // product_id) instead, because every unmapped location of a store resolves
  // to the SAME tag and the demand side is keyed on that tag, not on the
  // physical location: inventory_workboard_v joins
  // sales_velocity_by_sku_location_v on (location_tag, variant_sku,
  // product_name) and attaches that aggregate to EVERY row carrying the pair,
  // and v2/bi-top-sellers.html sums qty and avg/day across rows. Keeping one
  // row per physical location would hand each of them the store's whole
  // 30-day demand, so a store with 16 unmapped locations would report 16x its
  // real sales and a sixteenth of its real days of cover (cycle-1 P1 on
  // PR #954). Summing the quantities into one row per tag is also what the
  // tag means: the store as one place, which is exactly how its unmapped
  // SALES are already recorded.
  const invByKey = new Map();

  // How many locations got their tag from the fallback rather than a mapping.
  // Reported so a snapshot that wrote rows under the store's own tag says so,
  // instead of looking identical to one over fully mapped locations.
  // Tags already owned by an explicit mapping in this snapshot. A location with
  // no mapping falls back to the typed default or the store tag, and that tag
  // can be one a MAPPED location already uses -- Baseballism maps 15 of its 16
  // Shopify locations and every mapping, plus default_location_code, is
  // `online`. Writing the fallback row there would add a SECOND row under a tag
  // the mapped rows already own, and the demand side attaches the tag's whole
  // velocity to every row carrying the (tag, sku) pair, so the store would
  // double-count (cycle-2 P1 on PR #954). Collapsing the mapped rows into the
  // fallback row instead would rewrite the row shape of every already-mapped
  // store -- on that store 248 of its 10,101 (tag, sku) groups hold 2-5 mapped
  // rows today. So the fallback applies only where it adds nothing to an
  // existing tag: an unmapped location whose tag a mapping already owns is
  // skipped, exactly as it was before this fallback existed, and counted in
  // locations_skipped so the mapping gap is visible rather than silent.
  const mappedTags = new Set();
  for (const loc of locations) {
    if (!isLocationMapped(loc, dbLocationMap)) continue;
    const mappedResolved = resolveLocation(connection, loc, dbLocationMap);
    if (mappedResolved?.location_tag) mappedTags.add(mappedResolved.location_tag);
  }

  let locationsUnmapped = 0;
  let locationsSkipped = 0;

  for (const loc of locations) {
    const locId = String(loc.id);
    const mapped = isLocationMapped(loc, dbLocationMap);
    const resolvedLoc = resolveLocation(connection, loc, dbLocationMap);
    if (!resolvedLoc) {
      locationsSkipped++;
      console.warn(`[inventory] Cannot name Shopify location "${loc.name}" (${loc.id}) — no mapping, no default and no shop domain, skipping`);
      continue;
    }
    if (!mapped && mappedTags.has(resolvedLoc.location_tag)) {
      locationsSkipped++;
      console.warn(
        `[inventory] Shopify location "${loc.name}" (${loc.id}) has no mapping and its fallback tag "${resolvedLoc.location_tag}" already belongs to a mapped location, skipping — map it to include its stock`,
      );
      continue;
    }
    if (!mapped) locationsUnmapped++;
    const { location_tag: locationTag, location_name: locationName } = resolvedLoc;

    const levels = await getAll(
      headers,
      `${base}/inventory_levels.json?location_ids=${encodeURIComponent(locId)}&limit=250`,
    );

    for (const lvl of levels) {
      const invItem = invItemById.get(String(lvl.inventory_item_id));
      if (!invItem?.sku) continue;

      const { sku, product_id: productId, unit_price: unitPrice } = invItem;
      const qty = Number(lvl.available ?? 0);
      const lineRetail = Math.round(qty * unitPrice * 100) / 100;
      if (invItem.stand_in) {
        noSkuTitles.add(sku);
        noSkuStock.units += qty;
        noSkuStock.value += lineRetail;
        if (!withNoSku) continue;
      }

      // The grain: the physical location when it is mapped, the fallback tag
      // when it is not (see the comment above the map).
      const grainKey = mapped ? locId : locationTag;
      const rowHash = await hashRow([connection.company_entity_id, grainKey, sku, productId || '', snapshotAt]);
      const existing = invByKey.get(rowHash);
      if (existing) {
        existing.total_available_quantity += qty;
        existing.total_available_inventory_value += lineRetail;
        continue;
      }

      invByKey.set(rowHash, {
        company_entity_id: connection.company_entity_id,
        location_tag: locationTag,
        location_name: locationName,
        source: SOURCE,
        // Shopify's own name for the location, which a collapsed fallback row
        // spans: naming one of them would be arbitrary, so it carries the
        // fallback's name instead.
        location: (mapped ? loc.name : locationName) || null,
        product_title: invItem.product_title || sku,
        variant_title: invItem.variant_title || null,
        variant_sku: sku,
        shop_domain: domain,
        variant_barcode: invItem.variant_barcode || null,
        product_type: invItem.product_type || null,
        product_image: null,
        product_image_url: invItem.product_image_url || null,
        total_available_quantity: qty,
        total_available_inventory_value: lineRetail,
        snapshot_at: snapshotAt,
        sync_batch_id: batchId,
        row_hash: rowHash,
      });
    }
  }

  const invRows = [...invByKey.values()];

  await purgeShopifyInventoryForConnection(supabase, connection.company_entity_id, domain);
  const upserted = await upsertInChunks(supabase, 'inventory_on_hand', invRows, 'row_hash');

  return {
    job_type: 'inventory_snapshot',
    locations: locations.length,
    locations_unmapped: locationsUnmapped,
    locations_skipped: locationsSkipped,
    inventory_rows_upserted: upserted,
    no_sku_titles_left_out: realSkus?.size ?? 0,
    no_sku_stock: { ...noSkuStock, products: noSkuTitles.size, value: Math.round(noSkuStock.value * 100) / 100 },
    snapshot_at: snapshotAt,
  };
}

export async function runIncrementalSales(supabase, connection, {
  batchId,
  daysBack = 2,
} = {}) {
  const granted = grantedScopes(connection);
  const missing = scopesMissingForJob(granted, 'incremental_sales');
  if (missing.length) {
    return { skipped: true, missing };
  }

  await ensureShopPlan(supabase, connection);

  const now = new Date();
  const syncedAt = now.toISOString();
  const meta = readMeta(connection);
  const sinceISO = computeSinceISO(now, meta.last_order_sync_at, daysBack);

  const apiVersion = connection.api_version || DEFAULT_API_VERSION;
  const base = `https://${connection.shop_domain}/admin/api/${apiVersion}`;
  const headers = {
    'X-Shopify-Access-Token': connection.access_token,
    'Content-Type': 'application/json',
  };

  const locationContext = await loadLocationContext(supabase, connection, headers, base);
  const skuMeta = await loadSkuMeta(headers, base);

  // Fetch by updated_at (not created_at) so refunds, fulfillments, edits and
  // cancellations on older orders are picked up, not just newly created orders.
  const touched = await getAll(
    headers,
    `${base}/orders.json?status=any&updated_at_min=${encodeURIComponent(sinceISO)}&limit=250`,
  );

  let newestOrderStamp = null;
  let newestUpdatedStamp = null;
  for (const order of touched) {
    newestOrderStamp = maxIso(newestOrderStamp, order.created_at);
    newestUpdatedStamp = maxIso(newestUpdatedStamp, order.updated_at || order.created_at);
  }

  const affectedDates = [...new Set(
    touched.map((o) => (o.created_at || '').slice(0, 10)).filter(Boolean),
  )].sort();

  let rowsUpserted = 0;
  let daysRebuilt = 0;
  let ordersUpserted = 0;
  let orderLinesUpserted = 0;
  const skippedTotals = { cancelled_orders: 0, gift_card_lines: 0, no_location_lines: 0 };

  // Rebuild every affected order-date in full: day aggregates can't be patched
  // incrementally (a refund or edit changes an existing row), so re-fetch all
  // orders for those dates and replace this shop's rows for them.
  for (const run of contiguousDateRuns(affectedDates)) {
    // Over-fetch one UTC day on each side so shop-local dates are complete.
    const fetchStart = isoDateOnly(addDays(new Date(`${run.start}T00:00:00Z`), -1));
    const fetchEnd = isoDateOnly(addDays(new Date(`${run.end}T00:00:00Z`), 1));
    const orders = await fetchOrdersInWindow(headers, base, fetchStart, fetchEnd);

    const { salesRows, refundKeys, skipped } = await ordersToSalesRows({
      orders,
      connection,
      locationMap: locationContext.dbLocationMap,
      skuMeta,
      syncedAt,
      batchId,
    });
    for (const key of Object.keys(skippedTotals)) skippedTotals[key] += skipped[key] || 0;

    const keepRows = salesRows.filter((r) =>
      r.total_orders === 0 || (r.day_date >= run.start && r.day_date <= run.end));

    // Delete-then-insert so removed or edited line items don't leave stale
    // aggregate rows behind. Scoped to this shop + source + dates, and only
    // sales rows (total_orders > 0): refund rows on these dates may come from
    // orders created long ago that this fetch doesn't cover — they're
    // additive-only (refunds are immutable) and refreshed by hash upsert.
    const { error: delError } = await supabase
      .from('sales_by_day')
      .delete()
      .eq('company_entity_id', connection.company_entity_id)
      .eq('shop_domain', connection.shop_domain)
      .eq('source', SOURCE)
      .gt('total_orders', 0)
      .gte('day_date', run.start)
      .lte('day_date', run.end);
    if (delError) throw new Error(`sales_by_day rebuild delete failed: ${delError.message}`);

    rowsUpserted += await upsertInChunks(supabase, 'sales_by_day', keepRows, 'row_hash');
    await dropRetaggedRefunds(supabase, connection, refundKeys);
    daysRebuilt += Math.round(
      (new Date(`${run.end}T00:00:00Z`) - new Date(`${run.start}T00:00:00Z`)) / 86400000,
    ) + 1;

    const orderFacts = await upsertOrderFacts(supabase, connection, { orders, skuMeta, syncedAt, batchId });
    ordersUpserted += orderFacts.orders_upserted;
    orderLinesUpserted += orderFacts.order_lines_upserted;
  }

  return {
    job_type: 'incremental_sales',
    window_since: sinceISO.slice(0, 10),
    orders_fetched: touched.length,
    days_rebuilt: daysRebuilt,
    sales_rows_upserted: rowsUpserted,
    orders_upserted: ordersUpserted,
    order_lines_upserted: orderLinesUpserted,
    rows_skipped: skippedTotals,
    newest_order_stamp: newestOrderStamp,
    last_order_sync_at: newestUpdatedStamp || syncedAt,
    last_sales_sync_at: syncedAt,
  };
}

export async function runWindowedHistory(supabase, connection, {
  batchId,
  historyDays,
  chunkDays = DEFAULT_CHUNK_DAYS,
}) {
  const granted = grantedScopes(connection);
  const missing = scopesMissingForJob(granted, 'history_import');
  if (missing.length) {
    return { skipped: true, missing };
  }

  let meta = readMeta(connection);
  let state = meta.history_backfill;

  if (!state || state.status !== 'running') {
    await purgeShopifySalesForShop(
      supabase,
      connection.company_entity_id,
      connection.shop_domain,
    );
    state = initHistoryBackfillState({ historyDays, chunkDays });
    meta = { ...meta, history_backfill: state };
    await supabase.from('shopify_connections').update({ meta }).eq('id', connection.id);
    connection.meta = meta;
  }

  const chunks = [];
  let caches = null;

  while (state.status === 'running') {
    const result = await runHistoryChunk(supabase, connection, {
      batchId,
      skuMetaCache: caches?.skuMeta,
      locationContextCache: caches?.locationContext,
    });

    if (result.done && !result.chunk) break;

    caches = result.caches;
    state = result.state;
    meta = { ...readMeta(connection), history_backfill: state };
    await supabase.from('shopify_connections').update({ meta }).eq('id', connection.id);
    connection.meta = meta;

    if (result.chunk) chunks.push(result.chunk);
    if (result.done) break;
  }

  return {
    job_type: 'history_import',
    history_days: historyDays,
    chunk_days: chunkDays,
    windows_done: state.windows_done,
    windows_total: state.windows_total,
    orders_total: state.orders_total,
    sales_rows_total: state.sales_rows_total,
    chunks,
    status: state.status,
  };
}
