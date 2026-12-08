// The Search Console top-N cache (20261208080000) against a REAL PostgreSQL
// (PGlite), as authenticated users -- not a mock, and not the service role.
// What it holds to:
//   * the cached list is the SAME list, row for row, that the live aggregate
//     returns -- the whole point of a cache nobody can tell is there;
//   * one company never reads another's top pages or queries;
//   * authenticated cannot write the cache, and anon cannot read it;
//   * a window stays current until the sync moves, and a BACKFILL that
//     rewrites history without adding a day invalidates it too;
//   * an empty window is cached, so it does not rebuild on every load;
//   * the readers stay STABLE, so Ask SILO's SELECT-only engine can call them;
//   * a cache hit does NOT run the live aggregate (it is the cost being
//     removed), proved by deleting the live function and still being served.
//
// Run:  node scripts/tests/search-console-top-cache-database.test.mjs
// Mutations (each must fail at least one assertion). The list is asserted
// against MUTATIONS below, so a name here that the file does not support, or
// one it supports and this comment omits, fails the suite rather than quietly
// documenting a command that aborts:
//   SC_TOP_MUTATION=refresh-unscoped        (the writer's delete loses its company filter)
//   SC_TOP_MUTATION=reader-ignores-fingerprint (a reader serves a stale window)
//   SC_TOP_MUTATION=fingerprint-ignores-backfill (the fingerprint stops watching synced_at)
//   SC_TOP_MUTATION=fingerprint-ignores-properties (a change of property no longer invalidates)
//   SC_TOP_MUTATION=empty-not-cached        (an empty window rebuilds every load)
//   SC_TOP_MUTATION=reader-volatile         (a reader stops being STABLE)
//   SC_TOP_MUTATION=reader-definer          (a reader becomes definer, so RLS stops scoping the cache)
//   SC_TOP_MUTATION=authenticated-writes    (authenticated keeps INSERT on the cache)
//   SC_TOP_MUTATION=window-off-by-one       (the writer and the readers resolve end_day differently)
//   SC_TOP_MUTATION=no-stamp-trigger        (the cache tables keep no stamp_company_entity_id trigger)
//   SC_TOP_MUTATION=live-drifts             (the parameterised aggregate drifts from 20260910210000's text)
//   SC_TOP_MUTATION=warm-one-company        (the service sweep stops after the first company)
//   SC_TOP_MUTATION=no-retention            (dead keys are never swept)
//   SC_TOP_MUTATION=fallback-takes-a-company (the definer fallback can be aimed at another company)
//   SC_TOP_MUTATION=refresh-trusts-caller   (the reader's door can be aimed at another company)
//   SC_TOP_MUTATION=warm-not-forced         (the sync's warm trusts the fingerprint it may have raced)
//   SC_TOP_MUTATION=unbounded-keys          (a reader may write any number of new keys)
//   SC_TOP_MUTATION=catalog-visible         (the cache tables stay visible to the model and the API)
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { pgcrypto } from './finance-db/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';

const db = new PGlite({ extensions: { pgcrypto } });
const root = new URL('../../', import.meta.url);
const MIGRATION = '20261208080000_search_console_top_cache.sql';
const dependencies = [
  '20260616060000_stamp_company_entity_id_on_insert.sql',
  '20260910180000_search_console_daily.sql',
  '20260910190000_search_console_page_absence_caveat.sql',
  '20260910200000_search_console_query_cap_caveat.sql',
  '20260910210000_search_console_overview_rpcs.sql',
  '20260914130000_search_console_newest_run_wins.sql',
];
const MUTATIONS = ['refresh-unscoped', 'reader-ignores-fingerprint', 'fingerprint-ignores-backfill',
  'fingerprint-ignores-properties', 'empty-not-cached', 'reader-volatile', 'reader-definer',
  'authenticated-writes', 'window-off-by-one', 'no-stamp-trigger',
  'live-drifts', 'warm-one-company', 'no-retention', 'fallback-takes-a-company',
  'refresh-trusts-caller', 'warm-not-forced', 'unbounded-keys', 'catalog-visible'];
const mutation = process.env.SC_TOP_MUTATION || '';
assert.ok(mutation === '' || MUTATIONS.includes(mutation), `Unknown mutation: ${mutation}`);
// A documented mutation that does not exist is a command that aborts when
// someone runs it; one that exists and is undocumented is a guard nobody knows
// how to re-prove. Both are caught here rather than in review.
{
  const documented = (await readFile(new URL(import.meta.url), 'utf8'))
    .split('\nimport ')[0]
    .split('\n')
    .map((line) => (line.match(/^\/\/\s+SC_TOP_MUTATION=([a-z-]+)/) || [])[1])
    .filter(Boolean);
  assert.deepEqual([...documented].sort(), [...MUTATIONS].sort(),
    'the mutation list in this header and MUTATIONS must name exactly the same mutations');
}

// A mutation whose needle stops matching rewrites NOTHING and the suite goes
// green, which reads as "that guard is tested". String.replace is a silent
// no-op on a miss, so every rewrite asserts the text changed.
const must = (before, after, label) => {
  if (before === after) throw new Error(`SC_TOP_MUTATION=${label} matched nothing; the file it rewrites was reformatted`);
  return after;
};

const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const first = async (sql, params = []) => (await q(sql, params))[0];
const co = randomUUID(), otherCo = randomUUID();
const userA = randomUUID(), userB = randomUUID();
const SITE = 'https://example-brand.test/';
const OTHER_SITE = 'https://other-brand.test/';
let passed = 0;

async function asRole(role, user, fn) {
  await db.exec(`set role ${role}`);
  await q("select set_config('request.jwt.claim.sub', $1, false)", [user || '']);
  try { return await fn(); }
  finally {
    await db.exec('reset role');
    await q("select set_config('request.jwt.claim.sub', '', false)");
  }
}
const asA = (fn) => asRole('authenticated', userA, fn);
const asB = (fn) => asRole('authenticated', userB, fn);
async function refused(fn, pattern, label) {
  let message = null;
  try { await fn(); } catch (error) { message = error.message; }
  assert.ok(message !== null, `${label}: expected a refusal`);
  assert.match(message, pattern, `${label}: ${message}`);
}
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (error) {
    console.error(`not ok - ${name}`);
    if (error.query) delete error.query;
    throw error;
  }
}
const addDays = (day, n) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

