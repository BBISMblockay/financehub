// The Attribution product filter's real SQL, run against real tables in a real
// PostgreSQL (PGlite), because the thing that was wrong with it was not a shape
// a regex could see.
//
// Blake, 2026-12-15, screenshot of the live page: "lots of this" --
// "canceling statement due to statement timeout -- showing the full period" on
// Category = T-Shirt. The control was filled from products_master, which on his
// store says "T-Shirt"; every one of the 345,549 order lines that sells one says
// "T-Shirts". So the filter could not match, and it spent 2.5s warm (over the 8s
// timeout cold) finding that out. The guard that catches that class of fault is
// not "the query mentions the right table" but "the list the control offers and
// the values the match reads are the SAME values".
//
// Speed cannot be measured here -- PGlite has neither production's rows nor its
// plans -- so the costs are measured on production and recorded in the migration.
// What is proved here: the list comes from the lines (and a catalogue-only
// spelling never reaches it), every offered value matches at least its own
// orders, the category and title shapes select exactly the right orders, titles
// line up with their ids, the sample cap drops titles without dropping ids, and
// the verify fragment notices a missing index.
//
// Run:  npm ci --prefix scripts/tests/finance-db && node scripts/tests/silo-attribution-product-scope-database.test.mjs
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', e?.message || e); process.exit(1); });
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import {
  matchingOrdersQuery, productTypesQuery, loadProductMatches, sanitizeCategory, MAX_SAMPLE_TITLES,
} from '../../v2/silo-attribution-product-scope.js';

const MIGRATION = readFileSync('supabase/migrations/20261215190000_order_lines_product_type_index.sql', 'utf8');
// 20261215220000 replaces that index with the same keys plus `title` as an INCLUDE column, so
// the title can be checked inside the one index-only scan instead of once per matched order.
const MIGRATION_TITLE = readFileSync('supabase/migrations/20261215220000_order_lines_title_in_index.sql', 'utf8');
const VERIFY = readFileSync('supabase/verify_v2_schema.d/order_lines_product_type_index.sql', 'utf8');
const CO = '00000000-0000-4000-a000-000000000001';
const STORE = '00000000-0000-4000-a000-000000000002';
const OTHER_STORE = '00000000-0000-4000-a000-000000000003';
const PERIOD = { start: '2026-12-01', end: '2026-12-03' };

let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };

const db = new PGlite();
const q = async (sql) => (await db.query(sql)).rows;

await db.exec(`
  create table shopify_attribution_days(
    company_entity_id uuid, connection_id uuid, day date, ledger jsonb,
    primary key (connection_id, day, company_entity_id));
  create table shopify_order_lines(
    id bigserial primary key, company_entity_id uuid, connection_id uuid,
    order_id text, title text, product_type text);
  create table products_master(company_entity_id uuid, product_type text);
`);
await db.exec(MIGRATION);
await db.exec(MIGRATION_TITLE);

