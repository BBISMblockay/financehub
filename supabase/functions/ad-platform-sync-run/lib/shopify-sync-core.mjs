// Shared Shopify sync logic for Node (shopify-sync.mjs) and edge function (sync-core.ts).
// Keep windowing / row shapes in sync across both.

import crypto from 'node:crypto';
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

export function hashRow(parts) {
  return crypto
    .createHash('sha256')
    .update(parts.map((p) => String(p ?? '')).join('|'))
    .digest('hex');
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

/** The business day is PACIFIC. isoDateOnly() is UTC, and between 5pm and
 * midnight Pacific those two disagree about what day it is -- which is why
 * anything deciding "yesterday" must not use isoDateOnly().
 *
 * Pacific is also the WESTERNMOST timezone SILO supports (20260924130000; pinned by
 * scripts/tests/business-timezone-westmost.test.mjs), so for a company in any other
 * supported zone this boundary is conservative, never wrong: Pacific
 * yesterday+today always contains the company's own yesterday, so the forced
 * rebuild below still completes it. (sales_by_day.day_date itself is the
 * SHOP's local date, sliced from Shopify's offset-carrying created_at.) */
export function pacificDateOnly(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(d);
}

export function shiftIsoDay(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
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

/** No timeout on the underlying fetch() left a stalled Shopify connection
 * hanging ~28min before Node killed it with `TypeError: terminated`,
 * aborting the whole shop's sync with a partial day already written.
 * Bound each attempt and retry transient failures (timeouts, network
 * errors) the same way we already retry 429s. */
const FETCH_TIMEOUT_MS = 60_000;

/** How often, and for how long, this process was told to slow down (429).
 *  The waits are silent by design, which left an 81-minute sync beside a
 *  25-minute one doing the same work with nothing on record to say why.
 *  runIncrementalSales stores its own share on the job. */
const throttle = { count: 0, waited_ms: 0 };

export async function fetchWithRetry(url, opts = {}, tries = 5) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      opts.signal?.throwIfAborted();
      const timeoutSignal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
      const signal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;
      const res = await fetch(url, { ...opts, signal });
      if (res.status !== 429) return res;
      const retryAfter = Number(res.headers.get('retry-after')) || 2;
      throttle.count += 1;
      throttle.waited_ms += retryAfter * 1000;
      await sleep(retryAfter * 1000);
    } catch (err) {
      opts.signal?.throwIfAborted();
      lastErr = err;
      if (i < tries - 1) await sleep(2000);
    }
  }
  throw lastErr || new Error(`fetchWithRetry: exhausted retries for ${url}`);
}

/** A refused Shopify call, in words a log reader can act on.
 *  `new Error(await res.text())` alone produced the message "" when Shopify
 *  answered a non-OK status with an EMPTY body -- and an Error with no
 *  message prints as the bare word "Error". That is exactly what the Shopify
 *  App Store reviewer's store did on 2026-12-11: `payouts_sync: error --
 *  Error` was the whole report, for a store that simply has no Shopify
 *  Payments. The status and the path are always known, so they always go in. */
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

