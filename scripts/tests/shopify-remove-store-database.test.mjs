// scripts/tests/shopify-remove-store-database.test.mjs
//
// Removing a Shopify store (20261215020000) on real PostgreSQL (PGlite).
//
// `Remove` on a store row in v2/integrations.html is a plain DELETE of the
// shopify_connections row. Four tables pointed at it with NO delete rule, so
// the press was refused the moment the store had imported anything, and
// nothing else on the page removes a store. The fix must let the delete
// through WITHOUT destroying what was imported -- a merchant's sales history
// is what their reports are built on, and the confirm never offered to take
// it.
//
// The migration runs verbatim, twice (the post-merge rebuild re-runs it).
//
//   B  before: the delete is refused, which is the fault being fixed
//   A  after:  the delete succeeds
//   K  kept:   every imported row survives, holding no connection
//   R  relink: connecting the store again re-links them, because the keys
//              are (shop_domain, ..., company_entity_id), never connection_id
//   I  index:  the migration BUILDS an index on connection_id for each of
//              the four, and refuses to finish if any is missing or invalid.
//              SET NULL still has to FIND the referencing rows: on production
//              shopify_order_lines is 3.09M rows / 2.7 GB with no such index,
//              and the press died on `canceling statement due to statement
//              timeout` even for a store that had imported nothing
//   E  evidence: the attribution snapshots DO go, and this pins that it is
//              the known consequence and not an accident. They are keyed
//              (connection_id, day) with no shop_domain, so there is no store
//              identity to keep them under; the page counts them and says the
//              number before the person confirms (docs/ops/bugs.md).
//
// Mutations (CI runs each and requires the suite to FAIL):
//   REMOVE_STORE_MUTATION=cascade     the import tables cascade instead
//   REMOVE_STORE_MUTATION=noaction    the migration leaves one table blocking
//   REMOVE_STORE_MUTATION=noindex     the migration stops building the
//                                     indexes; its own check must refuse
//   REMOVE_STORE_MUTATION=noindexgate the indexes AND the check both go, so
//                                     the migration applies onto a delete
//                                     that still times out
//
// Run:  (cd scripts/tests/finance-db && npm install) && node scripts/tests/shopify-remove-store-database.test.mjs
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', e?.message || e); process.exit(1); });
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.REMOVE_STORE_MUTATION || '';
assert.ok(!MUT || ['cascade', 'noaction', 'noindex', 'noindexgate'].includes(MUT), `Unknown mutation ${MUT}`);
const db = new PGlite();
let passed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (err) { console.error(`FAIL ${name}\n  ${err?.message || err}`); throw err; }
}

const CO = '00000000-0000-0000-0000-00000000000a';
const CONN = '20000000-0000-0000-0000-000000000001';
const SHOP = 'silo-dev-example.myshopify.com';

// The live shapes: connection_id nullable, no delete rule, and uniqueness on
// the shop and the company -- never on the connection.
await db.exec(`
create table shopify_connections(
  id uuid primary key, company_entity_id uuid, shop_domain text, is_active boolean default true);
create table shopify_orders(
  id uuid primary key default gen_random_uuid(), company_entity_id uuid, shop_domain text,
  order_id bigint, order_number text, total_price numeric,
  connection_id uuid references shopify_connections(id),
  unique (shop_domain, order_id, company_entity_id));
create table shopify_order_lines(
  id uuid primary key default gen_random_uuid(), company_entity_id uuid, shop_domain text,
  order_id bigint, line_item_id bigint,
  connection_id uuid references shopify_connections(id),
  unique (shop_domain, order_id, line_item_id, company_entity_id));
create table shopify_draft_orders(
  id uuid primary key default gen_random_uuid(), company_entity_id uuid, shop_domain text,
  draft_order_id bigint,
  connection_id uuid references shopify_connections(id),
  unique (shop_domain, draft_order_id, company_entity_id));
create table shopify_payouts(
  id uuid primary key default gen_random_uuid(), company_entity_id uuid, payout_id bigint,
  connection_id uuid references shopify_connections(id),
  unique (payout_id, company_entity_id));
-- The live shapes, including the key that makes them unkeepable: both are
-- primary-keyed on connection_id, and neither carries shop_domain.
create table shopify_attribution_days(
  company_entity_id uuid not null,
  connection_id uuid not null references shopify_connections(id) on delete cascade,
  day date not null, net_cents bigint not null,
  primary key (connection_id, day));
create table shopify_attribution_orders(
  company_entity_id uuid not null,
  connection_id uuid not null references shopify_connections(id) on delete cascade,
  order_id text not null, evidence jsonb not null,
  primary key (connection_id, order_id));
`);

