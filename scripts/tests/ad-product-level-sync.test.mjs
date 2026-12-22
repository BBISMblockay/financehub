// Ad spend at product grain: the sync half, both platforms.
//
// Nothing product-level came through either connection: both syncs asked for
// no product breakdown at all. Meta's was added first (breakdowns=product_id);
// Google's followed the next day, and both now write ONE table with a platform
// column, through one writer.
//
// What these tests defend:
//   1. ADDITIVE AND FAIL-SOFT on both platforms. An account that runs no
//      catalog / shopping ads, a refused breakdown, or a database without the
//      migration must leave the campaign and ad-level rows written exactly as
//      before -- and must SAY so, because silence reads as "no catalog ads".
//   2. Meta's request is level=campaign with time_increment=1 and asks for NO
//      `actions`. Measured on a live account: the same request carrying
//      `actions` is answered "Service temporarily unavailable" (a 400,
//      repeatably) while without it 3,196 rows come back.
//   3. Google's is a SEPARATE query against shopping_performance_view, never a
//      segment on the campaign query: `segments.product_item_id` on the
//      campaign resource is refused outright
//      (PROHIBITED_SEGMENT_IN_SELECT_OR_WHERE_CLAUSE), measured.
//   4. The ids are parsed, never guessed. Meta's splits on the FIRST comma
//      only ("99, Tee, Red" is variant 99 titled "Tee, Red"); Google's
//      `shopify_<cc>_<pid>_<vid>` yields both Shopify ids and nothing else
//      does -- a bare feed item id resolves to neither, and a title is never
//      used to reach a product, because one title exists under up to eleven
//      product ids across as many shop domains.
//   5. A row no platform could tie to a product -- a Meta collection tile
//      card, a bare Google item id -- is KEPT. That money must never vanish
//      because it could not be matched.
//   6. row_hash is identity only (company x PLATFORM x account x campaign x
//      product_ref x day): restatements update in place, two unmatched items
//      in one campaign on one day stay two rows, and the same feed item bought
//      on two platforms stays two rows rather than one platform overwriting
//      the other.
//
// Run: node scripts/tests/ad-product-level-sync.test.mjs
// Mutations (each must fail at least one assertion):
//   --mutate=1  (Meta product failure is no longer soft)
//   --mutate=2  (Meta's request asks for actions)
//   --mutate=3  (unmatched rows are dropped)
//   --mutate=4  (row_hash keys on the parsed id)
//   --mutate=5  (row_hash carries the metrics)
//   --mutate=6  (Google product failure is no longer soft)
//   --mutate=7  (a bare Google feed item id is treated as a product id)
//   --mutate=8  (row_hash stops naming the platform, so the two collide)
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const CORE = join(ROOT, 'scripts/lib/ad-platforms-sync-core.mjs');
const mutation = Number((process.argv.find((a) => a.startsWith('--mutate=')) || '').split('=')[1] || 0);

let source = readFileSync(CORE, 'utf8');
const swap = (from, to) => {
  assert.ok(source.includes(from), `mutation anchor missing: ${from.slice(0, 70)}`);
  source = source.replace(from, to);
};
if (mutation === 1) {
  swap(`  } catch (err) {
    productError = err?.message || String(err);
    console.warn('[warn] Meta product-level insights skipped:', productError);
  }`, '  } finally { /* mutation 1: no catch, so a product failure takes the run down */ }');
} else if (mutation === 2) {
  swap("fields: 'account_id,campaign_id,campaign_name,impressions,clicks,spend,action_values',",
    "fields: 'account_id,campaign_id,campaign_name,impressions,clicks,spend,actions,action_values',");
} else if (mutation === 3) {
  // Both fetchers end on this line; the mutation drops the unmatched rows on
  // both, because either platform losing them loses real money.
  const unmatchedAnchor = 'return collected.rows().filter((r) => r.productRef);';
  assert.equal(source.split(unmatchedAnchor).length - 1, 2, 'both fetchers still end on this filter');
  source = source.split(unmatchedAnchor)
    .join('return collected.rows().filter((r) => r.productRef && r.productVariantId);');
} else if (mutation === 4) {
  swap("r.accountId, r.campaignId, r.productRef, r.day,",
    "r.accountId, r.campaignId, r.productVariantId, r.day,");
} else if (mutation === 5) {
  swap("`${platform}_product`,\n        r.accountId, r.campaignId, r.productRef, r.day,",
    "`${platform}_product`,\n        r.accountId, r.campaignId, r.productRef, r.day, r.spend,");
} else if (mutation === 6) {
  swap(`    } catch (err) {
      const message = err?.message || String(err);
      console.warn('[warn] Google product-level spend skipped:', message);
      googleProducts = { rows_fetched: 0, rows_upserted: 0, error: message };
    }`, '    } finally { /* mutation 6: no catch, so a product failure takes the Google run down */ }');
} else if (mutation === 7) {
  swap("  const m = /^shopify_[A-Za-z]{2}_(\\d+)_(\\d+)$/.exec(text);",
    "  const m = /^shopify_[A-Za-z]{2}_(\\d+)_(\\d+)$|^(\\d+)$/.exec(text);");
} else if (mutation === 8) {
  swap("`${platform}_product`,", "'ads_product',");
}

