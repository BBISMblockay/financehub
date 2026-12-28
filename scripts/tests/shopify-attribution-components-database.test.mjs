// The gross / discounts / returns comparison on real PostgreSQL, migration applied twice.
// ATTRIBUTION_COMPONENTS_DB_MUTATION breaks one rule at a time; each must turn this red.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildRefundRow } from '../lib/shopify-sync-core.mjs';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const read = path => readFile(new URL('../../supabase/' + path, import.meta.url), 'utf8');
const evidence = await read('migrations/20261007014722_silo_attribution_evidence.sql').catch(() => null)
  || await read('migrations/20261007015857_silo_attribution_evidence.sql');
let sql = await read('migrations/20261224234500_shopify_attribution_components.sql');
const MUTATIONS = {
  rls: ['using (company_entity_id = (select public.active_company_id()))', 'using (true)'],
  stale: ['on l.day = k.day and l.extracted_at = k.ledger_extracted_at', 'on l.day = k.day and l.net_cents = k.net_cents'],
  oldsave: ['and l.extracted_at = p_extracted for share', 'for share'],
  failurewipes: ['orders = case when p_parts is null then k.orders else excluded.orders end', 'orders = excluded.orders'],
  silo_only: [`    union
    select o.order_id from public.shopify_orders o join conn on`, `    union
    select o.order_id from public.shopify_orders o join conn on false and`],
  olderowner: ['from refund_unowned r join older o on', 'from refund_unowned r join older o on false and'],
  secondpass: ['union all select * from refund_rest', ''],
  absentzero: ['case when count(x.returns_cents) = count(*) then sum(x.returns_cents) end', 'coalesce(sum(x.returns_cents), 0)'],
  hiddenbynet: ["when r.silo = r.shopify then 'match'", "when r.silo = r.shopify or r.metric <> 'net' then 'match'"],
  began: ["when o.first_day < p_start then 'order_began_before_range'", ''],
  changed: ["when o.last_day > p_end then 'order_changed_after_range'", ''],
  giftassale: ['case when coalesce(li.gift_card, false) then 0 else li.price * li.quantity end', 'li.price * li.quantity'],
unmeasured: ['case when o.refunded_subtotal is not null then coalesce(rf.returns, 0) end', 'coalesce(rf.returns, 0)'],
  shortparts: ["when m.metric <> 'net' and j.parts_short then 'parts_not_collected'", ''],
};
const mutation = process.env.ATTRIBUTION_COMPONENTS_DB_MUTATION;
if (mutation) {
  const [from, to] = MUTATIONS[mutation] || assert.fail('Unknown mutation');
  assert.equal(sql.split(from).length, 2, 'mutation matched nothing');
  sql = sql.replace(from, () => to);
}

