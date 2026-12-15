// Windsor yields to a company's own native connector.
//
// Windsor can deliver TikTok and Klaviyo for the same company that has
// connected those sources directly. Both write the same days, so one of them
// must stand down, and the native connector owns its own grain. The entries
// are DATA (NATIVE_CONNECTION_TABLES) with the columns that identify the row,
// so adding a source is a map entry, never a branch in the sync.
//
// Mutations (each must fail at least one assertion):
//   WINDSOR_NATIVE_MUTATION=match     the entry's identifying columns are not applied
//   WINDSOR_NATIVE_MUTATION=guess     a failed read answers "not native" instead of throwing
//   WINDSOR_NATIVE_MUTATION=notiktok  TikTok is dropped from the map, so Windsor writes its days too
//   WINDSOR_NATIVE_MUTATION=pickerdrop Snapchat is dropped from the BROWSER's native list
//
// Run: node --test scripts/tests/windsor-native-precedence.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MUT = process.env.WINDSOR_NATIVE_MUTATION || '';
const libUrl = new URL('../lib/windsor-sync-core.mjs', import.meta.url);

async function loadCore() {
  let src = fs.readFileSync(libUrl, 'utf8');
  const sub = (from, to) => {
    assert.ok(src.includes(from), `mutation ${MUT}: pattern missing`);
    src = src.split(from).join(to);
  };
  if (MUT === 'match') sub('  for (const [column, value] of Object.entries(native.match || {})) query = query.eq(column, value);\n', '');
  if (MUT === 'guess') sub('if (error) throw new Error(`could not check for a native ${dsId} connection: ${error.message}`);', 'if (error) return false;');
  if (MUT === 'notiktok') sub("  tiktok: { table: 'ad_platform_connections', match: { platform: 'tiktok_ads' } },\n", '');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'windsor-native-'));
  const libFile = path.join(dir, 'windsor-lib.mjs');
  fs.writeFileSync(libFile, fs.readFileSync(new URL('../../supabase/functions/windsor-broker/windsor-lib.mjs', import.meta.url)));
  src = src.replace("'../../supabase/functions/windsor-broker/windsor-lib.mjs'", "'./windsor-lib.mjs'")
    .replace("'./shopify-sync-core.mjs'", `'${new URL('./shopify-sync-core.mjs', libUrl).href}'`);
  const file = path.join(dir, 'windsor-sync-core.mjs');
  fs.writeFileSync(file, src);
  return import(file);
}
const { supersededByNative, NATIVE_CONNECTION_TABLES } = await loadCore();

const CO = '11111111-1111-1111-1111-111111111111';

/** Minimal PostgREST stand-in: records every filter, answers with `rows`. */
function fakeSupabase({ rows = [], error = null } = {}) {
  const seen = [];
  const builder = (table) => {
    const filters = {};
    const self = {
      select: () => self,
      eq: (col, val) => { filters[col] = val; return self; },
      limit: () => { seen.push({ table, filters }); return Promise.resolve({ data: rows, error }); },
    };
    return self;
  };
  return { supabase: { from: builder }, seen };
}

await test('a native TikTok connection supersedes Windsor, matched on platform', async () => {
  const { supabase, seen } = fakeSupabase({ rows: [{ id: 'c1' }] });
  assert.equal(await supersededByNative({ supabase, dsId: 'tiktok', companyId: CO }), true);
  assert.deepEqual(seen, [{
    table: 'ad_platform_connections',
    // ad_platform_connections holds every platform, so without the platform
    // filter a company's Google Ads row would silence Windsor's TikTok.
    filters: { company_entity_id: CO, is_active: true, sync_enabled: true, platform: 'tiktok_ads' },
  }]);
});

await test('Klaviyo keeps its unfiltered check', async () => {
  const { supabase, seen } = fakeSupabase({ rows: [{ id: 'k1' }] });
  assert.equal(await supersededByNative({ supabase, dsId: 'klaviyo', companyId: CO }), true);
  assert.deepEqual(seen[0].filters, { company_entity_id: CO, is_active: true, sync_enabled: true });
});

await test('no native row means Windsor still syncs', async () => {
  const { supabase } = fakeSupabase({ rows: [] });
  assert.equal(await supersededByNative({ supabase, dsId: 'tiktok', companyId: CO }), false);
});

await test('a source with no native connector is never checked', async () => {
  const { supabase, seen } = fakeSupabase({ rows: [{ id: 'x' }] });
  assert.equal(await supersededByNative({ supabase, dsId: 'pinterest', companyId: CO }), false);
  assert.equal(seen.length, 0);
});

await test('a failed read throws rather than guessing "not native"', async () => {
  // Guessing wrong writes a second copy of the same numbers, which is exactly
  // what this check exists to prevent.
  const { supabase } = fakeSupabase({ error: { message: 'timeout' } });
  await assert.rejects(() => supersededByNative({ supabase, dsId: 'tiktok', companyId: CO }), /timeout/);
});