const dir = mkdtempSync(join(tmpdir(), 'ad-product-'));
const sibling = pathToFileURL(join(ROOT, 'scripts/lib/shopify-sync-core.mjs')).href;
const copy = join(dir, 'ad-platforms-sync-core.mjs');
writeFileSync(copy, source.replace("from './shopify-sync-core.mjs'", `from '${sibling}'`));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
const {
  parseMetaProductId, fetchMetaProductLevelRows, runMetaAdLevelSync,
  parseGoogleProductItemId, fetchGoogleProductLevelRows, runConnectionSync,
} = await import(pathToFileURL(copy).href);

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (e) { console.error(`FAILED: ${name}\n`, e); process.exit(1); }
}

const CONN = {
  id: 'conn-1', company_entity_id: 'co-1', platform: 'meta_ads',
  access_token: 'tok', meta_ad_account_id: 'act_123',
};
const WINDOW = { startDate: '2026-12-05', endDate: '2026-12-05' };

/** Four rows shaped exactly as Meta answered a live account. */
const PRODUCT_ROWS = [
  { account_id: 'act_123', date_start: '2026-12-05', campaign_id: 'c1', campaign_name: 'Black Friday 2026',
    product_id: '42326395650118, Sticks and Stones Hoodie', impressions: '225815', clicks: '900', spend: '7559.12',
    action_values: [{ action_type: 'purchase', value: '20000.00' }] },
  { account_id: 'act_123', date_start: '2026-12-05', campaign_id: 'c1', campaign_name: 'Black Friday 2026',
    product_id: '42326395584582, Sticks and Stones Hoodie', impressions: '9000', clicks: '40', spend: '197.44',
    action_values: [{ action_type: 'purchase', value: '500.00' }] },
  // A collection ad's tile card: no variant id to be had.
  { account_id: 'act_123', date_start: '2026-12-05', campaign_id: 'c1', campaign_name: 'Black Friday 2026',
    product_id: '83bfFLHSS61, Baseball Lifestyle Apparel All Releases', impressions: '40000', clicks: '100', spend: '3013.39',
    action_values: [] },
  // A SECOND tile card, same campaign, same day: two rows that share a null
  // variant id, which is why identity is keyed on product_ref.
  { account_id: 'act_123', date_start: '2026-12-05', campaign_id: 'c1', campaign_name: 'Black Friday 2026',
    product_id: '36cde56f1179a9d95bb54c57f0498174, Cyber Monday Sale: Uncrustables Tile', impressions: '5000', clicks: '20', spend: '77.73',
    action_values: [] },
  // A title with a comma in it.
  { account_id: 'act_123', date_start: '2026-12-05', campaign_id: 'c2', campaign_name: 'Early Bird',
    product_id: '99, Gone Hittin, Cream', impressions: '10', clicks: '1', spend: '1.00', action_values: [] },
];