const db = new PGlite();
await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
create table entities(id uuid primary key);
create table shopify_connections(id uuid primary key, company_entity_id uuid references entities, shop_domain text);
create function active_company_id() returns uuid language sql stable as $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function attach_stamp_company_entity_id_triggers() returns void language sql as $$ select $$;
create function refresh_chat_schema_catalog() returns void language sql as $$ select $$;
create table sales_by_day(company_entity_id uuid, shop_domain text, source text, day_date date, location_tag text, sku text, product_name text, total_orders integer, row_hash text, total_gross_sales numeric, total_discounts numeric, total_refunds numeric, total_net_sales numeric);
create table shopify_orders(company_entity_id uuid, shop_domain text, order_id text, order_number text, financial_status text, refunded_subtotal numeric, shopify_created_at timestamptz, shopify_processed_at timestamptz, shopify_updated_at timestamptz);
create table shopify_order_lines(company_entity_id uuid, shop_domain text, order_id text, price numeric, quantity integer, discount_allocated numeric, gift_card boolean);`);
for (const t of ['shopify_connections', 'sales_by_day', 'shopify_orders', 'shopify_order_lines']) {
  await db.exec(`alter table ${t} enable row level security; grant select on ${t} to authenticated, service_role;
    create policy p on ${t} for select to authenticated using (company_entity_id = active_company_id());`);
}
await db.exec(evidence);
await db.exec(sql); await db.exec(sql);

const CO = '00000000-0000-0000-0000-000000000001', OTHER = '00000000-0000-0000-0000-000000000002', CONN = '00000000-0000-0000-0000-000000000003';
await db.query('insert into entities values ($1), ($2)', [CO, OTHER]);
await db.query('insert into shopify_connections values ($1, $2, $3)', [CONN, CO, 's.test']);

// SILO's side. Two days, 2 and 3 March, in a Pacific store; the 4th is never collected.
const order = async (id, created, updated, refunded, lines, { status = refunded ? 'refunded' : 'paid', processed = created } = {}) => {
  await db.query('insert into shopify_orders values ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [CO, 's.test', id, '#' + id, status, refunded, created, processed, updated]);
  for (const [price, qty, discount, gift] of lines) await db.query('insert into shopify_order_lines values ($1,$2,$3,$4,$5,$6,$7)', [CO, 's.test', id, price, qty, discount, !!gift]);
};
const D2 = '2026-03-02T20:00:00Z', D3 = '2026-03-03T20:00:00Z', LATE2 = '2026-03-03T07:30:00Z'; // LATE2 is still 2 March there
await order('1', LATE2, D2, 0, [[60, 1, 12], [20, 2, 8.05]]);                   // ordinary control
await order('2', D2, D2, 0, [[40, 1, 0], [100, 1, 100], [260, 1, 260]]); // pack: picks added at 100% off
await order('3', D2, D3, 15.5, [[17, 1, 1.5]]);                                 // returned the next day
await order('4', '2026-02-27T20:00:00Z', D3, 10, [[50, 1, 0]]);                      // began before the range
await order('5', D2, '2026-03-05T20:00:00Z', 5, [[20, 1, 0]]);                       // changed after the range
await order('6', D2, D2, 25, [[25, 1, 0, true], [10, 1, 0]]);                        // gift card refunded
await order('7', D2, D2, 0, [[50, 1, 0, true]]);                                     // nothing but a gift card
await order('8', D2, D3, 0, [[30, 1, 0]], { status: 'partially_refunded' });         // refunded as an adjustment, no refund line
await order('9', D2, D2, 0, [[12, 1, 0]]);                                           // SILO has it, Shopify's report does not
await order('10', D2, D2, null, [[9, 1, 0]]);                                        // refunds never read
await order('11', D2, D3, 0, [[8, 1, 0]]);                                           // adjusted on a day Shopify lists nothing for it
await order('12', '2026-02-27T20:00:00Z', D3, 7, [[70, 1, 0]]);                      // older, refunded in range, never in Shopify's report
const sale = (day, g, d) => db.query("insert into sales_by_day values ($1,'s.test','shopify_api',$2,'online','SKU','Item',1,'h',$3,$4,0,$5)", [CO, day, g, d, g - d]);
await sale('2026-03-02', 606, 381.55);
// Refund rows come from the sync's own builder, so a change to how it hashes them fails here.
const refund = async (day, orderId, amount, sku = 'SKU', productName = 'Item') => {
  const r = buildRefundRow({ companyEntityId: CO, locationTag: 'online', shopDomain: 's.test', refundDate: day, sku, productName, orderId, refundAmount: amount, netDelta: -amount });
  await db.query("insert into sales_by_day values ($1,$2,$3,$4,$5,$6,$7,$8,$9,0,0,$10,$11)", [CO, r.shop_domain, r.source, r.day_date, r.location_tag, r.sku, r.product_name, r.total_orders, r.row_hash, r.total_refunds, r.total_net_sales]);
};
await refund('2026-03-03', 3, 15.5, 'Cap|M', null); await refund('2026-03-03', 4, 10);
await refund('2026-03-03', 12, 7);
await refund('2026-03-03', 8, 5, '[Refund discrepancy]', '[Refund discrepancy]');
await refund('2026-03-03', 11, 1, '[Refund discrepancy]', '[Refund discrepancy]');
await db.query("insert into sales_by_day values ($1,'s.test','csv','2026-03-02','online','x','x',1,'c',9,9,9,9)", [CO]);

// Shopify's side: [order, gross, discounts, returns]. The pack's picked items are missing
// from BOTH gross and discounts, so its net agrees and only its parts do not.
const DAY2 = [['1', 10000, 2005, 0], ['2', 14000, 10000, 0], ['3', 1700, 150, 0], ['5', 2000, 0, 0], ['6', 1000, 0, 0], ['7', 0, 0, 0], ['8', 3000, 0, 0], ['10', 900, 0, 0], ['11', 800, 0, 0]];
const DAY3 = [['3', 0, 0, 1550], ['4', 0, 0, 1000], ['8', 0, 0, 500]];
const shape = rows => rows.map(([order_id, gross_cents, discounts_cents, returns_cents]) => ({ order_id, gross_cents, discounts_cents, returns_cents, net_cents: gross_cents - discounts_cents - returns_cents }));
const sum = (rows, k) => rows.reduce((s, r) => s + r[k], 0);
const publish = async (day, rows) => {
  const orders = shape(rows), net = sum(orders, 'net_cents');
  await db.query("insert into shopify_attribution_days values ($1,$2,$3,'USD','America/Los_Angeles',$4::jsonb,$5,$5,'2026-03-04T00:00:00Z')",
    [CO, CONN, day, JSON.stringify(orders.map(o => ({ order_id: o.order_id, net_cents: o.net_cents, total_cents: o.net_cents }))), net]);
};
const T = '2026-03-04T00:00:00Z', T2 = '2026-03-05T00:00:00Z';
const save = async (day, extracted, parts, reason = null) =>
  (await db.query('select save_shopify_attribution_components($1,$2,$3,$4::jsonb,$5) as ok', [CONN, day, extracted, parts && JSON.stringify(parts), reason])).rows[0].ok;
const partsOf = rows => { const orders = shape(rows); return { gross_cents: sum(orders, 'gross_cents'), discounts_cents: sum(orders, 'discounts_cents'), returns_cents: sum(orders, 'returns_cents'), net_cents: sum(orders, 'net_cents'), orders }; };
const collect = async (day, rows) => assert.equal(await save(day, T, partsOf(rows)), true);
await publish('2026-03-02', DAY2); await publish('2026-03-03', DAY3);
const frozen = async () => JSON.stringify([(await db.query('select * from sales_by_day order by day_date, row_hash')).rows, (await db.query('select * from shopify_attribution_days order by day')).rows]);
const before = await frozen();

const check = async (start = '2026-03-02', end = '2026-03-03') => {
  const { rows } = await db.query('select * from shopify_attribution_component_check($1, $2, $3)', [CONN, start, end]);
  const num = v => v === null ? null : Number(v);
  return (level, key) => Object.fromEntries(rows.filter(r => r.level === level && (level === 'day' ? r.day.toISOString().slice(0, 10) : r.order_id) === key)
    .map(r => [r.metric, [r.status, num(r.shopify_cents), num(r.silo_cents), num(r.difference_cents), r.reason]]));
};
const as = async (role, company = CO) => { await db.exec('reset role'); await db.query("select set_config('test.company', $1, false)", [company]); if (role) await db.exec('set role ' + role); };

// Before any parts exist: net still compares, the rest is unavailable and never zero.
await as('authenticated');
let at = await check();
assert.deepEqual(at('order', '1').net, ['match', 7995, 7995, 0, null]);
assert.deepEqual(at('order', '1').gross, ['unavailable', null, 10000, null, 'parts_not_collected']);
assert.deepEqual(at('day', '2026-03-02').discounts, ['unavailable', null, 38155, null, 'parts_not_collected']);

await as('service_role'); await collect('2026-03-02', DAY2);
await as('authenticated');
assert.equal((await check())('order', '3').returns[4], 'parts_not_collected', 'a return day not yet collected is not a missing return');

await as('service_role'); await collect('2026-03-03', DAY3);
await as('authenticated');
at = await check();
assert.deepEqual(at('order', '1'), { gross: ['match', 10000, 10000, 0, null], discounts: ['match', 2005, 2005, 0, null], returns: ['match', 0, 0, 0, null], net: ['match', 7995, 7995, 0, null] });
assert.deepEqual(at('order', '2'), { gross: ['differs', 14000, 40000, 26000, null], discounts: ['differs', 10000, 36000, 26000, null], returns: ['match', 0, 0, 0, null], net: ['match', 4000, 4000, 0, null] },
  'a matching net does not hide a gross and a discount that differ by the same amount');
assert.deepEqual(at('order', '3'), { gross: ['match', 1700, 1700, 0, null], discounts: ['match', 150, 150, 0, null], returns: ['match', 1550, 1550, 0, null], net: ['match', 0, 0, 0, null] }, 'a later-day return belongs to its order');
assert.deepEqual(Object.values(at('order', '4')).map(r => r[4]), Array(4).fill('order_began_before_range'));
assert.deepEqual(Object.values(at('order', '5')).map(r => r[4]), Array(4).fill('order_changed_after_range'));
assert.deepEqual(at('order', '6').returns, ['match', 0, 0, 0, null], 'a refunded gift card is not a sales return');
assert.deepEqual(at('order', '8').returns, ['match', 500, 500, 0, null], 'a refund with no refund line still counts, as it does in the daily figures');
assert.deepEqual(at('order', '8').net, ['match', 2500, 2500, 0, null]);
assert.deepEqual(at('order', '11').returns, ['differs', 0, 100, 100, null], 'a refund row finds its order even when Shopify lists nothing that day');
assert.deepEqual(at('order', '10').returns, ['unavailable', 0, null, null, 'silo_figure_missing'], 'refunds never read are not a zero');
assert.deepEqual(at('order', '12'), { gross: ['unavailable', null, null, null, 'order_not_in_shopify_report'], discounts: ['unavailable', null, null, null, 'order_not_in_shopify_report'],
  returns: ['unavailable', null, 700, null, 'order_not_in_shopify_report'], net: ['unavailable', null, null, null, 'order_not_in_shopify_report'] }, 'a refund of an older order Shopify leaves out is still placed on its order');
assert.deepEqual(at('order', '9').gross, ['unavailable', null, 1200, null, 'order_not_in_shopify_report'], 'an order only SILO has is shown, and Shopify is not zero');
assert.equal(at('order', '6').gross[0], 'match', 'gift cards are not sales');
assert.deepEqual(at('order', '7').gross, ['match', 0, 0, 0, null], 'a gift-card-only order is a measured zero');
assert.deepEqual(at('day', '2026-03-02').gross, ['differs', 33400, 60600, 27200, null]);
assert.deepEqual(at('day', '2026-03-02').net, ['differs', 21245, 22445, 1200, null]);
assert.deepEqual(at('day', '2026-03-03').returns, ['differs', 3050, 3850, 800, null], 'a return is on the day it happened on both sides');
assert.deepEqual((await check('2026-03-02', '2026-03-04'))('day', '2026-03-04').gross, ['unavailable', null, null, null, 'shopify_day_not_collected']);

// Shopify gave no returns that day: unavailable, for the day and for its orders.
await as(null);
await db.query("update shopify_attribution_components set discounts_cents = null, returns_cents = null, unavailable_reason = 'metric_missing', orders = (select jsonb_agg(o || '{\"discounts_cents\":null,\"returns_cents\":null}') from jsonb_array_elements(orders) o) where day = '2026-03-03'");
at = await check();
assert.deepEqual(at('day', '2026-03-03').returns, ['unavailable', null, 3850, null, 'metric_missing']);
assert.deepEqual(at('order', '3').returns, ['unavailable', null, 1550, null, 'metric_missing']);
assert.equal(at('order', '3').gross[0], 'match', 'gross is judged on its own');

// The day is published again with the SAME total but two orders moved, and the extra read
// fails: the earlier parts are kept and say nothing about the new day.
const original = (await db.query("select ledger from shopify_attribution_days where day = '2026-03-02'")).rows[0].ledger;
const moved = original.map(o => ({ ...o, net_cents: o.net_cents + (o.order_id === '1' ? 100 : o.order_id === '2' ? -100 : 0) }));
await db.query("update shopify_attribution_days set ledger = $1::jsonb, extracted_at = $2 where day = '2026-03-02'", [JSON.stringify(moved), T2]);
await as('service_role');
assert.deepEqual((await check())('day', '2026-03-02').gross, ['unavailable', null, 60600, null, 'day_changed_since_collected']);
assert.equal(await save('2026-03-02', T, partsOf(DAY2)), false, 'a read of the earlier publish cannot be saved over the new one');
assert.equal(await save('2026-03-02', T2, null, 'read_failed'), true);
at = await check();
assert.deepEqual(at('day', '2026-03-02').gross, ['unavailable', null, 60600, null, 'read_failed']);
assert.deepEqual(at('order', '1').gross, ['unavailable', null, 10000, null, 'parts_not_collected']);
const kept = (await db.query("select gross_cents, orders, ledger_extracted_at from shopify_attribution_components where day = '2026-03-02'")).rows[0];
assert.equal(Number(kept.gross_cents), 33400); assert.equal(kept.orders?.length, DAY2.length); assert.equal(kept.ledger_extracted_at.toISOString(), new Date(T).toISOString());
await as(null);
await db.query("update shopify_attribution_days set ledger = $1::jsonb, extracted_at = $2 where day = '2026-03-02'", [JSON.stringify(original), T]);
assert.equal(await frozen(), before, 'no sales figure and no published day moved');

// Who may read and write.
await as('authenticated', OTHER);
assert.equal((await db.query('select * from shopify_attribution_components')).rows.length, 0, 'another company sees none of it');
assert.ok((await db.query('select * from shopify_attribution_component_check($1, $2, $2)', [CONN, '2026-03-02'])).rows.every(r => r.shopify_cents === null && r.silo_cents === null));
await assert.rejects(db.query('delete from shopify_attribution_components'), /permission denied/);
await assert.rejects(save('2026-03-02', T, null), /permission denied/);
await assert.rejects(check('2026-01-01', '2026-03-01'), /31 days/);
await as('anon');
await assert.rejects(db.query('select * from shopify_attribution_components'), /permission denied/);
await assert.rejects(check(), /permission denied/);
await as(null);
await assert.rejects(db.query("update shopify_attribution_components set gross_cents = gross_cents + 1 where day = '2026-03-02'"), /check constraint/);

const { rows: [verdict] } = await db.query(await read('verify_v2_schema.d/shopify_attribution_components.sql'));
assert.equal(Object.values(verdict)[0], 'ok');
console.log('attribution components database: ok');