// Last-resort classification for line items with no catalog product_type and
// no _shopify_item_type property -- covers synthetic promo SKUs (bundles,
// combos, archive/mystery packs) and the Redo checkout package-protection
// add-on, none of which exist as real Shopify catalog products. Without this
// they land in "Uncategorized" on product-type reports even though they're
// easily identifiable by SKU/title.
function inferFallbackProductType(sku, name) {
  const s = String(sku || '').trim().toLowerCase();
  const n = String(name || '').trim().toLowerCase();
  if (s === 'x-redo') return 'Package Protection';
  if (/bundle|combo|mystery\s*(box|pack)|archive\s*(top|shorts|mystery)\s*pack/.test(`${s} ${n}`)) {
    return 'Bundles & Multi-Packs';
  }
  if (/\bfor \$\d/.test(n)) return 'Bundles & Multi-Packs';
  return null;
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

/**
 * The discount codes the customer actually typed on this order, folded to
 * upper case and de-duplicated.
 *
 * Shopify matches a code case-insensitively, so `TEAM50` and `team50` are one
 * code and must not become two rows in an affiliate's statement. Folding here
 * rather than at read time means the stored value is already the comparison
 * key -- the one place the fold happens.
 *
 * Returns [] when Shopify returned the field and no code was used, and null
 * when the field is absent from the payload entirely: NULL is "not measured",
 * and writing [] for an order Shopify never told us about would record a
 * measurement nobody took. The REST order object carries discount_codes on
 * the same fetch the sales rows already use -- no extra call, no extra scope.
 */
export function orderDiscountCodes(order) {
  if (!order || typeof order !== 'object') return null;
  if (!Object.prototype.hasOwnProperty.call(order, 'discount_codes')) return null;
  const raw = order.discount_codes;
  if (!Array.isArray(raw)) return null;
  const seen = new Set();
  for (const entry of raw) {
    const code = typeof entry === 'string' ? entry : entry?.code;
    const folded = String(code ?? '').trim().toUpperCase();
    // 128 chars is well past any real Shopify code; the cap is there so a
    // hostile or broken payload cannot write an unbounded string.
    if (folded) seen.add(folded.slice(0, 128));
    if (seen.size >= 20) break;
  }
  return [...seen];
}

/**
 * What has been refunded off this order's MERCHANDISE subtotal: after line
 * discounts, before tax and shipping. That is exactly the base Affiliate
 * Studio commissions on, which is why tax and shipping refunds are excluded
 * rather than netted in.
 *
 * null when the order carries no refunds array at all (not measured); 0 when
 * it carries one and nothing was refunded. Refunds are immutable in Shopify
 * and the order row is rewritten with current state on every sync, so this
 * self-corrects as refunds appear.
 */
export function orderRefundedSubtotal(order) {
  if (!order || typeof order !== 'object') return null;
  if (!Array.isArray(order.refunds)) return null;
  let total = 0;
  for (const refund of order.refunds) {
    for (const rli of refund?.refund_line_items || []) {
      const amount = Number(rli?.subtotal ?? 0);
      if (Number.isFinite(amount)) total += amount;
    }
  }
  return Math.round(total * 100) / 100;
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

/**
 * How far behind the watermark an incremental sync looks.
 *
 * Every touched order costs a re-fetch of its whole creation day, so the
 * overlap is the run's price: at two days, five syncs a day each re-read about
 * 139,000 orders of the largest store to pick up what changed since the last
 * one (measured 2026-12-23; six hours reads about 86,000). The overlap only
 * has to cover Shopify listing an order a little late, so most runs look back
 * six hours. The two-day pass still happens once a day, as the wider net.
 *
 * `lastDeepAt` is when that pass last SUCCEEDED (the caller stores it with the
 * watermark). Absent, unreadable or in the future means a deep run.
 */
export const SHORT_OVERLAP_HOURS = 6;
export const DEEP_OVERLAP_EVERY_HOURS = 20;

export function planIncrementalWindow(now, { lastSyncAt, lastDeepAt, daysBack } = {}) {
  const sinceDeep = new Date(now).getTime() - Date.parse(lastDeepAt || '');
  const deep = !lastSyncAt || !(sinceDeep >= 0 && sinceDeep < DEEP_OVERLAP_EVERY_HOURS * 3_600_000);
  if (deep) return { deep, sinceISO: computeSinceISO(now, lastSyncAt, daysBack) };
  return { deep, sinceISO: new Date(new Date(lastSyncAt).getTime() - SHORT_OVERLAP_HOURS * 3_600_000).toISOString() };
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
  return writeInChunks(supabase, table, rows, { onConflict, chunkSize });
}

/** The same chunking and transient-error retry, for a plain insert: staging a
 *  rebuild's rows has no conflict target and wants none. */
export async function insertInChunks(supabase, table, rows, chunkSize = 500) {
  return writeInChunks(supabase, table, rows, { chunkSize });
}

async function writeInChunks(supabase, table, rows, { onConflict = null, chunkSize = 500 } = {}) {
  if (!rows.length) return 0;
  const verb = onConflict ? 'upsert' : 'insert';

  for (const group of chunk(rows, chunkSize)) {
    let lastMessage = null;
    let done = false;
    for (let attempt = 0; attempt < 4 && !done; attempt++) {
      const pieces = attempt < 2 ? [group] : chunk(group, Math.ceil(group.length / 2));
      lastMessage = null;
      for (const piece of pieces) {
        const { error } = onConflict
          ? await supabase.from(table).upsert(piece, { onConflict })
          : await supabase.from(table).insert(piece);
        if (error) { lastMessage = error.message; break; }
      }
      if (!lastMessage) { done = true; break; }
      if (!TRANSIENT_DB_ERROR.test(lastMessage)) break;
      await sleep(2000 * (attempt + 1));
    }
    if (!done) throw new Error(`${table} ${verb} failed: ${lastMessage}`);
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
      // Don't overwrite a mapping already set via shopify_location_mappings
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

export function buildSalesRow({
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
  const rowHash = hashRow([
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
export function buildRefundRow({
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
  const rowHash = hashRow([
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
 * the SKU as the "name" for every sale of it from then on. runCatalogSync
 * and runInventorySnapshot intentionally keep status=active: they reflect
 * the current sellable catalog, not historical labeling. */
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

/** Keep this store's catalogue where the LIVE path can find it
 *  (shopify_live_state.sku_meta, 20261214140000).
 *
 *  Written by whoever has just built it: the nightly sync, which walks the
 *  catalogue anyway, and a live rebuild that had to walk it itself. The
 *  nightly write is what keeps the cold walk rare -- a live run with no cache
 *  reads every product of the store inside a minute job, and that is the one
 *  case that can outrun silo_cron_http's own timeout.
 *
 *  Never throws and never fails the run that called it: a catalogue that was
 *  not cached costs one slow rebuild, not a wrong number. */
export async function cacheLiveSkuMeta(supabase, connection, skuMeta, { now = Date.now() } = {}) {
  try {
    const skus = serializeSkuMetaCache(skuMeta);
    if (!skus || !supabase || !connection?.id || !connection?.company_entity_id) return { written: false };
    const at = new Date(now).toISOString();
    const { error } = await supabase.from('shopify_live_state').upsert({
      connection_id: connection.id,
      company_entity_id: connection.company_entity_id,
      sku_meta: skus,
      sku_meta_at: at,
      updated_at: at,
    }, { onConflict: 'connection_id' });
    if (error) return { written: false, error: error.message };
    return { written: true, skus: Object.keys(skus).length };
  } catch (err) {
    return { written: false, error: String(err?.message ?? err).slice(0, 200) };
  }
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
 *
 * A real store's test orders are not sales, so they stay out of the books
 * (that is why `order.test` is dropped below, and it is correct for every
 * paying tenant). A Shopify DEVELOPMENT store cannot take a real payment at
 * all: every order it will ever have is a test order. So on a development
 * store the same rule imports NOTHING, and SILO shows an empty workspace over
 * a store with orders in it.
 *
 * That is what Shopify's own App Store reviewer saw on 2026-12-11: their
 * review store's 6 orders were fetched and 0 rows were written (requirement
 * 2.1.4, "the data didn't sync properly"). It is also what every merchant
 * trying SILO on a dev store before they buy would see.
 *
 * The store itself says which kind it is -- Shopify's `shop.plan` carries
 * `partnerDevelopment` -- so this is read from the store, cached on the
 * connection as data, and never a list of companies in code. Unknown means
 * "a real store", so a failed read can only ever be conservative.
 */
export const DEV_STORE_PLAN_NAMES = new Set([
  'partner_test', 'affiliate', 'staff', 'staff_business', 'plus_partner_sandbox', 'dev_preview',
]);

/** True only for a store Shopify itself calls a development store. */
export function includesTestOrders(connection) {
  return connection?.meta?.shop_plan?.partner_development === true;
}

/** One attempt, not five. This is a side question asked before the import
 *  that matters, so a store that will not answer must cost seconds, not the
 *  5 x 60s of the default retry ladder -- which would delay every sync behind
 *  a probe whose answer is optional. */
async function readShopPlanGraphql(connection, query) {
  const apiVersion = connection.api_version || DEFAULT_API_VERSION;
  const url = `https://${connection.shop_domain}/admin/api/${apiVersion}/graphql.json`;
  const res = await fetchWithRetry(url, {
    method: 'POST',
    headers: {
      'X-Shopify-Access-Token': connection.access_token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query }),
  }, 1);
  if (!res.ok) throw await shopifyHttpError(res, url);
  const json = await res.json();
  if (json?.errors?.length) throw new Error(`Shopify GraphQL: ${json.errors.map((e) => e.message).join('; ')}`);
  return json?.data || null;
}

/** Ask Shopify what kind of store this is. GraphQL first, because
 *  `shop.plan.partnerDevelopment` is Shopify's own boolean and needs no list
 *  to maintain; REST `shop.json`'s plan_name is the fallback for a store that
 *  refuses the GraphQL field. Returns null when neither answered. */
export async function readShopPlan(connection, { graphql = readShopPlanGraphql, fetchJson = null } = {}) {
  const apiVersion = connection.api_version || DEFAULT_API_VERSION;
  const base = `https://${connection.shop_domain}/admin/api/${apiVersion}`;
  const headers = {
    'X-Shopify-Access-Token': connection.access_token,
    'Content-Type': 'application/json',
  };
  try {
    const data = await graphql(connection, '{ shop { plan { partnerDevelopment shopifyPlus displayName } } }');
    const plan = data?.shop?.plan;
    if (plan && typeof plan.partnerDevelopment === 'boolean') {
      return {
        partner_development: plan.partnerDevelopment,
        display_name: plan.displayName || null,
        plan_name: null,
        source: 'graphql',
        read_at: new Date().toISOString(),
      };
    }
  } catch (_) { /* fall back to REST */ }
  try {
    let shop;
    if (fetchJson) {
      shop = (await fetchJson(`${base}/shop.json`, headers))?.shop;
    } else {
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

/** Put `meta.shop_plan` on the connection before orders are read, so the
 *  filter below knows which kind of store it is. Best effort by design: a
 *  store that will not answer keeps whatever is stored (or nothing, which
 *  means "a real store"), and the sync carries on -- but it SAYS so, because
 *  an unread plan on a development store reproduces the original symptom
 *  exactly (orders fetched, no rows written) and a silent cause is one nobody
 *  can diagnose. Re-read once a day, because a development store becomes a
 *  paying one the day it is bought. */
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

  // THIS run uses it whether or not the row can be written: the caller reads
  // includesTestOrders(connection), not the return value, so returning early
  // on a failed write left the run that had just learned this is a development
  // store treating it as a real one -- writing 0 rows and reporting success,
  // the exact fault being fixed.
  //
  // A development store that got BOUGHT keeps whatever was imported while it
  // was one: later syncs merely stop importing those orders, they are not
  // deleted. Say so once, loudly, naming the fix (a fresh history import,
  // which purges the windows it re-imports).
  if (stored?.partner_development === true && plan.partner_development === false) {
    console.warn(`::warning title=Development store converted::${connection.shop_domain} is no longer a`
      + ' Shopify development store. Orders imported while it was one were its test orders and are'
      + ' still in SILO; start a fresh history import for this store to replace them.');
  }

  // `meta` also carries `history_backfill`, which a Cancel or a newer Start
  // may change at any moment, and writing this whole column back is exactly
  // the stomp shopify-sync-run/lib/history-chunk-persist.mjs exists to
  // prevent. So while a backfill is RUNNING the answer is kept in memory only:
  // one process holds it for the whole import (the TTL check above hits the
  // in-memory copy), and the next run reads it again. One cheap call, no race.
  const backfillRunning = connection?.meta?.history_backfill?.status === 'running';
  if (connection.id && supabase && !backfillRunning) {
    const { data: fresh } = await supabase
      .from('shopify_connections').select('meta').eq('id', connection.id).maybeSingle();
    const base = fresh?.meta && typeof fresh.meta === 'object' ? fresh.meta : (connection.meta || {});
    const merged = { ...base, shop_plan: plan };
    await supabase.from('shopify_connections').update({ meta: merged }).eq('id', connection.id);
    // From the row as it stands, not this process's older snapshot: the next
    // write off connection.meta would otherwise push the stale
    // history_backfill back over the row this call just preserved.
    connection.meta = merged;
    return plan;
  }
  connection.meta = { ...(connection.meta || {}), shop_plan: plan };
  return plan;
}

export function ordersToSalesRows({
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
  const addRefund = (args) => {
    const row = buildRefundRow(args);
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

  // A development store's only orders are test orders -- see
  // includesTestOrders() above. Both counts are reported: "fetched 6, wrote 0"
  // says nothing about why, and "dropped 6 test orders" says all of it.
  const keepTestOrders = includesTestOrders(connection);
  let testOrdersKept = 0;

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
      testOrdersKept += 1;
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
          buildSalesRow({
            companyEntityId: connection.company_entity_id,
            locationTag,
            locationName,
            shopDomain: domain,
            orderDate,
            sku: effectiveSku,
            productName,
            productType:
              metaSku.product_type ||
              shopifyItemType ||
              inferFallbackProductType(effectiveSku, metaSku.product_title || li.title),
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

        addRefund({
          companyEntityId: connection.company_entity_id,
          locationTag: resolvedLoc.location_tag,
          locationName: resolvedLoc.location_name,
          shopDomain: domain,
          refundDate,
          sku: effectiveSku,
          productName: li?.title || metaSku.product_title || null,
          productType:
            metaSku.product_type ||
            shopifyItemType ||
            inferFallbackProductType(effectiveSku, metaSku.product_title || li?.title),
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
            addRefund({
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
            addRefund({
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
    testOrdersKept,
  };
}

/**
 * An order's payment terms (Net 30 and the like, set on wholesale draft
 * orders) and when payment is due, from the REST order's `payment_terms`.
 *
 * Three states, kept apart because they mean different things:
 *   status 'present'  Shopify returned terms
 *   status 'none'     Shopify returned `payment_terms: null` -- no terms
 *   status null       the key was absent: NOT RETURNED. Shopify only sends
 *                     payment terms to an app holding read_payment_terms,
 *                     so absence says nothing about the order.
 *
 * payment_due_at is the earliest OPEN schedule's due date; once every
 * schedule is complete it is the last one's, and payment_terms_completed_at
 * says when. Nothing here decides "overdue" -- that is derived at read time
 * in shopify_orders_v, because it changes every day with no sync.
 */
/** The shopify_orders columns orderPaymentTerms() writes (20260930150000). */
export const PAYMENT_TERMS_KEYS = ['payment_terms_status', 'payment_terms_name', 'payment_terms_type',
  'payment_due_in_days', 'payment_due_at', 'payment_terms_completed_at', 'total_outstanding'];
// PostgREST's refusal of a column the table does not have (PGRST204 "Could
// not find the '<col>' column ... in the schema cache", or Postgres' own
// "column ... does not exist") naming one of those columns.
const PAYMENT_TERMS_COLUMN_ERROR = new RegExp(
  `(${PAYMENT_TERMS_KEYS.join('|')}).*(schema cache|does not exist)|(schema cache|does not exist).*(${PAYMENT_TERMS_KEYS.join('|')})`);

/** Adds one upsertOrderFacts() payment_terms tally into a running total. */
export function addPaymentTermsTally(total, part) {
  const t = total || { present: 0, none: 0, not_returned: 0 };
  for (const k of ['present', 'none', 'not_returned']) t[k] += Number(part?.[k] || 0);
  return t;
}

export function orderPaymentTerms(order) {
  const out = {
    payment_terms_status: null, payment_terms_name: null, payment_terms_type: null,
    payment_due_in_days: null, payment_due_at: null, payment_terms_completed_at: null,
    total_outstanding: null,
  };
  if (!order || typeof order !== 'object') return out;
  const money = Number(order.total_outstanding);
  if (order.total_outstanding != null && order.total_outstanding !== '' && Number.isFinite(money)) {
    out.total_outstanding = money;
  }
  if (!Object.prototype.hasOwnProperty.call(order, 'payment_terms')) return out;
  const terms = order.payment_terms;
  if (!terms || typeof terms !== 'object') { out.payment_terms_status = 'none'; return out; }

  out.payment_terms_status = 'present';
  out.payment_terms_name = typeof terms.payment_terms_name === 'string' && terms.payment_terms_name.trim()
    ? terms.payment_terms_name.trim() : null;
  out.payment_terms_type = typeof terms.payment_terms_type === 'string' && terms.payment_terms_type.trim()
    ? terms.payment_terms_type.trim() : null;
  out.payment_due_in_days = Number.isInteger(terms.due_in_days) ? terms.due_in_days : null;

  const time = (v) => { const t = v ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };
  const schedules = (Array.isArray(terms.payment_schedules) ? terms.payment_schedules : [])
    .filter((s) => s && typeof s === 'object');
  const open = schedules.filter((s) => !s.completed_at && time(s.due_at) != null);
  const dated = schedules.filter((s) => time(s.due_at) != null);
  const pick = (list, better) => list.reduce((a, s) => (a == null || better(time(s.due_at), time(a.due_at)) ? s : a), null);
  const due = open.length ? pick(open, (x, y) => x < y) : pick(dated, (x, y) => x > y);
  out.payment_due_at = due ? due.due_at : null;
  if (schedules.length && schedules.every((s) => time(s.completed_at) != null)) {
    out.payment_terms_completed_at = schedules.reduce((a, s) => (a == null || time(s.completed_at) > time(a) ? s.completed_at : a), null);
  }
  return out;
}

/**
 * When an order was actually PAID, from Shopify's payment transactions
 * (20261005130000). payment_terms_completed_at cannot answer it: Shopify left
 * it blank on all 18 paid Klein / Daniel Gottsch wholesale orders (measured
 * 2026-10-05), and the order's created/updated dates are not payment dates.
 *
 * Only orders paid AFTER they were placed need this -- draft orders and
 * orders with payment terms (wholesale invoices). A checkout order is paid
 * at checkout, so fetching its transactions would be one REST call per web
 * and POS order for no information. Those orders are never written here, so
 * their paid_at stays NULL ("not looked up"), and paid_at_checked_at says
 * which orders were looked at.
 */
export const PAID_DATE_KEYS = ['paid_at', 'paid_at_checked_at'];

/** The shopify_orders columns 20261110083000 adds (Affiliate Studio). */
export const AFFILIATE_ORDER_KEYS = ['discount_codes', 'refunded_subtotal'];
const SETTLED_FINANCIAL_STATUSES = new Set(['paid', 'partially_refunded', 'refunded']);

export function orderNeedsPaidDate(order, { includeTestOrders: keepTest = false } = {}) {
  if (!order || typeof order !== 'object') return false;
  if (order.test && !keepTest) return false;
  return order.source_name === 'shopify_draft_order'
    || (order.payment_terms != null && typeof order.payment_terms === 'object');
}

/**
 * The processed_at of the successful sale/capture that brought the money
 * collected up to the order total -- the moment the order was settled. If
 * the payments never reach total_price (an order edited down after payment)
 * but Shopify calls the order paid, the last successful payment settled it.
 * NULL when the order is not settled (pending, partially_paid, authorized,
 * voided) or no successful payment exists. Refunds are not payments and
 * never move this date.
 */
export function settledPaidAt(order, transactions) {
  if (!SETTLED_FINANCIAL_STATUSES.has(order?.financial_status)) return null;
  const at = (t) => t?.processed_at || t?.created_at || null;
  const payments = (Array.isArray(transactions) ? transactions : [])
    .filter((t) => t && (t.kind === 'sale' || t.kind === 'capture') && t.status === 'success'
      && at(t) && Number.isFinite(Date.parse(at(t))))
    .sort((a, b) => Date.parse(at(a)) - Date.parse(at(b)));
  if (!payments.length) return null;
  const total = Number(order.total_price);
  let collected = 0;
  for (const t of payments) {
    collected += Number(t.amount || 0);
    if (Number.isFinite(total) && collected >= total - 0.005) return at(t);
  }
  return at(payments[payments.length - 1]);
}

/**
 * paid_at for every order in `orders` that needs one, keyed by order id.
 * An order Shopify does not call settled is answered without an API call
 * (paid_at NULL). A settled one costs one /orders/{id}/transactions.json
 * call (getAll follows pagination; fetchWithRetry retries 429s and network
 * errors). A failed lookup is COUNTED and left out of the map, so the
 * stored paid_at is left as it was rather than overwritten with NULL, and
 * the next sync or backfill tries again.
 *
 * `reusable` (loadReusablePaidDates) names the orders whose stored answer still
 * stands. They cost no call and are left out of the map, which keeps the
 * stored paid_at.
 */
export async function fetchOrderPaidDates(headers, base, orders, { checkedAt = new Date().toISOString(), includeTestOrders: keepTest = false, reusable = null } = {}) {
  const paid = new Map();
  const stats = { candidates: 0, not_settled: 0, reused: 0, looked_up: 0, settled: 0, no_payment_found: 0, failed: 0 };
  for (const order of orders || []) {
    if (!orderNeedsPaidDate(order, { includeTestOrders: keepTest })) continue;
    stats.candidates += 1;
    const id = String(order.id);
    if (!SETTLED_FINANCIAL_STATUSES.has(order.financial_status)) {
      stats.not_settled += 1;
      paid.set(id, { paid_at: null, paid_at_checked_at: checkedAt });
      continue;
    }
    if (reusable?.has(id)) {
      stats.reused += 1;
      continue;
    }
    try {
      // One call per order, and a miss is counted and asked again next sync, so
      // it does not wait out a 5xx: across hundreds of orders during a Shopify
      // outage, that would be hours.
      const transactions = await getAll(headers,
        `${base}/orders/${encodeURIComponent(id)}/transactions.json?limit=250`, { waits: [] });
      stats.looked_up += 1;
      const paidAt = settledPaidAt(order, transactions);
      if (paidAt) stats.settled += 1; else stats.no_payment_found += 1;
      paid.set(id, { paid_at: paidAt, paid_at_checked_at: checkedAt });
    } catch (err) {
      stats.failed += 1;
      console.warn(`[paid-date] ${order.name || id}: transactions lookup failed: ${String(err?.message || err).slice(0, 200)}`);
    }
  }
  return { paid, stats };
}

/**
 * Which of `orders` already have a paid-date answer that cannot have changed:
 * looked up at or after Shopify last updated the order. A rebuilt day re-reads
 * every order on it, so without this each sync asked again about the same
 * orders -- 2,636 calls a run on the largest store, 2,618 of them for orders
 * unchanged since the last time (2026-12-23).
 *
 * A stored "no payment found" is reused only for an order with nothing to pay.
 * With money due it may just have been early, so it is asked again.
 *
 * Only ever an economy: if the read fails, everything is looked up.
 */
export async function loadReusablePaidDates(supabase, connection, orders) {
  const reusable = new Set();
  const byId = new Map();
  const keepTest = includesTestOrders(connection);
  for (const o of orders || []) {
    if (!orderNeedsPaidDate(o, { includeTestOrders: keepTest })) continue;
    if (SETTLED_FINANCIAL_STATUSES.has(o.financial_status)) byId.set(String(o.id), o);
  }
  try {
    for (const ids of chunk([...byId.keys()], 200)) {
      const { data, error } = await supabase
        .from('shopify_orders')
        .select('order_id,paid_at,paid_at_checked_at')
        .eq('company_entity_id', connection.company_entity_id)
        .eq('shop_domain', connection.shop_domain)
        .in('order_id', ids);
      if (error) throw new Error(error.message);
      for (const row of data || []) {
        const order = byId.get(String(row.order_id));
        if (!order) continue;
        const current = Date.parse(row.paid_at_checked_at || '') >= Date.parse(order.updated_at || '');
        const nothingToPay = order.total_price != null && Number(order.total_price) === 0;
        if (current && (row.paid_at || nothingToPay)) reusable.add(String(row.order_id));
      }
    }
  } catch (err) {
    console.warn(`[paid-date] stored answers unreadable, looking every order up: ${String(err?.message || err).slice(0, 200)}`);
    return new Set();
  }
  return reusable;
}

/**
 * Order-level and line-item-level facts, derived from the same order
 * objects ordersToSalesRows() flattens into sales_by_day -- see
 * 20260817210000_shopify_order_level_analytics.sql for why this exists
 * alongside (not instead of) the flattened aggregate. No extra Shopify API
 * calls: `orders` here is the exact array already fetched for sales rows.
 */
export function ordersToOrderRows({ orders, connection, skuMeta, syncedAt, batchId, paidDates = null }) {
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
      // Affiliate Studio's order-grain foundation (20261110083000). Both are
      // null when Shopify did not return the field, which the column means as
      // NOT MEASURED -- never as "no code" or "nothing refunded".
      discount_codes: orderDiscountCodes(order),
      refunded_subtotal: orderRefundedSubtotal(order),
      ...orderPaymentTerms(order),
      // Only when looked up: an absent key leaves the stored paid_at alone.
      ...(paidDates?.has(String(order.id)) ? paidDates.get(String(order.id)) : {}),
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
export async function upsertOrderFacts(supabase, connection, { orders, skuMeta, syncedAt, batchId, shopify = null, reusePaidDates = false }) {
  // With Shopify credentials, look up paid dates for the draft / terms
  // orders in this batch (fetchOrderPaidDates). Without them (the on-demand
  // copy, tests), paid_at is simply not written. The recurring syncs reuse
  // stored answers; a backfill does not, because re-deriving them is its job.
  const paidLookup = shopify?.headers && shopify?.base
    ? await fetchOrderPaidDates(shopify.headers, shopify.base, orders,
      {
        checkedAt: syncedAt,
        includeTestOrders: includesTestOrders(connection),
        reusable: reusePaidDates ? await loadReusablePaidDates(supabase, connection, orders) : null,
      })
    : null;
  const { orderRows, lineRows } = ordersToOrderRows({
    orders, connection, skuMeta, syncedAt, batchId, paidDates: paidLookup?.paid || null,
  });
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

  // A database that has not had 20260930150000 applied yet refuses the
  // payment-terms columns, and that refusal must not stop the order (and so
  // the sales) sync: the rows are written again without them and the job
  // records that terms were skipped.
  let termsSkipped = null;
  let paidSkipped = null;
  let codesSkipped = null;

  const writeOrders = async (rows) => {
    try {
      return await upsertOrderRows(supabase, rows);
    } catch (err) {
      const message = err?.message || '';
      if (PAID_DATE_COLUMN_ERROR.test(message)) {
        // 20261005130000 not applied yet: write everything else.
        paidSkipped = 'shopify_orders has no paid_at columns yet: apply 20261005130000_shopify_order_paid_at.sql';
        try {
          return await upsertOrderRows(supabase, stripKeys(rows, PAID_DATE_KEYS));
        } catch (err2) {
          if (!PAYMENT_TERMS_COLUMN_ERROR.test(err2?.message || '')) throw err2;
          termsSkipped = 'shopify_orders has no payment-terms columns yet: apply 20260930150000_shopify_order_payment_terms.sql';
          return await upsertOrderRows(supabase, stripKeys(rows, [...PAID_DATE_KEYS, ...PAYMENT_TERMS_KEYS]));
        }
      }
      if (PAYMENT_TERMS_COLUMN_ERROR.test(message)) {
        termsSkipped = 'shopify_orders has no payment-terms columns yet: apply 20260930150000_shopify_order_payment_terms.sql';
        return await upsertOrderRows(supabase, stripKeys(rows, [...PAID_DATE_KEYS, ...PAYMENT_TERMS_KEYS]));
      }
      throw err;
    }
  };

  // Same shape, one layer out, for the two Affiliate Studio columns
  // (20261110083000). Stripped as a PAIR: they are one migration, so a
  // database that refuses one refuses both, and writing only one of them
  // would leave an order whose codes were measured and whose refunds were
  // not, which reads as a commissionable order with nothing refunded.
  let ordersUpserted;
  try {
    ordersUpserted = await writeOrders(orderRows);
  } catch (err) {
    if (!AFFILIATE_COLUMN_ERROR.test(err?.message || '')) throw err;
    codesSkipped = 'shopify_orders has no discount_codes / refunded_subtotal columns yet: '
      + 'apply 20261110083000_shopify_order_discount_codes.sql';
    ordersUpserted = await writeOrders(stripKeys(orderRows, AFFILIATE_ORDER_KEYS));
  }
  const linesUpserted = await upsertOrderFact(upsertInChunks, supabase, 'shopify_order_lines', lineRows);

  // Recorded on the sync job so "did Shopify send payment terms at all" is a
  // stored measurement, not a guess: all not_returned means the connection
  // lacks read_payment_terms, which is different from no order having terms.
  const terms = { present: 0, none: 0, not_returned: 0 };
  for (const r of orderRows) terms[r.payment_terms_status || 'not_returned'] += 1;

  return {
    orders_upserted: ordersUpserted, order_lines_upserted: linesUpserted,
    payment_terms: termsSkipped ? null : terms,
    ...(termsSkipped ? { payment_terms_skipped: termsSkipped } : {}),
    ...(codesSkipped ? { discount_codes_skipped: codesSkipped } : {}),
    ...(paidLookup ? { paid_dates: paidSkipped ? null : paidLookup.stats } : {}),
    ...(paidSkipped ? { paid_dates_skipped: paidSkipped } : {}),
  };
}

const PAID_DATE_COLUMN_ERROR = new RegExp(
  `(${PAID_DATE_KEYS.join('|')}).*(schema cache|does not exist)|(schema cache|does not exist).*(${PAID_DATE_KEYS.join('|')})`);

const AFFILIATE_COLUMN_ERROR = new RegExp(
  `(${AFFILIATE_ORDER_KEYS.join('|')}).*(schema cache|does not exist)|(schema cache|does not exist).*(${AFFILIATE_ORDER_KEYS.join('|')})`);

function stripKeys(rows, keys) {
  return rows.map((r) => {
    const row = { ...r };
    for (const k of keys) delete row[k];
    return row;
  });
}

/**
 * Upserts order rows in groups that share a key set. A PostgREST bulk upsert
 * names the UNION of the rows' keys as its columns and writes NULL where a
 * row lacks one, so mixing rows with and without paid_at in one request
 * would blank the stored paid_at of every order not looked up this run.
 */
async function upsertOrderRows(supabase, rows) {
  const groups = new Map();
  for (const r of rows) {
    const sig = Object.keys(r).sort().join(',');
    if (!groups.has(sig)) groups.set(sig, []);
    groups.get(sig).push(r);
  }
  let n = 0;
  for (const group of groups.values()) {
    n += await upsertOrderFact(upsertInChunks, supabase, 'shopify_orders', group);
  }
  return n;
}

/** Adds one upsertOrderFacts() paid_dates tally into a running total. */
export function addPaidDatesTally(total, part) {
  if (!part) return total || null;
  const t = total || { candidates: 0, not_settled: 0, reused: 0, looked_up: 0, settled: 0, no_payment_found: 0, failed: 0 };
  for (const k of Object.keys(t)) t[k] += Number(part[k] || 0);
  return t;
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
  // orders (includesTestOrders). Read before the first window is fetched, so
  // a first import is never the run that gets it wrong -- but after the check
  // above, so a call with no backfill to run costs no Shopify calls.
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
  const { salesRows, refundKeys, newestOrderStamp, skipped } = ordersToSalesRows({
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

  // Delete THIS WINDOW's existing days, now that Shopify has answered for
  // them, and nothing else.
  //
  // The purge used to run once for the whole plan before the first window was
  // fetched, so a 730-day import that failed or was cancelled after its first
  // 60-day chunk had already deleted the other ~670 days -- windows it never
  // reached. Per window, an interruption can only ever have lost the window it
  // was working on, and that window is the one the resume re-fetches.
  //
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

  if (skipped?.test_orders) {
    console.log(`[shopify-sync] ${connection.shop_domain}: ${skipped.test_orders} test order(s) not imported`
      + ' (not a Shopify development store)');
  }
  const upserted = await upsertInChunks(supabase, 'sales_by_day', keepRows, 'row_hash');
  await dropRetaggedRefunds(supabase, connection, refundKeys);
  const orderFacts = await upsertOrderFacts(supabase, connection, { orders, skuMeta, syncedAt, batchId, shopify: { headers, base } });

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
      // A stored record that says what the filter did: 6 fetched and 0 written
      // was the whole report in the Shopify review failure.
      ...(skipped?.test_orders ? { test_orders_skipped: skipped.test_orders } : {}),
      ...(purgedWindow ? { purged_range: purgedWindow } : {}),
      ...(readable ? {} : { not_purged: 'window beyond what this token can read' }),
      orders_upserted: orderFacts.orders_upserted,
      order_lines_upserted: orderFacts.order_lines_upserted,
      payment_terms: orderFacts.payment_terms,
      ...(orderFacts.payment_terms_skipped ? { payment_terms_skipped: orderFacts.payment_terms_skipped } : {}),
      ...(orderFacts.paid_dates !== undefined ? { paid_dates: orderFacts.paid_dates } : {}),
      ...(orderFacts.paid_dates_skipped ? { paid_dates_skipped: orderFacts.paid_dates_skipped } : {}),
    },
    caches: { locationContext, skuMeta },
  };
}

/**
 * Shopify Payments payouts → shopify_payouts. Feeds the Accounting Export
 * (deposit register for bank rec + monthly processing-fee journal entry).
 * Keyed (payout_id, company_entity_id) since 20261013220000: one store
 * connected under two companies keeps one copy of its payouts per company
 * (lib/shopify-order-fact-keys.mjs). Before that the key was payout_id
 * alone, and a second company's sync moved the first one's payouts.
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
    // None of these is a failure of this sync, and raising on them failed the
    // WHOLE storefront stage, so the catalog, customers and collections after
    // it never ran -- what Shopify's reviewer hit on 2026-12-11 (requirement
    // 2.1.4). They are three DIFFERENT facts, though, and only one of them is
    // the claim "this store has nothing here":
    //
    //   404  the endpoint is absent: the store has no Shopify Payments, which
    //        is the standing state of a development store. Nothing to read.
    //   403  Shopify refused. It answers this when the token lacks
    //        read_shopify_payments_payouts, and the precheck above reads
    //        SILO's STORED scopes, which can disagree with the live token
    //        after a reinstall -- so this must stay visible.
    //   402  the SHOP IS FROZEN over an unpaid Shopify bill (Shopify's own
    //        documented meaning). A real store using Shopify Payments, whose
    //        payouts are merely unreadable today. Recording "no Shopify
    //        Payments" for it would be a durable false claim about a feed
    //        nothing else watches.
    //
    // The decision is the STATUS, never the message: the message now carries
    // up to 300 characters of Shopify's response body, and an unrelated 5xx
    // whose body happens to contain "403" must not read as benign.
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
      const rowHash = hashRow([connection.company_entity_id, grainKey, sku, productId || '', snapshotAt]);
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

/**
 * Keeps products_master current with Shopify's active catalog. Only
 * touches catalog-identity columns (title, type, vendor, image, barcode) and
 * Shopify's own storefront status (shopify_status, online_published_at) --
 * never the human-curated merchandising fields (cost, reorder points,
 * is_active, lifecycle_status, notes, etc.), which are absent from the upsert payload
 * and therefore untouched by Postgres's ON CONFLICT DO UPDATE. New SKUs
 * land with those fields blank for someone to fill in; existing SKUs never
 * get overwritten or deleted, even if since discontinued in Shopify.
 */
/** Learn which hosts this shop actually serves from, and record them as the
 * allowlist the page-inspect edge function checks against (20260909220000).
 *
 * The point is that NOBODY TYPES A DOMAIN. A row in shopify_shop_domains
 * authorises an outbound fetch from our infrastructure, so the only
 * acceptable source is Shopify's own answer for a shop we hold an OAuth token
 * for. Verified against the live shop 2026-09-09: the main store reports
 * domain 'www.baseballism.com' next to its myshopify_domain, so both forms
 * are real and both belong in the list.
 *
 * Only the PRIMARY custom domain and the permanent myshopify domain are
 * recorded -- deliberately not every alias a Plus store may have attached.
 * Widening an allowlist costs nothing to do and is the thing you cannot undo
 * quietly, so it stays at the two hosts a storefront is actually served on.
 *
 * Non-fatal by design: a shop that refuses this call should not fail a sales
 * sync, it should just have no inspectable domains.
 */
export async function runShopDomainsSync(supabase, connection, { fetchJson = null } = {}) {
  const apiVersion = connection.api_version || DEFAULT_API_VERSION;
  const base = `https://${connection.shop_domain}/admin/api/${apiVersion}`;
  const headers = {
    'X-Shopify-Access-Token': connection.access_token,
    'Content-Type': 'application/json',
  };

  let shop;
  try {
    if (fetchJson) {
      shop = (await fetchJson(`${base}/shop.json`, headers))?.shop;
    } else {
      const res = await fetchWithRetry(`${base}/shop.json`, { headers });
      if (!res.ok) throw new Error(`${res.status}: ${(await res.text()).slice(0, 200)}`);
      shop = (await res.json())?.shop;
    }
  } catch (err) {
    return { skipped: true, error: String(err?.message || err).slice(0, 300) };
  }

  // Keep the store's name current: it labels sales at unmapped locations
  // (storeNameLocation), and the name captured at connect time goes stale.
  // Best-effort, like the rest of this function.
  const shopName = String(shop?.name || '').replace(/\s+/g, ' ').trim();
  const storedName = String(connection.shop_name || '').replace(/\s+/g, ' ').trim();
  let shopNameUpdated = false;
  if (shopName && shopName !== storedName && connection.id) {
    const { error: nameErr } = await supabase
      .from('shopify_connections')
      .update({ shop_name: shopName })
      .eq('id', connection.id);
    if (!nameErr) {
      connection.shop_name = shopName;
      shopNameUpdated = true;
    }
  }

  const rows = buildShopDomainRows(shop, connection);
  if (!rows.length) return { skipped: true, shop_name_updated: shopNameUpdated, error: 'shop object carried no usable domain' };

  const upserted = await upsertInChunks(
    supabase,
    'shopify_shop_domains',
    rows,
    'company_entity_id,host',
  );

  // RETIRE what this shop no longer serves. Without this an allowlist only
  // ever grows: a custom domain that was changed, sold or transferred to
  // another owner stays permanently authorised, and page-inspect would keep
  // fetching a host that is now somebody else's.
  //
  // A sweep is justified HERE and not for the catalog tables, and the
  // difference is completeness. shop.json is a SINGLE non-paginated request:
  // it either succeeded and told us the whole truth about this shop's domains,
  // or it threw and we returned above without reaching this line. There is no
  // partial-fetch state in which a host could be missing merely because we
  // stopped early -- which is exactly the condition the collections registry
  // cannot satisfy, and why that one gates on completed_at instead.
  //
  // Deletion rather than a missing_since tombstone, because for a security
  // allowlist the safe failure is to stop trusting a host immediately; a row
  // that lingers in a "probably retired" state is still a row that authorises
  // a fetch.
  const keep = rows.map((r) => r.host);
  const { data: removed, error: sweepErr } = await supabase
    .from('shopify_shop_domains')
    .delete()
    .eq('company_entity_id', connection.company_entity_id)
    .eq('shop_domain', connection.shop_domain)
    .not('host', 'in', `(${keep.map((h) => `"${h}"`).join(',')})`)
    .select('host');

  return {
    hosts: keep,
    shop_name_updated: shopNameUpdated,
    rows_upserted: upserted,
    hosts_retired: sweepErr ? null : (removed || []).map((r) => r.host),
    sweep_error: sweepErr ? sweepErr.message : null,
  };
}

/** Pure half of runShopDomainsSync, so the allowlist rows can be asserted
 * without a network. Normalises exactly as inspect-lib's normalizeHost does:
 * lowercase, no scheme, no port, no trailing dot. A mismatch between the two
 * would make an allowlisted host unmatchable at fetch time. */
export function buildShopDomainRows(shop, connection) {
  const now = new Date().toISOString();
  const seen = new Set();
  const rows = [];

  const add = (raw, kind) => {
    const host = normalizeShopHost(raw);
    if (!host || seen.has(host)) return;
    seen.add(host);
    rows.push({
      company_entity_id: connection.company_entity_id,
      shop_domain: connection.shop_domain,
      host,
      kind,
      last_seen_at: now,
    });
  };

  // myshopify first: it comes from the OAuth grant itself, so it is the one
  // host we can vouch for even if the shop object is unhelpful.
  add(shop?.myshopify_domain || connection.shop_domain, 'myshopify');
  add(shop?.domain, 'primary');
  return rows;
}

export function normalizeShopHost(raw) {
  if (typeof raw !== 'string') return '';
  let h = raw.trim().toLowerCase();
  if (!h) return '';
  h = h.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');  // tolerate a pasted scheme
  h = h.split('/')[0];                            // tolerate a path
  const at = h.lastIndexOf('@');
  if (at !== -1) h = h.slice(at + 1);
  const colon = h.indexOf(':');
  if (colon !== -1) h = h.slice(0, colon);
  while (h.endsWith('.')) h = h.slice(0, -1);
  return h;
}

/** One row per VARIANT for shopify_product_skus (20260909200000).
 *
 * Pure and exported so the properties that matter can be asserted without a
 * network: that a SKU carried by two products in one shop yields TWO rows
 * (products_master collapses it to one), that a variant with no SKU is still
 * kept, and that a variant whose product was not fetched still maps its
 * product id rather than being dropped.
 *
 * `productById` is keyed by String(product.id). */
export function buildProductSkuRows(variants, productById, { companyEntityId, shopDomain, now }) {
  return (variants ?? [])
    // A row with no variant id has no identity and no way to be upserted; a
    // row with no product id cannot serve the join this table exists for.
    .filter((v) => v?.id != null && v?.product_id != null)
    .map((v) => {
      const p = productById.get(String(v.product_id)) || {};
      return {
        company_entity_id: companyEntityId,
        shop_domain: shopDomain,
        shopify_product_id: String(v.product_id),
        shopify_variant_id: String(v.id),
        // Empty string is not a SKU. Storing '' would make it look joinable
        // and match every other variant that also has none.
        sku: v.sku || null,
        product_handle: p.handle || null,
        product_title: (p.title || '').trim() || null,
        variant_title: v.title && v.title !== 'Default Title' ? v.title : null,
        shopify_status: p.status || null,
        online_published_at: p.published_at || null,
        last_seen_at: now,
      };
    });
}

export async function runCatalogSync(supabase, connection, { batchId } = {}) {
  const granted = grantedScopes(connection);
  const missing = scopesMissingForJob(granted, 'catalog_sync');
  if (missing.length) {
    return { skipped: true, missing };
  }

  const apiVersion = connection.api_version || DEFAULT_API_VERSION;
  const domain = connection.shop_domain;
  const base = `https://${domain}/admin/api/${apiVersion}`;
  const headers = {
    'X-Shopify-Access-Token': connection.access_token,
    'Content-Type': 'application/json',
  };

  const [variants, ...productsByStatus] = await Promise.all([
    getAll(headers, `${base}/variants.json?limit=250`),
    ...PRODUCT_STATUSES_FOR_LABELING.map((status) => getAll(headers, `${base}/products.json?limit=250&status=${status}`)),
  ]);
  const productById = new Map();
  for (const products of productsByStatus) {
    for (const p of products) productById.set(String(p.id), p);
  }

  const now = new Date().toISOString();
  const rowBySku = new Map();

  const withNoSku = includesNoSku(connection);
  const realSkus = withNoSku ? await skusAmongTitles(supabase, connection, variants, productById) : null;
  for (const v of variants) {
    if (!v || (!v.sku && !withNoSku)) continue;
    const p = productById.get(String(v.product_id)) || {};
    const key = variantKey(v, p, realSkus);
    if (!key || rowBySku.has(key.sku)) continue;
    const imageUrl = p.image?.src || (Array.isArray(p.images) && p.images[0]?.src) || null;
    const productType =
      p.product_type ||
      p.product_category?.product_taxonomy_node?.full_name ||
      null;

    rowBySku.set(key.sku, {
      sku: key.sku,
      company_entity_id: connection.company_entity_id,
      product_title: (p.title || '').trim() || key.sku,
      variant_title: key.standIn ? NO_SKU_LABEL : v.title && v.title !== 'Default Title' ? v.title : null,
      product_type: productType,
      // Category mirrors Shopify's own product_type -- Shopify drives it,
      // it isn't a separately custom-tagged field (subcategory/department/
      // tags/notes are the genuinely custom dimensions, edited in the
      // Catalog tab and left untouched by this sync).
      category: productType,
      vendor_original: p.vendor || null,
      image_url: imageUrl,
      barcode: (!key.standIn && v.barcode) || null,
      // The join keys collection membership needs. products_master had NO
      // Shopify identifier at all before 20260909120000, so
      // shopify_collection_products could name a product it could not reach.
      // Numeric id (Shopify's REST id, matching shopifyNumericId() on the
      // membership side) plus the handle, which is what /products/{handle}
      // in landing-page paths is built from.
      shopify_product_id: p.id != null ? String(p.id) : null,
      shopify_handle: p.handle || null,
      // Shopify's own storefront status. These are SYNC-owned and deliberately
      // separate from is_active / lifecycle_status, which stay human-owned per
      // the contract above -- writing Shopify's answer into is_active would have
      // the nightly sync silently reverse a merchandiser's edit.
      //
      // Worth having because SILO had no way to answer "is this product live on
      // the website": is_active is true on all 24,056 rows, is_discontinued has
      // never been set, and lifecycle_status only carries PO-pipeline states.
      // The product objects are already fetched for all three statuses just
      // above, so this costs no extra API call.
      shopify_status: p.status || null,
      online_published_at: p.published_at || null,
      shop_domain: domain,
      updated_at: now,
    });
  }

  const rows = [...rowBySku.values()];
  const upserted = await upsertInChunks(supabase, 'products_master', rows, 'company_entity_id,sku');

  // The per-SHOP product <-> variant <-> SKU mapping (20260909200000).
  //
  // This walks `variants` AGAIN rather than reusing rowBySku, and the
  // difference is the entire point. rowBySku is keyed by SKU and skips a
  // repeat (`rowBySku.has(v.sku)`), because products_master is one row per
  // (company, sku); that discards a SKU carried by two products in this shop,
  // and products_master's single shopify_product_id cannot in any case
  // represent the same SKU being a different product in another store --
  // measured at 26.9% of SKUs that have ever sold.
  //
  // Identity is the VARIANT: it belongs to exactly one product and carries
  // exactly one SKU, so nothing has to be dropped. Variants with no SKU are
  // stored too (sku null) -- they are still part of the product, and omitting
  // them would understate what a collection contains.
  //
  // first_seen_at is deliberately NOT in the payload: the column default
  // applies on insert and an upsert then leaves it alone, so it keeps meaning
  // "when we first saw this variant" instead of being restamped nightly.
  const mappingRows = buildProductSkuRows(variants, productById, {
    companyEntityId: connection.company_entity_id,
    shopDomain: domain,
    now,
  });

  const mappingUpserted = await upsertInChunks(
    supabase,
    'shopify_product_skus',
    mappingRows,
    'company_entity_id,shop_domain,shopify_variant_id',
  );

  // Shopify's OWN cost per variant (InventoryItem.unitCost), which SILO had
  // nowhere to keep until 20261206050000. It is the broadest cost most brands
  // have: product margin could be computed for 42.3% of revenue without it.
  //
  // This is a SEPARATE, FAIL-SOFT pass, not a step of the catalog sync proper.
  // Reading unitCost needs read_inventory on top of read_products, and a shop
  // that has not granted it must still get its catalog -- so a missing scope
  // is a skip with the scope named, and a transport error is recorded and
  // swallowed. Catalog sync has never depended on cost and still does not.
  const costOutcome = await syncVariantUnitCosts(supabase, connection, { granted, now });

  return {
    job_type: 'catalog_sync',
    batch_id: batchId,
    skus_seen: rows.length,
    no_sku_titles_left_out: realSkus?.size ?? 0,
    products_master_rows_upserted: upserted,
    variants_seen: mappingRows.length,
    product_sku_rows_upserted: mappingUpserted,
    variant_costs: costOutcome,
  };
}

/** Which scopes the variant-cost pass is missing.
 *
 *  Deliberately NOT a JOB_SCOPES entry: that table is copied into four other
 *  files (the edge functions and v2/shopify-scopes.js) and this pass runs in
 *  exactly one of them, so adding a key there would be four files of drift
 *  for one caller. unitCost hangs off InventoryItem, so read_inventory is the
 *  gate; read_products is already required for catalog_sync to have run. */
export function variantCostScopesMissing(granted) {
  const set = new Set(granted || []);
  return ['read_products', 'read_inventory'].filter((s) => !set.has(s));
}

/** One row per variant whose unit cost SILO should write: the cost Shopify
 *  holds, or an explicit NULL where SILO holds a cost and Shopify no longer
 *  does.
 *
 *  Pure and exported so the properties that matter can be asserted without a
 *  network: that a variant with NO cost in Shopify is never written as zero
 *  (NULL means not set, never free), that a cost SILO already stored is
 *  CLEARED when the merchant unsets it rather than left answering for a price
 *  Shopify no longer holds, that a variant nobody has ever costed is not
 *  written at all, that the row carries enough identity to stand on its own if
 *  the mapping upsert never saw this variant, and that ids are numeric on both
 *  sides of the join.
 *
 *  `storedCostIds` is the set of this shop's variant ids that currently carry
 *  a cost in SILO (as strings). Without it nothing is cleared, which is the
 *  safe direction: a stale candidate is visible on the page, an invented NULL
 *  is not. */
export function buildVariantCostRows(nodes, { companyEntityId, shopDomain, now, storedCostIds = null }) {
  const stored = storedCostIds instanceof Set
    ? storedCostIds
    : new Set((storedCostIds ?? []).map((id) => String(id)));

  return (nodes ?? [])
    .filter((n) => n?.id != null)
    .map((n) => {
      // An amount of '' is not 0: Shopify returns unitCost.amount as a decimal
      // STRING, and Number('') is 0, which would put a 100% margin on a
      // product whose cost nobody has ever entered.
      const raw = String(n?.inventoryItem?.unitCost?.amount ?? '').trim();
      const amount = raw === '' ? null : Number(raw);
      // A variant whose cost does not parse as a number is not a cost, and is
      // not evidence that the merchant cleared one either: leave it alone.
      if (raw !== '' && !(Number.isFinite(amount) && amount >= 0)) return null;

      const variantId = shopifyNumericId(n.id);
      // Nothing to write for a variant Shopify has no cost for and SILO has
      // never stored one for.
      if (amount === null && !stored.has(String(variantId))) return null;

      return {
        company_entity_id: companyEntityId,
        shop_domain: shopDomain,
        shopify_variant_id: variantId,
        shopify_product_id: n.product?.id != null ? shopifyNumericId(n.product.id) : null,
        sku: n.sku || null,
        unit_cost: amount,
        unit_cost_currency: amount === null ? null : (n.inventoryItem.unitCost.currencyCode || null),
        unit_cost_seen_at: now,
        last_seen_at: now,
      };
    })
    .filter((r) => r !== null);
}

const VARIANT_COST_PAGE_SIZE = 250;
const STORED_COST_PAGE_SIZE = 1000;
const VARIANT_COST_MAX_PAGES = 400;   // 100k variants; the largest shop here is 74k

/** Read every variant's unit cost from the Admin GraphQL API and store it.
 *  Never throws: the catalog sync's own result is not at stake. */
export async function syncVariantUnitCosts(supabase, connection, {
  granted = null,
  now = new Date().toISOString(),
  gql = shopifyGraphql,
  pageSize = VARIANT_COST_PAGE_SIZE,
  maxPages = VARIANT_COST_MAX_PAGES,
} = {}) {
  const missing = variantCostScopesMissing(granted ?? grantedScopes(connection));
  if (missing.length) return { skipped: true, missing };

  try {
    // The variants SILO already holds a cost for, so a cost the merchant has
    // since cleared can be cleared here too instead of answering forever.
    // Only costed rows are read, which is a small set next to the catalog.
    const storedCostIds = new Set();
    for (let from = 0; ; from += STORED_COST_PAGE_SIZE) {
      const { data, error } = await supabase
        .from('shopify_product_skus')
        .select('shopify_variant_id')
        .eq('company_entity_id', connection.company_entity_id)
        .eq('shop_domain', connection.shop_domain)
        .not('unit_cost', 'is', null)
        .range(from, from + STORED_COST_PAGE_SIZE - 1);
      if (error) throw error;
      for (const r of data || []) {
        if (r?.shopify_variant_id != null) storedCostIds.add(String(r.shopify_variant_id));
      }
      if (!data || data.length < STORED_COST_PAGE_SIZE) break;
    }

    const rows = [];
    let cursor = null;
    let pages = 0;
    let truncated = false;

    for (;;) {
      const data = await gql(connection, `
        query VariantUnitCosts($first: Int!, $cursor: String) {
          productVariants(first: $first, after: $cursor) {
            pageInfo { hasNextPage endCursor }
            nodes {
              id
              sku
              product { id }
              inventoryItem { unitCost { amount currencyCode } }
            }
          }
        }
      `, { first: pageSize, cursor });

      const page = data?.productVariants;
      rows.push(...buildVariantCostRows(page?.nodes || [], {
        companyEntityId: connection.company_entity_id,
        shopDomain: connection.shop_domain,
        now,
        storedCostIds,
      }));

      pages += 1;
      if (!page?.pageInfo?.hasNextPage) break;
      if (pages >= maxPages) { truncated = true; break; }
      cursor = page.pageInfo.endCursor;
    }

    const upsertedCosts = rows.length
      ? await upsertInChunks(
          supabase,
          'shopify_product_skus',
          rows,
          'company_entity_id,shop_domain,shopify_variant_id',
        )
      : 0;

    const cleared = rows.filter((r) => r.unit_cost === null).length;
    return {
      pages,
      variants_with_cost: rows.length - cleared,
      costs_cleared: cleared,
      rows_upserted: upsertedCosts,
      truncated,
    };
  } catch (err) {
    // Recorded, not raised. A shop whose cost read fails still gets its
    // catalog, and the next run tries again.
    return { failed: true, error: String(err?.message || err) };
  }
}

/**
 * Rebuild whole DAYS of this shop's sales from Shopify, the only way a day
 * aggregate can be rebuilt: sales_by_day holds one row per day + location +
 * SKU over every order of that day, so a refund, an edit or a cancellation
 * changes an existing row rather than adding to it. Each affected date is
 * re-fetched in full and this shop's rows for it are replaced.
 *
 * Lifted out of runIncrementalSales unchanged (20261214100000) so that the
 * live refresh the order webhooks drive runs the SAME code: a live number and
 * a nightly number must never be produced two different ways.
 */
/**
 * One live rebuild: the days a Shopify order webhook said changed, rebuilt
 * through rebuildSalesDays -- the nightly sync's own code, which is the point.
 *
 * What it deliberately does NOT do:
 *   - it does not advance meta.last_order_sync_at. That watermark belongs to
 *     the nightly sync's own window; moving it here would let a live rebuild
 *     of ONE day persuade the nightly run that it has already seen everything
 *     touched since.
 *   - it does not write meta.last_sales_sync_at. That stamp is what the
 *     freshness alarm judges the NIGHTLY run by (scripts/lib/freshness-quiet.mjs),
 *     and a live refresh writing it would keep the alarm green through a
 *     nightly sync that had stopped running altogether.
 *
 * skuMetaCache is how this stays cheap enough to run every minute: loadSkuMeta
 * walks the store's whole catalogue, which is a nightly-sized cost. The caller
 * keeps the serialized map on the connection and hands it back.
 */
export async function runLiveDayRefresh(supabase, connection, {
  days, batchId, skuMetaCache = null, locationContextCache = null, now = Date.now(),
} = {}) {
  const granted = grantedScopes(connection);
  const missing = scopesMissingForJob(granted, 'incremental_sales');
  if (missing.length) return { skipped: true, missing };

  const asked = [...new Set((days || []).filter(Boolean))].sort();
  if (!asked.length) return { skipped: true, reason: 'no_days' };

  // ONLY DAYS SHOPIFY WILL ANSWER FOR IN FULL.
  //
  // A rebuild deletes the day's rows and writes back what Shopify returned.
  // Without read_all_orders Shopify answers 200 with only the last 60 days of
  // orders and no error at all, so rebuilding an older day REPLACES complete
  // sales with a fraction or with nothing -- the same trap the history import
  // hit, which is why windowFullyReadable exists and why the history purge is
  // gated on it (20261010, scripts/tests/shopify-history-preserves-sales.test.mjs).
  //
  // The nightly run is safe by its own shape: its dates come from orders the
  // API actually returned, plus Pacific yesterday and today. A webhook names
  // the day from the ORDER, and an edit, a fulfilment or a tag on a months-old
  // order names a months-old day. So the live path has to ask the question the
  // history path asks, and a day it cannot fully read is left to the nightly
  // run rather than rebuilt from half an answer.
  const wanted = asked.filter((day) => windowFullyReadable(connection, day, new Date(now)));
  const unreadable = asked.filter((day) => !wanted.includes(day));
  if (!wanted.length) return { skipped: true, reason: 'unreadable_window', unreadable };

  // WHICH KIND OF STORE THIS IS, before any row is built. ordersToSalesRows
  // decides whether to keep test orders from connection.meta.shop_plan, and on
  // a Shopify DEVELOPMENT store every order is a test order. Without this the
  // live path could read a connection whose plan has not been stored yet --
  // ensureShopPlan deliberately does not persist it while a history backfill is
  // running -- treat a dev store as a real one, delete the day's rows and
  // insert none. runIncrementalSales has always called it; the live path has
  // the same reason to (20261214140000). TTL-cached, so it costs nothing on the
  // usual path.
  await ensureShopPlan(supabase, connection);

  const syncedAt = new Date().toISOString();
  const apiVersion = connection.api_version || DEFAULT_API_VERSION;
  const base = `https://${connection.shop_domain}/admin/api/${apiVersion}`;
  const headers = {
    'X-Shopify-Access-Token': connection.access_token,
    'Content-Type': 'application/json',
  };

  const locationContext = locationContextCache || await loadLocationContext(supabase, connection, headers, base);
  const skuMeta = skuMetaCache || await loadSkuMeta(headers, base);

  const built = await rebuildSalesDays(supabase, connection, {
    dates: wanted, batchId, syncedAt, headers, base, locationContext, skuMeta,
  });

  return {
    job_type: 'live_day_refresh',
    days: wanted,
    ...(unreadable.length ? { unreadable } : {}),
    ...built,
    caches: { skuMeta, locationContext },
  };
}

/**
 * Replace one contiguous window of a shop's sales days in a single
 * transaction: stage the rows, then one call swaps them in.
 *
 * Staging rather than handing the rows to the function in one payload because
 * a rebuild covers a RUN of days and one busy day alone reaches 3,147 rows.
 * The staging table is service-role only and no reader looks at it, so a
 * half-written stage shows nobody anything; the swap is the only visible step.
 *
 * `syncedAt` is the stamp of the fetch these rows came from. The swap leaves
 * alone any day that already holds rows from a NEWER fetch, so two rebuilds of
 * one day may finish in either order.
 *
 * Returns how many rows were staged for the swap.
 */
export async function swapSalesDayRows(supabase, connection, {
  rows = [], start, end, syncedAt = null, token = crypto.randomUUID(),
} = {}) {
  const staged = (rows || []).filter(Boolean);

  if (staged.length) {
    const envelopes = staged.map((row) => ({
      token,
      company_entity_id: connection.company_entity_id,
      row,
    }));
    await insertInChunks(supabase, 'sales_by_day_rebuild', envelopes);
  }

  // Called even with nothing staged: a day whose orders were all cancelled
  // becomes an EMPTY day, and the delete is what makes it one.
  const { error } = await supabase.rpc('shopify_commit_sales_day_rebuild', {
    p_token: token,
    p_company: connection.company_entity_id,
    p_shop: connection.shop_domain,
    p_source: SOURCE,
    p_start: start,
    p_end: end,
    // The stamp of THIS fetch. A day already holding rows from a newer fetch
    // is left alone: two rebuilds of one day can finish in either order, and a
    // slower older one must not write its pre-cancellation rows back over a
    // faster newer one (review cycle 2 of #1692).
    p_synced_at: syncedAt,
  });
  if (error) throw new Error(`sales_by_day rebuild swap failed: ${error.message}`);

  return staged.length;
}

export async function rebuildSalesDays(supabase, connection, {
  dates, batchId, syncedAt, headers, base, locationContext, skuMeta,
} = {}) {
  let rowsUpserted = 0;
  let daysRebuilt = 0;
  let ordersUpserted = 0;
  let orderLinesUpserted = 0;
  let paymentTerms = addPaymentTermsTally(null, null);
  let paymentTermsSkipped = null;
  let paidDates = null;
  let paidDatesSkipped = null;
  let ordersFetchMs = 0;
  let factsMs = 0;
  const skippedTotals = { cancelled_orders: 0, gift_card_lines: 0, no_location_lines: 0, test_orders: 0 };
  const wanted = [...new Set((dates || []).filter(Boolean))].sort();

  // Rebuild every affected order-date in full: day aggregates can't be patched
  // incrementally (a refund or edit changes an existing row), so re-fetch all
  // orders for those dates and replace this shop's rows for them.
  for (const run of contiguousDateRuns(wanted)) {
    // Over-fetch one UTC day on each side so shop-local dates are complete.
    const fetchStart = isoDateOnly(addDays(new Date(`${run.start}T00:00:00Z`), -1));
    const fetchEnd = isoDateOnly(addDays(new Date(`${run.end}T00:00:00Z`), 1));
    const fetchBegan = Date.now();
    const orders = await fetchOrdersInWindow(headers, base, fetchStart, fetchEnd);
    ordersFetchMs += Date.now() - fetchBegan;

    const { salesRows, refundKeys, skipped } = ordersToSalesRows({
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

    // Replace-in-one-transaction. The rows are staged where no reader looks,
    // and then shopify_commit_sales_day_rebuild deletes this window's rows and
    // inserts the staged ones in a SINGLE transaction (20261214190000).
    //
    // It used to delete through PostgREST and then upsert in chunks of 500,
    // each its own transaction, so between the two the day was visibly
    // incomplete: on 2026-12-14 Dec 13 was read at $87,750 against a real
    // $135,669, which is what put a false "-$48k" on the page. The rebuild was
    // never wrong -- only what a reader could see halfway through it.
    //
    // The scope is unchanged: this shop, this source, these dates, and only
    // sales rows (total_orders > 0). Refund rows on these dates may come from
    // orders created long ago that this fetch doesn't cover -- they're
    // additive-only (refunds are immutable) and refreshed by hash instead.
    rowsUpserted += await swapSalesDayRows(supabase, connection, {
      rows: keepRows, start: run.start, end: run.end, syncedAt,
    });
    await dropRetaggedRefunds(supabase, connection, refundKeys);
    daysRebuilt += Math.round(
      (new Date(`${run.end}T00:00:00Z`) - new Date(`${run.start}T00:00:00Z`)) / 86400000,
    ) + 1;

    const factsBegan = Date.now();
    const orderFacts = await upsertOrderFacts(supabase, connection, {
      orders, skuMeta, syncedAt, batchId, shopify: { headers, base }, reusePaidDates: true,
    });
    factsMs += Date.now() - factsBegan;
    ordersUpserted += orderFacts.orders_upserted;
    orderLinesUpserted += orderFacts.order_lines_upserted;
    paymentTerms = addPaymentTermsTally(paymentTerms, orderFacts.payment_terms);
    paymentTermsSkipped = paymentTermsSkipped || orderFacts.payment_terms_skipped || null;
    paidDates = addPaidDatesTally(paidDates, orderFacts.paid_dates);
    paidDatesSkipped = paidDatesSkipped || orderFacts.paid_dates_skipped || null;
  }

  return {
    days_rebuilt: daysRebuilt,
    sales_rows_upserted: rowsUpserted,
    orders_upserted: ordersUpserted,
    order_lines_upserted: orderLinesUpserted,
    payment_terms: paymentTerms,
    payment_terms_skipped: paymentTermsSkipped,
    paid_dates: paidDates,
    paid_dates_skipped: paidDatesSkipped,
    rows_skipped: skippedTotals,
    orders_fetch_ms: ordersFetchMs,
    order_facts_ms: factsMs,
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
  const throttleBefore = { ...throttle };
  const { deep, sinceISO } = planIncrementalWindow(now, {
    lastSyncAt: meta.last_order_sync_at, lastDeepAt: meta.last_deep_order_sync_at, daysBack,
  });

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

  // Which dates get rebuilt was driven ENTIRELY by which orders came back as
  // touched since the watermark. That is a decent optimisation and a bad
  // guarantee: if the watermark has already advanced past an order, its day is
  // never recomputed, and the day silently keeps whatever partial totals it had
  // when it was last built. On 2026-08-31 that left 08-30 at $14,990 online
  // against Shopify's own $18,245, and today at essentially zero orders,
  // through several successive successful syncs.
  //
  // The invariant we actually want is simple: YESTERDAY (Pacific) is always
  // complete; today is allowed to be partial. So force both days into the
  // rebuild set on every run, regardless of the watermark. Each is then
  // re-fetched from Shopify in full and its rows replaced, so yesterday
  // converges to complete on the first run after Pacific midnight and stays
  // there. Today is included too -- not because it must be complete, but
  // because rebuilding it is what keeps it moving, and it costs one extra day
  // of an order fetch this loop was already doing.
  const pacToday = pacificDateOnly();
  const pacYesterday = shiftIsoDay(pacToday, -1);
  const affectedDates = [...new Set([
    ...touched.map((o) => (o.created_at || '').slice(0, 10)).filter(Boolean),
    pacYesterday,
    pacToday,
  ])].sort();

  const built = await rebuildSalesDays(supabase, connection, {
    dates: affectedDates, batchId, syncedAt, headers, base, locationContext, skuMeta,
  });
  const {
    sales_rows_upserted: rowsUpserted, days_rebuilt: daysRebuilt,
    orders_upserted: ordersUpserted, order_lines_upserted: orderLinesUpserted,
    payment_terms: paymentTerms, payment_terms_skipped: paymentTermsSkipped,
    paid_dates: paidDates, paid_dates_skipped: paidDatesSkipped,
    rows_skipped: skippedTotals,
    orders_fetch_ms: ordersFetchMs, order_facts_ms: orderFactsMs,
  } = built;

  // The live path reads this same catalogue (shopify_live_state.sku_meta,
  // 20261214140000). The nightly has just walked it, so writing it HERE is what
  // keeps a minute-long live rebuild from walking every product of the store
  // itself -- the one case that can outrun what silo_cron_http waits for. It is
  // written inside this function, not returned to the caller, because the
  // caller stores its result in sync_jobs.result. Never fails the sync.
  await cacheLiveSkuMeta(supabase, connection, skuMeta);

  return {
    job_type: 'incremental_sales',
    window_since: sinceISO.slice(0, 10),
    window_since_at: sinceISO,
    deep_overlap: deep,
    orders_fetched: touched.length,
    days_rebuilt: daysRebuilt,
    sales_rows_upserted: rowsUpserted,
    orders_upserted: ordersUpserted,
    order_lines_upserted: orderLinesUpserted,
    payment_terms: paymentTerms,
    ...(paymentTermsSkipped ? { payment_terms_skipped: paymentTermsSkipped } : {}),
    ...(paidDates ? { paid_dates: paidDates } : {}),
    ...(paidDatesSkipped ? { paid_dates_skipped: paidDatesSkipped } : {}),
    rows_skipped: skippedTotals,
    // Where the run's time went, so a slow one can be explained afterwards.
    timing: {
      orders_fetch_ms: ordersFetchMs,
      order_facts_ms: orderFactsMs,
      shopify_throttled: throttle.count - throttleBefore.count,
      shopify_throttled_wait_ms: throttle.waited_ms - throttleBefore.waited_ms,
    },
    newest_order_stamp: newestOrderStamp,
    last_order_sync_at: newestUpdatedStamp || syncedAt,
    ...(deep ? { last_deep_order_sync_at: syncedAt } : {}),
    last_sales_sync_at: syncedAt,
  };
}

/**
 * Draft orders (/draft_orders.json) are a separate Shopify resource from
 * Orders — they never appear in /orders.json until completed/paid, which is
 * exactly why wholesale/rep-built and invoiced net-terms carts were invisible
 * to sales_by_day (see 20260723150000_shopify_draft_orders.sql). This is a
 * pipeline-visibility feed, not a sales feed: once a draft completes,
 * Shopify auto-creates the real Order and runIncrementalSales already picks
 * it up on its own — folding drafts into sales_by_day here would double it.
 *
 * The REST endpoint's `status` filter defaults to open-only when omitted,
 * and (unlike /orders.json) does not document an "any" value — so each
 * status is fetched explicitly rather than gambled on a single call.
 */
const DRAFT_ORDER_STATUSES = ['open', 'invoice_sent', 'completed'];

export async function runDraftOrdersSync(supabase, connection, {
  batchId,
  daysBack = 2,
} = {}) {
  const granted = grantedScopes(connection);
  const missing = scopesMissingForJob(granted, 'draft_orders_sync');
  if (missing.length) {
    return { skipped: true, missing };
  }

  const now = new Date();
  const syncedAt = now.toISOString();
  const meta = readMeta(connection);
  const sinceISO = computeSinceISO(now, meta.last_draft_order_sync_at, daysBack);

  const apiVersion = connection.api_version || DEFAULT_API_VERSION;
  const base = `https://${connection.shop_domain}/admin/api/${apiVersion}`;
  const headers = {
    'X-Shopify-Access-Token': connection.access_token,
    'Content-Type': 'application/json',
  };

  const byStatus = await Promise.all(DRAFT_ORDER_STATUSES.map((status) => getAll(
    headers,
    `${base}/draft_orders.json?status=${status}&updated_at_min=${encodeURIComponent(sinceISO)}&limit=250`,
  )));
  const byId = new Map();
  for (const draft of byStatus.flat()) byId.set(String(draft.id), draft);
  const draftOrders = [...byId.values()];

  let newestUpdatedStamp = null;
  const rows = draftOrders.map((d) => {
    newestUpdatedStamp = maxIso(newestUpdatedStamp, d.updated_at);
    const customer = d.customer || {};
    const customerName = [customer.first_name, customer.last_name].filter(Boolean).join(' ') || null;

    return {
      company_entity_id: connection.company_entity_id,
      connection_id: connection.id,
      shop_domain: connection.shop_domain,
      draft_order_id: String(d.id),
      name: d.name || null,
      status: d.status || null,
      customer_id: customer.id != null ? String(customer.id) : null,
      customer_email: d.email || customer.email || null,
      customer_name: customerName,
      total_price: Number(d.total_price || 0),
      subtotal_price: Number(d.subtotal_price || 0),
      total_tax: Number(d.total_tax || 0),
      currency: d.currency || null,
      tags: d.tags || null,
      note: d.note || null,
      order_id: d.order_id != null ? String(d.order_id) : null,
      shopify_created_at: d.created_at || null,
      shopify_updated_at: d.updated_at || null,
      invoice_sent_at: d.invoice_sent_at || null,
      completed_at: d.completed_at || null,
      synced_at: syncedAt,
      sync_batch_id: batchId || null,
    };
  });

  const upserted = await upsertOrderFact(upsertInChunks, supabase, 'shopify_draft_orders', rows);

  return {
    job_type: 'draft_orders_sync',
    window_since: sinceISO.slice(0, 10),
    draft_orders_fetched: draftOrders.length,
    draft_orders_upserted: upserted,
    last_draft_order_sync_at: newestUpdatedStamp || syncedAt,
  };
}

/** Re-read this connection's `meta` from the database.
 *
 * The import loop runs for hours, and two other writers touch the same column
 * while it does: the cancel action (status = 'cancelled') and the incremental
 * sync's watermark keys. Writing a merge of in-memory meta would overwrite
 * both, which is exactly how Cancel used to be undone by the next window.
 * A read that fails THROWS rather than falling back to the meta this run
 * started with: writing stale meta is the bug, and a run that cannot see the
 * current row cannot know whether it was cancelled. Throwing costs a re-fetch
 * of the window just imported -- the stored cursor has not moved, so the next
 * run repeats it and the upsert is idempotent -- which is the cheaper of the
 * two outcomes.
 */
async function readStoredMeta(supabase, connectionId) {
  const { data, error } = await supabase
    .from('shopify_connections')
    .select('meta')
    .eq('id', connectionId)
    .maybeSingle();
  if (error) throw new Error(`Could not re-read connection meta: ${error.message}`);
  if (!data) throw new Error('Connection row disappeared mid-import');
  return data.meta && typeof data.meta === 'object' ? data.meta : {};
}

export async function runWindowedHistory(supabase, connection, {
  batchId,
  historyDays,
  chunkDays = DEFAULT_CHUNK_DAYS,
  replan = false,
}) {
  const granted = grantedScopes(connection);
  const missing = scopesMissingForJob(granted, 'history_import');
  if (missing.length) {
    return { skipped: true, missing };
  }

  let meta = readMeta(connection);
  let state = meta.history_backfill;
  const resuming = Boolean(state && state.status === 'running' && !replan);

  // What the token can actually read, which is what may be planned and so
  // what may be deleted. Nothing here deletes anything: each window is
  // purged by runHistoryChunk once Shopify has answered for that window.
  const plan = effectiveHistoryDays(connection, historyDays);

  if (!resuming) {
    state = initHistoryBackfillState({ historyDays: plan.days, chunkDays });
    meta = { ...((await readStoredMeta(supabase, connection.id)) ?? meta), history_backfill: state };
    await supabase.from('shopify_connections').update({ meta }).eq('id', connection.id);
    connection.meta = meta;
  }

  // A resume runs the window plan that is STORED, not the one just requested:
  // re-planning mid-import would strand the windows already imported. Say so
  // in the result rather than reporting the requested numbers back as if they
  // had been honoured — a 730-day dispatch against a stuck 60-day import used
  // to finish green claiming 730. `replan: true` is the way to actually
  // change the plan.
  const planMismatch = resuming
    && (Number(state.target_days) !== Number(historyDays)
      || Number(state.chunk_days) !== Number(chunkDays));

  const chunks = [];
  let caches = null;
  let cancelled = false;

  while (state.status === 'running') {
    // Cancellation is read from the ROW, twice per window. Once before the
    // window, so a cancel that arrived while the previous one was writing
    // stops the import; and once after, because a window takes minutes and
    // that is when an operator actually clicks Cancel. Checking only before
    // would let the post-window write put `running` back over the cancel --
    // which, with the write built from in-memory meta, is how Cancel used to
    // do nothing at all.
    let stored = await readStoredMeta(supabase, connection.id);
    if (stored?.history_backfill?.status === 'cancelled') {
      state = stored.history_backfill;
      connection.meta = stored;
      cancelled = true;
      break;
    }

    const result = await runHistoryChunk(supabase, connection, {
      batchId,
      skuMetaCache: caches?.skuMeta,
      locationContextCache: caches?.locationContext,
    });

    if (result.done && !result.chunk) break;

    caches = result.caches;
    state = result.state;

    stored = (await readStoredMeta(supabase, connection.id)) ?? stored;
    if (stored?.history_backfill?.status === 'cancelled') {
      // Keep the window just imported -- its rows are in the table, so the
      // cursor has to move with them -- and keep the cancellation.
      state = {
        ...state,
        status: 'cancelled',
        cancelled_at: stored.history_backfill.cancelled_at || new Date().toISOString(),
      };
      cancelled = true;
    }

    meta = { ...(stored ?? readMeta(connection)), history_backfill: state };
    await supabase.from('shopify_connections').update({ meta }).eq('id', connection.id);
    connection.meta = meta;

    if (result.chunk) chunks.push(result.chunk);
    if (cancelled || result.done) break;
  }

  return {
    job_type: 'history_import',
    // The plan that actually ran, which on a resume is the stored one.
    history_days: state.target_days ?? historyDays,
    chunk_days: state.chunk_days ?? chunkDays,
    requested_days: Number(historyDays),
    resumed: resuming,
    ...(planMismatch ? { plan_mismatch: true, requested_chunk_days: Number(chunkDays) } : {}),
    ...(plan.clamped ? { clamped_to: plan.days, clamped_reason: 'read_all_orders not granted' } : {}),
    windows_done: state.windows_done,
    windows_total: state.windows_total,
    orders_total: state.orders_total,
    sales_rows_total: state.sales_rows_total,
    chunks,
    status: cancelled ? 'cancelled' : state.status,
  };
}

/* ------------------------------------------------------------------------
   ShopifyQL: storefront funnel + customer mix
   ------------------------------------------------------------------------
   The first GraphQL call in this file -- everything above it is REST. It is
   here because the storefront funnel (sessions -> added to cart -> reached
   checkout -> completed) is not on the Admin REST API at all; it lives in
   Shopify Analytics, which ShopifyQL fronts.

   Volume is trivial: TIMESERIES day aggregates server-side and returns one
   row per day, roughly 365 per shop per year.
------------------------------------------------------------------------- */

// ShopifyQL truncates a result set at 1000 rows with no error and no flag.
// Verified against the live Admin API on 2026-08-27: a day-grain query over
// 1100 days returned exactly rowCount 1000, ending 2026-05-17 -- three months
// short of today. Rows come back oldest-first, so the ones silently dropped
// are the MOST RECENT. Requesting more than 1000 days at day grain therefore
// loses current data, which is the worst possible way for this to fail.
const SHOPIFYQL_ROW_LIMIT = 1000;
// 730 gives a complete year-over-year comparison with headroom under the
// ceiling. History reaches back to at least 2023-05 if more is ever wanted,
// but it has to be fetched in chunks, not one wide window.
const SHOPIFYQL_MAX_DAYS = 730;

/* ── Throttling, which arrives INSIDE a 200 ──────────────────────────────────
 *
 * fetchWithRetry only knows about HTTP status codes, and a GraphQL API does
 * not use them for rate limiting: Shopify answers a throttled query with
 * HTTP 200 and puts the refusal in the `errors` array. So every retry
 * mechanism in this file was blind to the one failure the ShopifyQL loops
 * actually hit.
 *
 * Measured, not theorised (GHA run #354, 2026-09-09): a 730-day landing-page
 * backfill made ~100 successful per-day queries in 19 seconds and then got
 *   {"errors":[{"message":"Rate limited. Please retry later."}]}
 * with HTTP 200. fetchWithRetry returned that response as a success,
 * shopifyql threw on `json.errors`, and the run wrote nothing at all.
 *
 * Two throttle dialects have to be recognised, because they are different
 * systems behind one endpoint:
 *   - the GraphQL calculated-cost limiter -- extensions.code THROTTLED, with
 *     a throttleStatus telling you exactly how long to wait;
 *   - the ANALYTICS limiter that ShopifyQL sits behind -- a bare
 *     "Rate limited. Please retry later." with no code and no metadata.
 * The first is answerable arithmetically; the second only by backing off.
 */
const THROTTLE_MESSAGE = /throttl|rate limit|too many requests|exceeded .*(rate|limit)/i;

/** Is this GraphQL error array a rate-limit refusal (as opposed to a real error)? */
export function isThrottleError(errors) {
  return (errors || []).some((e) => {
    const code = e?.extensions?.code;
    if (typeof code === 'string' && /^THROTTLED$/i.test(code)) return true;
    return THROTTLE_MESSAGE.test(String(e?.message ?? ''));
  });
}

/** The scopes a ShopifyQL refusal says we do not have, or null.
 *
 * Shopify answers a ShopifyQL query the app has no `read_reports` grant for
 * with a plain `Access denied for shopifyqlQuery field. Required access:
 * `read_reports` access scope.` -- a permission we were never given, not a
 * fault and not something a retry fixes. Measured 2026-12-15 on the public
 * app's own first import: three ShopifyQL steps refused, the stage exited 1,
 * and the bootstrap job then retried the whole storefront stage five times
 * and was left `pending` forever, so the import never reported done. #1653
 * made the same call for payouts (402/403 is a skip, not a raise); this is
 * that rule for ShopifyQL.
 *
 * Reads the scopes out of the message rather than assuming `read_reports`,
 * because the refusal names whatever it wants and the recorded reason has to
 * be the one Shopify gave. Returns a deduplicated array of them, or [] for a
 * refusal that names an access scope without naming which.
 *
 * DELIBERATELY NARROW: both "access denied" and "access scope" must be
 * present. A denial that names no scope at all is NOT turned into a skip --
 * that is an unexplained refusal and it should stay loud, because the one
 * thing this must never do is quietly skip a step that is failing for a
 * reason nobody has looked at. Returns null in that case, and for anything
 * that is not a denial.
 */
export function shopifyqlMissingScopes(errOrMessage) {
  const msg = String(errOrMessage?.message ?? errOrMessage ?? '');
  // Both halves must be present: "access denied" alone is also how a
  // throttled or malformed query can read in some wordings, and a message
  // merely CONTAINING the word scope is not a refusal.
  if (!/access denied/i.test(msg)) return null;
  if (!/access scope/i.test(msg)) return null;
  const named = [...msg.matchAll(/[`'"]([a-z_]+)[`'"]\s*access scope/gi)].map((m) => m[1]);
  return [...new Set(named)];
}

/** How long to wait before retrying a throttled ShopifyQL query, in ms.
 *
 * Preference order, most-informed first:
 *   1. Shopify's own throttleStatus -- how many cost points short we are
 *      divided by how fast the bucket refills. This is the only source that
 *      knows the real answer, so it is used verbatim rather than blended
 *      with a guess.
 *   2. A Retry-After header, if the edge returned one.
 *   3. Exponential backoff with FULL JITTER. Jitter matters here because the
 *      caller is a tight per-day loop against one shop: without it every
 *      retry in a burst re-collides on the same schedule.
 *
 * Capped, because an unbounded wait inside a 730-iteration loop is a hang
 * with extra steps.
 */
export function throttleWaitMs(json, { attempt = 0, retryAfterHeader = null } = {}) {
  const status = json?.extensions?.cost?.throttleStatus;
  const requested = Number(json?.extensions?.cost?.requestedQueryCost);
  const available = Number(status?.currentlyAvailable);
  const restoreRate = Number(status?.restoreRate);
  if (Number.isFinite(requested) && Number.isFinite(available) && restoreRate > 0) {
    const shortfall = requested - available;
    if (shortfall > 0) {
      return Math.min(Math.ceil((shortfall / restoreRate) * 1000) + 250, THROTTLE_MAX_WAIT_MS);
    }
  }

  const headerSeconds = Number(retryAfterHeader);
  if (Number.isFinite(headerSeconds) && headerSeconds > 0) {
    return Math.min(headerSeconds * 1000, THROTTLE_MAX_WAIT_MS);
  }

  const ceiling = Math.min(THROTTLE_BASE_WAIT_MS * 2 ** attempt, THROTTLE_MAX_WAIT_MS);
  // Full jitter: uniform in [base, ceiling], never zero -- retrying instantly
  // against a limiter that just refused you is how a burst becomes a ban.
  return Math.round(THROTTLE_BASE_WAIT_MS + Math.random() * (ceiling - THROTTLE_BASE_WAIT_MS));
}

const THROTTLE_BASE_WAIT_MS = 2_000;
const THROTTLE_MAX_WAIT_MS = 60_000;
const THROTTLE_TRIES = 6;

/** Run one ShopifyQL statement. Returns rows as objects keyed by column name.
 *
 * `onThrottle` is called before each backoff so a long-running loop can say
 * out loud that it is waiting rather than looking hung.
 */
export async function shopifyql(connection, query, { throttleTries = THROTTLE_TRIES, onThrottle = null } = {}) {
  const apiVersion = connection.api_version || DEFAULT_API_VERSION;
  const url = `https://${connection.shop_domain}/admin/api/${apiVersion}/graphql.json`;
  // Shape read off the live schema via introspection on 2026-08-27, after
  // two wrong guesses. The truth for this API version:
  //
  //   shopifyqlQuery -> ShopifyqlQueryResponse
  //     parseErrors : NON_NULL list of String   (scalar -- no sub-selection)
  //     tableData   : ShopifyqlTableData
  //       columns : ShopifyqlTableDataColumn { name displayName dataType subType }
  //       rows    : JSON                       (scalar -- no sub-selection)
  //
  // Note `rows`, not `rowData`, and it is a JSON scalar that arrives already
  // parsed as an array of arrays. There is no TableResponse type to fragment
  // on, which is what the first attempt assumed.
  const body = {
    query: `query Ql($q: String!) {
      shopifyqlQuery(query: $q) {
        __typename
        parseErrors
        tableData { columns { name } rows }
      }
    }`,
    variables: { q: query },
  };

  let json;
  let throttleWaits = 0;
  for (let attempt = 0; ; attempt += 1) {
    const res = await fetchWithRetry(url, {
      method: 'POST',
      headers: {
        'X-Shopify-Access-Token': connection.access_token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    json = await res.json();

    const errs = json?.errors;
    if (!errs?.length) break;

    // Only a THROTTLE is retryable. A genuine transport or permission error
    // repeated six times is still the same error, six times slower.
    if (!isThrottleError(errs) || attempt >= throttleTries - 1) {
      const msg = errs.map((e) => e.message).join('; ');
      const err = new Error(`ShopifyQL transport error: ${msg}`);
      err.throttled = isThrottleError(errs);
      // A permission we do not hold is not a failure of this run. Flagged
      // here, at the one place a refusal is raised, so every caller sees it
      // without matching on message text of its own.
      const missing = shopifyqlMissingScopes(msg);
      if (missing) { err.scope_missing = true; err.missing_scopes = missing; }
      // Distinguish "we gave up after N backoffs" from "it refused once".
      // Same message otherwise, and the two want different responses: the
      // first says the window is too big for the budget, the second says
      // something is wrong with the query.
      if (err.throttled) err.throttle_attempts = attempt + 1;
      throw err;
    }

    const waitMs = throttleWaitMs(json, {
      attempt,
      retryAfterHeader: res.headers?.get?.('retry-after') ?? null,
    });
    throttleWaits += 1;
    if (onThrottle) onThrottle({ attempt: attempt + 1, waitMs, message: errs.map((e) => e.message).join('; ') });
    await sleep(waitMs);
  }

  const payload = json?.data?.shopifyqlQuery;
  if (payload?.parseErrors?.length) {
    // Scalar strings, but tolerate objects in case a future version changes it.
    const msgs = payload.parseErrors.map((e) =>
      typeof e === 'string' ? e : `${e?.code ?? ''} ${e?.message ?? ''}`.trim());
    throw new Error(`ShopifyQL rejected the query: ${msgs.join('; ')}`);
  }
  const table = payload?.tableData;
  if (!table) {
    const empty = [];
    Object.defineProperty(empty, 'raw', {
      value: {
        columns: [], row_count: 0, table_data_was_null: true,
        typename: payload?.__typename ?? null, throttle_waits: throttleWaits,
      },
      enumerable: false,
    });
    return empty;
  }

  const cols = (table.columns || []).map((c) => c.name);
  // `rows` is a JSON scalar. It arrives already parsed, but the shape is not
  // guaranteed to be an array of arrays -- a JSON scalar can just as easily
  // hand back an array of objects keyed by column name. Handle both.
  const rawRows = Array.isArray(table.rows) ? table.rows : [];
  const out = rawRows.map((row) => {
    if (Array.isArray(row)) {
      const o = {};
      cols.forEach((c, i) => { o[c] = row[i]; });
      return o;
    }
    if (row && typeof row === 'object') return row;   // already keyed
    return null;
  }).filter(Boolean);

  // The live API returns objects keyed by column name. An array-of-arrays
  // parser silently produced all-undefined rows that were then dropped,
  // reporting a clean sync of nothing -- record the shape so a change is
  // visible in sync_jobs instead of needing another investigation.
  const shape = rawRows.length === 0 ? 'empty'
    : Array.isArray(rawRows[0]) ? 'array_of_arrays' : 'array_of_objects';

  // Landing exactly on the ceiling means the result was almost certainly cut.
  // Fail loudly: a truncated window silently missing its newest days would
  // read as a normal sync and quietly corrupt every week-over-week number
  // built on top of it.
  if (rawRows.length >= SHOPIFYQL_ROW_LIMIT) {
    throw new Error(
      `ShopifyQL returned exactly ${rawRows.length} rows, the row ceiling -- the result is truncated ` +
      'and silently missing its most recent days. Narrow the window or page it. Query: ' + query,
    );
  }

  // Carry the raw payload so a caller that parses nothing can say what it
  // actually received instead of reporting an empty success.
  Object.defineProperty(out, 'raw', {
    value: {
      columns: cols, row_count: rawRows.length, row_shape: shape,
      sample: rawRows.slice(0, 1), throttle_waits: throttleWaits,
    },
    enumerable: false,
  });
  return out;
}

/**
 * Ask the store's own GraphQL endpoint what shopifyqlQuery actually returns.
 * Only runs when a query has already failed -- it turns "wrong shape, try
 * again" into a single run that names the real fields.
 */
export async function describeShopifyqlSchema(connection) {
  const apiVersion = connection.api_version || DEFAULT_API_VERSION;
  const url = `https://${connection.shop_domain}/admin/api/${apiVersion}/graphql.json`;
  const headers = {
    'X-Shopify-Access-Token': connection.access_token,
    'Content-Type': 'application/json',
  };
  const ask = async (query) => {
    const res = await fetchWithRetry(url, { method: 'POST', headers, body: JSON.stringify({ query }) });
    return res.json();
  };

  const rootJson = await ask(`{ __schema { queryType { fields { name
      type { kind name ofType { kind name } } } } } }`);
  const fields = rootJson?.data?.__schema?.queryType?.fields || [];
  const field = fields.find((f) => f.name === 'shopifyqlQuery');
  if (!field) return { available: false, note: 'shopifyqlQuery is not on the query root for this API version' };

  const typeName = field.type?.name || field.type?.ofType?.name;
  if (!typeName) return { available: true, note: 'shopifyqlQuery present but its return type could not be unwrapped' };

  // Unwrap NON_NULL / LIST wrappers to the underlying named type. The first
  // version of this only reported the top level, which named
  // ShopifyqlTableData without saying what is inside it -- and the field I
  // needed (the rows) was one level further down.
  const unwrap = (ty) => {
    let t = ty;
    for (let i = 0; i < 6 && t; i += 1) {
      if (t.name) return t.name;
      t = t.ofType;
    }
    return ty?.kind || '?';
  };

  const describeType = async (name) => {
    const j = await ask(`{ __type(name: "${name}") { kind name
        fields { name type { kind name
          ofType { kind name ofType { kind name ofType { kind name ofType { kind name } } } } } }
        possibleTypes { name } } }`);
    const t = j?.data?.__type;
    if (!t) return null;
    return {
      kind: t.kind,
      fields: (t.fields || []).map((f) => ({ name: f.name, type: unwrap(f.type) })),
      possible_types: (t.possibleTypes || []).map((p) => p.name),
    };
  };

  const top = await describeType(typeName);
  if (!top) return { available: true, return_type: typeName, note: 'type not introspectable' };

  // Follow every object-typed field one level down, so a single failed run
  // reports the whole shape instead of the outermost layer.
  const nested = {};
  const BUILTIN = new Set(['String', 'Int', 'Float', 'Boolean', 'ID']);
  for (const f of top.fields) {
    if (BUILTIN.has(f.type) || nested[f.type] || f.type === typeName) continue;
    const child = await describeType(f.type);
    if (child) {
      nested[f.type] = child.fields.map((cf) => `${cf.name}: ${cf.type}`);
      for (const cf of child.fields) {
        if (BUILTIN.has(cf.type) || nested[cf.type] || cf.type === typeName) continue;
        const grand = await describeType(cf.type);
        if (grand) nested[cf.type] = grand.fields.map((gf) => `${gf.name}: ${gf.type}`);
      }
    }
  }

  return {
    available: true,
    return_type: typeName,
    kind: top.kind,
    fields: top.fields.map((f) => `${f.name}: ${f.type}`),
    nested,
    possible_types: top.possible_types,
  };
}

const qlNum = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : null;
};
// ShopifyQL returns the TIMESERIES bucket under whichever alias it picks;
// take the first value that parses as a date rather than guessing the name.
const qlDay = (row) => {
  for (const v of Object.values(row)) {
    const s = String(v ?? '');
    // ISO date, ISO timestamp, or a slash format -- whatever TIMESERIES emits.
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    m = s.match(/^(\d{4})\/(\d{2})\/(\d{2})/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  }
  return null;
};

/**
 * Pull the storefront funnel and customer mix and upsert them.
 *
 * COUNTS ONLY. Shopify will hand back conversion_rate and
 * returning_customer_rate directly, and they are deliberately not stored --
 * a stored rate gets averaged when someone rolls days into a week, which
 * does not give the week's rate. shopify_funnel_daily_v derives every ratio
 * from summed components instead.
 */
export async function runSessionsSync(supabase, connection, { batchId, sinceDays = 90 } = {}) {
  const granted = grantedScopes(connection);
  const missing = scopesMissingForJob(granted, 'sessions_sync');
  if (missing.length) return { skipped: true, missing };

  const days = Math.min(Math.max(Number(sinceDays) || 90, 1), SHOPIFYQL_MAX_DAYS);
  const until = new Date();
  const since = new Date(until.getTime() - days * 86400000);
  const iso = (d) => d.toISOString().slice(0, 10);
  // Both the relative (`SINCE -7d UNTIL today`) and literal-date range forms
  // were verified against the live Admin API on 2026-08-27 and return
  // identical data. Literal dates are used because they pin the window to the
  // dates actually written to shopify_sessions_daily.
  const range = `SINCE ${iso(since)} UNTIL ${iso(until)}`;

  let sessionRows, customerRows;
  try {
    [sessionRows, customerRows] = await fetchQlPair(connection, range);
  } catch (err) {
    // One guess at the schema already cost a run. Report the real shape so the
    // next attempt is informed rather than another guess.
    let schema = null;
    try { schema = await describeShopifyqlSchema(connection); }
    catch (e2) { schema = { introspection_failed: e2.message || String(e2) }; }
    const detail = new Error(`${err.message || err} :: shopifyqlQuery schema = ${JSON.stringify(schema)}`);
    detail.schema = schema;
    // Carried, not re-derived: this wrapper replaces the message, and a
    // refusal that loses its flag here reads as an ordinary failure again.
    if (err?.scope_missing) {
      detail.scope_missing = true;
      detail.missing_scopes = err.missing_scopes || [];
    }
    if (err?.throttled) {
      detail.throttled = true;
      detail.throttle_attempts = err.throttle_attempts ?? null;
    }
    throw detail;
  }

  const rawSess = sessionRows.raw || { row_count: 0 };
  const rawCust = customerRows.raw || { row_count: 0 };

  const droppedEverything =
    (rawSess.row_count > 0 && sessionRows.length === 0) ||
    (rawCust.row_count > 0 && customerRows.length === 0);
  if (droppedEverything) {
    throw new Error(
      'ShopifyQL returned rows but none parsed -- row shape is not what the mapper expects. ' +
      `sessions raw=${JSON.stringify(rawSess).slice(0, 400)} customers raw=${JSON.stringify(rawCust).slice(0, 400)}`,
    );
  }

  const now = new Date().toISOString();
  const res = await finishSessionsSync(supabase, connection, { batchId, iso, since, sessionRows, customerRows, now });

  // Shopify genuinely returned nothing. Legitimate for a quiet shop, wrong
  // for a busy one -- either way it must not read as a normal sync.
  if (rawSess.row_count === 0 && rawCust.row_count === 0) {
    res.warning = 'ShopifyQL returned no rows for this window (both range forms tried)';
    res.raw_sessions = rawSess;
  }
  return res;
}

/** Landing-page sessions, one day per query.
 *
 * Deliberately NOT one wide window: landing paths have a long tail, and
 * ShopifyQL truncates silently at 1000 rows, so a multi-day ungrouped query
 * would clip without saying so. One day at a time with an explicit LIMIT
 * keeps every result well clear of the ceiling and makes the top-N explicit
 * rather than accidental.
 *
 * THE CAP BINDS ON EVERY DAY, and that is the fact to carry into any reading
 * of this table. After the 730-day backfill (2024-09-09 -> 2026-09-08) all 730
 * days for the DTC store are flagged is_truncated -- not most, not the busy
 * ones: every one. So this table is a top-250 SAMPLE of each day, never that
 * day's page list, and a path's absence is a statement about its RANK, never
 * about its traffic. 7,162 distinct paths appear across the window against 250
 * slots a day, so the tail that falls out is large.
 *
 * Raising this number is therefore a real decision, not a tuning knob: it
 * changes what every historical comparison means, since old days stay capped
 * at 250 and new days do not, and nothing in the table would mark the seam.
 * The honest way to widen coverage is a re-backfill at the new N, not a bump.
 */
const LANDING_TOP_N = 250;

/* Why each day is written as it is fetched, rather than all at the end.
 *
 * The first version accumulated every day into one array and upserted after
 * the loop. That is one transaction-shaped thought applied to a job that is
 * not a transaction: the days are independent facts, and there is no sense in
 * which day 40 being unavailable makes day 39 untrue. GHA run #354 fetched
 * ~100 days successfully, hit an analytics rate limit on the next one, and
 * threw away all ~100 -- the table was byte-identical before and after a
 * two-minute run.
 *
 * Writing per day means a failure costs only the days not yet fetched. On its
 * own that is PRESERVATION, not resumption -- the next run still starts at
 * yesterday and re-walks the same days, so a backfill that died at day 100 of
 * 730 pays for those 100 days again before reaching new ground. See
 * `restateDays` below for the part that actually resumes.
 *
 * The cost is one round trip per day instead of one per 500 rows. At <=250
 * rows a day that is a small write, and it is the price of not discarding
 * work that has already been paid for.
 */
export async function runLandingPagesSync(supabase, connection, {
  sinceDays = 30,
  batchId = null,
  topN = LANDING_TOP_N,
  onProgress = null,
  throttleTries = undefined,
  // Days within this many days of today are ALWAYS re-fetched; older days
  // already in the table are skipped. That is what makes a long window
  // genuinely resumable rather than merely non-destructive.
  //
  // Why a window rather than "skip anything stored": Shopify RESTATES recent
  // analytics for several days after the fact, so the newest days are the ones
  // most worth re-asking about. 30 is chosen so the 30-day nightly is
  // UNCHANGED -- every day it looks at is inside the restatement window, so it
  // still re-states all 30 exactly as before. Only a window longer than 30
  // days gets resume behaviour, which is exactly the backfill case.
  restateDays = 30,
} = {}) {
  // Clamped to the ShopifyQL ceiling rather than the old 120. 120 was the
  // right limit while a failure discarded the whole run -- a long window was
  // simply a bigger thing to lose. With per-day persistence, throttle backoff
  // and resume, the limit that matters is Shopify's own history depth.
  const days = Math.min(Math.max(Number(sinceDays) || 30, 1), SHOPIFYQL_MAX_DAYS);
  const iso = (d) => d.toISOString().slice(0, 10);
  const today = new Date();
  const dayAt = (i) => iso(new Date(today.getTime() - i * 86400000));

  let rowsWritten = 0;
  let daysFetched = 0;
  let truncatedDays = 0;
  let throttleWaits = 0;
  let staleRowsRemoved = 0;
  let daysNotSwept = 0;
  const daysWritten = [];
  const daysSkipped = [];
  const paths = new Set();
  let failure = null;

  // Where to resume from. A missing function is NOT an error -- the sync must
  // keep working when the migration has not been applied yet, same
  // feature-detect stance as /v3/'s dashboard_filter_views. It degrades to
  // re-fetching everything, which is what it did before.
  // Progress reporting must never be able to fail the work it reports on.
  //
  // Every onProgress call sits inside the day loop's try, so a callback that
  // throws was caught by the per-day handler, recorded as that day's failure
  // and broke the loop -- a logging bug silently truncating a backfill and
  // blaming Shopify for it. That is exactly what a temporal-dead-zone
  // reference in the orchestrator's callback did (see sync-reporting.mjs).
  //
  // The TDZ bug is fixed at its source. This is the second lock: a reporting
  // callback is not part of the job, so its failure is reported and dropped
  // rather than being allowed to change the outcome. Any future caller gets
  // that guarantee without having to know about it.
  let progressErrors = 0;
  const report = (payload) => {
    if (!onProgress) return;
    try {
      onProgress(payload);
    } catch (err) {
      progressErrors += 1;
      if (progressErrors === 1) {
        console.warn(`[warn] landing_pages_sync progress callback threw (reporting only, sync continues): ${err?.message || err}`);
      }
    }
  };

  let covered = null;
  let resumeError = null;
  if (days > restateDays) {
    const { data, error } = await supabase.rpc('shopify_landing_pages_covered_days', {
      p_company_entity_id: connection.company_entity_id,
      p_shop_domain: connection.shop_domain,
      p_since: dayAt(days),
      p_until: dayAt(restateDays + 1),
    });
    if (error) resumeError = error.message;
    else covered = new Set((data || []).map((r) => (typeof r === 'string' ? r : r?.day_date ?? r?.shopify_landing_pages_covered_days)));
  }

  for (let i = 1; i <= days; i += 1) {
    const day = dayAt(i);

    // Already have it, and it is old enough that Shopify has stopped revising
    // it. Skipping is the resume.
    if (covered && i > restateDays && covered.has(day)) {
      daysSkipped.push(day);
      continue;
    }

    try {
      const out = await shopifyql(connection,
        `FROM sessions SHOW sessions, sessions_with_cart_additions, ` +
        `sessions_that_reached_checkout, sessions_that_completed_checkout ` +
        `GROUP BY landing_page_path SINCE ${day} UNTIL ${day} ` +
        `ORDER BY sessions DESC LIMIT ${topN}`,
        {
          ...(throttleTries === undefined ? {} : { throttleTries }),
          onThrottle: ({ attempt, waitMs }) => {
            throttleWaits += 1;
            report({ day, event: 'throttled', attempt, waitMs });
          },
        });
      daysFetched += 1;

      // Landing on the LIMIT means there was more tail than we kept. That is
      // expected and fine -- but it must be recorded, not inferred.
      const clipped = out.length >= topN;
      if (clipped) truncatedDays += 1;

      const now = new Date().toISOString();
      const dayRows = [];
      out.forEach((r, idx) => {
        const path = r.landing_page_path;
        if (!path) return;
        paths.add(String(path));
        dayRows.push({
          company_entity_id: connection.company_entity_id,
          shop_domain: connection.shop_domain,
          day_date: day,
          landing_page_path: String(path),
          rank_in_day: idx + 1,
          sessions: numOrNull(r.sessions),
          sessions_with_cart_additions: numOrNull(r.sessions_with_cart_additions),
          sessions_that_reached_checkout: numOrNull(r.sessions_that_reached_checkout),
          sessions_that_completed_checkout: numOrNull(r.sessions_that_completed_checkout),
          is_truncated: clipped,
          synced_at: now,
          sync_batch_id: batchId,
        });
      });

      if (dayRows.length) {
        await upsertInChunks(supabase, 'shopify_landing_pages_daily', dayRows,
          'company_entity_id,shop_domain,day_date,landing_page_path');
        rowsWritten += dayRows.length;

        // Remove paths this day no longer has. An upsert cannot: when Shopify
        // restates a day, a path that has dropped out of the top N is simply
        // ABSENT from the new result, and an upsert never deletes what it is
        // not given -- so the old row survived with a stale rank and stale
        // counts, ranks collided, and "the top 250 pages that day" drifted
        // into "every page ever in that day's top 250".
        //
        // Only ever after a fetch that RETURNED ROWS. Zero rows is the shape
        // of a bad fetch as much as a genuinely dead day, and the two are
        // indistinguishable from here -- so a zero-row day is left exactly as
        // it was and counted, rather than having its history deleted on a
        // transport hiccup. The function refuses an empty keep-list too.
        const { data: swept, error: sweepErr } = await supabase.rpc('shopify_landing_pages_sweep_day', {
          p_company_entity_id: connection.company_entity_id,
          p_shop_domain: connection.shop_domain,
          p_day: day,
          p_keep_paths: dayRows.map((r) => r.landing_page_path),
        });
        if (sweepErr) {
          // Not fatal: the day's fresh rows ARE written, and failing to remove
          // superseded ones leaves stale rows, not wrong new ones. But it is
          // never silent -- the sweep failing while the upsert succeeds is the
          // combination that quietly accumulates, so it is counted and
          // reported like the shop-domain sweep is.
          daysNotSwept += 1;
          report({ day, event: 'sweep_failed', error: sweepErr.message, topN });
        } else {
          staleRowsRemoved += Number(swept) || 0;
        }
      } else {
        daysNotSwept += 1;
      }
      // A day Shopify reported no traffic for is still a day we COVERED. It
      // counts as written, or a quiet day would make the window look like it
      // has a hole in it.
      daysWritten.push(day);
      report({ day, event: 'written', rows: dayRows.length });
    } catch (err) {
      // Stop at the first failure rather than pressing on: a rate limit that
      // survived six backoffs will not be gone by the next day's query, and
      // continuing would turn one refusal into hundreds. Everything fetched
      // so far is already in the table.
      failure = {
        day,
        message: err?.message || String(err),
        throttled: Boolean(err?.throttled),
        throttle_attempts: err?.throttle_attempts ?? null,
        scope_missing: Boolean(err?.scope_missing),
        missing_scopes: err?.missing_scopes || null,
      };
      break;
    }
  }

  daysWritten.sort();
  daysSkipped.sort();
  // A day skipped because it was already stored IS covered -- that is what
  // resuming means. A day that failed, or that the loop never reached, is not.
  const daysCovered = daysWritten.length + daysSkipped.length;
  const complete = failure === null && daysCovered === days;
  const allCovered = [...daysWritten, ...daysSkipped].sort();

  return {
    job_type: 'landing_pages_sync',
    batch_id: batchId,
    // The numbers that make a partial run interpretable. days_requested is
    // what was asked for; days_fetched is what Shopify answered THIS run;
    // days_written is what this run put in the table; days_already_covered is
    // what an earlier run had already done and this one resumed past. Reporting
    // only the last of these is how a 43-day table gets described as a 730-day
    // backfill.
    days_requested: days,
    days_fetched: daysFetched,
    days_written: daysWritten.length,
    days_already_covered: daysSkipped.length,
    days_covered: daysCovered,
    earliest_day_written: daysWritten[0] ?? null,
    latest_day_written: daysWritten[daysWritten.length - 1] ?? null,
    // The window's real extent across this run and the ones before it, which
    // is the figure a person actually wants when asking how far back we go.
    earliest_day_covered: allCovered[0] ?? null,
    latest_day_covered: allCovered[allCovered.length - 1] ?? null,
    rows_upserted: rowsWritten,
    distinct_paths: paths.size,
    stale_rows_removed: staleRowsRemoved || undefined,
    // Days whose superseded rows were NOT removed -- either the fetch returned
    // nothing (so sweeping would have been a guess) or the sweep itself
    // failed. Surfaced because an unswept day keeps paths that have dropped
    // out of its top N.
    days_not_swept: daysNotSwept || undefined,
    resume_unavailable: resumeError || undefined,
    // A reporting callback that threw. Swallowed so it cannot change the
    // outcome, but recorded so a broken logger is visible rather than costing
    // someone another investigation.
    progress_errors: progressErrors || undefined,
    days_hitting_top_n: truncatedDays || undefined,
    top_n: topN,
    restate_days: restateDays,
    throttle_waits: throttleWaits || undefined,
    // NEVER derive completeness from rows_upserted > 0. A run that wrote
    // 25,000 rows and stopped 600 days short wrote a lot of rows and did not
    // do what was asked.
    complete,
    failure,
  };
}

const numOrNull = (v) => {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/[,$\s]/g, ''));
  return Number.isFinite(n) ? Math.round(n) : null;
};

/** Sales by discount code, one day per query.
 *
 * Baseballism's affiliate codes ARE Shopify discount codes, so this replaces
 * the manual affiliate table. Same day-at-a-time shape as landing pages and
 * for the same reason: ShopifyQL clips at 1000 rows without saying so.
 *
 * Orders with no code arrive under an empty discount_code. That row is KEPT
 * and flagged rather than dropped -- it is the denominator for "what share of
 * sales ran through a code", and silently discarding it would make every
 * percentage wrong.
 */
const DISCOUNT_TOP_N = 200;

/** The deepest window this stage will serve, and therefore a COST ceiling
 * rather than a limit of the source.
 *
 * This stage issues one ShopifyQL query PER DAY (see above: ShopifyQL clips at
 * 1000 rows without saying so), so the bound here is the number of round trips
 * a single run may make, not how far back Shopify will answer -- a wide
 * `SINCE..UNTIL` would be one query and is not available to us.
 *
 * It was 120, chosen when the first-connect plan asked for 30. On 2026-11-11
 * that plan was widened to ask for a year (BOOTSTRAP_DEFAULTS
 * .shopifyDiscountCodesDays = 365) so a promo could be compared with last
 * year's run of it -- and 120 silently truncated it: the worker returned
 * normally, the bootstrap recorded the storefront stage done, and a store with
 * a promotion 200 days ago imported none of it. The nightly's 30-day window
 * cannot fill an older day, so nothing would ever have noticed.
 *
 * So the ceiling now matches the deepest window anything asks for. It is kept
 * as a ceiling, rather than raised to SHOPIFYQL_MAX_DAYS like the single-query
 * stages, precisely BECAUSE each day is a request: 730 here would be 730 round
 * trips, and no caller wants that. A request over the ceiling is still clamped
 * rather than refused -- but the ceiling and the widest request are now the
 * same number, which is what stops a clamp from quietly eating a promise.
 */
export const DISCOUNT_CODES_MAX_DAYS = 365;

export async function runDiscountCodesSync(
  supabase, connection, { sinceDays = 30, batchId = null, now = () => new Date() } = {},
) {
  const days = Math.min(Math.max(Number(sinceDays) || 30, 1), DISCOUNT_CODES_MAX_DAYS);
  const iso = (d) => d.toISOString().slice(0, 10);
  // `now` is injectable ONLY so a test can assert which days are queried
  // against a fixed instant. A 365-day loop can straddle UTC midnight, and a
  // test that reads the clock twice compares a window built before the
  // rollover against an expectation built after it -- which is a flake, not a
  // defect, and the costly kind: it points at the worker. Same shape as
  // klaviyo-sync-core and windsor-sync-core. Production passes nothing.
  const today = now();

  const rows = [];
  let clippedDays = 0;
  for (let i = 1; i <= days; i += 1) {
    const day = iso(new Date(today.getTime() - i * 86400000));
    const out = await shopifyql(connection,
      `FROM sales SHOW gross_sales, orders GROUP BY discount_code ` +
      `SINCE ${day} UNTIL ${day} ORDER BY gross_sales DESC LIMIT ${DISCOUNT_TOP_N}`);
    if (out.length >= DISCOUNT_TOP_N) clippedDays += 1;

    out.forEach((r) => {
      const raw = r.discount_code;
      const code = (raw == null ? '' : String(raw)).trim();
      rows.push({
        company_entity_id: connection.company_entity_id,
        shop_domain: connection.shop_domain,
        day_date: day,
        // Empty string is not a valid key for the unique index, so the
        // no-code bucket gets an explicit sentinel AND a boolean, rather than
        // being represented by an absence anyone could misread.
        discount_code: code === '' ? '(no code)' : code,
        is_no_code: code === '',
        gross_sales: moneyOrNull(r.gross_sales),
        orders: intOrNull(r.orders),
        synced_at: new Date().toISOString(),
        sync_batch_id: batchId,
      });
    });
  }

  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await supabase
      .from('shopify_discount_codes_daily')
      .upsert(rows.slice(i, i + 500), {
        onConflict: 'company_entity_id,shop_domain,day_date,discount_code',
      });
    if (error) throw new Error(`discount_codes upsert failed: ${error.message}`);
  }

  return {
    job_type: 'discount_codes_sync',
    batch_id: batchId,
    days_requested: days,
    rows_upserted: rows.length,
    distinct_codes: new Set(rows.filter((r) => !r.is_no_code).map((r) => r.discount_code)).size,
    days_hitting_top_n: clippedDays || undefined,
    top_n: DISCOUNT_TOP_N,
  };
}

const moneyOrNull = (v) => {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/[,$\s]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const intOrNull = (v) => {
  const n = moneyOrNull(v);
  return n == null ? null : Math.round(n);
};

async function fetchQlPair(connection, range) {
  return Promise.all([
    shopifyql(connection,
      `FROM sessions SHOW sessions, sessions_with_cart_additions, ` +
      `sessions_that_reached_checkout, sessions_that_completed_checkout ` +
      `TIMESERIES day ${range}`),
    shopifyql(connection,
      `FROM sales SHOW customers, new_customers, returning_customers ` +
      `TIMESERIES day ${range}`),
  ]);
}

async function finishSessionsSync(supabase, connection, { batchId, iso, since, sessionRows, customerRows, now }) {
  const base = {
    company_entity_id: connection.company_entity_id,
    shop_domain: connection.shop_domain,
    sync_batch_id: batchId || null,
    synced_at: now,
  };

  let undated = 0;
  const sessions = sessionRows
    .map((r) => {
      const day = qlDay(r);
      if (!day) { undated += 1; return null; }
      return {
        ...base,
        day_date: day,
        sessions: qlNum(r.sessions),
        sessions_with_cart_additions: qlNum(r.sessions_with_cart_additions),
        sessions_that_reached_checkout: qlNum(r.sessions_that_reached_checkout),
        sessions_that_completed_checkout: qlNum(r.sessions_that_completed_checkout),
      };
    })
    .filter(Boolean);

  const customers = customerRows
    .map((r) => {
      const day = qlDay(r);
      if (!day) return null;
      return {
        ...base,
        day_date: day,
        customers: qlNum(r.customers),
        new_customers: qlNum(r.new_customers),
        returning_customers: qlNum(r.returning_customers),
      };
    })
    .filter(Boolean);

  const sessionsUpserted = sessions.length
    ? await upsertInChunks(supabase, 'shopify_sessions_daily', sessions,
        'company_entity_id,shop_domain,day_date')
    : 0;
  const customersUpserted = customers.length
    ? await upsertInChunks(supabase, 'shopify_customer_metrics_daily', customers,
        'company_entity_id,shop_domain,day_date')
    : 0;

  // How far back Shopify actually served is worth recording: analytics
  // retention varies, and it decides when year-over-year becomes possible.
  const first = sessions.length ? sessions.map((r) => r.day_date).sort()[0] : null;

  return {
    job_type: 'sessions_sync',
    batch_id: batchId,
    rows_without_a_recognisable_day: undated || undefined,
    requested_since: iso(since),
    earliest_day_returned: first,
    sessions_rows_upserted: sessionsUpserted,
    customer_rows_upserted: customersUpserted,
  };
}

/* ------------------------------------------------------------------------
   Collections registry sync
   ------------------------------------------------------------------------
   Populates shopify_collections / shopify_collection_products /
   shopify_collection_sync_runs (20260909120000). This is the ingestion half
   of the registry that answers "does this collection page exist" -- a
   question shopify_landing_pages_daily structurally cannot answer, since it
   records landing SESSIONS and keeps only the top ~250 paths per day.

   Field shapes verified against the live Admin GraphQL schema, not recalled:
   Collection carries handle/title/description/seo/ruleSet/sortOrder/
   templateSuffix/productsCount/updatedAt/legacyResourceId, and Publication
   carries NO name field -- the only human-readable discriminator reachable
   from it is catalog.title.

   Three properties this function exists to get right, all of them the
   opposite of what the shortest implementation does:

   1. DELETION IS GATED ON COMPLETENESS. missing_since is written only after
      the run records completed_at, which happens only when every page was
      walked without error. The obvious version -- upsert what came back,
      mark the rest deleted -- turns one timeout into "every collection was
      removed".

   2. PUBLICATION FAILURE IS UNKNOWN, NOT FALSE. Resolving the Online Store
      publication is its own call and can fail or be ambiguous. When it does,
      the collections query drops the publishedOnPublication field entirely
      (it takes a NON_NULL id, so there is nothing to pass) and every row
      gets published_to_online_store = null plus publication_error. An
      unpublished collection and an uncheckable one lead to opposite actions.

   3. MEMBERSHIP IS PAGINATED TO COMPLETION. A collection with more products
      than one page keeps being fetched until hasNextPage is false. A
      partial product list is not recorded as if it were the whole set --
      if that pagination fails the whole run fails, which is the honest
      outcome.
-------------------------------------------------------------------------- */

/** Shopify GID -> the numeric id Shopify's REST API uses.
 *  'gid://shopify/Product/123' -> '123'. Already-numeric input passes
 *  through, so this is safe to apply twice. Exists because the GraphQL and
 *  REST halves of this file speak different id dialects for the same object,
 *  and a join across them silently returns nothing rather than erroring. */
export function shopifyNumericId(gidOrId) {
  if (gidOrId == null) return null;
  const s = String(gidOrId);
  const m = /\/(\d+)(?:\?.*)?$/.exec(s);
  return m ? m[1] : s;
}

const COLLECTIONS_PAGE_SIZE = 50;
const COLLECTION_PRODUCTS_PAGE_SIZE = 250;

/** One Admin GraphQL call. Separate from shopifyql() above, which is
 *  specifically the ShopifyQL analytics wrapper. */
export async function shopifyGraphql(connection, query, variables = {}) {
  const apiVersion = connection.api_version || DEFAULT_API_VERSION;
  const url = `https://${connection.shop_domain}/admin/api/${apiVersion}/graphql.json`;
  const res = await fetchWithRetry(url, {
    method: 'POST',
    headers: {
      'X-Shopify-Access-Token': connection.access_token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (json?.errors?.length) {
    throw new Error(`Shopify GraphQL: ${json.errors.map((e) => e.message).join('; ')}`);
  }
  if (!json?.data) throw new Error('Shopify GraphQL returned no data');
  return json.data;
}

/** Find the Online Store publication id.
 *
 *  Resolved via CHANNELS, not via Publication.catalog.title. Verified
 *  against the live Baseballism shop on 2026-09-09: all 13 publications
 *  return catalog: null, because a publication bound to a sales channel has
 *  no catalog at all (Shopify's own docs say so -- "when a publication isn't
 *  associated with a catalog, product availability is determined by the
 *  sales channel"). The first implementation matched on catalog.title and
 *  therefore resolved NOTHING, writing unknown across all 349 collections.
 *
 *  Channel does carry a documented, stable handle ('online_store'), and a
 *  channel's publication shares its numeric id -- Channel/1861820 pairs with
 *  Publication/1861820, confirmed for all 13 publications on that shop. That
 *  correspondence is undocumented, so it is DERIVED AND THEN VERIFIED
 *  against the publications list rather than trusted: if the derived id
 *  isn't a real publication, this returns unknown instead of a guess.
 *
 *  Channels are paginated to exhaustion. An interrupted or truncated walk
 *  that did not find the online store returns unknown -- never "not
 *  published", which is a different and actionable claim.
 *  Returns { id } or { error }, never throws. */
export async function resolveOnlineStorePublication(connection, { gql = shopifyGraphql } = {}) {
  try {
    const publicationIds = new Set();
    let channelId = null;
    let cursor = null;
    let pages = 0;

    for (;;) {
      const data = await gql(connection, `
        query OnlineStorePublication($cursor: String) {
          channels(first: 50, after: $cursor) {
            pageInfo { hasNextPage endCursor }
            nodes { id handle app { handle } }
          }
          publications(first: 50) { nodes { id } }
        }
      `, { cursor });

      for (const p of data?.publications?.nodes || []) {
        if (p?.id) publicationIds.add(p.id);
      }
      const channels = data?.channels?.nodes || [];
      const hit = channels.find((c) => c?.handle === 'online_store' || c?.app?.handle === 'online_store');
      if (hit?.id) { channelId = hit.id; break; }

      pages += 1;
      const info = data?.channels?.pageInfo;
      if (!info?.hasNextPage) break;
      if (pages > 20) return { error: 'channel pagination did not terminate' };
      cursor = info.endCursor;
    }

    if (!channelId) return { error: 'no channel with handle online_store' };

    const numeric = shopifyNumericId(channelId);
    const derived = `gid://shopify/Publication/${numeric}`;
    if (!publicationIds.has(derived)) {
      // The channel exists but its publication is not in the list we saw.
      // Do not fall back to "probably fine" -- an id we cannot confirm would
      // silently answer a different question for every collection.
      return { error: `online_store channel ${channelId} has no matching publication in the ${publicationIds.size} seen` };
    }
    return { id: derived };
  } catch (err) {
    return { error: `publication lookup failed: ${err?.message || err}` };
  }
}

function collectionsQuery({ withPublication }) {
  // publishedOnPublication takes a NON_NULL ID, so when the publication is
  // unresolved the field is omitted rather than passed null -- passing null
  // is a GraphQL error, and defaulting it to some other publication would
  // silently answer a different question.
  const publicationField = withPublication
    ? 'publishedOnPublication(publicationId: $publicationId)'
    : '';
  const publicationArg = withPublication ? ', $publicationId: ID!' : '';
  return `
    query Collections($cursor: String${publicationArg}) {
      collections(first: ${COLLECTIONS_PAGE_SIZE}, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          legacyResourceId
          handle
          title
          description
          updatedAt
          sortOrder
          templateSuffix
          seo { title description }
          ruleSet { appliedDisjunctively }
          productsCount { count }
          ${publicationField}
          resourcePublications(first: 25) {
            nodes { publication { id catalog { title } } isPublished }
          }
          products(first: ${COLLECTION_PRODUCTS_PAGE_SIZE}) {
            pageInfo { hasNextPage endCursor }
            nodes { id }
          }
        }
      }
    }
  `;
}

const COLLECTION_PRODUCTS_QUERY = `
  query CollectionProducts($id: ID!, $cursor: String) {
    collection(id: $id) {
      products(first: ${COLLECTION_PRODUCTS_PAGE_SIZE}, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { id }
      }
    }
  }
`;

function collectionRow(connection, node, { publicationId, publicationError, runId }) {
  const published = publicationId
    ? (typeof node.publishedOnPublication === 'boolean' ? node.publishedOnPublication : null)
    : null;
  return {
    company_entity_id: connection.company_entity_id,
    shop_domain: connection.shop_domain,
    shopify_collection_id: node.id,
    legacy_resource_id: node.legacyResourceId != null ? String(node.legacyResourceId) : null,
    handle: node.handle,
    title: node.title ?? null,
    description: node.description ?? null,
    // seo.title/description are OVERRIDES -- Shopify returns null when the
    // collection simply inherits its own title, which is normal and is not a
    // missing-SEO defect. The column names carry that; do not "fix" a null
    // here by falling back to node.title, which would erase the distinction.
    seo_title_override: node.seo?.title ?? null,
    seo_description_override: node.seo?.description ?? null,
    is_smart_collection: node.ruleSet != null,
    sort_order: node.sortOrder ?? null,
    template_suffix: node.templateSuffix ?? null,
    products_count: node.productsCount?.count ?? null,
    published_to_online_store: published,
    publication_checked_at: new Date().toISOString(),
    publication_error: publicationId ? null : (publicationError || null),
    publications: (node.resourcePublications?.nodes || []).map((p) => ({
      id: p?.publication?.id ?? null,
      title: p?.publication?.catalog?.title ?? null,
      is_published: p?.isPublished ?? null,
    })),
    shopify_updated_at: node.updatedAt ?? null,
    raw: node,
    last_seen_at: new Date().toISOString(),
    last_seen_run_id: runId,
    missing_since: null,
    updated_at: new Date().toISOString(),
  };
}

export async function runCollectionsSync(supabase, connection, {
  batchId = null,
  gql = shopifyGraphql,
} = {}) {
  const startedAt = new Date().toISOString();
  const { data: runRow, error: runErr } = await supabase
    .from('shopify_collection_sync_runs')
    .insert({
      company_entity_id: connection.company_entity_id,
      shop_domain: connection.shop_domain,
      started_at: startedAt,
      sync_batch_id: batchId,
    })
    .select('id')
    .single();
  if (runErr) throw new Error(`collection sync run insert failed: ${runErr.message}`);
  const runId = runRow.id;

  let pages = 0;
  let collectionsSeen = 0;
  let membershipsSeen = 0;

  try {
    const publication = await resolveOnlineStorePublication(connection, { gql });
    const publicationId = publication.id || null;
    const publicationError = publication.error || null;
    const query = collectionsQuery({ withPublication: Boolean(publicationId) });

    let cursor = null;
    for (;;) {
      const vars = publicationId ? { cursor, publicationId } : { cursor };
      const data = await gql(connection, query, vars);
      const conn = data?.collections;
      if (!conn) throw new Error('collections query returned no connection');
      pages += 1;

      const nodes = conn.nodes || [];
      const rows = nodes.map((n) => collectionRow(connection, n, { publicationId, publicationError, runId }));
      if (rows.length) {
        const { error } = await supabase
          .from('shopify_collections')
          .upsert(rows, { onConflict: 'company_entity_id,shop_domain,shopify_collection_id' });
        if (error) throw new Error(`shopify_collections upsert failed: ${error.message}`);
        collectionsSeen += rows.length;
      }

      for (const node of nodes) {
        const productIds = (node.products?.nodes || []).map((p) => p.id);
        let productPage = node.products?.pageInfo;
        // Paginate to completion. A collection whose product list is longer
        // than one page must not be recorded as if the first page were the
        // whole membership.
        while (productPage?.hasNextPage) {
          const more = await gql(connection, COLLECTION_PRODUCTS_QUERY, {
            id: node.id, cursor: productPage.endCursor,
          });
          const moreConn = more?.collection?.products;
          if (!moreConn) throw new Error(`collection ${node.id}: product page returned no connection`);
          productIds.push(...(moreConn.nodes || []).map((p) => p.id));
          productPage = moreConn.pageInfo;
          pages += 1;
        }

        if (productIds.length) {
          const memberRows = productIds.map((pid, idx) => ({
            company_entity_id: connection.company_entity_id,
            shop_domain: connection.shop_domain,
            shopify_collection_id: node.id,
            // NUMERIC id, not the GID. runCatalogSync is REST-based and
            // writes products_master.shopify_product_id as Shopify's numeric
            // id, so storing 'gid://shopify/Product/123' here would make the
            // membership -> product join return zero rows while looking
            // perfectly correct -- the exact shape of failure this project
            // exists to stop. shopifyNumericId() is asserted on both sides.
            shopify_product_id: shopifyNumericId(pid),
            position: idx + 1,
            last_seen_at: new Date().toISOString(),
            last_seen_run_id: runId,
            missing_since: null,
          }));
          for (const group of chunk(memberRows, 500)) {
            const { error } = await supabase
              .from('shopify_collection_products')
              .upsert(group, {
                onConflict: 'company_entity_id,shop_domain,shopify_collection_id,shopify_product_id',
              });
            if (error) throw new Error(`shopify_collection_products upsert failed: ${error.message}`);
          }
          membershipsSeen += memberRows.length;
        }
      }

      if (!conn.pageInfo?.hasNextPage) break;
      cursor = conn.pageInfo.endCursor;
    }

    // Only now -- every page walked, nothing thrown -- may absence mean
    // removal. Order matters: completed_at is stamped BEFORE the
    // missing_since sweep so a crash between them leaves a completed run and
    // an un-swept table (stale-but-true) rather than a swept table with no
    // completed run to justify it.
    const { error: doneErr } = await supabase
      .from('shopify_collection_sync_runs')
      .update({
        completed_at: new Date().toISOString(),
        pages_fetched: pages,
        collections_seen: collectionsSeen,
        memberships_seen: membershipsSeen,
      })
      .eq('id', runId);
    if (doneErr) throw new Error(`collection sync run completion failed: ${doneErr.message}`);

    // Sweep on last_seen_at < THIS RUN'S START, never on
    // last_seen_run_id != runId.
    //
    // The run-id form is wrong under concurrency, and the nightly workflow
    // deliberately permits overlapping runs (the concurrency group was tried
    // and removed -- see shopify-sync.yml). Interleave two runs and the
    // run-id form deletes live data: A upserts collection X stamping run A,
    // B upserts X stamping run B, then A completes and sweeps everything
    // whose run id isn't A -- marking X missing even though A saw it.
    //
    // The timestamp form is monotonic and needs no lock: any row touched by
    // ANY run since this one started is newer than startedAt and survives.
    // A row genuinely absent from a COMPLETED walk has not been touched
    // since before this run began, and is swept correctly.
    const sweptAt = new Date().toISOString();
    for (const table of ['shopify_collections', 'shopify_collection_products']) {
      const { error } = await supabase
        .from(table)
        .update({ missing_since: sweptAt })
        .eq('company_entity_id', connection.company_entity_id)
        .eq('shop_domain', connection.shop_domain)
        .is('missing_since', null)
        .lt('last_seen_at', startedAt);
      if (error) throw new Error(`${table} missing sweep failed: ${error.message}`);
    }

    return {
      job_type: 'collections_sync',
      batch_id: batchId,
      run_id: runId,
      complete: true,
      pages_fetched: pages,
      collections_seen: collectionsSeen,
      memberships_seen: membershipsSeen,
      publication_resolved: Boolean(publicationId),
      publication_error: publicationError || undefined,
    };
  } catch (err) {
    // Record why, leave completed_at null, and do NOT sweep. A partial view
    // of the store may never drive a deletion.
    await supabase
      .from('shopify_collection_sync_runs')
      .update({
        error: String(err?.message || err).slice(0, 2000),
        pages_fetched: pages,
        collections_seen: collectionsSeen,
        memberships_seen: membershipsSeen,
      })
      .eq('id', runId);
    throw err;
  }
}
