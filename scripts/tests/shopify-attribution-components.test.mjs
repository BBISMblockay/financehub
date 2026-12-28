// Shopify's gross, discounts and returns beside the net ledger: collection.
// ATTRIBUTION_COMPONENTS_MUTATION breaks one rule at a time; each must turn this red.
import assert from 'node:assert/strict';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { collectDay } from '../lib/shopify-attribution-evidence.mjs';

const source = new URL('../lib/shopify-attribution-components.mjs', import.meta.url);
const MUTATIONS = {
  zeroforabsent: ["has[m] ? cents(r[m]) : null", "has[m] ? cents(r[m]) : 0"],
  assumedsign: ["positive && !negative ? 1 : 0", "0"],
  ambiguoussign: ["(!positive || nothing)", "true"],
  zerounproved: ["(!positive || nothing)", "!positive"],
  nototals: ["orders.reduce((s, r) => s + r[m], 0) !== total[m]", "false"],
  noledger: ["published.get(r.order_id) !== r.net_sales", "false"],
  throws: ["} catch (error) {\n    status", "} catch (error) { throw error;\n    status"],
  leaksreason: ["'shopify_busy' : 'read_failed'", "'shopify_busy' : error.message"],
};
const mutation = process.env.ATTRIBUTION_COMPONENTS_MUTATION;
let mod;
if (mutation) {
  const [from, to] = MUTATIONS[mutation] || assert.fail('Unknown mutation');
  const text = await readFile(source, 'utf8');
  assert.equal(text.split(from).length, 2, 'mutation matched nothing');
  const copy = new URL(`../lib/.components-${mutation}-${process.pid}.mjs`, import.meta.url);
  await writeFile(copy, text.replace(from, () => to));
  try { mod = await import(copy); } finally { await rm(copy); }
} else mod = await import(source);
const { alignComponents, recordComponents } = mod;

const day = '2026-03-02';
const row = (order_id, gross_sales, discounts, returns, net_sales) => ({ order_id, day, gross_sales, discounts, returns, net_sales });
// 1 ordinary order. 2 a pack whose items were picked and made free. 3 a return of an earlier order.
const rows = [row('1', '100.00', '-20.05', '0', '79.95'), row('2', '400.00', '-300.00', '-60.00', '40.00'), row('3', '0', '0', '-15.50', '-15.50')];
const control = [{ gross_sales: '500.00', discounts: '-320.05', returns: '-75.50', net_sales: '104.45' }];
const ledger = [['1', 7995], ['2', 4000], ['3', -1550]].map(([order_id, net_cents]) => ({ order_id, net_cents, total_cents: net_cents }));
const flip = r => ({ ...r, discounts: r.discounts.replace(/^-/, ''), returns: r.returns.replace(/^-/, '') });
const without = (r, m) => { const c = { ...r }; delete c[m]; return c; };

const good = alignComponents(day, rows, control, ledger);
assert.deepEqual({ ...good, orders: undefined }, { gross_cents: 50000, discounts_cents: 32005, returns_cents: 7550, net_cents: 10445, reason: null, orders: undefined });
assert.deepEqual(good.orders[1], { order_id: '2', gross_cents: 40000, discounts_cents: 30000, returns_cents: 6000, net_cents: 4000 });
assert.ok(good.orders.every(o => Object.values(o).every(v => !Object.is(v, -0))), 'no negative zero reaches storage');
assert.deepEqual(alignComponents(day, rows.map(flip), control.map(flip), ledger), good, 'either Shopify sign gives the same SILO sign');

// Absent is unavailable, never zero, and does not take gross with it.
for (const gone of ['discounts', 'returns']) {
  const partial = alignComponents(day, rows.map(r => without(r, gone)), control.map(r => without(r, gone)), ledger);
  assert.equal(partial.gross_cents, 50000);
  assert.equal(partial.discounts_cents, null); assert.equal(partial.returns_cents, null);
  assert.equal(partial.orders[0].discounts_cents, null); assert.equal(partial.reason, 'metric_missing');
}
const noGross = alignComponents(day, rows.map(r => ({ ...r, gross_sales: null })), control, ledger);
assert.equal(noGross.gross_cents, null); assert.equal(noGross.orders[0].gross_cents, null);
// Discounts and returns that cancel fit both signs, so they prove neither; all zero needs none.
const one = (g, d, r, n) => alignComponents(day, [row('1', g, d, r, n)], [{ gross_sales: g, discounts: d, returns: r, net_sales: n }], [{ order_id: '1', net_cents: Math.round(n * 100) }]);
const both = one('0', '5.00', '-5.00', '0');
assert.equal(both.reason, 'sign_not_proved'); assert.equal(both.discounts_cents, null); assert.equal(both.returns_cents, null);
assert.equal(both.gross_cents, 0); assert.equal(both.net_cents, 0);
const plain = one('10.00', '0', '0', '10.00');
assert.equal(plain.reason, null); assert.equal(plain.discounts_cents, 0); assert.equal(plain.returns_cents, 0);
// Parts that do not make net prove no sign.
const odd = alignComponents(day, rows.map((r, i) => i ? r : { ...r, discounts: '-10.00' }), [{ ...control[0], discounts: '-310.00' }], ledger);
assert.equal(odd.reason, 'parts_do_not_make_net'); assert.equal(odd.discounts_cents, null); assert.equal(odd.gross_cents, 50000);