function withFetch(handler) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const path = u.pathname.replace(/^\/v[\d.]+\//, '');
    // The Graph batch endpoint is a POST carrying its batch in the body.
    const body = new URLSearchParams(String(opts.body || ''));
    const params = body.has('batch') ? body : u.searchParams;
    calls.push({ path, params });
    const r = await handler(path, params);
    if (r instanceof Error) {
      return new Response(JSON.stringify({ error: { message: r.message, code: 100 } }), { status: 400 });
    }
    return new Response(JSON.stringify(r), { status: 200 });
  };
  return { calls, restore() { globalThis.fetch = real; } };
}

function fakeSupabase({ failTables = [] } = {}) {
  const writes = [];
  const api = {
    from(table) {
      const b = {
        upsert(payload) {
          if (failTables.includes(table)) {
            return Promise.resolve({ data: null, error: { message: `relation "public.${table}" does not exist` } });
          }
          writes.push({ table, payload });
          return Promise.resolve({ data: null, error: null });
        },
        select() { return b; }, eq() { return b; }, order() { return b; },
        limit() { return Promise.resolve({ data: [], error: null }); },
        then(res, rej) { return Promise.resolve({ data: [], error: null }).then(res, rej); },
      };
      return b;
    },
  };
  return { api, writes };
}
const rowsFor = (writes, table) => writes.filter((w) => w.table === table).flatMap((w) => w.payload);

/** The whole Meta surface runMetaAdLevelSync touches, with the product route
 * answerable separately so a refusal there can be tested on its own. */
function metaRoutes({ productAnswer = { data: PRODUCT_ROWS } } = {}) {
  return (path, params) => {
    if (path.endsWith('/insights')) {
      return params.get('breakdowns') === 'product_id'
        ? productAnswer
        : { data: [{ account_id: 'act_123', date_start: '2026-12-05', campaign_id: 'c1', campaign_name: 'Black Friday 2026',
            adset_id: 'as1', adset_name: 'Prospecting', ad_id: 'a1', ad_name: 'Hero', impressions: '100',
            clicks: '5', spend: '50.00', actions: [], action_values: [] }] };
    }
    // The Graph batch endpoint the creative fetch uses: one 200 per ad, so
    // the creative half of the run finishes and the product half can be read
    // against a complete run rather than a half-failed one.
    if (params.has('batch')) {
      const batch = JSON.parse(params.get('batch') || '[]');
      return batch.map((b) => ({
        code: 200,
        body: JSON.stringify({ id: String(b.relative_url || 'a1').split('?')[0], name: 'Hero', effective_status: 'ACTIVE' }),
      }));
    }
    return { data: [] };
  };
}

// ── The request ─────────────────────────────────────────────────────────────
await test('the product request is campaign grain, daily, and asks for no actions', async () => {
  const f = withFetch(metaRoutes());
  try { await fetchMetaProductLevelRows(CONN, WINDOW); } finally { f.restore(); }
  const call = f.calls.find((c) => c.params.get('breakdowns') === 'product_id');
  assert.ok(call, 'a product_id breakdown was requested');
  assert.equal(call.params.get('level'), 'campaign');
  assert.equal(call.params.get('time_increment'), '1');
  const fields = call.params.get('fields').split(',');
  assert.ok(fields.includes('spend') && fields.includes('action_values'));
  // The one that makes Meta refuse the whole request under this breakdown.
  assert.ok(!fields.includes('actions'), 'actions must not be requested here');
});

// ── The parse ───────────────────────────────────────────────────────────────
await test('product_id splits on the first comma only', () => {
  assert.deepEqual(parseMetaProductId('12418843213894, Hercules'),
    { variantId: '12418843213894', label: 'Hercules' });
  assert.deepEqual(parseMetaProductId('99, Gone Hittin, Cream'),
    { variantId: '99', label: 'Gone Hittin, Cream' }, 'a comma in the title is title, not a failure');
  assert.deepEqual(parseMetaProductId('83bfFLHSS61, All Releases'),
    { variantId: null, label: 'All Releases' }, 'a tile card has no variant id and is not guessed at');
  assert.deepEqual(parseMetaProductId(''), { variantId: null, label: null });
  assert.deepEqual(parseMetaProductId(null), { variantId: null, label: null });
});

