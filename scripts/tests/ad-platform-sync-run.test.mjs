/** "Sync now" for Google Ads / GA4 / Meta Ads (supabase/functions/ad-platform-sync-run).
 *
 * Runs the REAL handler wired to the REAL sync core (the function's own copy),
 * with Google answered by a fake fetch and Supabase by an in-memory fake, so
 * the path a click takes is the path tested -- not a helper in isolation.
 *
 * Run: node scripts/tests/ad-platform-sync-run.test.mjs
 * Mutations (each must fail the suite): AD_SYNC_RUN_MUTATION=
 *   no-rls-check | no-account-check | no-clamp | job-not-failed |
 *   unchecked-token | unchecked-meta | unchecked-job-success | silent-unrecorded |
 *   no-act-prefix | google-env-for-meta | no-fail-stamp | stale-success |
 *   unclassified-failure | zero-not-noted
 */
import assert from 'node:assert/strict';
import { withAdSyncLease } from '../lib/ad-sync-lease.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FN = 'supabase/functions/ad-platform-sync-run';
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const mutation = process.env.AD_SYNC_RUN_MUTATION || '';
const MUTATIONS = {
  'no-rls-check': ["if (visErr || !visible) return json({ error: 'Connection not found' }, 404);", ''],
  'no-account-check': ['if (!conn[ACCOUNT_FIELD[conn.platform]]) {', 'if (false) {'],
  'no-clamp': ['Math.min(days, MAX_DAYS_BACK)', 'days'],
  'job-not-failed': ["update({ status: 'error',", "update({ status: 'running',"],
  'unchecked-token': ["check(await service.from('ad_platform_connections')\n            .update({\n              access_token", "(await service.from('ad_platform_connections')\n            .update({\n              access_token"],
  'unchecked-meta': ["check(await service.from('ad_platform_connections')\n        .update({\n          meta:", "(await service.from('ad_platform_connections')\n        .update({\n          meta:"],
  'unchecked-job-success': ["check(await service.from('sync_jobs')\n        .update({ status: 'success'", "(await service.from('sync_jobs')\n        .update({ status: 'success'"],
  'silent-unrecorded': ["const unrecorded = res?.error", "const unrecorded = false"],
  'no-act-prefix': ["meta_ad_account_id: metaAccountId(conn.meta_ad_account_id)", "meta_ad_account_id: conn.meta_ad_account_id"],
  'google-env-for-meta': ["if (GOOGLE_PLATFORMS.includes(conn.platform) && (!googleEnv.GOOGLE_CLIENT_ID", "if (true && (!googleEnv.GOOGLE_CLIENT_ID"],
  // The failure reaches sync_jobs but not the connection, so the page cannot
  // tell WHICH connection broke and shows nothing.
  'no-fail-stamp': ["      await stampOutcome({\n        last_sync: syncOutcome({ at: now().toISOString(), ok: false, error: message, clientBlock }),\n      });\n", ''],
  // A success leaves the previous failure standing, so the card goes on
  // saying the feed is broken after it has healed.
  // A manual failure stores no client_block, so the card offers a Retry for
  // an account only its owner can fix.
  'unclassified-failure': ['const clientBlock = clientSideReason?.(message) ?? null;', 'const clientBlock = null;'],
  'stale-success': ['            last_sync: syncOutcome({\n              at: result.synced_at, ok: true, warning: result.warning || null,\n              rowsWritten: result.kpi_rows_upserted,\n            }),\n', ''],
  // A successful run that wrote nothing stops saying so on the card.
  'zero-not-noted': ['              rowsWritten: result.kpi_rows_upserted,\n', ''],
};
assert.ok(mutation === '' || MUTATIONS[mutation], `Unknown mutation ${mutation}`);

let handlerSrc = read(`${FN}/handler.mjs`);

// EVERY pattern is checked on EVERY run, not just the one being applied.
//
// A mutation whose pattern has drifted out of the source still exits
// non-zero -- on this setup assertion, before the handler is even imported --
// and the CI loop reads any non-zero exit as "the guard is tested". So a
// stale pattern leaves a guard silently unguarded while the step stays
// green. Checking all of them here moves that failure into the ORDINARY run,
// which is the one CI reads for its own sake. (Found by review cycle 2 of
// #1224, where no-fail-stamp had drifted a commit earlier.)
for (const [name, [from]] of Object.entries(MUTATIONS)) {
  assert.ok(handlerSrc.includes(from), `mutation ${name} no longer matches the source: fix its pattern, or the guard it tests is untested`);
}

if (MUTATIONS[mutation]) {
  const [from, to] = MUTATIONS[mutation];
  handlerSrc = handlerSrc.replace(from, to);
}
const H = await import('data:text/javascript,' + encodeURIComponent(handlerSrc));
const core = await import(join(ROOT, FN, 'lib/ad-platforms-sync-core.mjs'));
const { clientSideReason } = await import(join(ROOT, FN, 'lib/ad-sync-client-errors.mjs'));