// Three days, two orders each. Order 6 is on a day OUTSIDE the period.
const ledger = (ids) => `'${JSON.stringify(ids.map((id) => ({ order_id: String(id), net_cents: 100, total_cents: 100 })))}'::jsonb`;
await db.exec(`
  insert into shopify_attribution_days values
    ('${CO}','${STORE}','2026-12-01',${ledger([1, 2])}),
    ('${CO}','${STORE}','2026-12-02',${ledger([3, 4])}),
    ('${CO}','${STORE}','2026-12-03',${ledger([5])}),
    ('${CO}','${STORE}','2026-12-09',${ledger([6])}),
    ('${CO}','${OTHER_STORE}','2026-12-01',${ledger([7])});
  insert into shopify_order_lines(company_entity_id, connection_id, order_id, title, product_type) values
    ('${CO}','${STORE}','1','Dugout Tee','T-Shirts'),
    -- Sorts BEFORE the matching line on purpose: a sample title taken from any line of the
    -- order, rather than from a line the filter matched, names this one.
    ('${CO}','${STORE}','1','Away Cap','Cap'),
    ('${CO}','${STORE}','2','Bullpen Cap','Cap'),
    ('${CO}','${STORE}','3','Dugout Tee','T-Shirts'),
    ('${CO}','${STORE}','4','Warmup Hoodie','Sweatshirt'),
    ('${CO}','${STORE}','5','Road Tee','T-Shirts'),
    ('${CO}','${STORE}','6','Dugout Tee','T-Shirts'),
    ('${CO}','${OTHER_STORE}','7','Away Jersey','Jersey'),
    ('${CO}','${STORE}','2',' ',' '),
    -- A padded type: sanitizeCategory() would hand back 'Jersey', which this row would not
    -- match, so it must never be offered as an option.
    ('${CO}','${STORE}','4','Home Jersey','Jersey '),
    -- trim() strips more than btrim() does: a tab, a no-break space, a BOM. Each of these
    -- comes back from the control trimmed and matches nothing, so none may be offered.
    ('${CO}','${STORE}','4','Tab Poster', E'Poster\t'),
    ('${CO}','${STORE}','4','Nbsp Sticker', E'Sticker\u00A0'),
    ('${CO}','${STORE}','4','Bom Bat', E'\uFEFFBat');
  -- The catalogue disagrees with the lines, exactly as production does.
  insert into products_master values ('${CO}','T-Shirt'), ('${CO}','Bandana'), ('${CO}','Cap');
`);

const one = async (sql) => (await q(sql))[0];

await test('the category list is the store\'s own line types, never the catalogue\'s wording', async () => {
  const types = (await q(productTypesQuery(CO, STORE))).map((r) => r.product_type);
  assert.deepEqual(types, ['Cap', 'Sweatshirt', 'T-Shirts']);
  // 'Jersey ' is on a line of this store and is NOT offered: the control would hand back
  // 'Jersey', and the match compares the stored value. 'Sweatshirt', which sorts after it,
  // proves the walk stepped THROUGH it rather than stopping there.
  assert.ok(!types.some((t) => t !== sanitizeCategory(t)), 'an option the match cannot reproduce was offered');
  // And the walk still reached everything AFTER them: 'T-Shirts' sorts past 'Sticker\u00A0'.
  assert.ok(types.includes('T-Shirts'));
  // The two spellings the live page confused. "T-Shirt" is in products_master and on no line;
  // offering it is what made the filter empty by construction.
  assert.ok(!types.includes('T-Shirt'), 'a catalogue-only spelling reached the control');
  assert.ok(!types.includes('Bandana'), 'a type no order line carries reached the control');
  // A blank type is walked over, not offered.
  assert.ok(!types.includes(' '));
});

await test('every offered category matches at least the orders it was read from', async () => {
  const types = (await q(productTypesQuery(CO, STORE))).map((r) => r.product_type);
  for (const category of types) {
    const row = await one(matchingOrdersQuery(CO, STORE, { ...PERIOD, category }));
    assert.ok(Number(row.matched_orders) > 0, `the control offers ${category} and the match finds none`);
  }
});

await test('the category list is per store, at every step of the walk', async () => {
  const other = (await q(productTypesQuery(CO, OTHER_STORE))).map((r) => r.product_type);
  // Not 'Cap', 'Sweatshirt' or 'T-Shirts', which belong to the other store. Both the walk's
  // first probe and each step after it carry the store, or the list leaks across stores from
  // wherever the unscoped one happened to start.
  assert.deepEqual(other, ['Jersey']);
});

