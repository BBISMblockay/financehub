// Meta product-grain spend (20261221050000) against a REAL PostgreSQL
// (PGlite), as authenticated users -- not a mock, not the service role.
//
// What it proves:
//   1. meta_product_performance_daily is company-scoped by RLS, and the view
//      over it is security_invoker, so another company's spend is invisible
//      through BOTH.
//   2. A row Meta could not tie to a product (a collection "tile card", whose
//      product_ref is not a numeric variant id) is KEPT and still carries its
//      spend into meta_product_spend -- money is never silently dropped.
//   3. meta_product_spend rolls to the PRODUCT. Several variants of one
//      product are one row, and the lopsided per-size split Meta reports
//      cannot leak out as a per-variant number.
//   4. net_sales / units_sold are SILO's OWN sales for that product's SKUs in
//      the same window -- not Meta's claim, which is returned separately. A
//      product with spend and no sales reports 0, not null and not absent.
//   5. The window is respected at both ends, and on both halves: a day outside
//      it contributes neither spend nor sales.
//   6. A duplicated catalogue row cannot multiply a product's spend.
//
// Run:  node scripts/tests/meta-product-spend-database.test.mjs
// Needs: npm ci --prefix scripts/tests/finance-db
// Mutations (each must fail at least one assertion):
//   META_PRODUCT_DB_MUTATION=view-definer      (the view stops being security_invoker)
//   META_PRODUCT_DB_MUTATION=drop-unmatched    (rows with no variant id are discarded)
//   META_PRODUCT_DB_MUTATION=sales-ignore-window (sales are summed over all time)
//   META_PRODUCT_DB_MUTATION=catalog-plain-join  (the catalogue is no longer de-duplicated)
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { pgcrypto } from './finance-db/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js';

const mutation = process.env.META_PRODUCT_DB_MUTATION || '';
assert.ok(['', 'view-definer', 'drop-unmatched', 'sales-ignore-window', 'catalog-plain-join'].includes(mutation),
  `Unknown mutation ${mutation}`);

const db = new PGlite({ extensions: { pgcrypto } });
const root = new URL('../../', import.meta.url);
const read = (p) => readFile(new URL(p, root), 'utf8');
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const co = randomUUID(), otherCo = randomUUID();
const member = randomUUID(), outsider = randomUUID();
let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (e) { console.error(`not ok - ${name}`); throw e; }
};
async function asUser(user, fn) {
  await db.exec('set role authenticated');
  await q("select set_config('request.jwt.claim.sub', $1, false)", [user]);
  try { return await fn(); }
  finally { await db.exec('reset role'); await q("select set_config('request.jwt.claim.sub', '', false)"); }
}

await db.exec(await readFile(new URL('./seo-db-bootstrap.sql', import.meta.url), 'utf8'));

// Fixtures for the tables this migration READS but does not own. Only the
// columns it touches, with the real names and types.
await db.exec(`
  create table public.shopify_product_skus (
    id uuid primary key default gen_random_uuid(),
    company_entity_id uuid references public.entities(id),
    shop_domain text, shopify_product_id text, shopify_variant_id text,
    sku text, product_title text, variant_title text, last_seen_at timestamptz);
  alter table public.shopify_product_skus enable row level security;
  create policy sps_read on public.shopify_product_skus for select to authenticated
    using (company_entity_id = public.active_company_id());
  create table public.sales_by_day (
    id bigserial primary key,
    company_entity_id uuid references public.entities(id),
    day_date date, sku text, total_quantity_sold integer, total_net_sales numeric(12,2));
  alter table public.sales_by_day enable row level security;
  create policy sbd_read on public.sales_by_day for select to authenticated
    using (company_entity_id = public.active_company_id());
  -- products_master comes from the bootstrap; it only lacks the column this
  -- migration reads to name a category.
  alter table public.products_master add column if not exists shopify_product_id text;
`);
await db.exec(await read('supabase/migrations/20260616060000_stamp_company_entity_id_on_insert.sql'));

let sql = await read('supabase/migrations/20261221050000_meta_product_performance.sql');
const swap = (from, to) => {
  assert.ok(sql.includes(from), `mutation anchor missing: ${from.slice(0, 60)}`);
  sql = sql.replace(from, to);
};
if (mutation === 'view-definer') swap('with (security_invoker = true) as', 'as');
else if (mutation === 'drop-unmatched') {
  swap("coalesce(v.shopify_product_id, 'unmatched:' || v.product_ref) as group_key",
    'v.shopify_product_id as group_key');
  swap('where v.day_date between span.d0 and span.d1',
    'where v.day_date between span.d0 and span.d1 and v.shopify_product_id is not null');
} else if (mutation === 'sales-ignore-window') {
  swap(`      cross join span
     where d.day_date between span.d0 and span.d1
     group by 1`, '     group by 1');
} else if (mutation === 'catalog-plain-join') {
  swap('select distinct on (company_entity_id, shopify_variant_id)', 'select');
}
// Applied TWICE: a migration nobody can safely re-run is one nobody will re-run.
await db.exec(sql); await db.exec(sql);