function mutate(sql) {
  switch (mutation) {
    case 'refresh-unscoped':
      return must(sql, sql.replace(
        `  delete from public.search_console_top_cache c
   where c.company_entity_id = p_company
     and c.kind = p_kind and c.days = v_days and c.end_day = v_end;`,
        `  delete from public.search_console_top_cache c
   where c.kind = p_kind and c.days = v_days and c.end_day = v_end;`), mutation);
    case 'reader-ignores-fingerprint':
      return must(sql, sql.replaceAll(
        '          and s.fingerprint = public.search_console_top_fingerprint(v_company)) then',
        '          and true) then'), mutation);
    case 'fingerprint-ignores-backfill':
      return must(sql, sql.replace(
        "         coalesce(extract(epoch from max(s.synced_at))::text, '-') || '|' ||",
        "         '-' || '|' ||"), mutation);
    case 'fingerprint-ignores-properties':
      return must(sql, sql.replace(
        "         coalesce(string_agg(distinct s.site_url, ',' order by s.site_url), '-')",
        "         '-'"), mutation);
    case 'empty-not-cached':
      // Currency inferred from the presence of rows, which is what
      // 20261208050000 had to fix on the recommendations cache.
      return must(sql, sql.replace(
        `  if not p_force and v_have is not null and v_have = v_fp then
    return -1;
  end if;`,
        `  if not p_force and v_have is not null and v_have = v_fp
     and exists (select 1 from public.search_console_top_cache c
                  where c.company_entity_id = v_company and c.kind = p_kind
                    and c.days = v_days and c.end_day = v_end) then
    return -1;
  end if;`), mutation);
    case 'reader-volatile':
      // Both readers volatile. chat_run_readonly_query() runs its statement in
      // a READ ONLY transaction, so what it actually refuses is a reader that
      // WRITES -- but STABLE is the contract the drift check pins, and losing
      // it is how a writing reader would arrive.
      return must(sql, sql.replaceAll(`language plpgsql
stable
security invoker`, `language plpgsql
volatile
security invoker`), mutation);
    case 'reader-definer':
      // A reader as definer reads the cache as the owner, so RLS no longer
      // scopes it and the explicit company predicate is all that is left.
      return must(sql, sql.replaceAll(`language plpgsql
stable
security invoker`, `language plpgsql
stable
security definer`), mutation);
    case 'authenticated-writes':
      return must(sql, sql.replace(
        'revoke all on public.search_console_top_cache from public, anon, authenticated;',
        'revoke all on public.search_console_top_cache from public, anon;'), mutation);
    case 'window-off-by-one':
      // The writer keys one day away from where the readers look: the cache
      // fills and is never read, so the page is as slow as before and nothing
      // says so.
      return must(sql, sql.replace(
        `  select w.days, w.end_day into v_days, v_end
    from public.search_console_top_window(p_days, p_end, p_company) w;`,
        `  select w.days, w.end_day - 1 into v_days, v_end
    from public.search_console_top_window(p_days, p_end, p_company) w;`), mutation);
    case 'live-drifts':
      // The parameterised copy of 20260910210000's aggregate drifts from the
      // original by one rounding. Nothing about the cache notices; the
      // comparison against the original text is what does.
      return must(sql, sql.replace(
        "       case when c.impressions > 0 then round(c.clicks::numeric / c.impressions, 6) end as ctr,\n       case when c.impressions > 0 then round(c.pos_w / c.impressions, 2) end as \"position\",\n       c.days_present::integer,\n       v.clicks as prior_clicks, v.impressions as prior_impressions,\n       case when v.impressions > 0 then round(v.clicks::numeric / v.impressions, 6) end as prior_ctr,\n       case when v.impressions > 0 then round(v.pos_w / v.impressions, 2) end as prior_position,\n       v.days_present::integer as prior_days_present,\n       case when v.clicks is null then null else c.clicks - v.clicks end as clicks_change,\n       case when v.clicks is null or v.clicks = 0 then null\n            else round((c.clicks - v.clicks)::numeric / v.clicks, 4) end as clicks_change_pct\nfrom cur c\nleft join prev v on v.query = c.query",
        "       case when c.impressions > 0 then round(c.clicks::numeric / c.impressions, 4) end as ctr,\n       case when c.impressions > 0 then round(c.pos_w / c.impressions, 2) end as \"position\",\n       c.days_present::integer,\n       v.clicks as prior_clicks, v.impressions as prior_impressions,\n       case when v.impressions > 0 then round(v.clicks::numeric / v.impressions, 6) end as prior_ctr,\n       case when v.impressions > 0 then round(v.pos_w / v.impressions, 2) end as prior_position,\n       v.days_present::integer as prior_days_present,\n       case when v.clicks is null then null else c.clicks - v.clicks end as clicks_change,\n       case when v.clicks is null or v.clicks = 0 then null\n            else round((c.clicks - v.clicks)::numeric / v.clicks, 4) end as clicks_change_pct\nfrom cur c\nleft join prev v on v.query = c.query"), mutation);
    case 'warm-one-company':
      // The sweep stops at the first company, which on production would leave
      // every tenant but one on the live path and nothing would say so.
      return must(sql, sql.replace(
        `    select distinct s.company_entity_id from public.search_console_site_daily s
     order by 1`,
        `    select distinct s.company_entity_id from public.search_console_site_daily s
     order by 1 limit 1`), mutation);
    case 'no-retention':
      return must(sql, sql.replace(
        `  delete from public.search_console_top_cache c
   where c.company_entity_id = p_company
     and c.refreshed_at < now() - interval '30 days';
  delete from public.search_console_top_cache_state s
   where s.company_entity_id = p_company
     and s.refreshed_at < now() - interval '30 days';`,
        '  -- (retention deliberately removed)'), mutation);
    case 'fallback-takes-a-company':
      // The definer fallback given a company argument, which is what makes
      // pinning it to active_company_id() the point of the function.
      return must(sql, sql.replace(
        `declare
  v_company uuid := public.active_company_id();
begin
  if v_company is null then
    return;
  end if;
  if p_kind = 'page' then`,
        `declare
  v_company uuid := coalesce(nullif(current_setting('silo.test_company', true), '')::uuid, public.active_company_id());
begin
  if v_company is null then
    return;
  end if;
  if p_kind = 'page' then`), mutation);
    case 'refresh-trusts-caller':
      // The reader's door given a company argument of its own.
      return must(sql, sql.replace(
        `  return public.search_console_top_write(
    public.active_company_id(), p_kind, p_days, p_end, false);`,
        `  return public.search_console_top_write(
    coalesce(nullif(current_setting('silo.test_company', true), '')::uuid, public.active_company_id()),
    p_kind, p_days, p_end, false);`), mutation);
    case 'warm-not-forced':
      return must(sql, sql.replace(
        'v_rows := public.search_console_top_write(v_company, v_kind, v_days, null, true);',
        'v_rows := public.search_console_top_write(v_company, v_kind, v_days, null, false);'), mutation);
    case 'unbounded-keys':
      return must(sql, sql.replace(
        `  if v_have is null
     and (select count(*) from public.search_console_top_cache_state s2
           where s2.company_entity_id = p_company) >= 200 then
    return -1;
  end if;`, '  -- (the new-key bound deliberately removed)'), mutation);
    case 'catalog-visible':
      return must(sql, sql.replace(
        `update public.silo_chat_schema_catalog
   set is_hidden = true, updated_at = now()
 where relname in ('search_console_top_cache', 'search_console_top_cache_state')
   and is_hidden is not true;`, '-- (the catalog rows deliberately left visible)'), mutation);
    case 'no-stamp-trigger':
      return must(sql, sql.replace(
        `-- Both tables carry company_entity_id, so they take the project's stamping
-- triggers; verify check 6 is red without this.
select public.attach_stamp_company_entity_id_triggers();`,
        '-- (stamping triggers deliberately not attached)'), mutation);
    default:
      return sql;
  }
}