let n = 0;
const test = async (name, fn) => { await fn(); n += 1; console.log(`ok ${n} - ${name}`); };

// ── fakes ───────────────────────────────────────────────────────────────────
const CO = 'co-1';
const USER = { id: 'user-1' };
// failUpdate(table, patch) -> true makes that write return { error } the way
// PostgREST does: resolved, never thrown.
function makeDb({ rows, visibleIds = null, failUpdate = () => false }) {
  const log = { inserts: [], updates: [], upserts: [] };
  const tables = { ad_platform_connections: rows, sync_jobs: [], marketing_kpis_daily: [] };
  function query(table, { rls }) {
    const filters = [];
    const api = {
      select() { return api; },
      eq(col, val) { filters.push([col, val]); return api; },
      async maybeSingle() {
        let found = (tables[table] || []).filter((r) => filters.every(([c, v]) => r[c] === v));
        if (rls && table === 'ad_platform_connections') found = found.filter((r) => (visibleIds ?? []).includes(r.id));
        return { data: found[0] ?? null, error: null };
      },
      insert(row) {
        const rec = { id: `job-${tables.sync_jobs.length + 1}`, ...row };
        tables[table].push(rec); log.inserts.push({ table, row: rec });
        return { select: () => ({ single: async () => ({ data: { id: rec.id }, error: null }) }) };
      },
      update(patch) {
        return {
          async eq(col, val) {
            log.updates.push({ table, patch, where: [col, val] });
            if (failUpdate(table, patch)) return { data: null, error: { message: `injected ${table} failure` } };
            for (const r of tables[table] || []) if (r[col] === val) Object.assign(r, patch);
            return { error: null };
          },
        };
      },
      async upsert(piece) { log.upserts.push({ table, rows: piece }); tables[table].push(...piece); return { error: null }; },
    };
    return api;
  }
  const service = {
    rpc: async () => ({ data: true }),
    auth: { getUser: async (t) => (t === 'good-jwt' ? { data: { user: USER }, error: null } : { data: { user: null }, error: { message: 'bad' } }) },
    from: (t) => query(t, { rls: false }),
  };
  const userClientFor = () => ({ from: (t) => query(t, { rls: true }) });
  return { service, userClientFor, tables, log };
}

const ENV = { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'sec', GOOGLE_ADS_DEVELOPER_TOKEN: 'dev' };
const adsConn = (over = {}) => ({
  id: 'c-ads', company_entity_id: CO, platform: 'google_ads', is_active: true, sync_enabled: true,
  refresh_token: 'rt', google_customer_id: '123-456-7890', days_back: null, meta: { keep: 1 }, ...over,
});
const metaConn = (over = {}) => ({
  id: 'c-meta', company_entity_id: CO, platform: 'meta_ads', is_active: true, sync_enabled: true,
  access_token: 'EAAtoken', meta_ad_account_id: '28476042445410282', days_back: null,
  meta: { history_backfill_pending: true }, ...over,
});
const req = (body, jwt = 'good-jwt') => new Request('https://x/functions/v1/ad-platform-sync-run', {
  method: 'POST', headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

// Google, answered in the shapes the core reads.
const googleCalls = [];
function fakeGoogle({ adsStatus = 200, rows = null } = {}) {
  googleCalls.length = 0;
  globalThis.fetch = async (url, opts = {}) => {
    googleCalls.push({ url: String(url), method: opts.method, body: opts.body });
    if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'at-fresh', expires_in: 3600 }), { status: 200 });
    }
    if (String(url).includes('googleAds:search')) {
      if (adsStatus !== 200) return new Response('{"error":{"message":"PERMISSION_DENIED"}}', { status: adsStatus });
      // `rows: []` is a vendor that answered and had nothing to say -- the
      // shape that used to read as a finished import.
      return new Response(JSON.stringify({ results: rows ?? [
        { customer: { id: '1234567890', descriptiveName: 'Demo' }, campaign: { id: '11', name: 'Brand' },
          segments: { date: '2026-09-28' }, metrics: { impressions: '100', clicks: '7', costMicros: '2500000', conversions: 1, conversionsValue: 40 } },
        { customer: { id: '1234567890', descriptiveName: 'Demo' }, campaign: { id: '11', name: 'Brand' },
          segments: { date: '2026-09-29' }, metrics: { impressions: '90', clicks: '5', costMicros: '1000000', conversions: 0, conversionsValue: 0 } },
      ] }), { status: 200 });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
}
const handlerFor = (db, env = ENV) => H.createHandler({
  service: db.service, userClientFor: db.userClientFor, googleEnv: env, runConnectionSync: core.runConnectionSync,
  syncOutcome: core.syncOutcome, clientSideReason, withAdSyncLease,
  now: () => new Date('2026-09-30T20:00:00Z'),
});

