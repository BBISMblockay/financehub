// Ad spend at product grain for EVERY platform (20261222000000, which
// supersedes Meta's own 20261221050000) against a REAL PostgreSQL (PGlite), as
// authenticated users -- not a mock, not the service role.
//
// What it proves:
//   1. ad_product_performance_daily is company-scoped by RLS, and both views
//      over it are security_invoker, so another company's spend is invisible
//      through the table, the shared view and Meta's kept view alike.
//   2. Yesterday's Meta rows are CARRIED ACROSS, not lost: the migration copies
//      meta_product_performance_daily before it drops it, and re-applying it
//      over an already-migrated database copies nothing and loses nothing.
//   3. Google's own id shape resolves to a product through product_id, with no
//      variant in the catalogue at all -- the route Meta does not have.
//   4. A feed item no platform could tie to a product (a Meta collection tile
//      card, a bare Google item id) is KEPT and still carries its spend into
//      ad_product_spend -- money is never silently dropped.
//   5. ad_product_spend rolls to the PRODUCT and splits spend BY PLATFORM.
//      Several variants of one product are one row; the lopsided per-size split
//      both platforms report cannot leak out as a per-variant number; and the
//      two platforms' spend never lands in one undifferentiated number.
//   6. net_sales / units_sold are SILO's OWN sales for that product's SKUs in
//      the same window -- not either platform's claim, which is returned per
//      platform and never summed. Spend with no sales reports 0, not null and
//      not absent.
//   7. The window is respected at both ends, and on both halves.
//   8. A duplicated catalogue row cannot multiply a product's spend.
//   9. An unmatched feed item is identified by platform, ACCOUNT and the
//      platform's own id: two connected accounts can use the same bare id for
//      different products.
//  10. There is no combined claim column. Impressions and clicks add across
//      platforms; a claim does not, so it is returned per platform only.
//
// Run:  node scripts/tests/ad-product-spend-database.test.mjs
// Needs: npm ci --prefix scripts/tests/finance-db
// Mutations (each must fail at least one assertion):
//   AD_PRODUCT_DB_MUTATION=view-definer        (the shared view stops being security_invoker)
//   AD_PRODUCT_DB_MUTATION=drop-unmatched      (feed items with no product are discarded)
//   AD_PRODUCT_DB_MUTATION=sales-ignore-window (sales are summed over all time)
//   AD_PRODUCT_DB_MUTATION=catalog-plain-join  (the catalogue is no longer de-duplicated)
//   AD_PRODUCT_DB_MUTATION=platform-blind      (platform_spend stops splitting by platform)
//   AD_PRODUCT_DB_MUTATION=skip-meta-copy      (the drop happens without the copy)
//   AD_PRODUCT_DB_MUTATION=ignore-product-id   (Google's product id is not used to resolve)
//   AD_PRODUCT_DB_MUTATION=unmatched-id-only   (unmatched rows group on the id alone)
//   AD_PRODUCT_DB_MUTATION=combined-claim      (a summed cross-platform claim comes back)
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { pgcrypto } from './finance-db/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js';

const MUTATIONS = ['', 'view-definer', 'drop-unmatched', 'sales-ignore-window',
  'catalog-plain-join', 'platform-blind', 'skip-meta-copy', 'ignore-product-id',
  'unmatched-id-only', 'combined-claim'];
const mutation = process.env.AD_PRODUCT_DB_MUTATION || '';
assert.ok(MUTATIONS.includes(mutation), `Unknown mutation ${mutation}`);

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

// ── Yesterday's Meta table, with rows in it ─────────────────────────────────
// The copy is the whole point of this migration's DO block, so the test has to
// arrive at it the way production did: Meta's migration applied, rows written,
// THEN the shared table.
const metaSql = await read('supabase/migrations/20261221050000_meta_product_performance.sql');
await db.exec(metaSql);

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
// A product whose ONLY catalogue row carries a variant id Google never names:
// it can be reached through product_id and no other way, which is the route
// Google has and Meta does not.
await q(`insert into public.shopify_product_skus
  (company_entity_id, shop_domain, shopify_product_id, shopify_variant_id, sku, product_title, variant_title, last_seen_at)
  values ($1,'shop.myshopify.com','P3','999999','CAP-OS','Jackie Robinson Cap','One Size', now())`, [co]);
await q(`insert into public.products_master(company_entity_id, sku, shopify_product_id, product_type)
  values ($1,'HOODIE-XL','P1','Hoodies'), ($1,'TEE-L','P2','T-Shirts')`, [co]);