await test('an unmatched tile card keeps its row and its money', async () => {
  const f = withFetch(metaRoutes());
  let rows;
  try { rows = await fetchMetaProductLevelRows(CONN, WINDOW); } finally { f.restore(); }
  assert.equal(rows.length, 5);
  const tile = rows.find((r) => r.productRef.startsWith('83bf'));
  assert.ok(tile, 'the tile card survives');
  assert.equal(tile.productVariantId, null);
  assert.equal(tile.productLabel, 'Baseball Lifestyle Apparel All Releases');
  assert.equal(Number(tile.spend), 3013.39);
});

// ── The write ───────────────────────────────────────────────────────────────
await test('rows are written at product grain with identity-only row_hash', async () => {
  const f = withFetch(metaRoutes());
  const { api, writes } = fakeSupabase();
  try { await runMetaAdLevelSync(api, CONN, { batchId: 'b1', now: new Date('2026-12-06T12:00:00Z'), daysBackOverride: 1 }); }
  finally { f.restore(); }
  const rows = rowsFor(writes, 'ad_product_performance_daily');
  assert.equal(rows.length, 5);
  const hoodie = rows.find((r) => r.product_variant_id === '42326395650118');
  assert.equal(hoodie.campaign_name, 'Black Friday 2026');
  assert.equal(hoodie.product_label, 'Sticks and Stones Hoodie');
  assert.equal(hoodie.spend, 7559.12);
  assert.equal(hoodie.conversion_value, 20000);
  assert.equal(hoodie.conversions, 0, 'purchases ride in actions, which this request cannot ask for');
  // Two tile cards in one campaign on one day must stay two rows.
  const hashes = new Set(rows.map((r) => r.row_hash));
  assert.equal(hashes.size, 5, 'every row keeps its own identity');
  // The pair that proves it: two tile cards, one campaign, one day, both with
  // no variant id. Keyed on the parsed id they would collapse into one row and
  // one of them would lose its spend.
  const tiles = rows.filter((r) => r.product_variant_id === null);
  assert.equal(tiles.length, 2);
  assert.notEqual(tiles[0].row_hash, tiles[1].row_hash);
});

await test('a restatement updates in place: same identity, same hash', async () => {
  const run = async (spend) => {
    const bumped = PRODUCT_ROWS.map((r) => ({ ...r, spend }));
    const f = withFetch(metaRoutes({ productAnswer: { data: bumped } }));
    const { api, writes } = fakeSupabase();
    try { await runMetaAdLevelSync(api, CONN, { batchId: 'b1', now: new Date('2026-12-06T12:00:00Z'), daysBackOverride: 1 }); }
    finally { f.restore(); }
    return rowsFor(writes, 'ad_product_performance_daily');
  };
  const first = await run('100.00');
  const second = await run('250.00');
  assert.deepEqual(first.map((r) => r.row_hash).sort(), second.map((r) => r.row_hash).sort(),
    'Meta restates these numbers for weeks; a hash over the values would write a second row');
  assert.notDeepEqual(first.map((r) => r.spend), second.map((r) => r.spend));
});

// ── Fail-soft ───────────────────────────────────────────────────────────────
await test('a refused breakdown leaves the ad-level sync whole, and says so', async () => {
  const f = withFetch(metaRoutes({ productAnswer: new Error('(#100) breakdowns=product_id is not supported') }));
  const { api, writes } = fakeSupabase();
  let res;
  try { res = await runMetaAdLevelSync(api, CONN, { batchId: 'b1', now: new Date('2026-12-06T12:00:00Z'), daysBackOverride: 1 }); }
  finally { f.restore(); }
  assert.ok(rowsFor(writes, 'meta_ad_performance_daily').length >= 1, 'ad-level rows still written');
  assert.equal(rowsFor(writes, 'ad_product_performance_daily').length, 0);
  assert.ok(res.product_error, 'the run reports the refusal rather than passing over it in silence');
  assert.match(res.product_error, /product_id/);
  assert.equal(res.product_rows_upserted, 0);
});