// ── Data ────────────────────────────────────────────────────────────────────
await q('insert into public.entities(id,title) values ($1,$2),($3,$4)', [co, 'Ours', otherCo, 'Theirs']);
await q('insert into auth.users(id) values ($1),($2)', [member, outsider]);
await q('insert into public.profiles(id,active_company_id) values ($1,$2),($3,$4)',
  [member, co, outsider, otherCo]);

// One product, three sizes. Meta charges nearly all of it to the XL, which is
// the real behaviour this roll-up exists to absorb.
const sizes = [['111', 'XL', 'HOODIE-XL'], ['112', 'M', 'HOODIE-M'], ['113', 'S', 'HOODIE-S']];
for (const [vid, size, sku] of sizes) {
  await q(`insert into public.shopify_product_skus
    (company_entity_id, shop_domain, shopify_product_id, shopify_variant_id, sku, product_title, variant_title, last_seen_at)
    values ($1,'shop.myshopify.com','P1',$2,$3,'Sticks and Stones Hoodie',$4, now())`, [co, vid, sku, size]);
}
await q(`insert into public.shopify_product_skus
  (company_entity_id, shop_domain, shopify_product_id, shopify_variant_id, sku, product_title, variant_title, last_seen_at)
  values ($1,'shop.myshopify.com','P2','221','TEE-L','Gone Hittin'' T-Shirt','L', now())`, [co]);
await q(`insert into public.products_master(company_entity_id, sku, shopify_product_id, product_type)
  values ($1,'HOODIE-XL','P1','Hoodies'), ($1,'TEE-L','P2','T-Shirts')`, [co]);

const perf = async (companyId, day, ref, variantId, label, spend, convValue, campaign = 'Black Friday') =>
  q(`insert into public.meta_product_performance_daily
     (company_entity_id, day_date, campaign_id, campaign_name, product_ref, product_variant_id,
      product_label, impressions, clicks, spend, conversions, conversion_value, row_hash)
     values ($1,$2,'c1',$3,$4,$5,$6,1000,10,$7,1,$8,$9)`,
    [companyId, day, campaign, ref, variantId, label, spend, convValue, randomUUID()]);

// In window. The XL carries 89% of it, exactly as Meta reports a catalog ad.
await perf(co, '2026-12-05', '111, Sticks and Stones Hoodie', '111', 'Sticks and Stones Hoodie', 7559, 20000);
await perf(co, '2026-12-05', '112, Sticks and Stones Hoodie', '112', 'Sticks and Stones Hoodie', 447, 3000);
await perf(co, '2026-12-05', '113, Sticks and Stones Hoodie', '113', 'Sticks and Stones Hoodie', 521, 2792);
await perf(co, '2026-12-06', '221, Gone Hittin\' T-Shirt', '221', 'Gone Hittin\' T-Shirt', 1000, 4000);
// A collection tile card: no variant id to be had.
await perf(co, '2026-12-06', '83bfFLHSS61, Cyber Monday Sale: MLB Tile Card', null, 'Cyber Monday Sale: MLB Tile Card', 300, 900);
// Outside the window on each side.
await perf(co, '2026-11-01', '221, Gone Hittin\' T-Shirt', '221', 'Gone Hittin\' T-Shirt', 9999, 1);
await perf(co, '2026-12-31', '221, Gone Hittin\' T-Shirt', '221', 'Gone Hittin\' T-Shirt', 8888, 1);
// Another company's spend on the same variant ids.
await perf(otherCo, '2026-12-05', '111, Sticks and Stones Hoodie', '111', 'Sticks and Stones Hoodie', 50000, 1);

// SILO's own sales. The hoodie sold NOTHING in the window; the tee did.
await q(`insert into public.sales_by_day(company_entity_id, day_date, sku, total_quantity_sold, total_net_sales)
  values ($1,'2026-12-06','TEE-L',120,2400.00),
         ($1,'2026-12-07','TEE-L',30,600.00),
         ($1,'2026-11-01','TEE-L',999,19980.00),
         ($1,'2026-12-01','HOODIE-XL',5,100.00)`, [co]);
// The hoodie's only in-window sale is on a day the window excludes (Dec 1).

const W = ['2026-12-03', '2026-12-10'];
const spendRows = () => asUser(member, () =>
  q('select * from public.meta_product_spend($1::date,$2::date,100)', W));