const metaPerf = async (companyId, day, ref, variantId, label, spend, convValue, campaign = 'Black Friday') =>
  q(`insert into public.meta_product_performance_daily
     (company_entity_id, day_date, campaign_id, campaign_name, product_ref, product_variant_id,
      product_label, impressions, clicks, spend, conversions, conversion_value, row_hash)
     values ($1,$2,'c1',$3,$4,$5,$6,1000,10,$7,1,$8,$9)`,
    [companyId, day, campaign, ref, variantId, label, spend, convValue, randomUUID()]);

// In window. The XL carries 89% of it, exactly as Meta reports a catalog ad.
await metaPerf(co, '2026-12-05', '111, Sticks and Stones Hoodie', '111', 'Sticks and Stones Hoodie', 7559, 20000);
await metaPerf(co, '2026-12-05', '112, Sticks and Stones Hoodie', '112', 'Sticks and Stones Hoodie', 447, 3000);
await metaPerf(co, '2026-12-05', '113, Sticks and Stones Hoodie', '113', 'Sticks and Stones Hoodie', 521, 2792);
await metaPerf(co, '2026-12-06', '221, Gone Hittin\' T-Shirt', '221', 'Gone Hittin\' T-Shirt', 1000, 4000);
// A collection tile card: no variant id to be had.
await metaPerf(co, '2026-12-06', '83bfFLHSS61, Cyber Monday Sale: MLB Tile Card', null, 'Cyber Monday Sale: MLB Tile Card', 300, 900);
// Outside the window on each side.
await metaPerf(co, '2026-11-01', '221, Gone Hittin\' T-Shirt', '221', 'Gone Hittin\' T-Shirt', 9999, 1);
await metaPerf(co, '2026-12-31', '221, Gone Hittin\' T-Shirt', '221', 'Gone Hittin\' T-Shirt', 8888, 1);
// Another company's spend on the same variant ids.
await metaPerf(otherCo, '2026-12-05', '111, Sticks and Stones Hoodie', '111', 'Sticks and Stones Hoodie', 50000, 1);

const metaRowCount = Number((await q('select count(*)::int n from public.meta_product_performance_daily'))[0].n);
assert.equal(metaRowCount, 8, 'the fixture seeded Meta\'s table before the migration under test');

// ── The migration under test ───────────────────────────────────────────────
let sql = await read('supabase/migrations/20261222000000_ad_product_performance.sql');
const swap = (from, to) => {
  assert.ok(sql.includes(from), `mutation anchor missing: ${from.slice(0, 60)}`);
  sql = sql.replace(from, to);
};
if (mutation === 'view-definer') swap('create view public.ad_product_performance_v\nwith (security_invoker = true) as', 'create view public.ad_product_performance_v as');
else if (mutation === 'drop-unmatched') {
  swap(`      coalesce(
        v.shopify_product_id,
        'unmatched:' || v.platform || ':' || coalesce(v.account_id, '-') || ':' || v.product_ref
      ) as group_key,`, '      v.shopify_product_id as group_key,');
  swap('where v.day_date between span.d0 and span.d1',
    'where v.day_date between span.d0 and span.d1 and v.shopify_product_id is not null');
} else if (mutation === 'sales-ignore-window') {
  swap(`      cross join span
     where d.day_date between span.d0 and span.d1
     group by 1`, '     group by 1');
} else if (mutation === 'catalog-plain-join') {
  swap('select distinct on (company_entity_id, shopify_variant_id)', 'select');
} else if (mutation === 'platform-blind') {
  // One bucket for every platform: the number is still right, the split is gone.
  swap("jsonb_object_agg(r.platform, r.spend) as platform_spend",
    "jsonb_object_agg('all', r.spend) as platform_spend");
} else if (mutation === 'skip-meta-copy') {
  swap(`    from public.meta_product_performance_daily m
    on conflict (row_hash) do nothing;`,
  `    from public.meta_product_performance_daily m
    where false
    on conflict (row_hash) do nothing;`);
} else if (mutation === 'unmatched-id-only') {
  swap(`        'unmatched:' || v.platform || ':' || coalesce(v.account_id, '-') || ':' || v.product_ref`,
    `        'unmatched:' || v.product_ref`);
} else if (mutation === 'combined-claim') {
  // The column this RPC deliberately does not have, put back.
  swap('  platform_claimed jsonb,\n  units_sold bigint,', '  claimed_value numeric,\n  platform_claimed jsonb,\n  units_sold bigint,');
  swap('      sum(r.clicks) as clicks\n    from rows_in r', '      sum(r.clicks) as clicks,\n      sum(r.conversion_value) as claimed_value\n    from rows_in r');
  swap('    t.clicks,\n    coalesce(bp.platform_claimed', '    t.clicks,\n    t.claimed_value,\n    coalesce(bp.platform_claimed');
} else if (mutation === 'ignore-product-id') {
  swap('coalesce(pp.shopify_product_id, s.shopify_product_id) as shopify_product_id,',
    's.shopify_product_id as shopify_product_id,');
}
await db.exec(sql);