// ── tests ───────────────────────────────────────────────────────────────────
await test('the function ships exact copies of the nightly sync libraries', () => {
  for (const f of ['ad-platforms-sync-core.mjs', 'shopify-sync-core.mjs', 'shopify-scopes.mjs', 'ad-sync-client-errors.mjs', 'ad-sync-lease.mjs']) {
    assert.equal(read(`${FN}/lib/${f}`), read(`scripts/lib/${f}`), `${FN}/lib/${f} has drifted from scripts/lib/${f}`);
  }
});

await test('a click syncs the account through the real core and records the job', async () => {
  fakeGoogle();
  const db = makeDb({ rows: [adsConn()], visibleIds: ['c-ads'] });
  const res = await handlerFor(db)(req({ connection_id: 'c-ads' }));
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.ok, true);
  assert.equal(body.kpi_rows_upserted, 2);
  assert.deepEqual(body.window, { startDate: '2026-08-31', endDate: '2026-09-30' });
  // Rows landed where the nightly writes them, on its identity key.
  assert.equal(db.tables.marketing_kpis_daily.length, 2);
  assert.ok(db.tables.marketing_kpis_daily.every((r) => r.company_entity_id === CO && r.platform === 'google_ads' && r.row_hash));
  // Read-only against Google: only a token refresh and searches.
  assert.ok(googleCalls.every((c) => c.url.startsWith('https://oauth2.googleapis.com/token') || c.url.includes('googleAds:search')));
  assert.ok(!googleCalls.some((c) => /:mutate/.test(c.url)));
  const job = db.tables.sync_jobs[0];
  assert.equal(job.job_type, 'google_ads_kpis');
  assert.equal(job.status, 'success');
  assert.equal(job.created_by, USER.id);
  assert.deepEqual(job.params, { trigger: 'manual', ad_connection_id: 'c-ads', days_back: 30 });
  const conn = db.tables.ad_platform_connections[0];
  assert.equal(conn.access_token, 'at-fresh');
  assert.equal(conn.meta.keep, 1);
  assert.ok(conn.meta.last_sync_at);
});

await test('a connection the caller cannot read through RLS is refused before anything runs', async () => {
  fakeGoogle();
  const db = makeDb({ rows: [adsConn()], visibleIds: [] });
  const res = await handlerFor(db)(req({ connection_id: 'c-ads' }));
  assert.equal(res.status, 404);
  assert.equal(db.tables.sync_jobs.length, 0);
  assert.equal(googleCalls.length, 0);
});

await test('no or bad token is 401', async () => {
  const db = makeDb({ rows: [adsConn()], visibleIds: ['c-ads'] });
  assert.equal((await handlerFor(db)(req({ connection_id: 'c-ads' }, 'nope'))).status, 401);
  const noAuth = new Request('https://x', { method: 'POST', body: '{}' });
  assert.equal((await handlerFor(db)(noAuth)).status, 401);
});

await test('refusals name what to do, and record no job', async () => {
  const cases = [
    [adsConn({ platform: 'search_console' }), 400, /Google Ads, GA4, Meta Ads, TikTok Ads and Snapchat Ads/],
    [adsConn({ platform: 'tiktok_ads', refresh_token: null, access_token: null }), 409, /Connect TikTok again/],
    [adsConn({ platform: 'tiktok_ads', refresh_token: null, access_token: 'tt', tiktok_advertiser_id: null }), 409,
      /Choose a TikTok advertiser/],
    [metaConn({ access_token: null }), 409, /Replace token/],
    [metaConn({ meta_ad_account_id: null }), 409, /Choose a Meta ad account/],
    [adsConn({ is_active: false }), 409, /inactive/],
    [adsConn({ refresh_token: null }), 409, /Reconnect/],
    [adsConn({ google_customer_id: null }), 409, /Choose a Google Ads account/],
    [adsConn({ platform: 'ga4', google_customer_id: null, ga4_property_id: null }), 409, /Choose a GA4 property/],
  ];
  for (const [conn, status, re] of cases) {
    fakeGoogle();
    const db = makeDb({ rows: [conn], visibleIds: [conn.id] });
    const res = await handlerFor(db)(req({ connection_id: conn.id }));
    const body = await res.json();
    assert.equal(res.status, status, JSON.stringify(body));
    assert.match(body.error, re);
    assert.equal(db.tables.sync_jobs.length, 0);
    assert.equal(googleCalls.length, 0);
  }
});

