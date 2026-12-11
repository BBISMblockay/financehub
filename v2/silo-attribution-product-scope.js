/* Product / category scope for Silo Attribution.
   Filters an already-reconciled report to orders that contain a matching
   shopify_order_lines row. Pure over the report; the matcher talks to Supabase
   through the same chat_run_readonly_query path the ledger uses. */

import { inFlight } from './silo-attribution-pool.js';

const ISO_UUID = /^[0-9a-f-]{36}$/i;

function escLiteral(value) {
  return String(value ?? '').replace(/'/g, "''");
}

function escIlike(value) {
  // Escape LIKE metacharacters so a user typing % or _ cannot widen the match.
  return escLiteral(String(value ?? '').replace(/([\\%_])/g, '\\$1'));
}

export function sanitizeTitleQuery(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (s.length > 80) throw Error('Product search is limited to 80 characters');
  return s;
}

export function sanitizeCategory(raw) {
  const s = String(raw ?? '').trim();
  if (!s || s === 'all') return '';
  if (s.length > 80) throw Error('Category is limited to 80 characters');
  return s;
}

/** Distinct product_type values for the store (category dropdown).
    One round-trip — never chunked over the period's order ids. A period-scoped
    probe was awaiting ~N/400 sequential RPCs before first paint (Blake finding #1). */
export function productTypesQuery(companyId, connectionId) {
  if (!ISO_UUID.test(companyId) || !ISO_UUID.test(connectionId)) throw Error('Invalid product-scope filters');
  return `select distinct nullif(trim(l.product_type), '') as product_type
from public.shopify_order_lines l
where l.company_entity_id='${companyId}'::uuid
  and l.connection_id='${connectionId}'::uuid
  and nullif(trim(l.product_type), '') is not null
order by 1`;
}

/**
 * Matching order ids (+ one sample title) for a title and/or category filter.
 * Returns null when neither filter is set — the caller keeps the full report.
 */
export function matchingOrdersQuery(companyId, connectionId, orderIds, { title = '', category = '' } = {}) {
  if (!ISO_UUID.test(companyId) || !ISO_UUID.test(connectionId)) throw Error('Invalid product-scope filters');
  const q = sanitizeTitleQuery(title);
  const cat = sanitizeCategory(category);
  if (!q && !cat) return null;
  if (!Array.isArray(orderIds) || !orderIds.length) {
    return `select null::text as order_id, null::text as title, null::text as product_type where false`;
  }
  if (orderIds.some((id) => typeof id !== 'string' || !id || /['\\\s]/.test(id) || id.length > 64)) {
    throw Error('Invalid order id in product-scope query');
  }
  const list = orderIds.map((id) => `'${escLiteral(id)}'`).join(',');
  const predicates = [];
  if (q) predicates.push(`l.title ilike '%${escIlike(q)}%' escape '\\'`);
  if (cat) predicates.push(`l.product_type = '${escLiteral(cat)}'`);
  return `with ids as materialized (select unnest(array[${list}]::text[]) as order_id),
matched as (
  select l.order_id, min(l.title) as title, min(l.product_type) as product_type
  from public.shopify_order_lines l
  join ids on ids.order_id = l.order_id
  where l.company_entity_id='${companyId}'::uuid
    and l.connection_id='${connectionId}'::uuid
    and ${predicates.join(' and ')}
  group by l.order_id
)
select order_id, title, product_type from matched order by order_id`;
}

/** Rebuild channel rollups from a filtered order list. Net is the sum of those
    orders — not the Shopify day control — so a scoped report never claims a
    full-period tie-out. */
export function scopeReport(report, orderIdSet, hits = []) {
  if (!report) throw Error('No report to scope');
  if (!(orderIdSet instanceof Set)) throw Error('orderIdSet must be a Set');
  const orders = report.orders.filter((o) => orderIdSet.has(o.order_id));
  const channels = new Map();
  for (const a of orders) {
    const c = channels.get(a.channel) || {
      channel: a.channel, orders: 0, net_cents: 0, total_cents: 0,
      introduced_orders: 0, assisted_orders: 0,
    };
    c.orders += 1;
    c.net_cents += Number(a.net_cents);
    c.total_cents += Number(a.total_cents);
    channels.set(a.channel, c);
  }
  for (const a of orders) {
    for (const channel of new Set([a.allocation?.introduced_channel, ...(a.allocation?.assisting_channels || [])].filter(Boolean))) {
      const c = channels.get(channel) || {
        channel, orders: 0, net_cents: 0, total_cents: 0,
        introduced_orders: 0, assisted_orders: 0,
      };
      c.introduced_orders += a.allocation?.introduced_channel === channel ? 1 : 0;
      c.assisted_orders += (a.allocation?.assisting_channels || []).includes(channel) ? 1 : 0;
      channels.set(channel, c);
    }
  }
  const hitByOrder = new Map((hits || []).map((h) => [h.order_id, h]));
  return {
    ...report,
    orders: orders.map((o) => {
      const hit = hitByOrder.get(o.order_id);
      return hit ? { ...o, product_hit: hit.title || hit.product_type || null } : o;
    }),
    channels: [...channels.values()].sort((a, b) => b.net_cents - a.net_cents),
    net: orders.reduce((s, o) => s + Number(o.net_cents), 0),
    total: orders.reduce((s, o) => s + Number(o.total_cents), 0),
    scoped: true,
    scopeHits: hits.length,
  };
}

const CHUNK = 400;

async function queryChunks(db, orderIds, build) {
  const chunks = [];
  for (let i = 0; i < orderIds.length; i += CHUNK) chunks.push(orderIds.slice(i, i + CHUNK));
  if (!chunks.length) return [];
  // Bounded concurrency — same ceiling as the day ledger — so a 30-day match
  // does not walk hundreds of chunks one RPC at a time.
  const parts = await inFlight(chunks, 4, async (chunk) => {
    const query = build(chunk);
    if (!query) return [];
    const { data, error } = await db.rpc('chat_run_readonly_query', { query, p_offset: 0 });
    if (error) throw error;
    if (!Array.isArray(data)) throw Error('Unexpected product-scope result');
    return data;
  });
  return parts.flat();
}

export async function loadProductMatches(db, companyId, connectionId, orderIds, filters) {
  const probe = matchingOrdersQuery(companyId, connectionId, orderIds.slice(0, Math.min(1, orderIds.length)), filters);
  if (!probe) return { active: false, orderIds: new Set(orderIds), hits: [] };
  const data = await queryChunks(db, orderIds, (chunk) => matchingOrdersQuery(companyId, connectionId, chunk, filters));
  // Refuse the filter without throwing: a throw after the ledger landed used to
  // discard the whole good report (Blake finding #2).
  if (data.length >= 1000) {
    return { active: false, tooMany: true, orderIds: new Set(), hits: [] };
  }
  const hits = data.filter((r) => r && r.order_id);
  return { active: true, orderIds: new Set(hits.map((r) => r.order_id)), hits };
}

export async function loadProductTypes(db, companyId, connectionId) {
  const query = productTypesQuery(companyId, connectionId);
  const { data, error } = await db.rpc('chat_run_readonly_query', { query, p_offset: 0 });
  if (error) throw error;
  if (!Array.isArray(data)) throw Error('Unexpected product-scope result');
  // chat_run_readonly_query pages at 1000; distinct types for a store fit in one page.
  return [...new Set(data.map((r) => r?.product_type).filter(Boolean))].sort();
}