// Google's rows arrive after the migration, as the sync writes them.
const adPerf = async (companyId, platform, day, ref, productId, variantId, label, spend, convValue, campaign) =>
  q(`insert into public.ad_product_performance_daily
     (company_entity_id, platform, account_id, day_date, campaign_id, campaign_name, product_ref,
      product_id, product_variant_id, product_label, impressions, clicks, spend,
      conversions, conversion_value, row_hash)
     values ($1,$2,'acct-1',$3,'g1',$4,$5,$6,$7,$8,500,5,$9,2,$10,$11)`,
    [companyId, platform, day, campaign, ref, productId, variantId, label, spend, convValue, randomUUID()]);

// Shopping and Performance Max both buy the hoodie; the cap is reachable only
// through its product id.
await adPerf(co, 'google_ads', '2026-12-05', 'shopify_us_P1_111', 'P1', '111', 'Sticks and Stones Hoodie', 200, 1800, 'Shopping - All');
await adPerf(co, 'google_ads', '2026-12-06', 'shopify_us_P1_112', 'P1', '112', 'Sticks and Stones Hoodie', 111.40, 400, 'PMax - Core');
await adPerf(co, 'google_ads', '2026-12-06', 'shopify_us_P3_42', 'P3', '42', 'Jackie Robinson Cap', 640, 2500, 'Shopping - All');
// A bare feed item id that matches nothing, with Google's own label kept.
await adPerf(co, 'google_ads', '2026-12-06', '7849302847560192', null, null, 'Hate To Lose Tee', 75, 120, 'Shopping - All');
// THE SAME bare id, in a SECOND connected account of the same workspace, on a
// different product. Merchant Center ids are per account, so this is a
// different thing with the same name.
await q(`insert into public.ad_product_performance_daily
   (company_entity_id, platform, account_id, day_date, campaign_id, campaign_name,
    product_ref, product_label, impressions, clicks, spend, conversions, conversion_value, row_hash)
   values ($1,'google_ads','acct-2','2026-12-06','g9','Shopping - Second Store',
           '7849302847560192','Second Store Cap',100,2,180,0,0,$2)`, [co, randomUUID()]);
// Outside the window.
await adPerf(co, 'google_ads', '2026-11-01', 'shopify_us_P1_111', 'P1', '111', 'Sticks and Stones Hoodie', 4321, 1, 'Shopping - All');
// Another company, same ids.
await adPerf(otherCo, 'google_ads', '2026-12-05', 'shopify_us_P1_111', 'P1', '111', 'Sticks and Stones Hoodie', 31000, 1, 'Shopping - All');

// SILO's own sales. The hoodie sold NOTHING in the window; the tee did.
await q(`insert into public.sales_by_day(company_entity_id, day_date, sku, total_quantity_sold, total_net_sales)
  values ($1,'2026-12-06','TEE-L',120,2400.00),
         ($1,'2026-12-07','TEE-L',30,600.00),
         ($1,'2026-11-01','TEE-L',999,19980.00),
         ($1,'2026-12-01','HOODIE-XL',5,100.00),
         ($1,'2026-12-05','CAP-OS',40,800.00)`, [co]);
// The hoodie's only in-window sale is on a day the window excludes (Dec 1).

const W = ['2026-12-03', '2026-12-10'];
const spendRows = () => asUser(member, () =>
  q('select * from public.ad_product_spend($1::date,$2::date,100)', W));
const plat = (row, key) => Number((row.platform_spend || {})[key] ?? NaN);