await test('a database without the migration leaves the ad-level sync whole', async () => {
  const f = withFetch(metaRoutes());
  const { api, writes } = fakeSupabase({ failTables: ['ad_product_performance_daily'] });
  let res;
  try { res = await runMetaAdLevelSync(api, CONN, { batchId: 'b1', now: new Date('2026-12-06T12:00:00Z'), daysBackOverride: 1 }); }
  finally { f.restore(); }
  assert.ok(rowsFor(writes, 'meta_ad_performance_daily').length >= 1);
  assert.ok(res.product_error, 'a missing table is reported, not swallowed');
  assert.match(res.product_error, /does not exist/);
});

await test('an account with no catalog ads is not an error', async () => {
  const f = withFetch(metaRoutes({ productAnswer: { data: [] } }));
  const { api, writes } = fakeSupabase();
  let res;
  try { res = await runMetaAdLevelSync(api, CONN, { batchId: 'b1', now: new Date('2026-12-06T12:00:00Z'), daysBackOverride: 1 }); }
  finally { f.restore(); }
  assert.equal(res.product_error, null);
  assert.equal(res.product_rows_fetched, 0);
  assert.equal(rowsFor(writes, 'ad_product_performance_daily').length, 0);
  assert.ok(rowsFor(writes, 'meta_ad_performance_daily').length >= 1);
});


// ── Google: the request, the parse, and the write ───────────────────────────
// Shaped exactly as the live account answered (customer 7373491765): the item
// id is shopify_<cc>_<productId>_<variantId> for 96% of the spend, and a bare
// numeric id for the rest.
const GOOGLE_CONN = {
  id: 'conn-g', company_entity_id: 'co-1', platform: 'google_ads',
  refresh_token: 'refresh', google_customer_id: '737-349-1765', days_back: 1,
};
const GOOGLE_ENV = {
  GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'secret',
  GOOGLE_ADS_DEVELOPER_TOKEN: 'devtok',
};
const SHOPPING_ROWS = [
  { customer: { id: '7373491765' }, campaign: { id: 'g1', name: 'Shopping - All Products' },
    segments: { date: '2026-12-05', productItemId: 'shopify_us_8234567890123_45678901234567',
      productTitle: 'Sticks and Stones Hoodie - XL' },
    metrics: { impressions: '9000', clicks: '120', costMicros: '200400000', conversions: 3, conversionsValue: 1800 } },
  { customer: { id: '7373491765' }, campaign: { id: 'g2', name: 'PMax - Core' },
    segments: { date: '2026-12-05', productItemId: 'shopify_us_8234567890123_45678901234568',
      productTitle: 'Sticks and Stones Hoodie - M' },
    metrics: { impressions: '400', clicks: '7', costMicros: '111400000', conversions: 0, conversionsValue: 0 } },
  // A bare feed item id: matches no Shopify id, and its title must NOT be used
  // to reach a product.
  { customer: { id: '7373491765' }, campaign: { id: 'g1', name: 'Shopping - All Products' },
    segments: { date: '2026-12-05', productItemId: '7849302847560192', productTitle: 'Hate To Lose Tee' },
    metrics: { impressions: '50', clicks: '1', costMicros: '75000000', conversions: 0, conversionsValue: 0 } },
];

/** Google's two endpoints: the token refresh and googleAds:search. The
 * campaign query and the shopping query are told apart by their own text, so a
 * refusal can be aimed at one of them. */
function googleRoutes({ shoppingAnswer = { results: SHOPPING_ROWS }, campaignAnswer = null } = {}) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    if (u.hostname === 'oauth2.googleapis.com') {
      return new Response(JSON.stringify({ access_token: 'at', expires_in: 3600 }), { status: 200 });
    }
    const query = String(JSON.parse(String(opts.body || '{}')).query || '');
    const shopping = /FROM shopping_performance_view/.test(query);
    calls.push({ query, shopping });
    const answer = shopping
      ? shoppingAnswer
      : (campaignAnswer ?? { results: [{
        customer: { id: '7373491765' }, campaign: { id: 'g1', name: 'Shopping - All Products' },
        segments: { date: '2026-12-05' },
        metrics: { impressions: '10000', clicks: '130', costMicros: '400000000', conversions: 3, conversionsValue: 1800 },
      }] });
    const resolved = typeof answer === 'function' ? answer(query) : answer;
    if (resolved instanceof Error) {
      return new Response(JSON.stringify({ error: { message: resolved.message } }), { status: 400 });
    }
    return new Response(JSON.stringify(resolved), { status: 200 });
  };
  return { calls, restore() { globalThis.fetch = real; } };
}