await test('missing server configuration is 503, not a failed job', async () => {
  const db = makeDb({ rows: [adsConn()], visibleIds: ['c-ads'] });
  const res = await handlerFor(db, { ...ENV, GOOGLE_ADS_DEVELOPER_TOKEN: '' })(req({ connection_id: 'c-ads' }));
  assert.equal(res.status, 503);
  assert.equal(db.tables.sync_jobs.length, 0);
});

await test('a wide configured window is clamped to fit the request', () => {
  assert.equal(H.planSyncRun(adsConn({ days_back: 400 })).daysBack, H.MAX_DAYS_BACK);
  assert.equal(H.planSyncRun(adsConn({ days_back: 7 })).daysBack, 7);
  assert.equal(H.planSyncRun(adsConn({ days_back: 0 })).daysBack, H.DEFAULT_DAYS_BACK);
  assert.equal(H.planSyncRun(adsConn({ days_back: 'x' })).daysBack, H.DEFAULT_DAYS_BACK);
});

await test('a fully configured TikTok connection is sync-now eligible, and records tiktok_ads_kpis', () => {
  const tiktok = adsConn({
    id: 'c-tt', platform: 'tiktok_ads', refresh_token: null,
    access_token: 'tt-token', google_customer_id: null, tiktok_advertiser_id: '7012345678901234567',
  });
  const plan = H.planSyncRun(tiktok);
  assert.equal(plan.ok, true);
  assert.equal(plan.daysBack, H.DEFAULT_DAYS_BACK);
  // TikTok has no refresh token by design, so the Google branch must not
  // demand one of it: that is what used to make this connection unsyncable.
  assert.equal(H.JOB_TYPES.tiktok_ads, 'tiktok_ads_kpis');
});

await test('a Google refusal marks the job failed and says why', async () => {
  fakeGoogle({ adsStatus: 403 });
  const db = makeDb({ rows: [adsConn()], visibleIds: ['c-ads'] });
  const res = await handlerFor(db)(req({ connection_id: 'c-ads' }));
  const body = await res.json();
  assert.equal(res.status, 502);
  assert.equal(body.ok, false);
  assert.match(body.error, /PERMISSION_DENIED/);
  const job = db.tables.sync_jobs[0];
  assert.equal(job.status, 'error');
  assert.match(job.error, /PERMISSION_DENIED/);
  assert.ok(job.finished_at);
  assert.equal(db.tables.marketing_kpis_daily.length, 0);
});

await test('a failed write never answers ok, and never leaves the job silently running', async () => {
  const cases = [
    ['refreshed token', (t, p) => t === 'ad_platform_connections' && 'access_token' in p, /refreshed token/, 502],
    ['last sync time', (t, p) => t === 'ad_platform_connections' && 'meta' in p, /Synced 2 rows, but Could not record the sync time/, 500],
    ['job success', (t, p) => t === 'sync_jobs' && p.status === 'success', /Synced 2 rows, but Could not record the sync job as finished/, 500],
  ];
  for (const [what, failUpdate, re, status] of cases) {
    fakeGoogle();
    const db = makeDb({ rows: [adsConn()], visibleIds: ['c-ads'], failUpdate });
    const res = await handlerFor(db)(req({ connection_id: 'c-ads' }));
    const body = await res.json();
    assert.equal(res.status, status, `${what}: ${JSON.stringify(body)}`);
    assert.equal(body.ok, false, what);
    assert.match(body.error, re, what);
    assert.equal(db.tables.sync_jobs[0].status, 'error', `${what}: job must end as error`);
  }
});

await test('when the failure itself cannot be recorded, the answer says the job may still read running', async () => {
  // Google refuses, then the error write fails too.
  fakeGoogle({ adsStatus: 403 });
  let db = makeDb({ rows: [adsConn()], visibleIds: ['c-ads'], failUpdate: (t) => t === 'sync_jobs' });
  let res = await handlerFor(db)(req({ connection_id: 'c-ads' }));
  let body = await res.json();
  assert.equal(body.ok, false);
  assert.match(body.error, /PERMISSION_DENIED/);
  assert.match(body.error, /could not be recorded.*may still read as running/);
  assert.equal(db.tables.sync_jobs[0].status, 'running');
  // Rows land, then every job write fails: still never ok.
  fakeGoogle();
  db = makeDb({ rows: [adsConn()], visibleIds: ['c-ads'], failUpdate: (t) => t === 'sync_jobs' });
  res = await handlerFor(db)(req({ connection_id: 'c-ads' }));
  body = await res.json();
  assert.equal(res.status, 500);
  assert.equal(body.ok, false);
  assert.match(body.error, /could not be recorded.*may still read as running/);
});

