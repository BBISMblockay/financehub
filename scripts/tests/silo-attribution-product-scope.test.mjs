import assert from 'node:assert/strict';
import {
  matchingOrdersQuery, productTypesQuery, scopeReport, sanitizeTitleQuery, sanitizeCategory,
  MAX_SCOPED_ORDERS, MAX_PERIOD_ORDERS,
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
// The match costs one index probe per order in the range, so a long range cannot finish
// inside the 8s statement timeout (measured 2026-12-11: 71k orders 1.3-3.9s, 336k 40.5s).
// The range's size is measured in the same statement, from the day rows alone, and gates the
// join through an uncorrelated scalar subquery -- which Postgres turns into a one-time filter,
// so an over-size range skips the join entirely (38ms) instead of hitting the ceiling.
assert.match(byTitle, /sum\(jsonb_array_length\(d\.ledger\)\)/);
assert.match(byTitle, new RegExp(`and \\(select n from size\\) <= ${MAX_PERIOD_ORDERS}`));
assert.match(byTitle, /\(select n from size\) as period_orders/);
assert.ok(MAX_PERIOD_ORDERS > 71025, 'a month on a live store must still be filterable');
// The gate sits on the period CTE, which is what the lines join feeds from: anywhere else and
// the scan it is meant to skip has already run.
assert.match(byTitle, /as order_id\n[\s\S]*?and \(select n from size\)[\s\S]*?\), matched as materialized/);
// A period is required once a filter is set: a window-less match would scan the store.
assert.throws(() => matchingOrdersQuery(company, store, { title: 'Cap' }));
assert.throws(() => matchingOrdersQuery(company, store, { start: '2026-11-10', end: 'yesterday', title: 'Cap' }));
// LIKE metacharacters from the user cannot widen the match.
assert.match(matchingOrdersQuery(company, store, { ...period, title: '100%' }), /100\\%/);

const byCat = matchingOrdersQuery(company, store, { ...period, category: "Men's" });
assert.match(byCat, /product_type = 'Men''s'/);

// The category list comes from the company's own catalogue (21.6k rows on a live store), not
// from a distinct over every order line (2.6M rows, 8.4s, measured 2026-12-11).
const types = productTypesQuery(company);
assert.match(types, /from public\.products_master/);
assert.doesNotMatch(types, /shopify_order_lines/);
assert.doesNotMatch(types, /unnest/);
assert.throws(() => productTypesQuery('not-a-uuid'));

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
console.log('Attribution product scope: query shape, the period-size gate, LIKE escape, scopeReport passed');