await test('Google product spend is its OWN query against shopping_performance_view', async () => {
  const f = googleRoutes();
  try { await fetchGoogleProductLevelRows(GOOGLE_ENV, GOOGLE_CONN, 'at', WINDOW); } finally { f.restore(); }
  const call = f.calls.find((c) => c.shopping);
  assert.ok(call, 'the shopping view was queried');
  assert.match(call.query, /segments\.product_item_id/);
  assert.match(call.query, /segments\.date BETWEEN '2026-12-05' AND '2026-12-05'/);
  // The reason it is a second query at all: this segment is refused outright
  // on the campaign resource, so it can never ride along on the KPI query.
  assert.ok(!/FROM campaign/.test(call.query), 'and not from the campaign resource');
});

await test('the item id yields both Shopify ids, and nothing else does', () => {
  assert.deepEqual(parseGoogleProductItemId('shopify_us_8234567890123_45678901234567'),
    { productId: '8234567890123', variantId: '45678901234567' });
  assert.deepEqual(parseGoogleProductItemId('shopify_CA_1_2'), { productId: '1', variantId: '2' });
  // A bare feed item id is NOT a Shopify product id, however numeric it looks:
  // 539 of one account's ids are exactly this, and each title they carry
  // exists under up to eleven product ids across as many shop domains.
  assert.deepEqual(parseGoogleProductItemId('7849302847560192'), { productId: null, variantId: null });
  assert.deepEqual(parseGoogleProductItemId('shopify_us_123'), { productId: null, variantId: null });
  assert.deepEqual(parseGoogleProductItemId(''), { productId: null, variantId: null });
  assert.deepEqual(parseGoogleProductItemId(null), { productId: null, variantId: null });
});

await test('an unmatched feed item keeps its row, its label and its money', async () => {
  const f = googleRoutes();
  let rows;
  try { rows = await fetchGoogleProductLevelRows(GOOGLE_ENV, GOOGLE_CONN, 'at', WINDOW); } finally { f.restore(); }
  assert.equal(rows.length, 3);
  const bare = rows.find((r) => r.productRef === '7849302847560192');
  assert.ok(bare, 'the unmatched item survives');
  assert.equal(bare.productId, null);
  assert.equal(bare.productVariantId, null);
  assert.equal(bare.productLabel, 'Hate To Lose Tee', 'with the only label it will ever have');
  assert.equal(Number(bare.spend), 75);
});

await test('a refused title costs the title, never the spend', async () => {
  // One refused segment must not take the product grain with it.
  let asked = 0;
  const f = googleRoutes({ shoppingAnswer: (query) => {
    asked += 1;
    return /product_title/.test(query)
      ? new Error("Unrecognized field in the SELECT clause: 'segments.product_title'")
      : { results: SHOPPING_ROWS.map((r) => ({ ...r, segments: { ...r.segments, productTitle: undefined } })) };
  } });
  let rows;
  try { rows = await fetchGoogleProductLevelRows(GOOGLE_ENV, GOOGLE_CONN, 'at', WINDOW); } finally { f.restore(); }
  assert.equal(asked, 2, 'it asked again without the title');
  assert.equal(rows.length, 3, 'and still returned every row');
  assert.equal(rows.every((r) => r.productLabel === null), true);
  assert.equal(rows.reduce((a, r) => a + Number(r.spend), 0), 386.8);
});

