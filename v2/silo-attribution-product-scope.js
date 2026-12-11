/* Product / category scope for Silo Attribution.
   Filters an already-reconciled report to orders that contain a matching
   shopify_order_lines row. Pure over the report; the matcher talks to Supabase
   through the same chat_run_readonly_query path the ledger uses.

   Measured on a live 2.6M-line store 2026-12-11, which is what the two query
   shapes below are built around:
     - `select distinct product_type` over the order LINES is a 2.6M-row
       sequential scan, 8.4s, for 90 values. The company's own catalogue answers
       the same question from 21.6k rows, and only when somebody opens the
       control.
     - matching by chunks of 400 order ids was 172 round trips for a 30-day
       period and refused above 1000 matches -- and "hoodie" matches 24,731 of
       that period's 69,898 orders, so in practice it refused. The period comes
       from the day ledger instead, inside the query: ONE round trip, 3.9s, and
       the cap is about the size of the answer rather than about chunking. */

const ISO_UUID = /^[0-9a-f-]{36}$/i;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Above this the filter refuses rather than hand back a megabyte of ids: a
    search that keeps a third of the period is not a filter. */
export const MAX_SCOPED_ORDERS = 25000;
/** A sample title per order feeds the Orders tab's Product column. Worth
    carrying for a result somebody will read, not for twenty thousand rows. */
export const MAX_SAMPLE_TITLES = 2000;
/** The match costs one index probe per order in the period, so the range is
    what decides whether it fits the 8s statement timeout. Measured above: 71k
    ledger entries ran in 1.3-3.9s, 336k in 40.5s. 80,000 keeps the common
    month comfortably inside the ceiling and refuses the ranges that cannot
    finish. Not a store size -- a count of orders in the chosen range. */
export const MAX_PERIOD_ORDERS = 80000;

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

/** The categories a person can pick, from the company's own catalogue. */
export function productTypesQuery(companyId) {
  if (!ISO_UUID.test(companyId)) throw Error('Invalid product-scope filters');
  return `select distinct nullif(trim(product_type), '') as product_type
from public.products_master
where company_entity_id='${companyId}'::uuid
  and nullif(trim(product_type), '') is not null
order by 1`;
}

/**
 * The period's orders whose lines match a title and/or category, as ONE row:
 * the count, and the ids themselves only while the answer is worth carrying.
 * Returns null when neither filter is set — the caller keeps the full report.
 */
export function matchingOrdersQuery(companyId, connectionId, { start = '', end = '', title = '', category = '' } = {}) {
  if (!ISO_UUID.test(companyId) || !ISO_UUID.test(connectionId)) throw Error('Invalid product-scope filters');
  const q = sanitizeTitleQuery(title);
  const cat = sanitizeCategory(category);
  if (!q && !cat) return null;
  if (!ISO_DAY.test(start) || !ISO_DAY.test(end)) throw Error('Invalid product-scope period');
  const predicates = [];
  if (q) predicates.push(`l.title ilike '%${escIlike(q)}%' escape '\\'`);
  if (cat) predicates.push(`l.product_type = '${escLiteral(cat)}'`);
  // The period is read where the report reads it, so the browser sends no order
  // id list and the query cannot grow with the number of orders.
  // `size` reads only the day rows, so it is cheap (212ms over a year), and the
  // period CTE is gated on it: an uncorrelated scalar subquery becomes a
  // one-time filter, so when the range is too big the join never runs at all.
  // `capped` stops the aggregation at the cap instead of building an array of
  // every match and discarding it in the CASE.
  return `with size as (
  select coalesce(sum(jsonb_array_length(d.ledger)), 0)::int as n
  from public.shopify_attribution_days d
  where d.company_entity_id='${companyId}'::uuid
    and d.connection_id='${connectionId}'::uuid
    and d.day between '${start}'::date and '${end}'::date
), period as (
  select distinct (jsonb_array_elements(d.ledger) ->> 'order_id') as order_id
  from public.shopify_attribution_days d
  where d.company_entity_id='${companyId}'::uuid
    and d.connection_id='${connectionId}'::uuid
    and d.day between '${start}'::date and '${end}'::date
    and (select n from size) <= ${MAX_PERIOD_ORDERS}
), matched as materialized (
  select l.order_id, min(l.title) as title, min(l.product_type) as product_type
  from public.shopify_order_lines l
  join period p on p.order_id = l.order_id
  where l.company_entity_id='${companyId}'::uuid
    and l.connection_id='${connectionId}'::uuid
    and ${predicates.join(' and ')}
  group by l.order_id
), stats as (
  select count(*)::int as n from matched
), capped as (
  select order_id, title from matched order by order_id limit ${MAX_SCOPED_ORDERS + 1}
)
select (select n from size) as period_orders,
       (select n from stats) as matched_orders,
       case when (select n from stats) <= ${MAX_SCOPED_ORDERS}
            then (select array_agg(order_id order by order_id) from capped) end as order_ids,
       case when (select n from stats) <= ${MAX_SAMPLE_TITLES}
            then (select array_agg(title order by order_id) from capped) end as titles`;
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

async function readOneRow(db, query) {
  const { data, error } = await db.rpc('chat_run_readonly_query', { query, p_offset: 0 });
  if (error) throw error;
  if (!Array.isArray(data) || !data.length) throw Error('Unexpected product-scope result');
  return data[0] || {};
}

export async function loadProductMatches(db, companyId, connectionId, period, filters) {
  const query = matchingOrdersQuery(companyId, connectionId, { ...(period || {}), ...(filters || {}) });
  if (!query) return { active: false, orderIds: new Set(), hits: [] };
  const row = await readOneRow(db, query);
  const matched = Number(row.matched_orders || 0);
  const periodOrders = Number(row.period_orders || 0);
  // Refuse without throwing: a throw after the ledger landed would discard the
  // whole good report over a filter that was merely too broad.
  // Too wide a date range is its own refusal, and it is NOT "no matches": the
  // query skipped the join, so matched is 0 whatever the filter would have hit.
  if (periodOrders > MAX_PERIOD_ORDERS) {
    return { active: false, tooWide: true, periodOrders, matched: null, orderIds: new Set(), hits: [] };
  }
  if (!Array.isArray(row.order_ids)) return { active: false, tooMany: true, matched, orderIds: new Set(), hits: [] };
  const ids = row.order_ids.map(String);
  const titles = Array.isArray(row.titles) && row.titles.length === ids.length ? row.titles : null;
  return {
    active: true,
    matched,
    orderIds: new Set(ids),
    hits: ids.map((order_id, i) => ({ order_id, title: titles ? titles[i] : null })),
  };
}

export async function loadProductTypes(db, companyId) {
  const { data, error } = await db.rpc('chat_run_readonly_query', { query: productTypesQuery(companyId), p_offset: 0 });
  if (error) throw error;
  if (!Array.isArray(data)) throw Error('Unexpected product-scope result');
  // chat_run_readonly_query pages at 1000; a catalogue's own types fit in one page.
  return [...new Set(data.map((r) => r?.product_type).filter(Boolean))].sort();
}