assert.throws(() => alignComponents(day, rows, [{ ...control[0], gross_sales: '500.01' }], ledger), /orders_do_not_total_the_day/);
assert.throws(() => alignComponents(day, rows, control, ledger.map((r, i) => i ? r : { ...r, net_cents: 1 })), /net_differs_from_ledger/);
assert.throws(() => alignComponents(day, rows.slice(1), control, ledger), /total_the_day|ledger/);
assert.throws(() => alignComponents(day, [...rows, rows[0]], control, ledger), /invalid_order_identity/);

// recordComponents never throws, and says which of saved, partial and failed happened.
const connection = { id: 'c', company_entity_id: 'co' };
const ql = async (c, q) => { assert.match(q, /SHOW gross_sales, discounts, returns, net_sales/); return q.includes('GROUP BY') ? rows : control; };
const saved = [];
const run = (o = {}) => recordComponents({ connection, day, ledger, extracted: 'T', ql, save: async r => { saved.push(r); return true; }, ...o });
assert.deepEqual(await run(), { status: 'collected', reason: null });
assert.equal(saved[0].p_extracted, 'T', 'tied to the publish it was read with'); assert.equal(saved[0].p_parts.gross_cents, 50000); assert.ok(!('reason' in saved[0].p_parts));
assert.deepEqual(await run({ ql: async () => { throw Error('order 123 of $45 refused'); } }), { status: 'unavailable', reason: 'read_failed' });
assert.deepEqual(saved[1], { p_connection: 'c', p_day: day, p_extracted: 'T', p_parts: null, p_reason: 'read_failed' });
assert.equal((await run({ save: async () => false })).status, 'superseded');
assert.equal((await run({ ql: async () => { throw Object.assign(Error('x'), { scope_missing: true }); } })).reason, 'permission_missing');
assert.equal((await run({ save: async () => { throw Error('db'); } })).status, 'not_saved');
// Pages past the first.
const many = Array.from({ length: 501 }, (_, i) => row(String(i + 1), '1.00', '0', '0', '1.00'));
assert.equal((await run({ ledger: many.map(r => ({ order_id: r.order_id, net_cents: 100 })), ql: async (c, q) => {
  if (!q.includes('GROUP BY')) return [{ gross_sales: '501.00', discounts: '0', returns: '0', net_sales: '501.00' }];
  const offset = Number(q.match(/OFFSET (\d+)/)[1]); return many.slice(offset, offset + 500);
} })).status, 'collected');
assert.equal(saved.at(-1).p_parts.orders.length, 501);

// Through the real nightly path: the published day is the same with and without the extra
// read, the extra read comes after it, and its failure costs nothing.
const publishWith = async afterPublish => {
  const calls = [];
  const result = await collectDay({ id: 'c', shop_domain: 's.test' }, day, {
    ql: async (c, q) => { calls.push(q); return q.includes('GROUP BY') ? rows.map(r => ({ order_id: r.order_id, day, net_sales: r.net_sales, total_sales: r.net_sales })) : [{ net_sales: '104.45', total_sales: '104.45' }]; },
    gql: async (c, q) => q.includes('AttributionShop') ? { shop: { currencyCode: 'USD', ianaTimezone: 'UTC' } } : { order: null },
    rest: async () => null, now: () => 'T', commit: true, publish: async p => { calls.push(p); },
    ...(afterPublish && { afterPublish: async (l, extracted) => { calls.push('after'); assert.equal(extracted, 'T'); return afterPublish(l); } }),
  });
  return { calls, result };
};
const before = await publishWith(null);
for (const after of [l => recordComponents({ connection, day, ledger: l, ql, save: async () => {} }), async () => { throw Error('down'); }]) {
  const { calls, result } = await publishWith(after);
  assert.equal(JSON.stringify(calls.slice(0, -1)), JSON.stringify(before.calls), 'every query and the published payload are unchanged');
  assert.equal(calls.at(-1), 'after');
  const { components, ...rest } = result;
  assert.deepEqual(rest, before.result); assert.ok(components.status);
}
assert.ok(!('components' in before.result));
console.log('attribution components: ok');