await test('Meta\'s rows were carried across, with their platform named', async () => {
  const [row] = await q(`select count(*)::int n, coalesce(sum(spend),0)::numeric s
    from public.ad_product_performance_daily where platform = 'meta_ads'`);
  assert.equal(row.n, 8, 'every Meta row survived the move');
  assert.equal(Number(row.s), 78714, 'and so did every dollar on them');
  assert.equal(await q("select to_regclass('public.meta_product_performance_daily') t")
    .then(r => r[0].t), null, 'the old table is gone, so nothing can write to it by accident');
});

await test('re-applying it copies nothing and loses nothing', async () => {
  // apply_all_post_merge re-runs every migration in order, so the pair has to
  // survive a second pass: Meta's recreates an EMPTY table, and this one must
  // not treat that as a reason to lose what it already carried across.
  await db.exec(metaSql);
  await db.exec(sql);
  const [row] = await q(`select count(*)::int n, coalesce(sum(spend),0)::numeric s
    from public.ad_product_performance_daily where platform = 'meta_ads'`);
  assert.equal(row.n, 8);
  assert.equal(Number(row.s), 78714);
});

await test('rolls to the product, and splits the spend by platform', async () => {
  const rows = await spendRows();
  const hoodie = rows.find(r => r.shopify_product_id === 'P1');
  assert.ok(hoodie, 'the hoodie is one row');
  assert.equal(Number(hoodie.spend), 8838.40, 'three Meta sizes and two Google campaigns add up');
  assert.equal(plat(hoodie, 'meta_ads'), 8527);
  assert.equal(plat(hoodie, 'google_ads'), 311.40);
  assert.equal(hoodie.variants, 3, 'one variant bought by both platforms is one variant');
  // No per-size number escapes: 7559 is the XL's own Meta spend.
  assert.ok(!rows.some(r => Number(r.spend) === 7559), 'a per-variant number must never be a row');
  assert.equal(hoodie.product_type, 'Hoodies');
  // A product only one platform bought says so by absence, not by a zero.
  const tee = rows.find(r => r.shopify_product_id === 'P2');
  assert.equal(plat(tee, 'meta_ads'), 1000);
  assert.ok(!('google_ads' in (tee.platform_spend || {})), 'Google never advertised the tee');
});

await test('Google reaches a product through its own product id', async () => {
  const rows = await spendRows();
  const cap = rows.find(r => r.shopify_product_id === 'P3');
  assert.ok(cap, 'a product whose catalogue variant id Google never names is still matched');
  assert.equal(cap.product_title, 'Jackie Robinson Cap', 'and carries Shopify\'s own title');
  assert.equal(Number(cap.spend), 640);
  assert.equal(Number(cap.units_sold), 40, 'with its own sales beside it');
  assert.equal(Number(cap.net_sales), 800);
});

await test('SILO sales, not a platform\'s claim, and a window at both ends', async () => {
  const rows = await spendRows();
  const hoodie = rows.find(r => r.shopify_product_id === 'P1');
  const tee = rows.find(r => r.shopify_product_id === 'P2');
  // Spend with no sales reports 0 -- present, not absent, not null.
  assert.equal(Number(hoodie.units_sold), 0);
  assert.equal(Number(hoodie.net_sales), 0);
  // Each platform's claim stands on its own. They are NEVER added: both credit
  // a product that appeared in their own ad, and two platforms count one order.
  assert.equal(Number(hoodie.platform_claimed.meta_ads), 25792);
  assert.equal(Number(hoodie.platform_claimed.google_ads), 2200);
  assert.equal(Number(tee.units_sold), 150, 'only the two in-window days');
  assert.equal(Number(tee.net_sales), 3000);
  assert.equal(Number(tee.spend), 1000, 'the Nov and Dec 31 rows are outside the window');
  assert.ok(!rows.some(r => Number(r.spend) === 4321), 'Google\'s November row is outside it too');
});

await test('an unmatched feed item keeps its spend, on either platform', async () => {
  const rows = await spendRows();
  const tile = rows.find(r => String(r.product_title || '').includes('MLB Tile Card'));
  assert.ok(tile, 'a row Meta could not tie to a product is still listed');
  assert.equal(Number(tile.spend), 300);
  assert.equal(tile.shopify_product_id, null);
  const bare = rows.find(r => r.product_title === 'Hate To Lose Tee');
  assert.ok(bare, 'and so is a bare Google feed item id');
  assert.equal(Number(bare.spend), 75);
  assert.equal(bare.shopify_product_id, null);
  const total = rows.reduce((a, r) => a + Number(r.spend), 0);
  assert.equal(total, 11033.40, 'every dollar in the window is accounted for');
});