try {
  await db.exec(await readFile(new URL('./seo-db-bootstrap.sql', import.meta.url), 'utf8'));
  for (const name of dependencies) {
    try { await db.exec(await readFile(new URL(`supabase/migrations/${name}`, root), 'utf8')); }
    catch (error) { throw new Error(`Dependency migration failed: ${name}: ${error.message}`, { cause: error }); }
  }
  await q("insert into entities(id,title) values ($1,'Synthetic A'),($2,'Synthetic B')", [co, otherCo]);
  await q('insert into auth.users(id) values ($1),($2)', [userA, userB]);
  await q(`insert into profiles(id,name,role,department,active_company_id) values
    ($1,'Member A','user','marketing',$3),($2,'Member B','user','marketing',$4)`,
  [userA, userB, co, otherCo]);
  await q(`insert into entity_memberships(entity_id,user_id,role) values ($1,$2,'member'),($3,$4,'member')`,
    [co, userA, otherCo, userB]);

  // Twelve days for each company, with a deliberate shape: one query and one
  // page lead on clicks, another leads on impressions, and the prior window
  // differs from the current one so prior_* is exercised rather than mirrored.
  const DAYS = Array.from({ length: 12 }, (_, i) => addDays('2026-11-20', i));
  const SYNC = '2026-12-02T09:00:00Z';
  for (const [company, site, scale] of [[co, SITE, 1], [otherCo, OTHER_SITE, 7]]) {
    for (const [i, day] of DAYS.entries()) {
      await q(`insert into search_console_site_daily(company_entity_id,site_url,day_date,clicks,impressions,synced_at)
        values ($1,$2,$3,$4,$5,$6)`, [company, site, day, (10 + i) * scale, (300 + i * 10) * scale, SYNC]);
      const rows = [
        [`${scale === 1 ? 'a' : 'b'}-leader`, (5 + i) * scale, 100 + i, 3.1],
        [`${scale === 1 ? 'a' : 'b'}-impressions`, 1 * scale, 900 + i, 18.4],
        [`${scale === 1 ? 'a' : 'b'}-tail`, 0, 10 + i, 42.0],
      ];
      for (const [name, clicks, impressions, position] of rows) {
        await q(`insert into search_console_query_daily(company_entity_id,site_url,day_date,query,clicks,impressions,position,synced_at)
          values ($1,$2,$3,$4,$5,$6,$7,$8)`, [company, site, day, name, clicks, impressions, position, SYNC]);
        // page_path is a GENERATED column on search_console_page_daily.
        await q(`insert into search_console_page_daily(company_entity_id,site_url,day_date,page,clicks,impressions,position,synced_at)
          values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [company, site, day, `${site}${name}`, clicks, impressions, position, SYNC]);
      }
    }
  }

  const migrationSql = mutate(await readFile(new URL(`supabase/migrations/${MIGRATION}`, root), 'utf8'));
  await db.exec(migrationSql);

  // The aggregates are revoked from authenticated on purpose (they take an
  // explicit company), so the live comparison runs as the owner with the
  // company named -- which is exactly how the warm calls them.
  const liveRows = (kind, days, end, limit = 25, company = co) => q(
    kind === 'query'
      ? 'select * from search_console_top_queries_live($1,$2,$3,$4)'
      : 'select * from search_console_top_pages_live($1,$2,$3,$4)', [days, end, limit, company]);
  const servedRows = (kind, days, end, limit = 25) => asA(() => q(
    kind === 'query'
      ? 'select * from search_console_top_queries($1,$2,$3)'
      : 'select * from search_console_top_pages($1,$2,$3)', [days, end, limit]));
  const refresh = (kind, days = 7, end = null, force = false, who = asA, company = null) => (force
    // Forcing is service-role only: an authenticated reader cannot be made to
    // run the aggregate on demand, it can only rebuild a window the
    // fingerprint says is stale.
    ? asRole('service_role', '', () => q('select search_console_top_write($1,$2,$3,$4,true) n',
      [company || (who === asB ? otherCo : co), kind, days, end]))
    : who(() => q('select search_console_top_refresh($1,$2,$3) n', [kind, days, end])));

  await test('a cold window answers from the live aggregate, with no cache row', async () => {
    const served = await servedRows('query', 7, null);
    const live = await liveRows('query', 7, null);
    assert.ok(live.length > 0, 'the fixture must produce rows, or nothing below is tested');
    assert.deepEqual(served, live, 'an uncached window must answer exactly as it did before the cache');
    assert.equal(Number(await asA(async () => Object.values((await first(
      'select count(*) from search_console_top_cache'))) [0])), 0,
    'a read must not write the cache: the readers are STABLE');
  });

  await test('the cached list is the live list, row for row, for both kinds', async () => {
    for (const kind of ['query', 'page']) {
      const live = await liveRows(kind, 7, null);
      const [{ n }] = await refresh(kind, 7);
      assert.ok(Number(n) > 0, `${kind}: the refresh must have written rows`);
      const served = await servedRows(kind, 7, null);
      assert.deepEqual(served, live, `${kind}: the cached answer must equal the live answer`);
    }
  });

  await test('a warm window does NOT run the live aggregate', async () => {
    // The cost being removed. Drop the live function behind the cache's back
    // and the served answer must be unchanged -- which is only possible if the
    // reader never calls it on a hit. (A SQL `union all` over a set-returning
    // function would execute it and then filter, which is the union-not-branch
    // mutation.)
    const before = await servedRows('query', 7, null);
    await db.exec('alter function search_console_top_queries_live(integer, date, integer, uuid) rename to _parked_live');
    try {
      const after = await servedRows('query', 7, null);
      assert.deepEqual(after, before, 'a cache hit must not touch the live aggregate');
    } finally {
      await db.exec('alter function _parked_live(integer, date, integer, uuid) rename to search_console_top_queries_live');
    }
  });

  await test('a second refresh of a current window does nothing', async () => {
    const [{ n }] = await refresh('query', 7);
    assert.equal(Number(n), -1, 'an already-current window must report -1, not rebuild');
  });

  await test('a smaller limit is a slice of the same warm window', async () => {
    const five = await servedRows('query', 7, null, 5);
    const all = await servedRows('query', 7, null, 25);
    assert.deepEqual(five, all.slice(0, 5), 'p_limit must slice the cached top 200, not key a new window');
    assert.equal(Number(await asA(async () => Object.values((await first(
      "select count(distinct days || ':' || end_day) from search_console_top_cache where kind='query'")))[0])), 1,
    'two limits on one window must be one key');
  });

  await test('a new ingested day invalidates the window', async () => {
    const newDay = addDays(DAYS[DAYS.length - 1], 1);
    await asRole('service_role', '', () => q(
      `insert into search_console_site_daily(company_entity_id,site_url,day_date,clicks,impressions,synced_at)
       values ($1,$2,$3,99,999,$4)`, [co, SITE, newDay, '2026-12-03T09:00:00Z']));
    await asRole('service_role', '', () => q(
      `insert into search_console_query_daily(company_entity_id,site_url,day_date,query,clicks,impressions,position,synced_at)
       values ($1,$2,$3,'a-newcomer',77,80,1.2,$4)`, [co, SITE, newDay, '2026-12-03T09:00:00Z']));
    // The reader must not serve the old window's rows for the new default
    // window, and it must agree with the live aggregate either way.
    const served = await servedRows('query', 7, null);
    const live = await liveRows('query', 7, null);
    assert.deepEqual(served, live, 'a moved sync must not be served from the old cache');
    assert.ok(served.some((r) => r.query === 'a-newcomer'),
      `the new day's query must be in the answer, saw ${JSON.stringify(served.map((r) => r.query))}`);
    const [{ n }] = await refresh('query', 7);
    assert.ok(Number(n) > 0, 'the refresh must rebuild after the sync moved');
    assert.deepEqual(await servedRows('query', 7, null), live, 'and the rebuilt cache must still equal live');
  });

  await test('a BACKFILL that rewrites history without adding a day invalidates it', async () => {
    // A backfill restates days that are already there. It is written the way
    // scripts/lib/search-console-sync-core.mjs writes one: page and query rows
    // first, then the SITE rows for the same days, every row carrying the same
    // syncedAt. So the newest synced_at on search_console_site_daily moves even
    // though max(day_date) does not, and that is what the fingerprint watches.
    await refresh('query', 7, null, true);
    const before = await servedRows('query', 7, null);
    const BACKFILL = '2026-12-04T09:00:00Z';
    await asRole('service_role', '', () => q(
      `update search_console_query_daily set clicks = clicks + 500, synced_at = $1
        where company_entity_id = $2 and query = 'a-tail'`, [BACKFILL, co]));
    await asRole('service_role', '', () => q(
      `update search_console_site_daily set synced_at = $1 where company_entity_id = $2`, [BACKFILL, co]));
    const after = await servedRows('query', 7, null);
    const live = await liveRows('query', 7, null);
    assert.notDeepEqual(after, before, 'a backfill must not be served from the stale cache');
    assert.deepEqual(after, live, 'and the answer must be the live one until the cache is rebuilt');
    assert.equal(after[0].query, 'a-tail', 'the restated query must now lead');
  });

  await test('KNOWN LIMIT: the fingerprint reads the site table, not the 2.8M-row query table', async () => {
    // Deliberate, and the reason it is safe is a property of the SYNC, not of
    // this cache: search-console-sync-core.mjs upserts the site rows for every
    // day it upserts page or query rows, in the same run and with the same
    // syncedAt, and its retirement sweep runs after that upsert. So a query
    // row cannot be written or retired without the site row's synced_at
    // moving. A max(synced_at) over search_console_query_daily instead would
    // read millions of rows on EVERY page load, which is the cost this
    // migration removes. What that leaves uncovered, pinned here so it is a
    // known limit rather than a surprise: a HAND-WRITTEN change to the query
    // table alone is not seen until the next sync.
    await refresh('query', 7, null, true);
    const before = await servedRows('query', 7, null);
    await asRole('service_role', '', () => q(
      `update search_console_query_daily set clicks = clicks + 10000
        where company_entity_id = $1 and query = 'a-impressions'`, [co]));
    const after = await servedRows('query', 7, null);
    assert.deepEqual(after, before,
      'a query-table write with no site row behind it is not seen: fix the writer, not the fingerprint');
    const live = await liveRows('query', 7, null);
    assert.notDeepEqual(after, live, 'and the live aggregate is what disagrees, which is the point of the limit');
    await asRole('service_role', '', () => q(
      `update search_console_query_daily set clicks = clicks - 10000
        where company_entity_id = $1 and query = 'a-impressions'`, [co]));
    await refresh('query', 7, null, true);
    assert.deepEqual(await servedRows('query', 7, null), await liveRows('query', 7, null),
      'left as it was found');
  });

  await test('an empty window is cached, not rebuilt on every load', async () => {
    // A window with no returned rows at all: 7 days ending long before the
    // fixture starts. The first refresh writes nothing and records the key;
    // the second must report "already current".
    const far = '2026-01-10';
    const [{ n: n1 }] = await refresh('query', 7, far);
    assert.equal(Number(n1), 0, 'the empty window must write zero rows');
    const [{ n: n2 }] = await refresh('query', 7, far);
    assert.equal(Number(n2), -1, 'an empty window must be cached, or it rebuilds on every page load');
    assert.deepEqual(await servedRows('query', 7, far), [], 'and it must serve nothing');
  });

  await test('one company never reads another company’s top lists', async () => {
    await refresh('query', 7, null, true, asA);
    await refresh('query', 7, null, true, asB);
    const a = await servedRows('query', 7, null);
    const b = await asB(() => q('select * from search_console_top_queries($1,$2,$3)', [7, null, 25]));
    assert.ok(a.length > 0 && b.length > 0, 'both companies must have rows');
    assert.ok(a.every((r) => r.query.startsWith('a-')), `A saw ${JSON.stringify(a.map((r) => r.query))}`);
    assert.ok(b.every((r) => r.query.startsWith('b-')), `B saw ${JSON.stringify(b.map((r) => r.query))}`);
    const rowsA = await asA(() => q('select distinct company_entity_id from search_console_top_cache'));
    assert.deepEqual(rowsA.map((r) => r.company_entity_id), [co], 'the cache table itself must be RLS-scoped');
  });

  await test('one company’s refresh does not delete another’s rows', async () => {
    // An EXPLICIT p_end both companies share. With p_end null each resolves to
    // its own newest ingested day, so the keys differ and an unscoped delete
    // would have nothing of the other company's to hit -- the test would pass
    // while the bug was there.
    const SHARED_END = DAYS[DAYS.length - 1];
    await refresh('query', 7, SHARED_END, true, asA);
    await refresh('query', 7, SHARED_END, true, asB);
    const bBefore = await asB(() => q('select count(*)::int c from search_console_top_cache'));
    await refresh('query', 7, SHARED_END, true, asA);
    const bAfter = await asB(() => q('select count(*)::int c from search_console_top_cache'));
    assert.equal(bAfter[0].c, bBefore[0].c, "a refresh must touch only the caller's own company");
    assert.ok(bAfter[0].c > 0, 'and B must still have its own rows');
  });

  await test('a second ingested property invalidates every window', async () => {
    const live = await liveRows('query', 7, null);
    await refresh('query', 7, null, true);
    // One existing site-day MOVED to a second property, rather than a new row
    // added: the day count, the newest day and the newest synced_at all stay
    // exactly as they were, so the only thing that can invalidate the window is
    // the property list itself. (Adding a row would move the count too, and
    // this test would pass even with the property list dropped.)
    const fpBefore = await asA(async () => (await first('select search_console_top_fingerprint(null) fp')).fp);
    await asRole('service_role', '', () => q(
      `update search_console_site_daily set site_url = 'https://second-property.test/'
        where company_entity_id = $1 and day_date = $2`, [co, DAYS[0]]));
    // Asserted on the fingerprint ITSELF, because the served rows cannot show
    // it: with two properties the live functions withhold everything and
    // search_console_top_window() resolves no end_day, so the reader takes the
    // live path whatever the fingerprint says. The property list is in the
    // fingerprint for the case the rows cannot show -- a company that comes
    // back to ONE property, with the same days and the same synced_at, must
    // not be served a list built for the other one.
    const fpAfter = await asA(async () => (await first('select search_console_top_fingerprint(null) fp')).fp);
    assert.notEqual(fpAfter, fpBefore,
      'the property set must be part of the fingerprint: the day count, the newest day and synced_at are all unchanged here');
    const served = await servedRows('query', 7, null);
    assert.deepEqual(served, await liveRows('query', 7, null),
      'with two properties the answer is withheld, and a cached single-property list must not be served instead');
    assert.ok(live.length > 0);
    await asRole('service_role', '', () => q(
      `update search_console_site_daily set site_url = $3
        where company_entity_id = $1 and day_date = $2`, [co, DAYS[0], SITE]));
    await refresh('query', 7, null, true);
    assert.deepEqual(await servedRows('query', 7, null), await liveRows('query', 7, null),
      'left as it was found');
  });

  await test('authenticated cannot write the cache, and anon cannot read it', async () => {
    await refused(() => asA(() => q(
      "insert into search_console_top_cache(company_entity_id,kind,days,end_day,rank,item) values ($1,'query',7,current_date,1,'x')", [co])),
    /permission denied|violates row-level security/, 'insert by authenticated');
    await refused(() => asA(() => q('delete from search_console_top_cache')),
      /permission denied/, 'delete by authenticated');
    await refused(() => asA(() => q(
      "insert into search_console_top_cache_state(company_entity_id,kind,days,end_day,fingerprint,row_count) values ($1,'query',7,current_date,'x',0)", [co])),
    /permission denied|violates row-level security/, 'state insert by authenticated');
    await refused(() => asRole('anon', '', () => q('select * from search_console_top_cache')),
      /permission denied/, 'select by anon');
    await refused(() => asRole('anon', '', () => q("select search_console_top_refresh('query',7,null)")),
      /permission denied/, 'refresh by anon');
    // The company-named writers are service-role only: a reader holding either
    // could write, or read back, another company's window.
    await refused(() => asA(() => q("select search_console_top_write($1,'query',7,null,true)", [otherCo])),
      /permission denied/, 'write by authenticated');
    await refused(() => asA(() => q('select search_console_top_warm_all()')),
      /permission denied/, 'warm_all by authenticated');
    // And so are the aggregates themselves, which take an explicit company.
    await refused(() => asA(() => q('select * from search_console_top_queries_live(7,null,25,$1)', [otherCo])),
      /permission denied/, 'live aggregate by authenticated');
  });

  await test('the parameterised aggregates return exactly 20260910210000\u2019s rows', async () => {
    // The one real risk in keeping a copy of a body: drift. The ORIGINAL text
    // is lifted out of the migration that has been running since September,
    // applied under a second name, and compared row for row. If anyone edits
    // the copy for any reason other than the company parameter, this fails.
    const original = await readFile(new URL('supabase/migrations/20260910210000_search_console_overview_rpcs.sql', root), 'utf8');
    for (const [name, days] of [['search_console_top_pages', 7], ['search_console_top_queries', 28]]) {
      const i = original.indexOf(`create or replace function public.${name}(`);
      assert.ok(i >= 0, `${name} must be in 20260910210000`);
      const j = original.indexOf('\n$$;', i);
      const body = original.slice(i, j + 4).replace(
        `create or replace function public.${name}(`,
        `create or replace function public.${name}_before(`);
      await db.exec(body);
      const before = await asA(() => q(`select * from ${name}_before($1,null,200)`, [days]));
      const now = await liveRows(name.endsWith('pages') ? 'page' : 'query', days, null, 200);
      assert.ok(before.length > 0, `${name}: the fixture must produce rows`);
      assert.deepEqual(now, before,
        `${name}_live must return exactly what 20260910210000 returns for the same company`);
    }
  });

  await test('the service-role sweep warms every company, not just one', async () => {
    await asRole('service_role', '', () => q('delete from search_console_top_cache'));
    await asRole('service_role', '', () => q('delete from search_console_top_cache_state'));
    const [{ n }] = await asRole('service_role', '', () => q('select search_console_top_warm_all(array[7,28]) n'));
    assert.ok(Number(n) >= 4, `the sweep must build both kinds for both companies, built ${n}`);
    const companies = await asRole('service_role', '', () => q(
      'select distinct company_entity_id from search_console_top_cache_state order by 1'));
    assert.deepEqual(companies.map((r) => r.company_entity_id).sort(), [co, otherCo].sort(),
      'every company with an ingested day must be warmed, or the rest stay on the live path');
    // And a reader is then served from it -- proved the same way as above, by
    // parking the live aggregate.
    const before = await servedRows('query', 28, null);
    await db.exec('alter function search_console_top_queries_live(integer, date, integer, uuid) rename to _parked_live');
    try {
      assert.deepEqual(await servedRows('query', 28, null), before,
        'after the sync warms a window, the reader must never reach the aggregate');
      assert.ok(before.length > 0, 'and the window must not be empty');
    } finally {
      await db.exec('alter function _parked_live(integer, date, integer, uuid) rename to search_console_top_queries_live');
    }
  });

  await test('a reader cannot aim the cache or the warm at another company', async () => {
    // There is no company argument anywhere a reader can reach -- not on the
    // readers, not on search_console_top_refresh, not on the fallback -- so the
    // only company any of them can name is active_company_id(). This sets a
    // session setting of exactly the kind a future "convenience override" would
    // read, and asserts it changes nothing.
    // B's key is deliberately made STALE first. A refresh that honoured a
    // session setting would rebuild it; one that only knows
    // active_company_id() cannot, and B's recorded fingerprint stays as it was.
    await refresh('query', 7, null, true, asB);
    await asRole('service_role', '', () => q(
      "update search_console_site_daily set synced_at = now() where company_entity_id = $1", [otherCo]));
    const bFpBefore = await asRole('service_role', '', () => q(
      "select fingerprint from search_console_top_cache_state where company_entity_id = $1 and kind='query'", [otherCo]));
    await asA(async () => {
      await q("select set_config('silo.test_company', $1, false)", [otherCo]);
      const served = await q('select * from search_console_top_queries($1,$2,$3)', [7, null, 25]);
      assert.ok(served.length > 0 && served.every((r) => r.query.startsWith('a-')),
        `A must still see only its own rows, saw ${JSON.stringify(served.map((r) => r.query))}`);
      const fell = await q("select * from search_console_top_fallback('query',7,null,25)");
      assert.ok(fell.length > 0 && fell.every((r) => r.item.startsWith('a-')),
        'and the fallback must answer for A, whatever the session says');
      await q("select search_console_top_refresh('query',7,null)");
      await q("select set_config('silo.test_company', '', false)");
    });
    const theirs = await asRole('service_role', '', () => q(
      'select count(*)::int c from search_console_top_cache where company_entity_id = $1', [otherCo]));
    const mine = await asRole('service_role', '', () => q(
      'select count(*)::int c from search_console_top_cache where company_entity_id = $1', [co]));
    assert.ok(mine[0].c > 0, "A's own warm must have written A's rows");
    assert.ok(theirs[0].c > 0, "and B's rows must still be there, written by B's own warm");
    const bFpAfter = await asRole('service_role', '', () => q(
      "select fingerprint from search_console_top_cache_state where company_entity_id = $1 and kind='query'", [otherCo]));
    assert.deepEqual(bFpAfter, bFpBefore,
      "A's refresh must not rebuild B's stale key, whatever the session says");
  });

  await test('the fallback answers for the caller\u2019s own company and no other', async () => {
    // Reachable by authenticated, unlike the aggregates it wraps, and it takes
    // no company argument at all -- so a reader cannot aim it.
    const own = await asA(() => q("select * from search_console_top_fallback('query',7,null,25)"));
    assert.ok(own.length > 0 && own.every((r) => r.item.startsWith('a-')),
      `A must see only its own rows, saw ${JSON.stringify(own.map((r) => r.item))}`);
    const theirs = await asB(() => q("select * from search_console_top_fallback('query',7,null,25)"));
    assert.ok(theirs.length > 0 && theirs.every((r) => r.item.startsWith('b-')), 'and B only B\u2019s');
    await refused(() => asA(() => q("select * from search_console_top_fallback('keyword',7,null,25)")),
      /kind must be page or query/, 'unknown kind');
  });

  await test('a window nobody has asked for in 30 days is swept', async () => {
    // end_day is part of the key and synced_at only moves forward, so a key
    // for a window that has passed can never match again: without a sweep the
    // table grows by four presets x two kinds x up to 200 rows per company per
    // day, forever.
    const stale = '2026-06-15';
    await asRole('service_role', '', () => q('select search_console_top_write($1,$2,7,$3,true)', [co, 'query', stale]));
    await asRole('service_role', '', () => q(
      `update search_console_top_cache set refreshed_at = now() - interval '31 days'
        where company_entity_id = $1 and end_day = $2`, [co, stale]));
    await asRole('service_role', '', () => q(
      `update search_console_top_cache_state set refreshed_at = now() - interval '31 days'
        where company_entity_id = $1 and end_day = $2`, [co, stale]));
    const kept = await asRole('service_role', '', () => q(
      'select count(*)::int c from search_console_top_cache_state where company_entity_id = $1 and end_day = $2',
      [co, stale]));
    assert.equal(kept[0].c, 1, 'the stale key must be there to be swept');
    await refresh('query', 7, null, true);
    const after = await asRole('service_role', '', () => q(
      `select
         (select count(*)::int from search_console_top_cache_state where company_entity_id = $1 and end_day = $2) s,
         (select count(*)::int from search_console_top_cache where company_entity_id = $1 and end_day = $2) c,
         (select count(*)::int from search_console_top_cache_state where company_entity_id = $3) other`,
      [co, stale, otherCo]));
    assert.equal(after[0].s, 0, 'a key untouched for 30 days must be swept');
    assert.equal(after[0].c, 0, 'and its rows with it');
    assert.ok(after[0].other > 0, "and the sweep must not reach another company's keys");
  });

  await test('a cancelled or failing sweep never reports a key count', async () => {
    // Two different things, both of which used to end as "warmed N keys" in a
    // sync log while the windows a browser CANNOT build were never built:
    //   * a CANCEL (57014). plpgsql's `others` does not catch it -- PostgreSQL
    //     excludes query_canceled -- so it propagates, and this pins that
    //     rather than assuming it, because the handler is one edit away from
    //     catching something that would be swallowed.
    //   * a DATA ERROR, which `others` does catch. Those are warned per key so
    //     one company cannot stop the sweep, and then the function raises at
    //     the end with the counts, because a warning reaches no sync.
    const stub = (errcode) => db.exec(`create or replace function public.search_console_top_queries_live(
        p_days integer default 28, p_end date default null,
        p_limit integer default 25, p_company uuid default null)
      returns table (query text, clicks bigint, impressions bigint, ctr numeric,
        "position" numeric, days_present integer, prior_clicks bigint,
        prior_impressions bigint, prior_ctr numeric, prior_position numeric,
        prior_days_present integer, clicks_change bigint, clicks_change_pct numeric)
      language plpgsql as $f$
      begin
        raise exception 'stubbed failure' using errcode = '${errcode}';
      end;
      $f$`);
    await db.exec('alter function search_console_top_queries_live(integer, date, integer, uuid) rename to _parked_live');
    const messages = [];
    try {
      for (const errcode of ['57014', '22000']) {
        await stub(errcode);
        try {
          await asRole('service_role', '', () => q('select search_console_top_warm_all(array[7]) n'));
          messages.push(null);
        } catch (error) { messages.push(error.message); }
      }
    } finally {
      await db.exec('drop function public.search_console_top_queries_live(integer, date, integer, uuid)');
      await db.exec('alter function _parked_live(integer, date, integer, uuid) rename to search_console_top_queries_live');
    }
    assert.match(String(messages[0]), /stubbed failure/, 'a cancel must propagate, not be warned away');
    assert.match(String(messages[1]), /keys built, \d+ failed/,
      `a data error must raise with the counts, got ${messages[1]}`);
    const [{ n }] = await asRole('service_role', '', () => q('select search_console_top_warm_all(array[7]) n'));
    assert.ok(Number(n) > 0, 'and the sweep must work again once the aggregate does');
  });

  await test('the sync\u2019s sweep rebuilds even a window it would call current', async () => {
    // Forced on purpose: the sync upserts the site rows BEFORE it retires
    // superseded page and query rows, so a browser refresh landing in that gap
    // stamps a post-sync fingerprint onto pre-sweep rows. An unforced sweep
    // would then leave the retired rows in the served list until the next
    // night.
    await refresh('query', 7, null, true);
    const before = await asRole('service_role', '', () => q(
      `select refreshed_at from search_console_top_cache_state
        where company_entity_id = $1 and kind = 'query' and days = 7`, [co]));
    assert.equal(before.length, 1, 'the key must be there to be rebuilt');
    await new Promise((resolve) => setTimeout(resolve, 5));
    await asRole('service_role', '', () => q('select search_console_top_warm_all(array[7]) n'));
    const after = await asRole('service_role', '', () => q(
      `select refreshed_at from search_console_top_cache_state
        where company_entity_id = $1 and kind = 'query' and days = 7`, [co]));
    assert.notDeepEqual(after, before, 'the sweep must rewrite the key, not trust the fingerprint');
  });

  await test('a reader cannot write an unbounded number of new windows', async () => {
    // The one case a reader can ask for repeatedly: a window never seen before
    // has no fingerprint to compare, so nothing above stops it. 200 keys is
    // far more than anyone browses, and the sweep retires the unused.
    const base = Number((await asRole('service_role', '', () => q(
      'select count(*)::int c from search_console_top_cache_state where company_entity_id = $1', [co])))[0].c);
    for (let i = 0; i < 210 - base; i += 1) {
      await asA(() => q("select search_console_top_refresh('query', 7, $1)", [addDays('2025-01-01', i)]));
    }
    const [{ c }] = await asRole('service_role', '', () => q(
      'select count(*)::int c from search_console_top_cache_state where company_entity_id = $1', [co]));
    assert.ok(Number(c) <= 200, `a reader must not pass the key bound, holds ${c}`);
    assert.ok(Number(c) >= base, 'and the keys it already had must still be there');
    await asRole('service_role', '', () => q(
      "delete from search_console_top_cache_state where company_entity_id = $1 and end_day < '2026-01-01'", [co]));
    await asRole('service_role', '', () => q(
      "delete from search_console_top_cache where company_entity_id = $1 and end_day < '2026-01-01'", [co]));
  });

  await test('the cache tables are hidden from the model and the Developer API', async () => {
    // is_hidden is also the allowlist for the Developer API and the SILO MCP
    // (20261030110000). A model that found these would select straight from
    // them -- several windows mixed, keys up to 30 days stale -- instead of the
    // RPC that checks currency.
    const rows = await q(
      `select relname, is_hidden from silo_chat_schema_catalog
        where relname in ('search_console_top_cache','search_console_top_cache_state')
        order by relname`);
    assert.equal(rows.length, 2, 'both relations must be in the catalog');
    for (const row of rows) assert.equal(row.is_hidden, true, `${row.relname} must be hidden`);
  });

  await test('the readers stay STABLE and invoker, so Ask SILO can call them', async () => {
    for (const name of ['search_console_top_queries', 'search_console_top_pages']) {
      const row = await first(
        'select provolatile, prosecdef from pg_proc where oid = to_regprocedure($1)',
        [`public.${name}(integer, date, integer)`]);
      assert.equal(row.provolatile, 's', `${name} must be STABLE for the SELECT-only report engine`);
      assert.equal(row.prosecdef, false, `${name} must be SECURITY INVOKER: the cache's RLS is the boundary`);
    }
    const refreshRow = await first(
      'select provolatile, prosecdef from pg_proc where oid = to_regprocedure($1)',
      ['public.search_console_top_refresh(text, integer, date)']);
    assert.equal(refreshRow.prosecdef, true, 'the refresh is definer, to be allowed to write');
    assert.equal(refreshRow.provolatile, 'v', 'and volatile, because it writes');
  });

  await test('the refresh refuses a kind it does not know', async () => {
    await refused(() => refresh('keyword', 7), /kind must be page or query/, 'unknown kind');
  });

  await test('both cache tables carry the company stamping trigger', async () => {
    for (const table of ['search_console_top_cache', 'search_console_top_cache_state']) {
      const rows = await q(
        `select t.tgname from pg_trigger t
          where t.tgrelid = to_regclass($1) and not t.tgisinternal
            and t.tgname like '%company_entity_id%'`, [`public.${table}`]);
      assert.ok(rows.length > 0, `${table} must carry a stamp_company_entity_id trigger (verify check 6)`);
    }
  });

  await test('applying the migration twice changes nothing', async () => {
    const before = await first(`select
      (select count(*) from search_console_top_cache)::int rows,
      (select count(*) from pg_proc where proname like 'search_console_top%')::int fns`);
    await db.exec(migrationSql);
    const after = await first(`select
      (select count(*) from search_console_top_cache)::int rows,
      (select count(*) from pg_proc where proname like 'search_console_top%')::int fns`);
    assert.deepEqual(after, before, 'a second apply must not drop the cache or duplicate a function');
    assert.deepEqual(await servedRows('query', 7, null), await liveRows('query', 7, null),
      'and the answer must still be right after it');
  });

  await test('the drift check reports the cache as ok', async () => {
    const verifySql = await readFile(new URL('supabase/verify_v2_schema.d/search_console_top_cache.sql', root), 'utf8');
    const checks = splitSqlStatements(verifySql).filter((s) => /as search_console_top_cache_check\b/.test(s.text));
    assert.equal(checks.length, 1, 'the fragment must hold exactly one check');
    for (const row of await q(checks[0].text)) {
      assert.match(String(Object.values(row)[0]), /^OK:/, JSON.stringify(row));
    }
  });

  await test('the drift check names the break when a reader stops being STABLE', async () => {
    const verifySql = await readFile(new URL('supabase/verify_v2_schema.d/search_console_top_cache.sql', root), 'utf8');
    const check = splitSqlStatements(verifySql).find((s) => /as search_console_top_cache_check\b/.test(s.text));
    await db.exec("alter function search_console_top_queries(integer, date, integer) volatile");
    try {
      const [row] = await q(check.text);
      assert.match(String(Object.values(row)[0]), /no longer STABLE/, JSON.stringify(row));
    } finally {
      await db.exec("alter function search_console_top_queries(integer, date, integer) stable");
    }
    const [ok] = await q(check.text);
    assert.match(String(Object.values(ok)[0]), /^OK:/, 'left as it was found');
  });

  await test('the drift check names the break when the window resolver is gone', async () => {
    const verifySql = await readFile(new URL('supabase/verify_v2_schema.d/search_console_top_cache.sql', root), 'utf8');
    const check = splitSqlStatements(verifySql).find((s) => /as search_console_top_cache_check\b/.test(s.text));
    await db.exec('alter function search_console_top_window(integer, date, uuid) rename to _parked_window');
    try {
      const [row] = await q(check.text);
      assert.match(String(Object.values(row)[0]), /silently never hits/, JSON.stringify(row));
    } finally {
      await db.exec('alter function _parked_window(integer, date, uuid) rename to search_console_top_window');
    }
  });

  console.log(`${passed} Search Console top-N cache database tests passed (local PostgreSQL only).`);
} finally {
  await db.close();
}