await test('a category match is the period\'s orders that hold that type, and nothing else', async () => {
  const row = await one(matchingOrdersQuery(CO, STORE, { ...PERIOD, category: 'T-Shirts' }));
  // Order 6 holds one and is outside the period; order 7 is another store's.
  assert.deepEqual(row.order_ids, ['1', '3', '5']);
  assert.equal(Number(row.matched_orders), 3);
  assert.equal(row.too_wide, false);
  // Nothing on this path gates on the range, so the range is not measured: period_orders is
  // null rather than a 212ms read of a number nothing can display (review cycle 1).
  assert.equal(row.period_orders, null);
  // The sample title is a line that MATCHED, never just any line of that order: order 1 also
  // holds a Cap, and the Product column must not name it.
  assert.deepEqual(row.titles, ['Dugout Tee', 'Dugout Tee', 'Road Tee']);
});

await test('a title match is unchanged, and still bounded by the range', async () => {
  const row = await one(matchingOrdersQuery(CO, STORE, { ...PERIOD, title: 'tee' }));
  assert.deepEqual(row.order_ids, ['1', '3', '5']);
  assert.equal(row.too_wide, false);
  assert.deepEqual(row.titles, ['Dugout Tee', 'Dugout Tee', 'Road Tee']);
  const cap = await one(matchingOrdersQuery(CO, STORE, { ...PERIOD, title: 'cap' }));
  assert.deepEqual(cap.order_ids, ['1', '2']);
});

await test('title and category together keep only the orders that satisfy both', async () => {
  const row = await one(matchingOrdersQuery(CO, STORE, { ...PERIOD, title: 'Dugout', category: 'T-Shirts' }));
  assert.deepEqual(row.order_ids, ['1', '3']);
  assert.deepEqual(row.titles, ['Dugout Tee', 'Dugout Tee']);
  // A title that only a DIFFERENT category's line carries must not pass the category filter.
  const none = await one(matchingOrdersQuery(CO, STORE, { ...PERIOD, title: 'Cap', category: 'T-Shirts' }));
  assert.equal(Number(none.matched_orders), 0);
  assert.deepEqual(none.order_ids, null);
});

await test('a filter that matches nothing says so, and is not read as "too many"', async () => {
  const row = await one(matchingOrdersQuery(CO, STORE, { ...PERIOD, category: 'T-Shirt' }));
  assert.equal(Number(row.matched_orders), 0);
  assert.equal(row.period_orders, null);
  // array_agg over no rows is SQL NULL, not an empty array -- the SAME shape as an answer too
  // big to carry. Reading the absence instead of the count told somebody whose category
  // matched nothing to "narrow the search" (review cycle 1).
  assert.equal(row.order_ids, null);
  const stub = { rpc: async () => ({ data: [row], error: null }) };
  const result = await loadProductMatches(stub, CO, STORE, PERIOD, { category: 'T-Shirt' });
  assert.equal(result.tooMany, undefined, 'an empty match is not a refusal');
  assert.equal(result.active, true, 'and the report is scoped to it, not left unfiltered');
  assert.equal(result.orderIds.size, 0);
});

await test('a category with a title is no longer bounded by the range', async () => {
  // The gate existed for the per-order title probe. With `title` in the index the scan is
  // bounded by the CATEGORY, not the period, so a long range is served rather than refused --
  // Blake, 2026-12-15: "timeouts, if you do product title plus category combo".
  const wide = matchingOrdersQuery(CO, STORE, { start: '2020-01-01', end: '2026-12-31', title: 'Tee', category: 'T-Shirts' });
  const row = await one(wide);
  assert.equal(row.too_wide, false);
  assert.equal(row.period_orders, null, 'nothing gates on the range, so the range is not measured');
  // Order 6 sits outside PERIOD and inside this one, so the wider range really is wider.
  assert.deepEqual(row.order_ids, ['1', '3', '5', '6']);
});