async function seed() {
  await db.exec(`
    delete from shopify_order_lines; delete from shopify_orders;
    delete from shopify_draft_orders; delete from shopify_payouts;
    delete from shopify_attribution_days; delete from shopify_attribution_orders;
    delete from shopify_connections;
    insert into shopify_connections(id, company_entity_id, shop_domain)
      values ('${CONN}', '${CO}', '${SHOP}');
    insert into shopify_orders(company_entity_id, shop_domain, order_id, order_number, total_price, connection_id)
      values ('${CO}', '${SHOP}', 1001, '#1001', 1399.90, '${CONN}'),
             ('${CO}', '${SHOP}', 1002, '#1002', 885.95, '${CONN}'),
             ('${CO}', '${SHOP}', 1003, '#1003', 74.90, '${CONN}');
    insert into shopify_order_lines(company_entity_id, shop_domain, order_id, line_item_id, connection_id)
      values ('${CO}', '${SHOP}', 1001, 9001, '${CONN}');
    insert into shopify_draft_orders(company_entity_id, shop_domain, draft_order_id, connection_id)
      values ('${CO}', '${SHOP}', 7001, '${CONN}');
    insert into shopify_payouts(company_entity_id, payout_id, connection_id)
      values ('${CO}', 5001, '${CONN}');
    insert into shopify_attribution_days(company_entity_id, connection_id, day, net_cents)
      values ('${CO}', '${CONN}', date '2026-12-01', 139990),
             ('${CO}', '${CONN}', date '2026-12-02', 88595);
    insert into shopify_attribution_orders(company_entity_id, connection_id, order_id, evidence)
      values ('${CO}', '${CONN}', '1001', '{}'::jsonb);
  `);
}
const one = async (sql) => (await db.query(sql)).rows[0];

await seed();

// ── B: the fault itself. A store that has imported anything cannot be removed.
await check('before the migration, Remove is refused by the store\'s own orders', async () => {
  await assert.rejects(
    () => db.query(`delete from shopify_connections where id = '${CONN}'`),
    (err) => /foreign key/i.test(err?.message || ''),
    'a store with imported orders should be undeletable before the fix -- that is the bug',
  );
});

let sql = await readFile(
  new URL('../../supabase/migrations/20261215020000_shopify_remove_store_keeps_history.sql', import.meta.url), 'utf8');
if (MUT === 'noindex' || MUT === 'noindexgate') {
  const from = "    execute format('create index if not exists %I on public.%I (connection_id)',";
  assert.ok(sql.includes(from), `mutation ${MUT}: pattern missing`);
  sql = sql.replace(from, "    execute format('select 1 where %L is null and %L is null',");
}
if (MUT === 'noindexgate') {
  const from = "  if cardinality(missing) > 0 then";
  assert.ok(sql.includes(from), `mutation ${MUT}: pattern missing`);
  sql = sql.replace(from, "  if false then");
}

if (MUT === 'cascade') {
  const from = "on delete set null not valid',";
  assert.ok(sql.includes(from), `mutation ${MUT}: pattern missing`);
  sql = sql.replace(from, "on delete cascade not valid',");
}
if (MUT === 'noaction') {
  // Only the LAST list, the one that swaps the constraints. The first two are
  // the index build and the index check, and dropping a table from either of
  // those would be a different fault with its own mutation above.
  const from = "'shopify_orders', 'shopify_order_lines', 'shopify_draft_orders', 'shopify_payouts'";
  assert.equal(sql.split(from).length - 1, 3, `mutation ${MUT}: pattern missing`);
  const at = sql.lastIndexOf(from);
  sql = sql.slice(0, at) + "'shopify_order_lines', 'shopify_draft_orders', 'shopify_payouts'" + sql.slice(at + from.length);
}
// Twice: the post-merge rebuild replays every migration.
await db.exec(sql);
await db.exec(sql);