await test('every ad platform SILO syncs natively is covered, under every slug Windsor could use', async () => {
  // The fault this catches is silent and only visible in a chart: Windsor
  // auto-places an ad-like connector into marketing_kpis_daily under
  // adPlatformName(slug), so a platform missing from the map above gets two
  // row sets for the same days -- different account_id, so different
  // row_hash, so they coexist -- and every spend and ROAS figure doubles.
  // A new connector lands in PLATFORM_SOURCES, which is why the list is read
  // from there rather than written out again here.
  const ads = await import('../lib/ad-platforms-sync-core.mjs');
  const { adPlatformName, DIRECT_SYNC_SOURCES } = await import('../../supabase/functions/windsor-broker/windsor-lib.mjs');
  // A new connector lands in PLATFORM_SOURCES, which is why the list is read
  // from there rather than written out again here. ga4 is not an ad platform
  // and writes no marketing_kpis_daily spend.
  const platforms = Object.keys(ads.PLATFORM_SOURCES).filter((p) => p !== 'ga4');
  // Two platforms are shielded the OTHER way: Windsor calls them by a name of
  // its own and that name is in DIRECT_SYNC_SOURCES, so isAdLike never places
  // them in marketing_kpis_daily and they need no entry in the map. Named
  // here, with the slug asserted, so the exemption cannot rot into a silent
  // hole if DIRECT_SYNC_SOURCES is ever trimmed.
  const SHIELDED_BY_DIRECT = { google_ads: 'google_ads', meta_ads: 'facebook' };
  let checked = 0;
  for (const platform of platforms) {
    const direct = SHIELDED_BY_DIRECT[platform];
    if (direct) {
      assert.ok(DIRECT_SYNC_SOURCES.includes(direct),
        `${platform} is exempt here because Windsor's "${direct}" is a direct-sync source, and it no longer is`);
      continue;
    }
    // Keyed by WINDSOR's slug, not by SILO's platform, so every slug that
    // RESOLVES to this platform has to be covered -- `snapchat` and
    // `snapchat_ads` both become `snapchat_ads`.
    for (const slug of [platform, platform.replace(/_ads$/, '')]) {
      if (adPlatformName(slug) !== platform) continue;
      checked += 1;
      assert.equal(NATIVE_CONNECTION_TABLES[slug]?.match?.platform, platform,
        `Windsor slug "${slug}" resolves to ${platform}, which SILO syncs natively, but that slug is not in NATIVE_CONNECTION_TABLES -- a company running both would get two row sets for the same days and every spend and ROAS figure would double`);
    }
  }
  // If the derivation above ever stops producing slugs, the loop passes by
  // doing nothing, which is the one way this guard could go quiet.
  assert.ok(checked >= 4, `only ${checked} slug(s) were checked; the platform list or adPlatformName changed shape`);
});

await test('the map stays data: every entry names a table, and any filter is plain columns', () => {
  for (const [dsId, entry] of Object.entries(NATIVE_CONNECTION_TABLES)) {
    assert.equal(typeof entry.table, 'string', `${dsId} names no table`);
    for (const [col, val] of Object.entries(entry.match || {})) {
      assert.match(col, /^[a-z][a-z0-9_]*$/, `${dsId}.${col} is not a column name`);
      assert.equal(typeof val, 'string');
    }
  }
});

/* The BROWSER's own copy of the same fact.
 *
 * `NATIVE_INTEGRATIONS` in v2/windsor-picker.js decides which sources the
 * Windsor picker groups as SILO's own and points at SILO's connector. It is
 * presentation -- the grouping is never a filter, and supersededByNative above
 * is what actually keeps one writer per day -- but it is still the same fact
 * written twice, and Amazon and Snapchat were both missing from it while being
 * native here. Deriving the requirement from this map means the next connector
 * cannot be named in one place and forgotten in the other.
 *
 * This assertion lives in THIS suite, not beside the picker's own unit tests,
 * because only this one is gated on windsor-sync-core.mjs: a change that adds a
 * source to the map and touches no v2/ file would never have run it there.
 * v2/windsor-picker.js is in the same scope list, so a change to either side
 * runs it.
 *
 * DIRECT_SYNC_SOURCES are shielded from placement by a different mechanism and
 * are not in this map, so they are asserted by name -- short and explicit,
 * which is what an exemption has to be. */
test('every source native here is grouped as SILO’s own in the picker', async () => {
  const { NATIVE_CONNECTION_TABLES, DIRECT_SYNC_SOURCES } = await loadCore();
  let src = fs.readFileSync(new URL('../../v2/windsor-picker.js', import.meta.url), 'utf8');
  if (MUT === 'pickerdrop') {
    const before = src;
    src = src.replace("    snapchat: 'Snapchat Ads', snapchat_ads: 'Snapchat Ads',\n", '');
    assert.notEqual(src, before, 'pickerdrop mutation is stale: its target text is gone');
  }
  const win = {};
  new Function('window', src)(win);
  const nativeIntegration = win.WindsorPicker.nativeIntegration;

  const missing = Object.keys(NATIVE_CONNECTION_TABLES).filter((slug) => !nativeIntegration(slug));
  assert.deepEqual(missing, [],
    `native to the sync but offered as an ordinary Windsor source: ${missing.join(', ')}`);
  for (const slug of DIRECT_SYNC_SOURCES) {
    assert.ok(nativeIntegration(slug), `${slug} syncs directly and must still be grouped as SILO's own`);
  }
});