await test('past the sample cap the ids still come back and the titles do not', async () => {
  const day = '2026-12-05';
  const many = Array.from({ length: MAX_SAMPLE_TITLES + 20 }, (_, i) => 1000 + i);
  await db.exec(`insert into shopify_attribution_days values ('${CO}','${STORE}','${day}',${ledger(many)});`);
  await db.exec(`insert into shopify_order_lines(company_entity_id, connection_id, order_id, title, product_type)
    select '${CO}','${STORE}', g::text, 'Bulk Tee', 'Bulk' from generate_series(1000, ${1000 + MAX_SAMPLE_TITLES + 19}) g;`);
  const row = await one(matchingOrdersQuery(CO, STORE, { start: day, end: day, category: 'Bulk' }));
  assert.equal(Number(row.matched_orders), MAX_SAMPLE_TITLES + 20);
  assert.equal(row.order_ids.length, MAX_SAMPLE_TITLES + 20);
  assert.equal(row.titles, null, 'titles are read past the cap that exists to stop reading them');
});

const IDX = 'shopify_order_lines_co_conn_type_order_title_idx';
const KEYS = '(company_entity_id, connection_id, product_type, order_id)';

await test('the verify fragment notices the index, and notices it missing', async () => {
  assert.equal((await one(VERIFY)).shopify_order_lines_product_type_index, 'ok');
  await db.exec(`drop index ${IDX};`);
  assert.match((await one(VERIFY)).shopify_order_lines_product_type_index, /^MISSING: /);
  await db.exec(`create index ${IDX} on public.shopify_order_lines ${KEYS} include (title);`);
  assert.equal((await one(VERIFY)).shopify_order_lines_product_type_index, 'ok');
  // The column order IS the check: order_id anywhere but last stops both reads being index-only.
  await db.exec(`drop index ${IDX};`);
  await db.exec(`create index ${IDX} on public.shopify_order_lines (company_entity_id, connection_id, order_id, product_type) include (title);`);
  assert.match((await one(VERIFY)).shopify_order_lines_product_type_index, /^BROKEN: /);
  // And `title` left out of the index is the fault this migration exists to fix: the filter
  // would go back to the table once per order the category left.
  await db.exec(`drop index ${IDX};`);
  await db.exec(`create index ${IDX} on public.shopify_order_lines ${KEYS};`);
  assert.match((await one(VERIFY)).shopify_order_lines_product_type_index, /^BROKEN: /);
  await db.exec(`drop index ${IDX};`);
  await db.exec(`create index ${IDX} on public.shopify_order_lines ${KEYS} include (title);`);
  // The superseded index coming back means the page pays for a second index on every synced
  // line, and that one answers nothing this one does not.
  await db.exec('create index shopify_order_lines_co_conn_type_order_idx on public.shopify_order_lines ' + KEYS + ';');
  assert.match((await one(VERIFY)).shopify_order_lines_product_type_index, /^BROKEN: /);
  await db.exec('drop index shopify_order_lines_co_conn_type_order_idx;');
  assert.equal((await one(VERIFY)).shopify_order_lines_product_type_index, 'ok');
});

await test('re-applying them in version order lands on the newest declared state', async () => {
  await db.exec(MIGRATION);
  await db.exec(MIGRATION_TITLE);
  await db.exec(MIGRATION);
  await db.exec(MIGRATION_TITLE);
  // MIGRATION recreates the index MIGRATION_TITLE drops, so the end state has to be the one
  // the newest migration declares -- run them in version order, which is what the applier does.
  assert.equal((await one(VERIFY)).shopify_order_lines_product_type_index, 'ok');
});

await test('re-applying the older migration ALONE is the one state verify calls broken', async () => {
  // auto-apply-migrations.yml names a file in its job summary when an apply fails, so somebody
  // re-running 20261215190000 by itself is the realistic recovery mistake: it brings the
  // superseded index back beside the new one. Verify says so by name, and re-applying the
  // newer file -- which is what the header tells them to do -- is the whole fix.
  await db.exec(MIGRATION);
  assert.match((await one(VERIFY)).shopify_order_lines_product_type_index, /^BROKEN: /);
  await db.exec(MIGRATION_TITLE);
  assert.equal((await one(VERIFY)).shopify_order_lines_product_type_index, 'ok');
});

console.log(`\nAttribution product scope (database): ${passed} checks passed`);
