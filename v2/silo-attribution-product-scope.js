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

import { retrying } from './silo-attribution-pool.js';

const ISO_UUID = /^[0-9a-f-]{36}$/i;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Above this the filter refuses rather than hand back a megabyte of ids: a
    search that keeps a third of the period is not a filter. */
export const MAX_SCOPED_ORDERS = 25000;
/** A sample title per order feeds the Orders tab's Product column. Worth
    carrying for a result somebody will read, not for twenty thousand rows. */
export const MAX_SAMPLE_TITLES = 2000;
/** Gates the TITLE-ONLY shape alone. That one costs an index probe per order in
    the period, so the range is what decides whether it finishes: measured above,
    71k ledger entries ran in 1.3-3.9s and 336k in 40.5s, against the report
    engine's own 30s ceiling (chat_run_readonly_query sets statement_timeout to
    30s; the 8s on `authenticated` caps the page's plain table reads, not this).
    80,000 keeps the common month comfortably inside it and refuses the ranges
    that cannot finish. Not a store size -- a count of orders in the chosen
    range. Both CATEGORY shapes are deliberately ungated; see below. */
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

/** The categories a person can pick.
 *
 * They come from the ORDER LINES -- the rows the filter actually matches -- not from the
 * catalogue. Measured on production 2026-12-15: the catalogue (`products_master`) holds 132
 * types for Baseballism and the order lines hold 91, and only 86 are the same word. The
 * catalogue says `T-Shirt`; every line of the 345,549 that sell one says `T-Shirts`. So the
 * control offered a value that could not match, the match spent 2.5s warm (over the 8s
 * statement timeout cold) probing 69,754 orders, and came back with nothing. A filter whose
 * options come from somewhere other than the data it filters is a filter that can be empty by
 * construction.
 *
 * Reading them is not a `select distinct` over 2.6M lines (8.4s, measured 2026-12-11): it is a
 * LOOSE INDEX SCAN -- one index probe for the first type, then one more for each next type --
 * over `shopify_order_lines_co_conn_type_order_title_idx` (20261215190000, `title` added by
 * 20261215220000 -- an INCLUDE column, so the key columns and this plan are unchanged). 91
 * types, 91 probes.
 */
export function productTypesQuery(companyId, connectionId) {
  if (!ISO_UUID.test(companyId) || !ISO_UUID.test(connectionId)) throw Error('Invalid product-scope filters');
  const scope = `l.company_entity_id='${companyId}'::uuid and l.connection_id='${connectionId}'::uuid`;
  return `with recursive walk as (
  select (select min(l.product_type) from public.shopify_order_lines l
          where ${scope} and l.product_type is not null) as product_type
  union all
  select (select min(l.product_type) from public.shopify_order_lines l
          where ${scope} and l.product_type > walk.product_type)
  from walk where walk.product_type is not null
)
select product_type from walk
-- An option the match cannot reproduce is the fault this read exists to kill, so a value
-- sanitizeCategory() would rewrite is not offered: it would come back trimmed and be compared,
-- index-only, against the padded value actually stored. Blank types are dropped the same way.
-- The walk still steps THROUGH them, so nothing after one is lost.
-- The class is JS trim()'s, not btrim()'s: trim() also strips a tab, a newline, a no-break
-- space and a BOM, so btrim alone would still offer a type padded with one (review cycle 2).
where product_type is not null and product_type <> ''
  and product_type !~ '(^[[:space:]\\u00A0\\uFEFF])|([[:space:]\\u00A0\\uFEFF]$)'
order by 1`;
}

/**
 * The period's orders whose lines match a title and/or category, as ONE row:
 * the count, and the ids themselves only while the answer is worth carrying.
 * Returns null when neither filter is set — the caller keeps the full report.
 *
 * TWO SHAPES, because the two filters have opposite cost.
 *
 * A CATEGORY is an equality on an indexed column, so it is read from the LINES side first:
 * `shopify_order_lines_co_conn_type_order_title_idx` (20261215190000/220000) answers "which orders ever bought
 * this type" with an index-only scan, and the period -- read inside the query from the same day
 * ledger the report reads -- narrows it by a hash join. Measured on production, Baseballism's
 * largest store: 6.8s as a filtered read of the connection's 2.5M lines, 23k cost as an
 * index-only scan. The period's size stops mattering, so a category filter over a year is the
 * same shape as over a week.
 *
 * A TITLE is `ilike '%…%'`, which no btree answers, and driving it from the trgm index is worse
 * (22.5s for "hoodie" on a 30-day window, measured 2026-12-11: 221,657 matching lines and a
 * lossy bitmap heap scan). It stays PERIOD-FIRST -- one index probe per order in the range --
 * which is 1.3-3.9s for a month and 40.5s for a year, so that path keeps the size gate below.
 *
 * With BOTH, there is no second step: `title` rides in that index as an INCLUDE column
 * (20261215220000), so the category and the title are asked of the same index tuple in ONE
 * index-only scan. The per-order `exists` probe this replaced is the 8.7s Blake hit; the range
 * gate went with it, because the probe it bounded is gone. The `period` CTE still expands the
 * ledger over the range -- that part is sized by the period, exactly as it is on the
 * category-only path that already shipped -- but nothing is paid PER ORDER any more.
 *
 * Titles for the Orders tab's Product column are read LAST and only when there are few enough to
 * be worth reading: the `(select n from stats) <= MAX_SAMPLE_TITLES` gate is an uncorrelated
 * scalar subquery, which Postgres turns into a one-time filter, so above the cap the probes
 * never run at all.
 */
