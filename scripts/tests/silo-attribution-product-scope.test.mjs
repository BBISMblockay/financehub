import assert from 'node:assert/strict';
import {
  matchingOrdersQuery, productTypesQuery, scopeReport, sanitizeTitleQuery, sanitizeCategory,
} from '../../v2/silo-attribution-product-scope.js';

const company = '00000000-0000-0000-0000-000000000001';
const store = '00000000-0000-0000-0000-000000000002';
const orders = ['1001', '1002', '1003'];

assert.equal(matchingOrdersQuery(company, store, orders, {}), null);
assert.equal(sanitizeCategory('all'), '');
assert.equal(sanitizeTitleQuery('  Cap  '), 'Cap');
assert.throws(() => sanitizeTitleQuery('x'.repeat(81)));

const byTitle = matchingOrdersQuery(company, store, orders, { title: 'Cap' });
assert.match(byTitle, /ids as materialized/);
assert.match(byTitle, /title ilike '%Cap%'/);
assert.match(byTitle, /company_entity_id='00000000-0000-0000-0000-000000000001'/);
assert.match(byTitle, /connection_id='00000000-0000-0000-0000-000000000002'/);
// LIKE metacharacters from the user cannot widen the match.
assert.match(matchingOrdersQuery(company, store, orders, { title: '100%' }), /100\\%/);

const byCat = matchingOrdersQuery(company, store, orders, { category: "Men's" });
assert.match(byCat, /product_type = 'Men''s'/);

const types = productTypesQuery(company, store);
assert.match(types, /distinct nullif\(trim\(l\.product_type\)/);
assert.doesNotMatch(types, /unnest/);
assert.throws(() => productTypesQuery('not-a-uuid', store));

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

assert.throws(() => matchingOrdersQuery('not-a-uuid', store, orders, { title: 'x' }));
assert.throws(() => matchingOrdersQuery(company, store, ["O'Brien"], { title: 'x' }));
console.log('Attribution product scope: query shape, LIKE escape, scopeReport passed');