// Meta's Graph insights, in the shape fetchMetaAdsRows reads: one campaign row
// per day in the first chunk, empty after.
const metaCalls = [];
function fakeMeta({ status = 200 } = {}) {
  metaCalls.length = 0;
  globalThis.fetch = async (url) => {
    const u = String(url);
    metaCalls.push(u);
    if (!u.startsWith('https://graph.facebook.com/')) throw new Error(`unexpected fetch ${u}`);
    if (status !== 200) return new Response('{"error":{"message":"(#200) no ads_read","code":200}}', { status });
    // The custom-conversion NAME lookup (20261104000500) is a different edge
    // with no time_range. It is answered empty here: this suite is about the
    // KPI sync, and the names are a label the sync degrades without.
    if (u.includes('/customconversions?')) return new Response('{"data":[]}', { status: 200 });
    const range = JSON.parse(new URL(u).searchParams.get('time_range'));
    const data = range.since === '2026-08-31' ? [
      { account_id: '28476042445410282', account_name: 'Bat Nutz', campaign_id: '9', campaign_name: 'Launch',
        date_start: '2026-08-31', date_stop: '2026-08-31', impressions: '1000', clicks: '20', spend: '12.50' },
    ] : [];
    return new Response(JSON.stringify({ data }), { status: 200 });
  };
}