export function matchingOrdersQuery(companyId, connectionId, { start = '', end = '', title = '', category = '' } = {}) {
  if (!ISO_UUID.test(companyId) || !ISO_UUID.test(connectionId)) throw Error('Invalid product-scope filters');
  const q = sanitizeTitleQuery(title);
  const cat = sanitizeCategory(category);
  if (!q && !cat) return null;
  if (!ISO_DAY.test(start) || !ISO_DAY.test(end)) throw Error('Invalid product-scope period');
  const scope = `l.company_entity_id='${companyId}'::uuid and l.connection_id='${connectionId}'::uuid`;
  const titlePredicate = q ? `l.title ilike '%${escIlike(q)}%' escape '\\'` : '';
  const categoryPredicate = cat ? `l.product_type = '${escLiteral(cat)}'` : '';
  // `size` reads only the day rows (9ms for a month, 212ms for a year), and it is reported back
  // whatever the shape: the page says how many orders the range holds when it refuses.
  // Measured as the title path's own guard: the day rows alone, 9ms for a month and 212ms for
  // a year. Read ONLY where something gates on it -- a category-only match is independent of
  // the range, so paying for a number nothing can display would be the one cost this change
  // was supposed to remove.
  const size = `size as (
  select coalesce(sum(jsonb_array_length(d.ledger)), 0)::int as n
  from public.shopify_attribution_days d
  where d.company_entity_id='${companyId}'::uuid
    and d.connection_id='${connectionId}'::uuid
    and d.day between '${start}'::date and '${end}'::date
)`;
  // The period, read where the report reads it, so the browser sends no order id list and the
  // query cannot grow with the number of orders. Gated on `size` ONLY on the title-only path,
  // where the cost is one probe per order in the range; the category path does not care.
  const period = (gated) => `period as (
  select distinct (jsonb_array_elements(d.ledger) ->> 'order_id') as order_id
  from public.shopify_attribution_days d
  where d.company_entity_id='${companyId}'::uuid
    and d.connection_id='${connectionId}'::uuid
    and d.day between '${start}'::date and '${end}'::date${gated ? `
    and (select n from size) <= ${MAX_PERIOD_ORDERS}` : ''}
)`;
  const tail = (periodOrders, tooWide) => `, stats as (
  select count(*)::int as n from matched
), capped as (
  select order_id from matched order by order_id limit ${MAX_SCOPED_ORDERS + 1}
), titles as (
  select c.order_id,
         (select min(l.title) from public.shopify_order_lines l
          where ${scope} and l.order_id = c.order_id${categoryPredicate ? ` and ${categoryPredicate}` : ''}${titlePredicate ? ` and ${titlePredicate}` : ''}) as title
  from capped c
  where (select n from stats) <= ${MAX_SAMPLE_TITLES}
)
select ${periodOrders} as period_orders,
       ${tooWide} as too_wide,
       (select n from stats) as matched_orders,
       case when (select n from stats) <= ${MAX_SCOPED_ORDERS}
            then (select array_agg(order_id order by order_id) from capped) end as order_ids,
       case when (select n from stats) <= ${MAX_SAMPLE_TITLES}
            then (select array_agg(title order by order_id) from titles) end as titles`;

  if (!cat) {
    // Title only: period-first, and the range's own size is what decides whether it can run.
    return `with ${size}, ${period(true)}, matched as materialized (
  select l.order_id
  from public.shopify_order_lines l
  join period p on p.order_id = l.order_id
  where ${scope}
    and ${titlePredicate}
  group by l.order_id
)${tail('(select n from size)', `(select n from size) > ${MAX_PERIOD_ORDERS}`)}`;
  }
  // Category, with or without a title: the lines side first, through the type index, and BOTH
  // predicates answered in that one index-only scan.
  //
  // The title used to be an `exists` over `period join lines`, checked once per order the
  // category left, because `title` was not in the index. On the largest store a 30-day
  // "T-Shirts" + "vintage" cost 16,272 probes of shopify_order_lines and ~83,000 buffers --
  // 8,704ms of the 8,704ms. `title` is now an INCLUDE column of that index (migration
  // 20261215220000), so the filter reads it from the index tuple instead of the heap:
  //
  //   Index Only Scan using shopify_order_lines_co_conn_type_order_title_idx
  //     Index Cond: (company = ... AND connection = ... AND product_type = 'T-Shirts')
  //     Filter: (title ~~* '%vintage%')
  //
  // The two shapes agree by construction: the `exists` wanted the type AND the title on ONE
  // line, which is exactly what this scan asks of a line. The PGlite suite proves it on real
  // tables, including the order whose type and title sit on different lines.
  //
  // So the gate goes with the probe it existed for. The LINES side is bounded by the category
  // and not by the period -- the index carries no date, so "T-Shirts" is the same 345,549
  // entries over a year as over a month -- and a title over a category is now served rather
  // than refused, which is what Blake asked for. What is still sized by the range is the
  // `period` CTE expanding the ledger, which is the category-only path's exposure too and is
  // not new here. `period_orders` is `null` and `too_wide` is `false` for the same reason that
  // path reports them that way: nothing gates on the range, so the range is not measured
  // (212ms for a year spent on a number this path cannot display).
  return `with ${period(false)}, lines as materialized (
  select distinct l.order_id
  from public.shopify_order_lines l
  where ${scope}
    and ${categoryPredicate}${titlePredicate ? `
    and ${titlePredicate}` : ''}
), matched as materialized (
  select p.order_id
  from period p
  join lines on lines.order_id = p.order_id
)${tail('null::int', 'false')}`;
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
  // Cancelled, not wrong: the match is one statement near 1.7s on the largest category measured,
  // which finishes until the database is busy. retrying() repeats only a CANCEL.
  //
  // ONE retry here, not two. This is a single statement the person is watching, and the page
  // has an honest answer for it failing -- "Product filter failed - showing the full period."
  // Every extra attempt is another deadline before they see that. (#1741 review cycle 1.)
  const data = await retrying(async () => {
    const { data: d, error } = await db.rpc('chat_run_readonly_query', { query, p_offset: 0 });
    if (error) throw error;
    return d;
  }, { attempts: 2 });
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
  // too_wide is the QUERY's own answer, not a comparison repeated here: only the title-only
  // shape gates on the range, so a category filter over a long range is served, not refused.
  if (row.too_wide === true) {
    return { active: false, tooWide: true, periodOrders, matched: null, orderIds: new Set(), hits: [] };
  }
  // Nothing matched comes back as a SQL NULL array -- array_agg over no rows is NULL, not '{}'
  // -- which is the same shape as "too many to carry". Read the COUNT, not the absence: an
  // empty category told people to "narrow the search" for a filter that was already as narrow
  // as it goes (review cycle 1), and an empty answer is a real answer, so the report is scoped
  // to it rather than quietly left unfiltered.
  if (matched === 0) return { active: true, matched: 0, orderIds: new Set(), hits: [] };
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

/** chat_run_readonly_query pages at 1000 rows and TRUNCATES rather than refusing, so a store
    with more types than that would silently be offered part of its own list. 91 on the largest
    store measured, so this is one request in practice -- but a short walk, not a guess. */
export const MAX_TYPE_PAGES = 5;
export async function loadProductTypes(db, companyId, connectionId) {
  const query = productTypesQuery(companyId, connectionId);
  const types = [];
  for (let page = 0; page < MAX_TYPE_PAGES; page += 1) {
    const { data, error } = await db.rpc('chat_run_readonly_query', { query, p_offset: page * 1000 });
    if (error) throw error;
    if (!Array.isArray(data)) throw Error('Unexpected product-scope result');
    types.push(...data.map((r) => r?.product_type).filter(Boolean));
    if (data.length < 1000) return [...new Set(types)].sort();
  }
  // A full last page means there are more, and chat_run_readonly_query re-runs the whole walk
  // for each page, so this stops rather than paging forever -- and says so rather than offering
  // part of a store's own list as if it were all of it (review cycle 2).
  throw Error('Too many product categories to list');
}