await test('one feed item id in two accounts is two products, not one', async () => {
  // Merchant Center item ids are per account. Grouping unmatched rows on the
  // id alone would merge two accounts' products into one row carrying one of
  // their titles and both their spend.
  const rows = await spendRows();
  const bare = rows.filter((r) => r.shopify_product_id === null
    && /Hate To Lose Tee|Second Store Cap/.test(String(r.product_title || '')));
  assert.equal(bare.length, 2, 'the same id in two accounts stays two rows');
  assert.deepEqual(bare.map((r) => Number(r.spend)).sort((a, b) => a - b), [75, 180]);
  assert.ok(!rows.some((r) => r.shopify_product_id === null && Number(r.spend) === 255),
    'and is never one row carrying both accounts\' spend');
});

await test('no combined claim is returned, because none could be true', async () => {
  // The hoodie is claimed by both platforms. A single claim column would be
  // their sum, and both credit the same order.
  const rows = await spendRows();
  const hoodie = rows.find((r) => r.shopify_product_id === 'P1');
  const combined = Object.values(hoodie.platform_claimed).reduce((a, v) => a + Number(v), 0);
  assert.equal(combined, 27992, 'the fixture does claim $27,992 across the two');
  assert.ok(!Object.values(hoodie).some((v) => Number(v) === combined),
    'and no column of the row carries that sum');
  assert.ok(!('claimed_value' in hoodie), 'there is no combined claim column at all');
});

await test('another company sees none of it, through the table or either view', async () => {
  const mine = await asUser(member, () => q('select count(*)::int n from public.ad_product_performance_daily'));
  const theirs = await asUser(outsider, () => q('select count(*)::int n from public.ad_product_performance_daily'));
  assert.equal(mine[0].n, 13);
  assert.equal(theirs[0].n, 2, 'only their own rows');
  const viewTheirs = await asUser(outsider, () => q('select coalesce(sum(spend),0)::numeric s from public.ad_product_performance_v'));
  assert.equal(Number(viewTheirs[0].s), 81000, 'the shared view shows them their own spend and no more');
  const viewMine = await asUser(member, () => q('select coalesce(sum(spend),0)::numeric s from public.ad_product_performance_v'));
  assert.equal(Number(viewMine[0].s), 34241.40, 'and ours shows ours');
  // Meta's kept view is the same boundary, and shows Meta's rows only.
  const metaView = await asUser(member, () => q('select coalesce(sum(spend),0)::numeric s from public.meta_product_performance_v'));
  assert.equal(Number(metaView[0].s), 28714, 'Meta\'s view still answers exactly what it used to');
});

await test('a duplicated catalogue row cannot multiply spend', async () => {
  await q(`insert into public.shopify_product_skus
    (company_entity_id, shop_domain, shopify_product_id, shopify_variant_id, sku, product_title, variant_title, last_seen_at)
    values ($1,'shop.myshopify.com','P1','111','HOODIE-XL','Sticks and Stones Hoodie','XL', now() - interval '1 day')`, [co]);
  const rows = await spendRows();
  const hoodie = rows.find(r => r.shopify_product_id === 'P1');
  assert.equal(Number(hoodie.spend), 8838.40, 'still 8838.40, not double');
});

await test('its own verify fragment passes on this schema, and notices a hole', async () => {
  // The frozen base file will never carry anything new again, so the check
  // this migration ships lives in verify_v2_schema.d and is read from there.
  const fragment = await read('supabase/verify_v2_schema.d/ad_product_performance.sql');
  const verdicts = [];
  for (const stmt of fragment.split(/;\s*\n/).map((x) => x.trim()).filter((x) => /^select/i.test(x.replace(/^--.*$/gm, '').trim()))) {
    for (const row of await q(stmt)) verdicts.push(...Object.values(row));
  }
  assert.equal(verdicts.length, 3, 'all three checks ran');
  assert.deepEqual(verdicts, ['ok', 'ok', 'ok'], verdicts.join(' | '));

  // And it must FAIL on the hole it exists to catch. A verify CASE stops at
  // the first match, so this is asserted on the worst finding, not on "not ok".
  await db.exec('alter table public.ad_product_performance_daily disable row level security');
  const [bad] = await q(fragment.split(/;\s*\n/)[0]);
  assert.match(Object.values(bad)[0], /CRITICAL: .*RLS OFF/);
  await db.exec('alter table public.ad_product_performance_daily enable row level security');
});

console.log(`\n${passed} assertions passed`);
await db.close();
