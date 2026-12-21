// Meta product-grain spend: the sync half.
//
// Nothing product-level was coming through the Meta connection: the sync
// asked for no breakdown at all. This adds breakdowns=product_id so a catalog
// / PLA ad's spend can be set beside the product's own sales.
//
// What these tests defend:
//   1. ADDITIVE, and the only fail-soft write in runMetaAdLevelSync. An
//      account that runs no catalog ads, a refused breakdown, or a database
//      without the migration must leave ad-level rows and creatives written
//      exactly as before -- and must SAY so (product_error), because silence
//      reads as "no catalog ads".
//   2. The request is level=campaign with time_increment=1, and asks for
//      NO `actions`. Measured on a live account: the same request carrying
//      `actions` is answered "Service temporarily unavailable" (a 400,
//      repeatably) while without it 3,196 rows come back.
//   3. product_id splits on the FIRST comma only. "99, Tee, Red" is variant
//      99 titled "Tee, Red", not a parse failure.
//   4. A row Meta could not tie to a product -- a collection tile card -- is
//      KEPT with a null variant id. That money must never vanish because it
//      could not be matched.
//   5. row_hash is identity only (company x account x campaign x product_ref
//      x day), so Meta's restatements update in place, and it is keyed on
//      product_ref rather than the parsed id, or two unmatched tile cards in
//      one campaign on one day would collapse into one row.
//
// Run: node scripts/tests/meta-product-level-sync.test.mjs
// Mutations (each must fail at least one assertion):
//   node scripts/tests/meta-product-level-sync.test.mjs --mutate=1  (product failure is no longer soft)
//   node scripts/tests/meta-product-level-sync.test.mjs --mutate=2  (the request asks for actions)
//   node scripts/tests/meta-product-level-sync.test.mjs --mutate=3  (unmatched rows are dropped)
//   node scripts/tests/meta-product-level-sync.test.mjs --mutate=4  (row_hash keys on the parsed id)
//   node scripts/tests/meta-product-level-sync.test.mjs --mutate=5  (row_hash carries the metrics)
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
  swap('return collected.rows().filter((r) => r.productRef);',
    'return collected.rows().filter((r) => r.productRef && r.productVariantId);');
} else if (mutation === 4) {
  swap("'meta_ads_product', r.accountId, r.campaignId, r.productRef, r.day]",
    "'meta_ads_product', r.accountId, r.campaignId, r.productVariantId, r.day]");
} else if (mutation === 5) {
  swap("'meta_ads_product', r.accountId, r.campaignId, r.productRef, r.day]",
    "'meta_ads_product', r.accountId, r.campaignId, r.productRef, r.day, r.spend]");
}

const dir = mkdtempSync(join(tmpdir(), 'meta-product-'));
const sibling = pathToFileURL(join(ROOT, 'scripts/lib/shopify-sync-core.mjs')).href;
const copy = join(dir, 'ad-platforms-sync-core.mjs');
writeFileSync(copy, source.replace("from './shopify-sync-core.mjs'", `from '${sibling}'`));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
const { parseMetaProductId, fetchMetaProductLevelRows, runMetaAdLevelSync } =
  await import(pathToFileURL(copy).href);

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
  const rows = rowsFor(writes, 'meta_product_performance_daily');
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
    return rowsFor(writes, 'meta_product_performance_daily');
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
  assert.equal(rowsFor(writes, 'meta_product_performance_daily').length, 0);
  assert.ok(res.product_error, 'the run reports the refusal rather than passing over it in silence');
  assert.match(res.product_error, /product_id/);
  assert.equal(res.product_rows_upserted, 0);
});

await test('a database without the migration leaves the ad-level sync whole', async () => {
  const f = withFetch(metaRoutes());
  const { api, writes } = fakeSupabase({ failTables: ['meta_product_performance_daily'] });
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
  assert.equal(rowsFor(writes, 'meta_product_performance_daily').length, 0);
  assert.ok(rowsFor(writes, 'meta_ad_performance_daily').length >= 1);
});

console.log(`\n${passed} assertions passed`);
