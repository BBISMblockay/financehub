import assert from 'node:assert/strict';
import {
  matchingOrdersQuery, productTypesQuery, scopeReport, sanitizeTitleQuery, sanitizeCategory,
  loadProductTypes, loadProductMatches, MAX_SCOPED_ORDERS, MAX_PERIOD_ORDERS, MAX_SAMPLE_TITLES, MAX_TYPE_PAGES,
} from '../../v2/silo-attribution-product-scope.js';

const company = '00000000-0000-0000-0000-000000000001';
const store = '00000000-0000-0000-0000-000000000002';
const period = { start: '2026-11-10', end: '2026-12-09' };

assert.equal(matchingOrdersQuery(company, store, period), null);
assert.equal(sanitizeCategory('all'), '');
assert.equal(sanitizeTitleQuery('  Cap  '), 'Cap');
assert.throws(() => sanitizeTitleQuery('x'.repeat(81)));

const byTitle = matchingOrdersQuery(company, store, { ...period, title: 'Cap' });
assert.match(byTitle, /title ilike '%Cap%'/);
assert.match(byTitle, /company_entity_id='00000000-0000-0000-0000-000000000001'/);
assert.match(byTitle, /connection_id='00000000-0000-0000-0000-000000000002'/);
// The period is read inside the query, from the same day ledger the report reads, so the
// browser sends no order id list and one query covers the whole window (measured
// 2026-12-11: 172 chunked round trips became 1).
assert.match(byTitle, /jsonb_array_elements\(d\.ledger\)/);
assert.match(byTitle, /d\.day between '2026-11-10'::date and '2026-12-09'::date/);
assert.doesNotMatch(byTitle, /unnest/);
// Above the cap the answer carries the COUNT and no ids, so a filter that keeps most of the
// period refuses instead of shipping a megabyte of them.
assert.match(byTitle, new RegExp(`\\(select n from stats\\) <= ${MAX_SCOPED_ORDERS}`));
assert.match(byTitle, new RegExp(`from matched order by order_id limit ${MAX_SCOPED_ORDERS + 1}`));
assert.match(byTitle, /\(select n from stats\) as matched_orders/);
// A TITLE has no index to drive -- the trgm route was 22.5s on a 30-day window, measured
// 2026-12-11 -- so it stays period-first: one index probe per order in the range. That makes
// the range's size what decides whether it can run (71k orders 1.3-3.9s, 336k 40.5s against
// an 8s statement timeout), so the size is measured in the same statement, from the day rows
// alone, and gates the join through an uncorrelated scalar subquery -- which Postgres turns
// into a one-time filter, so an over-size range skips the join entirely (38ms).
assert.match(byTitle, /sum\(jsonb_array_length\(d\.ledger\)\)/);
assert.match(byTitle, new RegExp(`and \\(select n from size\\) <= ${MAX_PERIOD_ORDERS}`));
assert.match(byTitle, /\(select n from size\) as period_orders/);
assert.match(byTitle, new RegExp(`\\(select n from size\\) > ${MAX_PERIOD_ORDERS} as too_wide`));
assert.ok(MAX_PERIOD_ORDERS > 71025, 'a month on a live store must still be filterable');
// The gate sits on the period CTE, which is what the lines join feeds from: anywhere else and
// the scan it is meant to skip has already run.
assert.match(byTitle, /as order_id\n[\s\S]*?and \(select n from size\)[\s\S]*?\), matched as materialized/);
// A period is required once a filter is set: a window-less match would scan the store.
assert.throws(() => matchingOrdersQuery(company, store, { title: 'Cap' }));
assert.throws(() => matchingOrdersQuery(company, store, { start: '2026-11-10', end: 'yesterday', title: 'Cap' }));
// LIKE metacharacters from the user cannot widen the match.
assert.match(matchingOrdersQuery(company, store, { ...period, title: '100%' }), /100\\%/);