// ── I: the migration left every one of the four indexed on connection_id.
// Without this the delete still has to scan 2.7 GB to find what it is about
// to unlink, which is how the press timed out on a store holding nothing.
await check('the migration indexes connection_id on all four import tables', async () => {
  for (const t of ['shopify_orders', 'shopify_order_lines', 'shopify_draft_orders', 'shopify_payouts']) {
    const r = await one(`select count(*)::int as n from pg_index i
       where i.indrelid = '${t}'::regclass
         and i.indisvalid
         and i.indkey[0] = (select attnum from pg_attribute
                             where attrelid = '${t}'::regclass and attname = 'connection_id')`);
    assert.equal(r.n, 1, `${t} has no valid index leading on connection_id -- Remove would still time out`);
  }
});

// ── A: the press now goes through.
await check('after the migration, Remove goes through', async () => {
  await db.query(`delete from shopify_connections where id = '${CONN}'`);
  const left = await one('select count(*)::int as n from shopify_connections');
  assert.equal(left.n, 0, 'the connection should be gone');
});

// ── K: and takes none of the imported data with it.
await check('every imported row survives, holding no connection', async () => {
  const o = await one('select count(*)::int as n, count(connection_id)::int as linked from shopify_orders');
  assert.equal(o.n, 3, `the three imported orders must still be there, found ${o.n}`);
  assert.equal(o.linked, 0, 'and must point at no connection');
  for (const t of ['shopify_order_lines', 'shopify_draft_orders', 'shopify_payouts']) {
    const r = await one(`select count(*)::int as n, count(connection_id)::int as linked from ${t}`);
    assert.equal(r.n, 1, `${t} lost its row -- a merchant's history is not the connection's to take`);
    assert.equal(r.linked, 0, `${t} still points at a connection that is gone`);
  }
});

await check('the money is intact, not just the row count', async () => {
  const r = await one('select sum(total_price)::numeric as total from shopify_orders');
  assert.equal(Number(r.total), 2360.75, 'the sales total must be unchanged by removing the store');
});

// ── E: the attribution snapshots go, and that is the known price of the press.
await check('the attribution snapshots go with the store, as the confirm says they will', async () => {
  const d = await one('select count(*)::int as n from shopify_attribution_days');
  const o = await one('select count(*)::int as n from shopify_attribution_orders');
  assert.equal(d.n, 0, 'attribution days are keyed on the connection, so they cannot outlive it');
  assert.equal(o.n, 0, 'nor can the per-order evidence');
  // The reason, pinned: if either ever gains a store identity of its own, this
  // assertion is what sends somebody back to make them survive instead.
  const cols = (await db.query(`select column_name from information_schema.columns
     where table_name = 'shopify_attribution_days'`)).rows.map((r) => r.column_name);
  assert.ok(!cols.includes('shop_domain'),
    'shopify_attribution_days has gained a store identity -- it can be kept now, so keep it');
});

// ── R: connecting the same store again re-links what is already there.
await check('connecting the store again re-links the rows it already had', async () => {
  const again = '20000000-0000-0000-0000-000000000002';
  await db.exec(`
    insert into shopify_connections(id, company_entity_id, shop_domain)
      values ('${again}', '${CO}', '${SHOP}');
    insert into shopify_orders(company_entity_id, shop_domain, order_id, order_number, total_price, connection_id)
      values ('${CO}', '${SHOP}', 1001, '#1001', 1399.90, '${again}')
      on conflict (shop_domain, order_id, company_entity_id)
      do update set connection_id = excluded.connection_id;
  `);
  const o = await one('select count(*)::int as n from shopify_orders');
  assert.equal(o.n, 3, 'a re-import must update the same row, not make a second one');
  const linked = await one(`select connection_id from shopify_orders where order_id = 1001`);
  assert.equal(linked.connection_id, again, 'and the row is linked to the new connection');
});

console.log(`\n${passed}/${passed} passed`);