await test('rolls to the product, never to a variant', async () => {
  const rows = await spendRows();
  const hoodie = rows.find(r => r.shopify_product_id === 'P1');
  assert.ok(hoodie, 'the hoodie is one row');
  assert.equal(Number(hoodie.spend), 8527, 'all three sizes add up');
  assert.equal(hoodie.variants, 3);
  // No per-size number escapes: 7559 is the XL's own spend.
  assert.ok(!rows.some(r => Number(r.spend) === 7559), 'a per-variant number must never be a row');
  assert.equal(hoodie.product_type, 'Hoodies');
});

await test('SILO sales, not Meta\'s claim, and a window at both ends', async () => {
  const rows = await spendRows();
  const hoodie = rows.find(r => r.shopify_product_id === 'P1');
  const tee = rows.find(r => r.shopify_product_id === 'P2');
  // Spend with no sales reports 0 -- present, not absent, not null.
  assert.equal(Number(hoodie.units_sold), 0);
  assert.equal(Number(hoodie.net_sales), 0);
  assert.equal(Number(hoodie.meta_conversion_value), 25792, 'Meta\'s claim travels beside it');
  assert.equal(Number(tee.units_sold), 150, 'only the two in-window days');
  assert.equal(Number(tee.net_sales), 3000);
  assert.equal(Number(tee.spend), 1000, 'the Nov and Dec 31 rows are outside the window');
});

await test('an unmatched tile card keeps its spend', async () => {
  const rows = await spendRows();
  const tile = rows.find(r => String(r.product_title || '').includes('MLB Tile Card'));
  assert.ok(tile, 'a row Meta could not tie to a product is still listed');
  assert.equal(Number(tile.spend), 300);
  assert.equal(tile.shopify_product_id, null);
  const total = rows.reduce((a, r) => a + Number(r.spend), 0);
  assert.equal(total, 9827, 'every dollar in the window is accounted for');
});

await test('another company sees none of it, through the table or the view', async () => {
  const mine = await asUser(member, () => q('select count(*)::int n from public.meta_product_performance_daily'));
  const theirs = await asUser(outsider, () => q('select count(*)::int n from public.meta_product_performance_daily'));
  assert.equal(mine[0].n, 7);
  assert.equal(theirs[0].n, 1, 'only their own row');
  const viewTheirs = await asUser(outsider, () => q('select coalesce(sum(spend),0)::numeric s from public.meta_product_performance_v'));
  assert.equal(Number(viewTheirs[0].s), 50000, 'the view shows them their own spend and no more');
  const viewMine = await asUser(member, () => q('select coalesce(sum(spend),0)::numeric s from public.meta_product_performance_v'));
  assert.equal(Number(viewMine[0].s), 28714, 'and ours shows ours');
});

await test('a duplicated catalogue row cannot multiply spend', async () => {
  await q(`insert into public.shopify_product_skus
    (company_entity_id, shop_domain, shopify_product_id, shopify_variant_id, sku, product_title, variant_title, last_seen_at)
    values ($1,'shop.myshopify.com','P1','111','HOODIE-XL','Sticks and Stones Hoodie','XL', now() - interval '1 day')`, [co]);
  const rows = await spendRows();
  const hoodie = rows.find(r => r.shopify_product_id === 'P1');
  assert.equal(Number(hoodie.spend), 8527, 'still 8527, not 16086');
});

await test('its own verify fragment passes on this schema, and notices a hole', async () => {
  // The frozen base file will never carry anything new again, so the check
  // this migration ships lives in verify_v2_schema.d and is read from there.
  const fragment = await read('supabase/verify_v2_schema.d/meta_product_performance.sql');
  const verdicts = [];
  for (const stmt of fragment.split(/;\s*\n/).map((x) => x.trim()).filter((x) => /^select/i.test(x.replace(/^--.*$/gm, '').trim()))) {
    for (const row of await q(stmt)) verdicts.push(...Object.values(row));
  }
  assert.equal(verdicts.length, 3, 'all three checks ran');
  assert.deepEqual(verdicts, ['ok', 'ok', 'ok'], verdicts.join(' | '));

  // And it must FAIL on the hole it exists to catch. A verify CASE stops at
  // the first match, so this is asserted on the worst finding, not on "not ok".
  await db.exec('alter table public.meta_product_performance_daily disable row level security');
  const [bad] = await q(fragment.split(/;\s*\n/)[0]);
  assert.match(Object.values(bad)[0], /CRITICAL: .*RLS OFF/);
  await db.exec('alter table public.meta_product_performance_daily enable row level security');
});

console.log(`\n${passed} assertions passed`);
await db.close();