await test('Meta: a click syncs the daily campaign totals, with no Google configuration needed', async () => {
  fakeMeta();
  const db = makeDb({ rows: [metaConn()], visibleIds: ['c-meta'] });
  const res = await handlerFor(db, { GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', GOOGLE_ADS_DEVELOPER_TOKEN: '' })(req({ connection_id: 'c-meta' }));
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.kpi_rows_upserted, 1);
  assert.equal(body.scope, 'campaign_totals');
  assert.deepEqual(body.nightly_only, ['ad-level rows', 'creative images', 'Page posts']);
  // Every Graph call must carry the act_ prefix the stored id lacks -- the
  // insights calls and the custom-conversion name lookup alike.
  assert.ok(metaCalls.length > 0 && metaCalls.every((u) => u.includes('/act_28476042445410282/')),
    'the stored id has no act_ prefix; the request must carry one');
  const insightCalls = metaCalls.filter((u) => u.includes('/insights?'));
  assert.ok(insightCalls.length > 0, 'insights were requested');
  assert.ok(insightCalls.every((u) => new URL(u).searchParams.get('level') === 'campaign'), 'campaign totals only, never ad level');
  const row = db.tables.marketing_kpis_daily[0];
  assert.equal(row.platform, 'meta_ads');
  assert.equal(row.company_entity_id, CO);
  const job = db.tables.sync_jobs[0];
  assert.equal(job.job_type, 'meta_ads_kpis');
  assert.equal(job.status, 'success');
  const conn = db.tables.ad_platform_connections[0];
  assert.equal(conn.meta_ad_account_id, '28476042445410282', 'the stored id is not rewritten');
  assert.equal(conn.meta.history_backfill_pending, true, 'Sync now does not consume the nightly history import');
  assert.ok(conn.meta.last_sync_at);
});

await test('Meta: an id already carrying act_ is used as is', () => {
  assert.equal(H.metaAccountId('act_123'), 'act_123');
  assert.equal(H.metaAccountId('123'), 'act_123');
  assert.equal(H.metaAccountId(' 123 '), 'act_123');
  assert.equal(H.metaAccountId(null), '');
});

await test('Meta: a refusal marks the job failed and says why', async () => {
  fakeMeta({ status: 403 });
  const db = makeDb({ rows: [metaConn()], visibleIds: ['c-meta'] });
  const res = await handlerFor(db)(req({ connection_id: 'c-meta' }));
  const body = await res.json();
  assert.equal(res.status, 502);
  assert.match(body.error, /ads_read/);
  assert.equal(db.tables.sync_jobs[0].status, 'error');
});

await test('every platform this function runs can name its own account', () => {
  // The refusal reads `Choose a ${ACCOUNT_NOUN[platform]} on this row first`,
  // so a platform in SYNC_RUN_PLATFORMS with no noun answers "Choose a
  // undefined on this row first" -- shown to the customer verbatim, because
  // Integrations renders Sync now on every such row whether or not an account
  // is chosen.
  // The two maps are module-private, so they are read from the source.
  const src = read('supabase/functions/ad-platform-sync-run/handler.mjs');
  const nouns = [...src.matchAll(/const ACCOUNT_NOUN = \{([\s\S]*?)\};/g)]
    .flatMap((m) => [...m[1].matchAll(/([a-z0-9_]+):\s*'/g)].map((x) => x[1]));
  const accountFields = [...src.matchAll(/const ACCOUNT_FIELD = \{([\s\S]*?)\};/g)]
    .flatMap((m) => [...m[1].matchAll(/([a-z0-9_]+):\s*'/g)].map((x) => x[1]));
  for (const p of H.SYNC_RUN_PLATFORMS) {
    assert.ok(accountFields.includes(p), `${p} runs here but ACCOUNT_FIELD cannot name its account column`);
    assert.ok(nouns.includes(p), `${p} runs here but ACCOUNT_NOUN cannot name its account, so the refusal says "Choose a undefined"`);
  }
});

await test('no path writes a refreshed token without checking that the write landed', () => {
  // Three callers refresh a token: the manual Sync now (this handler), the
  // nightly orchestrator, and the connection test. Each used its own inline
  // update, and two of them ignored the returned `error` -- so a rotated
  // Snapchat refresh token could be lost while the run reported success,
  // leaving the row with a credential Snap may no longer honour and the next
  // run unable to refresh. Each now goes through a checked writer, and this
  // guard is what keeps the fourth caller from repeating it.
  const checked = [
    // file, the call that must carry the write, what must NOT sit beside it
    ['supabase/functions/ad-platform-sync-run/handler.mjs', /check\(await service\.from\('ad_platform_connections'\)/],
    ['scripts/ad-platforms-sync.mjs', /saveRefreshedToken\(supabase, connection\.id/],
    ['supabase/functions/test-ad-platform-connection/index.ts', /saveSnapchatTokens\(service, String\(conn\.id\)/],
  ];
  for (const [file, must] of checked) {
    assert.match(read(file), must, `${file} no longer writes its refreshed token through a checked path`);
  }
  // And the two writers both refuse to lose a ROTATION quietly.
  assert.match(read('scripts/lib/ad-platforms-sync-core.mjs'),
    /throw new Error\(`Could not save the rotated refresh token/,
    'saveRefreshedToken no longer fails the run when a rotated refresh token cannot be stored');
  assert.match(read('supabase/functions/test-ad-platform-connection/index.ts'),
    /throw new Error\(`Could not save the rotated Snapchat refresh token/,
    'the connection test no longer fails when a rotated refresh token cannot be stored');
});

await test('a refusal that says "click Reconnect" names a row that HAS one', () => {
  // The button is rendered for Google and Meta only. A refusal that tells
  // somebody to press it on a Snapchat or TikTok row sends them looking for a
  // control that is not there, and the real remedy goes unsaid.
  const page = read('v2/integrations.html');
  const src = read('supabase/functions/ad-platform-sync-run/handler.mjs');
  // Which platforms the page actually renders Reconnect for, read from the
  // page rather than restated here.
  const rendersReconnect = [...page.matchAll(/\$\{([^}]*?)\s*\?\s*`<button[^`]*?reconnectAdConnection/g)]
    .map((m) => m[1]).join(' ');
  assert.match(rendersReconnect, /GOOGLE_PLATFORMS/, 'the page no longer renders Reconnect the way this check reads it');
  for (const m of src.matchAll(/conn\.platform === '([a-z0-9_]+)'[^}]*?error: '([^']*Reconnect[^']*)'/g)) {
    assert.fail(`${m[1]}'s refusal says "${m[2]}" but Integrations renders no Reconnect button for it`);
  }
});

await test('every account field Integrations READS is in the column list it SELECTS', () => {
  // The page selects ad_platform_connections by an explicit column list,
  // because the table grants SELECT per column. A platform whose account field
  // is in AD_ACCOUNT_FIELD but NOT in AD_ACCOUNT_COLUMNS is the quietest bug
  // this page can have: no error, no degraded read, just `undefined` -- so a
  // connection that IS chosen and IS syncing renders forever as "nothing syncs
  // until you choose", its button says Choose instead of Change, and accepting
  // that prompt overwrites a working account id. Caught here rather than in a
  // browser suite because a mock answers whatever columns it likes.
  const page = read('v2/integrations.html');
  const columns = page.match(/const AD_ACCOUNT_COLUMNS = '([^']*)'/)[1]
    .split(',').map((c) => c.trim()).filter(Boolean);
  const fields = [...page.matchAll(/const AD_ACCOUNT_FIELD = \{([\s\S]*?)\};/g)]
    .flatMap((m) => [...m[1].matchAll(/:\s*'([a-z0-9_]+)'/g)].map((x) => x[1]));
  assert.ok(fields.length >= 6, `expected the account-field map, found ${fields.length} entries`);
  for (const f of fields) {
    assert.ok(columns.includes(f),
      `${f} is read from a connection row but is not in AD_ACCOUNT_COLUMNS, so it is never selected`);
  }
  // The picker writes these too, and a written column that is never read back
  // leaves the page showing the pre-save state.
  for (const f of ['snapchat_timezone', 'amazon_region']) {
    assert.ok(columns.includes(f), `${f} is written by the account picker but never selected back`);
  }
});

await test('Integrations offers Sync now on every platform this function runs, calling this function', () => {
  const page = read('v2/integrations.html');
  assert.match(page, /const SYNC_NOW_PLATFORMS = \['google_ads', 'ga4', 'meta_ads', 'tiktok_ads', 'snapchat_ads'\];/);
  assert.match(page, /SYNC_NOW_PLATFORMS\.includes\(row\.platform\) \? `<button[^`]*syncAdConnection\('\$\{row\.id\}', this\)/);
  assert.match(page, /\$\{FUNCTIONS_URL\}\/ad-platform-sync-run`/);
  // The page's list and the function's must stay equal: a platform offered
  // here that the handler refuses is a button that can only fail, and one the
  // handler runs but the page hides is a connection that waits for the
  // nightly for no reason.
  const inPage = page.match(/const SYNC_NOW_PLATFORMS = \[([^\]]*)\]/)[1]
    .split(',').map((x) => x.trim().replace(/'/g, '')).filter(Boolean);
  assert.deepEqual(inPage, H.SYNC_RUN_PLATFORMS);
  // Every ad card draws its rows through the one row template above, so these
  // guards are the whole rule -- no card may grow a Sync now button of its own
  // that this list does not govern. Exactly two call sites: the row's action
  // and the Retry on a failed-sync line, and the second is additionally
  // withheld when the failure is the client's to fix, where a retry can only
  // fail again.
  assert.match(page, /const canRetrySync = SYNC_NOW_PLATFORMS\.includes\(row\.platform\) && !clientBlock;/);
  assert.match(page, /\$\{canRetrySync\s*\n?\s*\? `<div[^`]*syncAdConnection\('\$\{row\.id\}', this\)/);
  assert.equal((page.match(/syncAdConnection\('\$\{row\.id\}', this\)/g) || []).length, 2);
});

await test('a failed sync is recorded on the connection, not only in sync_jobs', async () => {
  // sync_jobs carries company + job_type and no connection id, so with two
  // Google Ads accounts in one company it cannot say which one failed. The
  // page renders meta.last_sync; without this stamp a nightly or manual
  // failure is invisible to the customer.
  fakeGoogle({ adsStatus: 403 });
  const db = makeDb({ rows: [adsConn()], visibleIds: ['c-ads'] });
  const res = await handlerFor(db)(req({ connection_id: 'c-ads' }));
  assert.equal(res.status, 502);
  const stamped = db.tables.ad_platform_connections.find((r) => r.id === 'c-ads');
  assert.equal(stamped.meta.last_sync.ok, false);
  assert.match(stamped.meta.last_sync.error, /PERMISSION_DENIED/);
  assert.ok(stamped.meta.last_sync.at, 'the stamp says when, so a stale failure can be told from a fresh one');
  assert.equal(stamped.meta.keep, 1, 'the rest of meta survives the stamp');
  // The existing audit record is untouched: this is the customer-facing half.
  assert.equal(db.tables.sync_jobs[0].status, 'error');
});

await test('a sync that succeeds clears the failure the page is showing', async () => {
  fakeGoogle();
  const db = makeDb({
    rows: [adsConn({ meta: { last_sync: { at: '2026-09-29T00:00:00Z', ok: false, error: 'older failure' } } })],
    visibleIds: ['c-ads'],
  });
  const res = await handlerFor(db)(req({ connection_id: 'c-ads' }));
  assert.equal(res.status, 200);
  const stamped = db.tables.ad_platform_connections.find((r) => r.id === 'c-ads');
  assert.equal(stamped.meta.last_sync.ok, true);
  assert.equal(stamped.meta.last_sync.error, undefined,
    'a success must not keep the old error text, or the card goes on saying the feed is broken');
});

await test('a run that wrote nothing leaves that on the card, not a healthy row', async () => {
  /* The run reached the vendor and did not fail, so this is not the error
     stamp -- but a healthy card over an account with real spend is how a
     broken import stays invisible. The toast only appears on a manual Sync
     now and only for fifteen seconds; the stamp is what the card reads. */
  fakeGoogle({ rows: [] });
  const db = makeDb({ rows: [adsConn()], visibleIds: ['c-ads'] });
  const res = await handlerFor(db)(req({ connection_id: 'c-ads' }));
  assert.equal(res.status, 200);
  const stamped = db.tables.ad_platform_connections.find((r) => r.id === 'c-ads');
  assert.equal(stamped.meta.last_sync.ok, true, 'it is a warning, not a failure: a retry stays on offer');
  assert.match(stamped.meta.last_sync.warning || '', /no daily rows/,
    'zero rows is on the record, so the card can say so');
});

await test('a manual failure the CLIENT owns is classified, as the nightly classifies it', async () => {
  // Otherwise the card offers "Retry sync now" for an account that was
  // cancelled or whose access was revoked -- a button that can only fail
  // again -- and a manual attempt can downgrade a nightly failure that the
  // same allowlist HAD classified.
  globalThis.fetch = async (url) => {
    if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'at', expires_in: 3600 }), { status: 200 });
    }
    return new Response('{"error":{"message":"CUSTOMER_NOT_ENABLED"}}', { status: 403 });
  };
  const db = makeDb({ rows: [adsConn()], visibleIds: ['c-ads'] });
  const res = await handlerFor(db)(req({ connection_id: 'c-ads' }));
  assert.equal(res.status, 502);
  const stamped = db.tables.ad_platform_connections.find((r) => r.id === 'c-ads');
  assert.equal(stamped.meta.last_sync.ok, false);
  assert.match(stamped.meta.last_sync.client_block, /not enabled/,
    'the same reason the nightly would have recorded');
});

console.log(`\n${n} passed`);

await test('an active import refuses a manual overlap without writes', async () => {
  const db = makeDb({ rows: [metaConn()], visibleIds: ['c-meta'] });
  db.service.rpc = async () => ({ data: false });
  const response = await handlerFor(db)(req({ connection_id: 'c-meta' }));
  assert.equal(response.status, 409);
  assert.equal(db.log.inserts.length, 0);
});
await test('missing locking migration fails closed without provider writes', async () => {
  const db = makeDb({ rows: [metaConn()], visibleIds: ['c-meta'] });
  db.service.rpc = async () => ({ error: { message: 'function missing' } });
  const response = await handlerFor(db)(req({ connection_id: 'c-meta' }));
  assert.equal(response.status, 503);
  assert.equal(db.log.inserts.length, 0);
});

await test('lease loss prevents all later data and bookkeeping writes', async () => {
  const db = makeDb({ rows: [metaConn()], visibleIds: ['c-meta'] });
  let lose; let updatesAtLoss; let insertsAtLoss;
  const handler = H.createHandler({ service: db.service, userClientFor: db.userClientFor, googleEnv: ENV,
    syncOutcome: core.syncOutcome, clientSideReason,
    withAdSyncLease: async ({run,onLost}) => { lose=onLost; return run(); },
    runConnectionSync: async (scoped) => {
      updatesAtLoss=db.log.updates.length; insertsAtLoss=db.log.inserts.length;
      lose(new Error('lease lost'));
      await scoped.from('ad_platform_connections').update({meta:{stale:true}}).eq('id','c-meta');
      throw new Error('must never reach');
    },
  });
  assert.equal((await handler(req({connection_id:'c-meta'}))).status,503);
  assert.equal(db.log.updates.length,updatesAtLoss);
  assert.equal(db.log.inserts.length,insertsAtLoss);
});
await test('guarded database query receives abort signal and blocks a prebuilt query', async () => {
  const controller=new AbortController(); let received; let executions=0;
  const query={abortSignal(signal){received=signal;return this;}, then(resolve){executions++;return Promise.resolve({data:[]}).then(resolve);}};
  const scoped=H.abortableSyncClient({from(){return query;}},controller.signal);
  const prebuilt=scoped.from('x'); await prebuilt;
  assert.equal(received,controller.signal); assert.equal(executions,1);
  controller.abort(new Error('lost'));
  await assert.rejects(async()=>await prebuilt,/lost/);
  assert.equal(executions,1);
});

await test('lease loss aborts an active Meta provider fetch without retry or writes', async () => {
  const db=makeDb({rows:[metaConn()],visibleIds:['c-meta']}); let lose; let calls=0; let count;
  globalThis.fetch=async (_url,opts)=> {
    calls++; assert.ok(opts.signal); count=db.log.updates.length;
    return new Promise((_resolve,reject)=>{
      opts.signal.addEventListener('abort',()=>reject(opts.signal.reason),{once:true});
      lose(new Error('lost while fetching'));
    });
  };
  const handler=H.createHandler({service:db.service,userClientFor:db.userClientFor,googleEnv:ENV,
    runConnectionSync:core.runConnectionSync,syncOutcome:core.syncOutcome,clientSideReason,
    withAdSyncLease:async({run,onLost})=>{lose=onLost;return run();},
  });
  assert.equal((await handler(req({connection_id:'c-meta'}))).status,503);
  assert.equal(calls,1); assert.equal(db.log.updates.length,count);
});

await test('provider timeout still works without a caller signal', async () => {
  const {fetchWithRetry}=await import('../../supabase/functions/ad-platform-sync-run/lib/shopify-sync-core.mjs');
  const timeout=AbortSignal.timeout; let calls=0;
  try {
    AbortSignal.timeout=()=>AbortSignal.abort(new DOMException('timeout','TimeoutError'));
    globalThis.fetch=async(_url,opts)=>{calls++;opts.signal.throwIfAborted();};
    await assert.rejects(fetchWithRetry('https://test.invalid',{},1),/timeout/);
    assert.equal(calls,1);
  } finally {AbortSignal.timeout=timeout;}
});