// A CATEGORY is an equality on an indexed column, so it is read the other way round: the
// lines side first, through shopify_order_lines_co_conn_type_order_idx (20261215190000), then
// narrowed by the period. Measured on production 2026-12-15: 6,852ms as a filtered read of
// one connection's 2.5M lines, cost 235,882 -> 23,329 as an index-only scan.
const byCat = matchingOrdersQuery(company, store, { ...period, category: "Men's" });
assert.match(byCat, /product_type = 'Men''s'/);
assert.match(byCat, /lines as materialized \(\n  select distinct l\.order_id/);
// The lines CTE must carry no predicate the index cannot answer, or the scan leaves the index.
assert.doesNotMatch(byCat.slice(byCat.indexOf('lines as materialized'), byCat.indexOf('), matched as materialized')), /ilike|jsonb/);
// Period-first is what made the category filter time out. The order of the join is the fix.
assert.ok(byCat.indexOf('lines as materialized') < byCat.indexOf('matched as materialized'));
assert.match(byCat, /from period p\n  join lines on lines\.order_id = p\.order_id/);
// The range's size no longer gates a category match -- that gate exists for the per-order
// probe the category path does not do -- so a year of one category is served, not refused.
assert.doesNotMatch(byCat, new RegExp(`and \\(select n from size\\) <= ${MAX_PERIOD_ORDERS}`));
assert.match(byCat, /false as too_wide/);
// And nothing gates on the range, so the range is not measured either: that read is 212ms for
// a year, spent on a number nothing on this path can display (review cycle 1).
assert.doesNotMatch(byCat, /size as \(/);
assert.match(byCat, /null::int as period_orders/);

// Title AND category: BOTH predicates are answered in the one index-only scan over the type
// index, because `title` is an INCLUDE column of it (migration 20261215220000). It used to be
// an `exists` checked once per order the category left -- 16,272 probes and ~83,000 buffers,
// which was 8,704ms of the 8,704ms a 30-day "T-Shirts" + "vintage" measured on production.
const both = matchingOrdersQuery(company, store, { ...period, title: 'Cap', category: 'Headwear' });
assert.doesNotMatch(both, /where exists \(/, 'the per-order title probe is gone');
assert.match(both, /l\.product_type = 'Headwear'\n    and l\.title ilike '%Cap%'/);
assert.match(both, /\), matched as materialized \(\n  select p\.order_id\n  from period p\n  join lines on lines\.order_id = p\.order_id\n\)/);
// The title sits INSIDE the lines cte, which is the whole point: afterwards there is nothing
// left to check, so `matched` is only the intersection with the period.
assert.ok(both.indexOf("l.title ilike '%Cap%'") < both.indexOf('matched as materialized'));
// And the range no longer gates it. The gate existed for the per-order probe; the index scan
// is bounded by the CATEGORY, not the period (the index carries no date), so a title over a
// category is served rather than refused -- which is what Blake asked for.
assert.doesNotMatch(both, /size as \(/);
assert.doesNotMatch(both, new RegExp(`\\(select n from size\\) <= ${MAX_PERIOD_ORDERS}`));
assert.match(both, /null::int as period_orders/);
assert.match(both, /false as too_wide/);
// The sample title still carries both predicates, so the Product column names a line the
// filter matched rather than any line of the order.
assert.match(both, /select min\(l\.title\)[\s\S]*?and l\.product_type = 'Headwear' and l\.title ilike '%Cap%'/);

// A sample title per order feeds the Orders tab's Product column, and is worth reading only
// for an answer somebody will read: the cap is a one-time filter, so above it the probes do
// not run at all.
assert.match(byCat, new RegExp(`from capped c\\n  where \\(select n from stats\\) <= ${MAX_SAMPLE_TITLES}`));
assert.match(byTitle, new RegExp(`where \\(select n from stats\\) <= ${MAX_SAMPLE_TITLES}`));
// The titles come from the SAME predicate the match used, or the Product column would name a
// line the filter never matched.
assert.ok(both.slice(both.indexOf('titles as (')).includes("l.product_type = 'Headwear'"));
assert.ok(both.slice(both.indexOf('titles as (')).includes("l.title ilike '%Cap%'"));

// The category list comes from the ORDER LINES -- the rows the filter matches -- not from the
// catalogue. Measured on production 2026-12-15: the catalogue says "T-Shirt" and every one of
// the 345,549 lines that sell one says "T-Shirts", so the control offered a value that could
// not match. 132 catalogue types, 91 line types, 86 of them the same word.
const types = productTypesQuery(company, store);
assert.match(types, /from public\.shopify_order_lines/);
assert.doesNotMatch(types, /products_master/);
// A loose index scan: the first type, then one probe for each next one. Never a distinct over
// every line (2.6M rows, 8.4s, measured 2026-12-11).
assert.match(types, /with recursive walk as/);
assert.match(types, /l\.product_type > walk\.product_type/);
assert.doesNotMatch(types, /select distinct/);
// An option sanitizeCategory() would rewrite is an option the match cannot reproduce, so a
// padded or blank type is walked THROUGH and not offered (review cycle 1). The whitespace
// class is JS trim()'s, not btrim()'s, or a tab or no-break space still gets through (cycle 2).
assert.match(types, /product_type <> ''/);
assert.match(types, /product_type !~ '\(\^\[\[:space:\]/);
assert.doesNotMatch(types, /btrim\(product_type\)/);
// Per STORE: a workspace with two stores must not offer one store's categories while
// reporting on the other.
assert.match(types, /connection_id='00000000-0000-0000-0000-000000000002'/);
assert.throws(() => productTypesQuery('not-a-uuid', store));
assert.throws(() => productTypesQuery(company, 'not-a-uuid'));
assert.throws(() => productTypesQuery(company));

// The list is paged, because chat_run_readonly_query truncates at 1000 rows instead of
// refusing: a store with more types than one page would be offered part of its own list.
{
  const pages = [];
  const stub = { rpc: async (_fn, { p_offset }) => ({ data: pages[p_offset / 1000] || [], error: null }) };
  pages[0] = Array.from({ length: 1000 }, (_, i) => ({ product_type: `T${String(i).padStart(4, '0')}` }));
  pages[1] = [{ product_type: 'Zed' }];
  const all = await loadProductTypes(stub, company, store);
  assert.equal(all.length, 1001, 'a full page is followed by the next one');
  assert.ok(all.includes('Zed'));
  // And a list that is STILL full at the last page is refused, not quietly cut short.
  for (let i = 0; i <= MAX_TYPE_PAGES; i += 1) pages[i] = pages[0];
  await assert.rejects(() => loadProductTypes(stub, company, store), /Too many product categories/);
}

const report = {
  currency: 'USD', timezone: 'UTC', days: 1, net: 300, total: 300,
  reconciliation: [{ day: '2026-09-30', net_cents: 300, total_cents: 300 }],
  orders: [
    { order_id: '1001', channel: 'Meta Ads', net_cents: 100, total_cents: 100, allocation: { introduced_channel: 'Google Ads', assisting_channels: [] } },
    { order_id: '1002', channel: 'Email', net_cents: 100, total_cents: 100, allocation: { introduced_channel: 'Meta Ads', assisting_channels: ['Google Ads'] } },
    { order_id: '1003', channel: 'Google Ads', net_cents: 100, total_cents: 100, allocation: { introduced_channel: 'Google Ads', assisting_channels: [] } },
  ],
  channels: [],
};
const scoped = scopeReport(report, new Set(['1001', '1002']), [
  { order_id: '1001', title: 'Vintage Cap', product_type: 'Headwear' },
  { order_id: '1002', title: 'Vintage Cap', product_type: 'Headwear' },
]);
assert.equal(scoped.scoped, true);
assert.equal(scoped.orders.length, 2);
assert.equal(scoped.net, 200);
assert.equal(scoped.orders[0].product_hit, 'Vintage Cap');
assert.ok(scoped.channels.some((c) => c.channel === 'Meta Ads' && c.orders === 1));
assert.ok(scoped.channels.some((c) => c.channel === 'Google Ads' && c.introduced_orders === 1));
// Scoped net is the order sum, never the day-control total.
assert.notEqual(scoped.net, report.net);

assert.throws(() => matchingOrdersQuery('not-a-uuid', store, { ...period, title: 'x' }));
assert.throws(() => matchingOrdersQuery(company, 'not-a-uuid', { ...period, title: 'x' }));
// The match is one statement: a CANCEL is the 8s cap meeting a busy database, so it is asked
// again before the filter is allowed to fail. Anything else fails at once.
{
  const row = { period_orders: null, too_wide: false, matched_orders: 2, order_ids: ['1001', '1002'], titles: null };
  let asked = 0;
  const flaky = { rpc: async () => {
    asked += 1;
    return asked === 1
      ? { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }
      : { data: [row], error: null };
  } };
  const got = await loadProductMatches(flaky, company, store, period, { category: 'Tees' });
  assert.equal(got.active, true);
  assert.equal(got.orderIds.size, 2);
  assert.equal(asked, 2, 'the cancelled match is asked again');

  // ONE retry on this read, not two: the category shape carries no range gate, so a category
  // over a long enough range cancels every time -- and every extra attempt is another deadline
  // the person waits through before the page can say the filter failed. (review cycle 1.)
  let always = 0;
  const stuck = { rpc: async () => { always += 1; return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }; } };
  await assert.rejects(() => loadProductMatches(stuck, company, store, period, { category: 'Tees' }), (e) => e.code === '57014');
  assert.equal(always, 2, 'asked twice, never three times');

  let refusals = 0;
  const refused = { rpc: async () => { refusals += 1; return { data: null, error: { code: '42501', message: 'permission denied' } }; } };
  await assert.rejects(() => loadProductMatches(refused, company, store, period, { category: 'Tees' }), (e) => e.code === '42501');
  assert.equal(refusals, 1, 'a refusal is asked once');
}

console.log('Attribution product scope: both query shapes, the category list source, the period-size gate, LIKE escape, scopeReport passed');