await test('Google rows are written at product grain, under their own platform', async () => {
  const f = googleRoutes();
  const { api, writes } = fakeSupabase();
  let res;
  try {
    res = await runConnectionSync(api, GOOGLE_ENV, GOOGLE_CONN,
      { batchId: 'b1', now: new Date('2026-12-06T12:00:00Z'), daysBackOverride: 1 });
  } finally { f.restore(); }
  const rows = rowsFor(writes, 'ad_product_performance_daily');
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => r.platform === 'google_ads'), 'every row names the platform it came from');
  const hoodie = rows.find((r) => r.product_ref.endsWith('45678901234567'));
  assert.equal(hoodie.product_id, '8234567890123');
  assert.equal(hoodie.product_variant_id, '45678901234567');
  assert.equal(hoodie.campaign_name, 'Shopping - All Products');
  assert.equal(hoodie.spend, 200.4, 'micros are dollars');
  assert.equal(hoodie.conversion_value, 1800);
  assert.equal(res.product_level.rows_fetched, 3);
  assert.equal(res.product_level.rows_upserted, 3);
  // The campaign-level KPI write is untouched by any of it.
  assert.ok(rowsFor(writes, 'marketing_kpis_daily').length >= 1);
});

await test('the same feed item on two platforms is two rows, not one', async () => {
  // Both platforms can report the same campaign id, account id, product ref
  // and day for the same workspace. If row_hash did not name the platform,
  // one would upsert over the other and a platform's spend would vanish.
  const shared = { accountId: 'acct', campaignId: 'c1', productRef: 'item-1', day: '2026-12-05', spend: '10' };
  const { api, writes } = fakeSupabase();
  const { writeAdProductRows } = await import(pathToFileURL(copy).href);
  await writeAdProductRows(api, CONN, 'meta_ads', [shared], { syncedAt: 'now', batchId: 'b1' });
  await writeAdProductRows(api, CONN, 'google_ads', [shared], { syncedAt: 'now', batchId: 'b1' });
  const rows = rowsFor(writes, 'ad_product_performance_daily');
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].row_hash, rows[1].row_hash);
});

await test('a refused shopping view leaves the Google KPI sync whole, and says so', async () => {
  const f = googleRoutes({ shoppingAnswer: new Error('User doesn\'t have permission to access customer.') });
  const { api, writes } = fakeSupabase();
  let res;
  try {
    res = await runConnectionSync(api, GOOGLE_ENV, GOOGLE_CONN,
      { batchId: 'b1', now: new Date('2026-12-06T12:00:00Z'), daysBackOverride: 1 });
  } finally { f.restore(); }
  assert.ok(rowsFor(writes, 'marketing_kpis_daily').length >= 1, 'campaign spend still landed');
  assert.equal(rowsFor(writes, 'ad_product_performance_daily').length, 0);
  assert.ok(res.product_level.error, 'the run reports the refusal rather than passing over it in silence');
  assert.equal(res.product_level.rows_upserted, 0);
});

await test('a database without the migration leaves the Google KPI sync whole', async () => {
  const f = googleRoutes();
  const { api, writes } = fakeSupabase({ failTables: ['ad_product_performance_daily'] });
  let res;
  try {
    res = await runConnectionSync(api, GOOGLE_ENV, GOOGLE_CONN,
      { batchId: 'b1', now: new Date('2026-12-06T12:00:00Z'), daysBackOverride: 1 });
  } finally { f.restore(); }
  assert.ok(rowsFor(writes, 'marketing_kpis_daily').length >= 1);
  assert.match(res.product_level.error, /does not exist/);
});

await test('an account with no shopping campaigns is not an error', async () => {
  const f = googleRoutes({ shoppingAnswer: { results: [] } });
  const { api, writes } = fakeSupabase();
  let res;
  try {
    res = await runConnectionSync(api, GOOGLE_ENV, GOOGLE_CONN,
      { batchId: 'b1', now: new Date('2026-12-06T12:00:00Z'), daysBackOverride: 1 });
  } finally { f.restore(); }
  assert.equal(res.product_level.error, undefined);
  assert.equal(res.product_level.rows_fetched, 0);
  assert.equal(rowsFor(writes, 'ad_product_performance_daily').length, 0);
  assert.ok(rowsFor(writes, 'marketing_kpis_daily').length >= 1);
});

console.log(`\n${passed} assertions passed`);
