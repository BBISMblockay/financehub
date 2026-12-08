// seo_recommendations_v against a REAL PostgreSQL (PGlite), as authenticated
// users -- not a mock, and not the service role. Seeds representative rows
// for each of the six opportunity classes plus edge cases (zero runs, one
// run, absent-with-no-demand, a keyword with a competitor capture vs one
// without) and asserts the view returns the right class, score and evidence
// strength for each, plus company isolation.
//
// Run:  node scripts/tests/seo-recommendations-database.test.mjs
// Mutations (each must fail at least one assertion):
//   RECS_DB_MUTATION=score-not-halved       (single-run discount removed)
//   RECS_DB_MUTATION=absence-as-zero        (an absent SC figure coalesced away)
//   RECS_DB_MUTATION=numeric-confidence     (evidence_strength carries a number)
//   RECS_DB_MUTATION=defend-not-filtered    (defend drops the decline requirement, per 20260927120000)
//   RECS_DB_MUTATION=content-brief-sc-zero  (a never-queried SC figure coalesced to 0, per 20260927140000)
//   RECS_DB_MUTATION=content-brief-paa-zero (no-PAA-observed collapsed to "0 questions", per 20260927140000)
//   RECS_DB_MUTATION=rollup-unscoped        (the 28-day rollup wrapper loses its active_company_id() filter, 20260927170000)
//   RECS_DB_MUTATION=landscape-read-twice   (cluster_rank_evidence goes back to a SECOND landscape read, 20261118210000)
// Cache mutations (20261208043000):
//   RECS_DB_MUTATION=cache-insert-unscoped     (the refresh's insert loses its company filter)
//   RECS_DB_MUTATION=cache-stamp-ignores-serp  (the source stamp stops watching SERP runs)
//   RECS_DB_MUTATION=cache-authenticated-writes (authenticated keeps INSERT on the cache)
//   RECS_DB_MUTATION=cache-never-rebuilds      (the refresh always reports "already current")
// Cache-fix mutations (20261208050000):
//   RECS_DB_MUTATION=cache-no-stamp-trigger    (the base table keeps no stamp_company_entity_id trigger)
//   RECS_DB_MUTATION=cache-fingerprint-ignores-domains (the fingerprint stops watching shopify_shop_domains)
//   RECS_DB_MUTATION=cache-fingerprint-ignores-deletes (the fingerprint drops the keyword-set row count)
//   RECS_DB_MUTATION=cache-empty-not-cached    (currency goes back to being inferred from the presence of rows)
//   RECS_DB_MUTATION=cache-fallback-unscoped   (the never-cached fallback loses its active_company_id() filter)
//   RECS_DB_MUTATION=cache-fallback-always     (the fallback keeps serving a company that HAS a cache)
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { pgcrypto } from './finance-db/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';

const db = new PGlite({ extensions: { pgcrypto } });
const root = new URL('../../', import.meta.url);
const MIGRATION = '20260926180000_seo_recommendations.sql';
const FOLLOWUP_MIGRATION = '20260927120000_seo_recommendations_defend_requires_decline.sql';
const FOLLOWUP2_MIGRATION = '20260927140000_seo_recommendations_absence_fixes.sql';
const ROLLUP_MIGRATION = '20260927170000_seo_landscape_28d_rollup.sql';
const PERF_MIGRATION = '20261118210000_seo_recommendations_single_landscape_read.sql';
const CACHE_MIGRATION = '20261208043000_seo_recommendations_cache.sql';
const CACHE_FIX_MIGRATION = '20261208050000_seo_recommendations_cache_fixes.sql';
// The full chain this migration builds on, same list seo-serp-database.test.mjs
// verifies against, plus the SERP/tactics/rollup migrations it reads.
const dependencies = [
  '20260616060000_stamp_company_entity_id_on_insert.sql',
  '20260909220000_page_inspection.sql',
  '20260909240000_seo_project_workflow.sql',
  '20260909260000_seo_workflow_integrity.sql',
  '20260909300000_seo_baseline_business_timezone.sql',
  '20260909380000_seo_collection_candidates.sql',
  '20260909400000_seo_candidates_coverage_and_pacific.sql',
  '20260909420000_seo_candidates_top_n_day_names.sql',
  '20260910130000_seo_approvers_stamp_and_granted_by.sql',
  '20260910180000_search_console_daily.sql',
  '20260910190000_search_console_page_absence_caveat.sql',
  '20260910200000_search_console_query_cap_caveat.sql',
  '20260910210000_search_console_overview_rpcs.sql',
  '20260914120000_seo_measurement_capture.sql',
  '20260914130000_search_console_newest_run_wins.sql',
  '20260924130000_business_timezone_core.sql',
  '20260924130100_business_timezone_seo.sql',
  '20260926120000_seo_competitor_serp_schema.sql',
  '20260926140000_seo_serp_provider_sync.sql',
  '20260926150000_seo_candidates_within_timeout.sql',
  '20260926160000_seo_collection_candidates_within_timeout.sql',
  '20260926170000_seo_serp_tactics.sql',
];
const mutation = process.env.RECS_DB_MUTATION || '';
assert.ok(['', 'score-not-halved', 'absence-as-zero', 'numeric-confidence', 'defend-not-filtered',
  'content-brief-sc-zero', 'content-brief-paa-zero', 'rollup-unscoped', 'landscape-read-twice',
  'cache-insert-unscoped', 'cache-stamp-ignores-serp', 'cache-authenticated-writes',
  'cache-never-rebuilds', 'cache-no-stamp-trigger', 'cache-fingerprint-ignores-domains',
  'cache-fingerprint-ignores-deletes', 'cache-empty-not-cached', 'cache-fallback-unscoped',
  'cache-fallback-always'].includes(mutation), 'Unknown recommendations mutation');

const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const first = async (sql, params = []) => (await q(sql, params))[0];
const scalar = async (sql, params = []) => Object.values(await first(sql, params))[0];
const co = randomUUID(), otherCo = randomUUID();
const member = randomUUID(), approver = randomUUID(), outsider = randomUUID();
const SITE = 'https://www.baseballism.com/';
let passed = 0;

async function asRole(role, user, fn) {
  assert.ok(['anon', 'authenticated', 'service_role'].includes(role));
  await db.exec(`set role ${role}`);
  await q("select set_config('request.jwt.claim.sub', $1, false)", [user || '']);
  try { return await fn(); }
  finally {
    await db.exec('reset role');
    await q("select set_config('request.jwt.claim.sub', '', false)");
  }
}
const asMember = (fn) => asRole('authenticated', member, fn);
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

// Service-role writer, same shape as seo-serp-database.test.mjs's providerRun:
// run row first, keyword requests, observations, run marked complete LAST.
async function providerRun({ observedOn, device = 'desktop', syncedAt, batch, rows, asked, complete = true }) {
  return asRole('service_role', '', async () => {
    const upserted = await first(`
      insert into seo_serp_runs (company_entity_id, provider, observed_on, location_code, location_name, language_code, device, search_engine, depth, synced_at, sync_batch_id)
      values ($1, 'dataforseo', $2, 2840, 'United States', 'en', $3, 'google', 20, $4, $5)
      on conflict (company_entity_id, provider, observed_on, location_name, language_code, device, search_engine)
      do update set synced_at = excluded.synced_at, sync_batch_id = excluded.sync_batch_id, completed_at = null
      returning id`, [co, observedOn, device, syncedAt, batch]);
    const id = upserted?.id ?? await scalar(
      'select id from seo_serp_runs where company_entity_id=$1 and provider=$2 and observed_on=$3 and device=$4 and location_name=$5 and language_code=$6 and search_engine=$7',
      [co, 'dataforseo', observedOn, device, 'United States', 'en', 'google']);
    const keywordIds = asked || [...new Set(rows.map((r) => r.keywordId))];
    for (const keywordId of keywordIds) {
      await q(`
        insert into seo_serp_run_keywords (company_entity_id, run_id, keyword_id, result_count, synced_at, sync_batch_id)
        values ($1, $2, $3, $4, $5, $6)
        on conflict (run_id, keyword_id)
        do update set result_count = excluded.result_count, synced_at = excluded.synced_at, sync_batch_id = excluded.sync_batch_id`,
      [co, id, keywordId, rows.filter((r) => r.keywordId === keywordId).length, syncedAt, batch]);
    }
    for (const r of rows) {
      await q(`
        insert into seo_serp_observations (company_entity_id, run_id, keyword_id, provider, observed_on, location_name, language_code, device, search_engine,
                                           result_type, position, domain, url, title, synced_at, sync_batch_id)
        values ($1, $2, $3, 'dataforseo', $4, 'United States', 'en', $5, 'google', $6, $7, $8, $9, $10, $11, $12)
        on conflict (run_id, keyword_id, result_type, position)
        do update set domain = excluded.domain, url = excluded.url, title = excluded.title, synced_at = excluded.synced_at, sync_batch_id = excluded.sync_batch_id`,
      [co, id, r.keywordId, observedOn, device, r.resultType || 'organic', r.position, r.domain, r.url || `https://${r.domain}/`, r.title || null, syncedAt, batch]);
    }
    if (complete) {
      await q('update seo_serp_runs set completed_at = $2, synced_at = $3, result_count = (select count(*) from seo_serp_observations where run_id = $1) where id = $1', [id, syncedAt, syncedAt]);
    }
    return id;
  });
}

try {
  await db.exec(await readFile(new URL('./seo-db-bootstrap.sql', import.meta.url), 'utf8'));
  for (const name of dependencies) {
    try { await db.exec(await readFile(new URL(`supabase/migrations/${name}`, root), 'utf8')); }
    catch (error) { throw new Error(`Dependency migration failed: ${name}: ${error.message}`, { cause: error }); }
  }
  await q("insert into entities(id,title) values ($1,'Synthetic A'),($2,'Synthetic B')", [co, otherCo]);
  await q('insert into auth.users(id) values ($1),($2),($3)', [member, approver, outsider]);
  await q(`insert into profiles(id,name,role,department,active_company_id) values
    ($1,'Member A','user','marketing',$4),($2,'Exec A','executive','exec',$4),($3,'Member B','user','marketing',$5)`,
  [member, approver, outsider, co, otherCo]);
  await q(`insert into entity_memberships(entity_id,user_id,role) values
    ($1,$2,'member'),($1,$3,'admin'),($4,$5,'member')`, [co, member, approver, otherCo, outsider]);
  await q(`insert into shopify_shop_domains(company_entity_id,shop_domain,host,kind) values
    ($1,'baseballism.myshopify.com','www.baseballism.com','primary')`, [co]);

  // A SINGLE Search Console day, deliberately: seo_keyword_landscape_v's gsc
  // CTE SUMS clicks/impressions across whatever days fall in its 28-day
  // window, so one seeded day makes every downstream score assertion exact
  // (a sum of many identical days would multiply, not equal, the daily figure).
  const SC_DAY = '2026-09-18';
  await q(`insert into search_console_site_daily(company_entity_id,site_url,day_date,clicks,impressions,synced_at)
    values ($1,$2,$3,15,430,'2026-09-19T09:00:00Z')`, [co, SITE, SC_DAY]);
  await q(`insert into search_console_query_daily(company_entity_id,site_url,day_date,query,clicks,impressions,position,synced_at) values
    ($1,$2,$3,'baseball backpacks',3,150,6.0,'2026-09-19T09:00:00Z'),
    ($1,$2,$3,'baseball gifts for boys',0,80,0.0,'2026-09-19T09:00:00Z'),
    ($1,$2,$3,'baseball dad hat',12,120,2.0,'2026-09-19T09:00:00Z'),
    ($1,$2,$3,'baseball raglan tee',0,60,0.0,'2026-09-19T09:00:00Z'),
    ($1,$2,$3,'baseball raglan sleeve',0,40,0.0,'2026-09-19T09:00:00Z'),
    ($1,$2,$3,'baseball tote bag',0,20,15.0,'2026-09-19T09:00:00Z'),
    ($1,$2,$3,'baseball glove',8,90,2.0,'2026-09-19T09:00:00Z')`, [co, SITE, SC_DAY]);
  await db.exec('refresh materialized view search_console_query_rollup_mv');

  // Applied to BOTH migration files' text: 20260927120000 create-or-replaces
  // the same view, carrying every other class's formula and evidence_strength
  // block forward verbatim, so a mutation targeting those must survive into
  // the follow-up migration's text too -- otherwise the follow-up's clean
  // CREATE OR REPLACE would silently un-mutate the view right after the base
  // migration's test applied the broken version, and the three original
  // mutations would falsely appear to pass once 20260927120000 existed.
  function applyMutation(sql) {
    let effective = sql;
    if (mutation === 'score-not-halved') {
      effective = effective.replaceAll("case when b.observation_runs is not null and b.observation_runs < 2 then 0.5 else 1 end", '1');
    }
    if (mutation === 'absence-as-zero') {
      // Force our_position to read 0 instead of NULL when absent, the exact
      // absence-collapsed-to-zero bug this view exists to avoid. Every branch's
      // select-list column is the same literal text; replaceAll mutates all of
      // them, which is fine -- the test only reads the absent_with_demand row.
      effective = effective.replaceAll('b.our_serp_position as our_position,', "coalesce(b.our_serp_position, 0) as our_position,");
      effective = effective.replaceAll('b.our_serp_position, b.our_url, b.our_page_type,', "coalesce(b.our_serp_position, 0), b.our_url, b.our_page_type,");
    }
    if (mutation === 'numeric-confidence') {
      effective = effective.replaceAll("when b.sc_clicks_28d > 0 then 'strong'\n      else 'moderate'\n    end as evidence_strength,",
        "when b.sc_clicks_28d > 0 then '90'\n      else '50'\n    end as evidence_strength,");
    }
    if (mutation === 'defend-not-filtered') {
      // Reverts to the original 20260926180000 behaviour: every top-3-with-clicks
      // keyword qualifies for 'defend', is_at_risk reported as an attribute
      // rather than gating admission. This is the exact bug 20260927120000 fixes.
      // A no-op against 20260926180000's own text (neither pattern occurs there).
      effective = effective
        .replaceAll('true as is_at_risk,', '(coalesce(b.our_serp_movement, 0) < 0) as is_at_risk,')
        .replaceAll('    and coalesce(b.our_serp_movement, 0) < 0\n\n  union all', '\n\n  union all');
    }
    if (mutation === 'content-brief-sc-zero') {
      // Reverts 20260927140000: a never-queried keyword's SC figures coalesce
      // back to a fabricated 0, indistinguishable from a measured zero. A
      // no-op against 20260926180000/20260927120000's own text (the pattern
      // only exists after the absence-fixes migration).
      effective = effective.replaceAll(
        'l.search_console_clicks_28d::bigint      as sc_clicks_28d,\n    l.search_console_impressions_28d::bigint as sc_impressions_28d,',
        'coalesce(l.search_console_clicks_28d, 0)::bigint      as sc_clicks_28d,\n    coalesce(l.search_console_impressions_28d, 0)::bigint as sc_impressions_28d,'
      );
    }
    if (mutation === 'content-brief-paa-zero') {
      // Reverts 20260927140000: "no PAA block observed" collapses back to
      // "0 questions ... would be the outline", identical wording to a
      // genuinely empty outline (which this CTE can never actually produce).
      effective = effective
        .replaceAll('paa.questions as paa_questions,', "coalesce(paa.questions, '[]'::jsonb) as paa_questions,")
        .replaceAll(
          `      case
        when paa.questions is null then ' No "People also ask" block was observed for this keyword -- there is no outline to start from yet.'
        when jsonb_array_length(paa.questions) = 1 then ' 1 question from "People also ask" is the outline.'
        else format(' %s questions from "People also ask" are the outline.', jsonb_array_length(paa.questions))
      end`,
          `      format(' %s question%s from "People also ask" %s the outline.',
        coalesce(jsonb_array_length(paa.questions), 0),
        case when coalesce(jsonb_array_length(paa.questions), 0) = 1 then '' else 's' end,
        case when coalesce(jsonb_array_length(paa.questions), 0) = 0 then 'would be' else 'are' end)`
        );
    }
    if (mutation === 'landscape-read-twice') {
      // Reverts 20261118210000: cluster_rank_evidence reads
      // seo_keyword_landscape_v again instead of the base CTE that already
      // holds those rows -- the 2.4 s this migration exists to remove. The
      // rows are unchanged either way (that is the whole claim), so no
      // behaviour assertion can catch it; the read-count assertion is what
      // does. A no-op against every earlier migration's text.
      // The paa MATERIALIZED half of the same migration has no mutation on
      // purpose: materializing a CTE changes how often it is computed, never
      // its rows, so nothing this test can observe would differ.
      effective = effective.replaceAll('  from base b\n  group by b.keyword_id', '  from public.seo_keyword_landscape_v b\n  group by b.keyword_id');
    }
    if (mutation === 'rollup-unscoped') {
      effective = effective.replaceAll('from public.search_console_query_rollup_28d_mv\nwhere company_entity_id = public.active_company_id();',
        'from public.search_console_query_rollup_28d_mv;');
    }
    return effective;
  }

  await test('the recommendations migration applies twice, cleanly, on top of the committed SEO migrations', async () => {
    const sql = await readFile(new URL(`supabase/migrations/${MIGRATION}`, root), 'utf8');
    const effective = applyMutation(sql);
    await db.exec(effective);
    await db.exec(effective);
    assert.equal(await scalar("select count(*)::int from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname='seo_recommendations_v' and c.relkind='v'"), 1);
    assert.equal(await scalar("select 'security_invoker=true' = any(reloptions) from pg_class where relname='seo_recommendations_v'"), true, 'security_invoker');
    assert.equal(await scalar("select provolatile from pg_proc where proname='seo_recommendations_keyword_stem'"), 'i', 'the stem function is IMMUTABLE');
  });

  await test('the defend-requires-decline follow-up migration (20260927120000) applies twice, cleanly', async () => {
    const sql = await readFile(new URL(`supabase/migrations/${FOLLOWUP_MIGRATION}`, root), 'utf8');
    const effective = applyMutation(sql);
    await db.exec(effective);
    await db.exec(effective);
    assert.equal(await scalar("select count(*)::int from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname='seo_recommendations_v' and c.relkind='v'"), 1);
  });

  await test('the absence-fixes follow-up migration (20260927140000) applies twice, cleanly', async () => {
    const sql = await readFile(new URL(`supabase/migrations/${FOLLOWUP2_MIGRATION}`, root), 'utf8');
    const effective = applyMutation(sql);
    await db.exec(effective);
    await db.exec(effective);
    assert.equal(await scalar("select count(*)::int from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname='seo_recommendations_v' and c.relkind='v'"), 1);
  });

  // The 28-day rollup (20260927170000). Applied after the recommendation
  // migrations, the same order production applied them in, so every assertion
  // below this point reads the landscape THROUGH the rollup.
  // The other company gets query rows too, so isolation is tested against
  // data that exists rather than an empty table.
  await q(`insert into search_console_site_daily(company_entity_id,site_url,day_date,clicks,impressions,synced_at)
    values ($1,'https://other.example/','2026-09-18',50,500,'2026-09-19T09:00:00Z')`, [otherCo]);
  await q(`insert into search_console_query_daily(company_entity_id,site_url,day_date,query,clicks,impressions,position,synced_at)
    values ($1,'https://other.example/','2026-09-18','baseball backpacks',40,400,1.5,'2026-09-19T09:00:00Z')`, [otherCo]);

  await test('the 28-day rollup migration (20260927170000) applies twice, cleanly, and the landscape reads the rollup', async () => {
    const sql = await readFile(new URL(`supabase/migrations/${ROLLUP_MIGRATION}`, root), 'utf8');
    const effective = applyMutation(sql);
    await db.exec(effective);
    await db.exec(effective);
    const def = await scalar("select pg_get_viewdef('public.seo_keyword_landscape_v'::regclass, true)");
    assert.ok(def.includes('search_console_query_rollup_28d_v'), 'the landscape reads the rollup wrapper');
    assert.ok(!def.includes('search_console_query_daily'), 'the landscape no longer aggregates raw query rows on every read');
    assert.equal(await scalar("select count(*)::int from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname='seo_recommendations_v' and c.relkind='v'"), 1, 'the recommendations view survived the replacement');
  });

  // 20261118210000 is applied LAST, in production's order, and BEFORE the
  // keyword set is seeded -- so every class, score, evidence, absence and
  // isolation assertion below this point runs against the single-landscape-read
  // definition. That is the point of applying it here: this migration claims
  // only to be faster, and the way to hold it to that is to make the existing
  // behaviour assertions its assertions. applyMutation runs over its text too,
  // for the same reason the follow-ups do -- its body is a copy of
  // 20260927140000's, so an un-mutated replacement applied last would silently
  // repair every mutation and make the mutation runs pass for nothing.
  await test('the single-landscape-read migration (20261118210000) applies twice, cleanly, and the view reads the landscape once', async () => {
    const sql = await readFile(new URL(`supabase/migrations/${PERF_MIGRATION}`, root), 'utf8');
    const effective = applyMutation(sql);
    await db.exec(effective);
    await db.exec(effective);
    const def = await scalar("select pg_get_viewdef('public.seo_recommendations_v'::regclass, true)");
    // The whole point: ONE evaluation of the landscape, not two. (Carrying
    // our_previous_serp_position through base is not asserted separately --
    // without it cluster_rank_evidence does not compile, so the apply above
    // is that check.)
    assert.equal((def.match(/seo_keyword_landscape_v/g) || []).length, 1, 'seo_keyword_landscape_v is read exactly once');
    assert.equal(await scalar("select 'security_invoker=true' = any(reloptions) from pg_class where relname='seo_recommendations_v'"), true, 'still security_invoker');
  });

  await test('the rollup holds exactly what the landscape used to compute, row for row', async () => {
    // The landscape's pre-20260927170000 gsc CTE, verbatim, over every company.
    const old = await q(`
      with gsc_window as (
        select s.company_entity_id, max(s.day_date) as window_end, max(s.day_date) - 27 as window_start
        from search_console_site_daily s group by s.company_entity_id)
      select q.company_entity_id, lower(btrim(regexp_replace(q.query, '\\s+', ' ', 'g'))) as keyword_norm,
             sum(q.clicks) as clicks, sum(q.impressions) as impressions,
             case when sum(q.impressions) > 0 then round(sum(q.position * q.impressions)::numeric / sum(q.impressions), 2) end as position,
             min(w.window_start) as window_start, min(w.window_end) as window_end
      from search_console_query_daily q join gsc_window w on w.company_entity_id = q.company_entity_id
      where q.day_date between w.window_start and w.window_end
      group by 1, 2 order by 1, 2`);
    const now = await q('select company_entity_id, keyword_norm, clicks, impressions, position, window_start, window_end from search_console_query_rollup_28d_mv order by 1, 2');
    assert.ok(old.length >= 8, `seeded rows to compare (${old.length})`);
    assert.deepEqual(now, old);
  });

  await test('the raw rollup is readable by nobody in the browser; the wrapper shows only the caller\'s company', async () => {
    await refused(() => asMember(() => q('select * from search_console_query_rollup_28d_mv')), /permission denied/, 'authenticated reading the matview');
    await refused(() => asRole('anon', '', () => q('select * from search_console_query_rollup_28d_v')), /permission denied/, 'anon reading the wrapper');
    const mine = await asMember(() => q('select distinct company_entity_id from search_console_query_rollup_28d_v'));
    assert.deepEqual(mine.map((r) => r.company_entity_id), [co], 'a member sees only their own company');
    const theirs = await asRole('authenticated', outsider, () => q("select clicks from search_console_query_rollup_28d_v where keyword_norm = 'baseball backpacks'"));
    assert.deepEqual(theirs.map((r) => Number(r.clicks)), [40], 'the other company sees its own figure, not ours');
  });

  await test('seo_recommendations_keyword_stem: first 1-2 significant words, stopwords dropped, trailing s stripped', async () => {
    assert.equal(await scalar("select public.seo_recommendations_keyword_stem('Baseball  Backpacks')"), 'baseball backpack');
    assert.equal(await scalar("select public.seo_recommendations_keyword_stem('gifts for boys')"), 'gift boy', 'stopword "for" dropped, first two significant words kept');
    assert.equal(await scalar("select public.seo_recommendations_keyword_stem('the raglan tee')"), 'raglan tee', 'leading stopword dropped');
    assert.equal(await scalar("select public.seo_recommendations_keyword_stem('   ')"), '', 'blank in, blank out');
  });

  let kBackpacks, kGifts, kHat, kRaglanTee, kRaglanSleeve, kTote, kGlove, kAmericana;
  await test('seed the keyword set: one keyword per opportunity class, plus a two-keyword cluster for missing_category', async () => {
    kBackpacks = await asMember(() => scalar("insert into seo_keyword_set (company_entity_id, keyword, source, is_active) values ($1, 'baseball backpacks', 'manual', true) returning id", [co]));
    kGifts = await asMember(() => scalar("insert into seo_keyword_set (company_entity_id, keyword, source, is_active) values ($1, 'baseball gifts for boys', 'manual', true) returning id", [co]));
    kHat = await asMember(() => scalar("insert into seo_keyword_set (company_entity_id, keyword, source, is_active) values ($1, 'baseball dad hat', 'manual', true) returning id", [co]));
    kRaglanTee = await asMember(() => scalar("insert into seo_keyword_set (company_entity_id, keyword, source, is_active) values ($1, 'baseball raglan tee', 'manual', true) returning id", [co]));
    kRaglanSleeve = await asMember(() => scalar("insert into seo_keyword_set (company_entity_id, keyword, source, is_active) values ($1, 'baseball raglan sleeve', 'manual', true) returning id", [co]));
    kTote = await asMember(() => scalar("insert into seo_keyword_set (company_entity_id, keyword, source, is_active) values ($1, 'baseball tote bag', 'manual', true) returning id", [co]));
    kGlove = await asMember(() => scalar("insert into seo_keyword_set (company_entity_id, keyword, source, is_active) values ($1, 'baseball glove', 'manual', true) returning id", [co]));
    // No matching search_console_query_daily row and no PAA feature seeded --
    // the "never queried, never observed" case #2 in the 2026-09-27 UI audit
    // found rendering as a fabricated 0, same as a real measured zero.
    kAmericana = await asMember(() => scalar("insert into seo_keyword_set (company_entity_id, keyword, source, is_active) values ($1, 'baseball americana', 'manual', true) returning id", [co]));
    assert.equal(await scalar('select public.seo_recommendations_keyword_stem(keyword) from seo_keyword_set where id=$1', [kRaglanTee]),
      await scalar('select public.seo_recommendations_keyword_stem(keyword) from seo_keyword_set where id=$1', [kRaglanSleeve]),
      'the two raglan keywords share a stem -- the cluster this test exercises');
  });

  await test('page_one_not_top3: rank 6 on desktop, one run only -- early, halved score, no competitor captured', async () => {
    await providerRun({ observedOn: '2026-09-15', syncedAt: '2026-09-15T06:00:00Z', batch: 'r1', rows: [
      { keywordId: kBackpacks, position: 1, domain: 'bl101.com', url: 'https://bl101.com/collections/backpacks', title: 'Baseball Backpacks & Bags | BL101' },
      { keywordId: kBackpacks, position: 6, domain: 'www.baseballism.com', url: 'https://www.baseballism.com/collections/backpacks', title: 'Backpacks | Baseballism Online' },
    ] });
    const rows = await asMember(() => q("select * from seo_recommendations_v where keyword_id=$1 and opportunity_class='page_one_not_top3'", [kBackpacks]));
    assert.equal(rows.length, 1);
    const r = rows[0];
    assert.equal(r.our_position, 6);
    assert.equal(r.competitor_domain, 'bl101.com');
    assert.equal(r.competitor_position, 1);
    assert.equal(r.competitor_page_type, 'collection');
    assert.equal(r.our_page_type, 'collection');
    assert.equal(r.observation_runs, 1);
    assert.equal(r.observed_single_run, true);
    assert.equal(r.evidence_strength, 'early', 'a single run is early regardless of clicks');
    // score = impressions(28d=150) * gap(6-3=3) * 0.5 (single run) = 225
    assert.equal(Number(r.score), 225, 'halved for a single run');
    assert.equal(r.our_captured_title, null, 'not captured, never blank');
    assert.equal(r.competitor_captured_title, null);
  });

  await test('a second run flips the class to strong evidence and un-halves the score, without altering the transition wording rule', async () => {
    await providerRun({ observedOn: '2026-09-22', syncedAt: '2026-09-22T06:00:00Z', batch: 'r2', rows: [
      { keywordId: kBackpacks, position: 1, domain: 'bl101.com', url: 'https://bl101.com/collections/backpacks', title: 'Baseball Backpacks & Bags | BL101' },
      { keywordId: kBackpacks, position: 5, domain: 'www.baseballism.com', url: 'https://www.baseballism.com/collections/backpacks', title: 'Backpacks | Baseballism Online' },
    ] });
    const r = await asMember(() => first("select * from seo_recommendations_v where keyword_id=$1 and opportunity_class='page_one_not_top3'", [kBackpacks]));
    assert.equal(r.our_position, 5);
    assert.equal(r.observation_runs, 2);
    assert.equal(r.observed_single_run, false);
    assert.equal(r.evidence_strength, 'strong', 'two runs and nonzero clicks (3 clicks recorded for this keyword)');
    assert.equal(Number(r.score), 300, 'impressions(150) * gap(5-3=2), no discount now');
  });

  await test('defend: top-3 with clicks, flagged is_at_risk when movement is negative, worded as a two-run transition', async () => {
    // A separate keyword, moved into the top 3 across two runs, one declining.
    await providerRun({ observedOn: '2026-09-29', syncedAt: '2026-09-29T06:00:00Z', batch: 'r3', rows: [
      { keywordId: kHat, position: 1, domain: 'rival.example', url: 'https://rival.example/' },
      { keywordId: kHat, position: 2, domain: 'www.baseballism.com', url: 'https://www.baseballism.com/collections/hats' },
    ] });
    await providerRun({ observedOn: '2026-10-06', syncedAt: '2026-10-06T06:00:00Z', batch: 'r4', rows: [
      { keywordId: kHat, position: 1, domain: 'rival.example', url: 'https://rival.example/' },
      { keywordId: kHat, position: 3, domain: 'www.baseballism.com', url: 'https://www.baseballism.com/collections/hats' },
    ] });
    const r = await asMember(() => first("select * from seo_recommendations_v where keyword_id=$1 and opportunity_class='defend'", [kHat]));
    assert.equal(r.our_position, 3);
    assert.equal(r.is_at_risk, true, 'moved from #2 to #3: movement is negative');
    assert.match(r.suggested_action, /two most recent runs/, 'names the transition, not a trend');
    assert.match(r.suggested_action, /not a trend/i, 'explicitly disclaims a trend, per the class rule');
    assert.equal(Number(r.score), 120, 'gap = 4 - position = 1 -- score is impressions(120) with no discount (2 runs)');
  });

  await test('defend: a STABLE top-3 keyword (no decline, real clicks) is NOT surfaced at all -- the 20260927120000 fix', async () => {
    // Two runs, same position both times: exactly the shape production showed
    // 91 times over (74 of them at rank #1) before this migration -- a
    // "recommendation" that is really "nothing to do here".
    await providerRun({ observedOn: '2026-09-29', syncedAt: '2026-09-29T06:05:00Z', batch: 'rglove1', rows: [
      { keywordId: kGlove, position: 1, domain: 'rival.example', url: 'https://rival.example/gloves' },
      { keywordId: kGlove, position: 2, domain: 'www.baseballism.com', url: 'https://www.baseballism.com/collections/gloves' },
    ] });
    await providerRun({ observedOn: '2026-10-06', syncedAt: '2026-10-06T06:05:00Z', batch: 'rglove2', rows: [
      { keywordId: kGlove, position: 1, domain: 'rival.example', url: 'https://rival.example/gloves' },
      { keywordId: kGlove, position: 2, domain: 'www.baseballism.com', url: 'https://www.baseballism.com/collections/gloves' },
    ] });
    const rows = await asMember(() => q("select * from seo_recommendations_v where keyword_id=$1", [kGlove]));
    // Under RECS_DB_MUTATION=defend-not-filtered this must FAIL: the row comes
    // back as opportunity_class='defend' with is_at_risk=false, the exact
    // pre-fix shape measured in production.
    assert.equal(rows.length, 0,
      `a stable rank-#2 keyword with clicks must not appear in ANY class (defend included); got: ${JSON.stringify(rows.map((r) => r.opportunity_class))}`);
  });

  await test('absent_with_demand: a run happened, we are not in it, Search Console shows demand -- "check, one snapshot" at one run', async () => {
    await providerRun({ observedOn: '2026-09-15', syncedAt: '2026-09-15T06:10:00Z', batch: 'rg', rows: [
      { keywordId: kGifts, position: 4, domain: 'bl101.com', url: 'https://bl101.com/blogs/the-bullpen/best-baseball-gifts', title: 'Best Baseball Gifts for Kids: A Parent\'s Guide by Age and Budget' },
    ] });
    const r = await asMember(() => first("select * from seo_recommendations_v where keyword_id=$1 and opportunity_class='absent_with_demand'", [kGifts]));
    assert.ok(r, 'a run happened and we are absent, with 80 impressions of demand');
    assert.equal(r.our_position, null, 'absent is NULL, never 0');
    assert.equal(r.observation_runs, 1);
    assert.match(r.suggested_action, /single run/i, 'the one-run caveat is stated, not implied');
    assert.equal(r.competitor_domain, 'bl101.com');
    assert.equal(r.competitor_page_type, 'article');
  });

  await test('content_brief: competitor ranks with an article, we rank with a collection -- PAA questions carried as the outline', async () => {
    await asRole('service_role', '', () => q(`
      insert into seo_serp_features (company_entity_id, run_id, keyword_id, provider, observed_on, location_name, language_code, device, search_engine, feature_type, position, details, synced_at)
      values ($1, (select latest_run_id from seo_keyword_landscape_v where keyword_id=$2 and company_entity_id=$1 limit 1), $2, 'dataforseo', '2026-09-15', 'United States', 'en', 'desktop', 'google', 'people_also_ask', 3,
        $3::jsonb, '2026-09-15T06:10:00Z')`,
      [co, kGifts, JSON.stringify({ entries: [{ title: 'What is a good gift for a 10 year old baseball player?' }, { title: 'How much should I spend on a baseball gift?' }] })]));
    const r = await asMember(() => first("select * from seo_recommendations_v where keyword_id=$1 and opportunity_class='content_brief'", [kGifts]));
    assert.ok(r, 'competitor is an article, we are absent -- qualifies for content_brief too');
    assert.equal(r.paa_questions.length, 2);
    assert.match(r.suggested_action, /2 questions/);
    assert.match(r.suggested_action, /hypothesis to test/i, 'the page-type difference is named as a hypothesis, never a cause');
    // 'baseball gifts for boys' has a REAL seeded Search Console row with
    // clicks=0 -- a MEASURED zero, which must render as 0, not NULL. The next
    // test is the contrast case: a keyword Search Console never returned at
    // all, which must render NULL, never this same 0.
    assert.equal(Number(r.sc_clicks_28d), 0, 'a measured zero click count is a real 0, not an absence');
    assert.equal(Number(r.sc_impressions_28d), 80, 'and a real, nonzero impression count');
  });

  await test('content_brief: a keyword Search Console never returned, and no PAA block observed -- NULL throughout, never a fabricated 0 (the 20260927140000 fix)', async () => {
    await providerRun({ observedOn: '2026-09-15', syncedAt: '2026-09-15T06:15:00Z', batch: 'ram', rows: [
      { keywordId: kAmericana, position: 2, domain: 'bl101.com', url: 'https://bl101.com/blogs/the-bullpen/americana-gear', title: 'Americana Baseball Gear Guide' },
    ] });
    const r = await asMember(() => first("select * from seo_recommendations_v where keyword_id=$1 and opportunity_class='content_brief'", [kAmericana]));
    assert.ok(r, 'competitor is an article, we never appear -- qualifies for content_brief');
    // Under RECS_DB_MUTATION=content-brief-sc-zero these next two must FAIL
    // (they would read 0 instead of null).
    assert.equal(r.sc_clicks_28d, null, 'never queried by Search Console -- NULL, not the same 0 a measured zero would show');
    assert.equal(r.sc_impressions_28d, null, 'same: never queried, not measured at zero');
    // Under RECS_DB_MUTATION=content-brief-paa-zero this must FAIL (it would
    // read [] instead of null, and the sentence would say "0 questions").
    assert.equal(r.paa_questions, null, 'no "People also ask" block was observed for this keyword -- never an empty array standing in for zero questions');
    assert.match(r.suggested_action, /No "People also ask" block was observed/, 'says so explicitly rather than computing a phantom zero');
    assert.doesNotMatch(r.suggested_action, /0 question/i, 'never phrases an unobserved outline as "0 questions"');
  });

  await test('missing_category: two active keywords share a stem, have demand, and neither has ever ranked', async () => {
    const rows = await asMember(() => q("select * from seo_recommendations_v where opportunity_class='missing_category'"));
    // Only the raglan pair shares a stem AND has >=2 keywords AND neither ranks
    // (kTote has demand but is alone; kBackpacks/kHat/kGifts each rank or have
    // been observed ranking by now in some run).
    const raglan = rows.find((r) => r.keyword === 'baseball raglan');
    assert.ok(raglan, `expected a "baseball raglan" cluster; got: ${JSON.stringify(rows.map((r) => r.keyword))}`);
    assert.equal(raglan.keyword_id, null, 'a cluster has no single keyword id');
    assert.deepEqual(raglan.keyword_cluster.slice().sort(), ['baseball raglan sleeve', 'baseball raglan tee']);
    assert.equal(raglan.our_position, null);
    assert.equal(raglan.evidence_strength, 'early', 'no clicks recorded for either raglan query, so a category with impressions-only demand reads early, not moderate');
    assert.equal(Number(raglan.score), 100, 'missing_category scores on the cluster impressions alone: 60 + 40');
    assert.ok(!rows.some((r) => (r.keyword_cluster || []).includes('baseball tote bag')), 'a single-keyword "cluster" is not a category (keyword_count < 2)');
  });

  await test('evidence_strength is exactly strong, moderate or early -- never a percentage or numeric confidence', async () => {
    const rows = await asMember(() => q('select distinct evidence_strength from seo_recommendations_v'));
    const allowed = new Set(['strong', 'moderate', 'early']);
    assert.ok(rows.length > 0, 'the seeded data must produce at least one row to check');
    for (const row of rows) {
      assert.ok(allowed.has(row.evidence_strength), `unexpected evidence_strength: ${row.evidence_strength}`);
    }
  });

  await test('company isolation: another company sees none of this company\'s recommendations', async () => {
    const rows = await asRole('authenticated', outsider, () => q('select * from seo_recommendations_v'));
    assert.equal(rows.length, 0);
  });

  await test('the view never fabricates a zero: our_position, competitor fields and captures are all NULL when absent', async () => {
    const r = await asMember(() => first("select * from seo_recommendations_v where keyword_id=$1 and opportunity_class='absent_with_demand'", [kGifts]));
    assert.equal(r.our_position, null);
    assert.equal(r.our_url, null);
    assert.equal(r.our_captured_title, null);
  });

  await test('two tabs racing to create the "SEO Recommendations" project cannot both succeed', async () => {
    // The exact race findOrCreateSeoProject() in v2/seo-keywords.html can hit:
    // two people confirm their first Recommendations task at the same moment,
    // both read "no project yet", both insert. Without a uniqueness backstop
    // that silently produces two projects; the page's re-read-on-error only
    // works if the second insert is actually refused.
    const first = await asMember(() => scalar("insert into seo_projects (company_entity_id, name, status) values ($1, 'SEO Recommendations', 'active') returning id", [co]));
    assert.ok(first);
    await refused(() => asMember(() => q("insert into seo_projects (company_entity_id, name, status) values ($1, 'SEO Recommendations', 'active')", [co])),
      /seo_projects_recommendations_singleton|duplicate key/, 'a second "SEO Recommendations" project for the same company');
    // A DIFFERENT company may still have its own -- this is per-company, not global.
    const other = await asRole('authenticated', outsider, () => scalar("insert into seo_projects (company_entity_id, name, status) values ($1, 'SEO Recommendations', 'active') returning id", [otherCo]));
    assert.ok(other, 'the uniqueness is scoped per company, not global');
  });

  await test('the committed verify_v2_schema.sql check for seo_recommendations_v returns ok', async () => {
    const verifySql = await readFile(new URL('supabase/verify_v2_schema.sql', root), 'utf8');
    const checks = splitSqlStatements(verifySql).filter((s) => /as (seo_recommendations|search_console_query_rollup_28d)\b/.test(s.text));
    assert.equal(checks.length, 2, 'the seo_recommendations and search_console_query_rollup_28d checks must be committed');
    for (const sql of checks) {
      const rows = await q(sql.text);
      assert.ok(rows.length > 0, 'a verification check must return evidence');
      for (const row of rows) assert.equal(Object.values(row)[0], 'ok', JSON.stringify(row));
    }
    const row = await first("select description from silo_chat_schema_catalog where relname='seo_recommendations_v'");
    assert.ok(row, 'catalogued');
    assert.ok(row.description.includes('strong / moderate / early') || row.description.includes('EXACTLY strong'), 'catalog states the evidence_strength vocabulary');
  });


  // -------------------------------------------------------------------------
  // 20261208043000: the recommendations are served from a cache.
  // -------------------------------------------------------------------------
  // The whole claim of that migration is "the same rows, read in
  // milliseconds". So the proof is: capture what the LIVE derivation returns
  // to each company right now, apply the migration, refresh, and require the
  // served rows to be identical -- column for column, row for row.
  const RECS_COLUMNS = ['company_entity_id', 'opportunity_class', 'class_label', 'keyword_id',
    'keyword', 'keyword_cluster', 'provider', 'device', 'location_name', 'our_position', 'our_url',
    'our_page_type', 'competitor_domain', 'competitor_url', 'competitor_position',
    'competitor_page_type', 'paa_questions', 'our_captured_title', 'our_captured_h1',
    'competitor_captured_title', 'competitor_captured_h1', 'sc_clicks_28d', 'sc_impressions_28d',
    'search_console_avg_position_28d', 'observation_runs', 'movement', 'is_at_risk',
    'observed_single_run', 'score', 'evidence_strength', 'suggested_action'].join(', ');
  const servedSql = (relation) => `select ${RECS_COLUMNS} from ${relation}
    order by opportunity_class, coalesce(keyword,''), coalesce(device,''), score desc nulls last`;
  const liveForMember = await asMember(() => q(servedSql('seo_recommendations_v')));
  const liveForOutsider = await asRole('authenticated', outsider, () => q(servedSql('seo_recommendations_v')));
  assert.ok(liveForMember.length >= 6, `the live derivation must produce rows to compare (${liveForMember.length})`);

  function applyCacheMutation(sql) {
    let effective = sql;
    if (mutation === 'cache-insert-unscoped') {
      effective = effective.replace('   where v.company_entity_id = v_company;', '   ;');
    }
    if (mutation === 'cache-stamp-ignores-serp') {
      effective = effective.replace(`    (select max(greatest(r.synced_at, r.completed_at, r.created_at))
       from public.seo_serp_runs r
      where r.company_entity_id = public.active_company_id()),`, '');
    }
    if (mutation === 'cache-authenticated-writes') {
      effective = effective.replace('grant select on public.seo_recommendations_cache to authenticated;',
        'grant select, insert, update, delete on public.seo_recommendations_cache to authenticated;');
    }
    if (mutation === 'cache-never-rebuilds') {
      effective = effective.replace('  if not p_force and v_have is not distinct from v_stamp', '  if true or (not p_force and v_have is not distinct from v_stamp)');
    }
    return effective;
  }

  await test('the cache migration (20261208043000) applies twice, cleanly, and the derivation survives under its new name', async () => {
    const sql = await readFile(new URL(`supabase/migrations/${CACHE_MIGRATION}`, root), 'utf8');
    const effective = applyCacheMutation(sql);
    await db.exec(effective);
    await db.exec(effective);
    assert.equal(await scalar("select count(*)::int from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname='seo_recommendations_live_v' and c.relkind='v'"), 1, 'the live derivation is still a view, renamed');
    assert.equal(await scalar("select count(*)::int from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname='seo_recommendations_cache' and c.relkind='r'"), 1, 'the cache is a plain table, not a matview');
    assert.equal(await scalar("select 'security_invoker=true' = any(reloptions) from pg_class where relname='seo_recommendations_v'"), true, 'the served view stays security_invoker, so the cache policy is the boundary');
    // The rename is the point: not one of the six branches is retyped, so the
    // cached list cannot differ from the list that has been running.
    const def = await scalar("select pg_get_viewdef('public.seo_recommendations_live_v'::regclass, true)");
    assert.ok(def.includes('seo_keyword_landscape_v'), 'the renamed view is the derivation itself');
    assert.equal(await scalar("select count(*)::int from pg_proc where proname='refresh_seo_recommendations_cache'"), 1);
  });

  await test('nothing is served before a refresh -- an empty cache reads empty, never a stale or invented list', async () => {
    const rows = await asMember(() => q('select * from seo_recommendations_v'));
    assert.equal(rows.length, 0);
  });

  await test('one refresh serves exactly what the live derivation returned, row for row and column for column', async () => {
    const wrote = await asMember(() => scalar('select public.refresh_seo_recommendations_cache()'));
    assert.equal(wrote, liveForMember.length, `the refresh reports the rows it wrote (${wrote} vs ${liveForMember.length})`);
    const served = await asMember(() => q(servedSql('seo_recommendations_v')));
    assert.deepEqual(served, liveForMember, 'the served list differs from the live derivation');
  });

  await test('a second refresh does nothing and says so; the served list is unchanged', async () => {
    const again = await asMember(() => scalar('select public.refresh_seo_recommendations_cache()'));
    assert.equal(again, -1, 'already current');
    const served = await asMember(() => q(servedSql('seo_recommendations_v')));
    assert.deepEqual(served, liveForMember);
  });

  await test('every served row carries when it was computed and the source stamp it was built from', async () => {
    const row = await asMember(() => first('select refreshed_at from seo_recommendations_v limit 1'));
    assert.ok(row.refreshed_at instanceof Date || typeof row.refreshed_at === 'string', 'refreshed_at is served');
    const stale = await asMember(() => scalar('select count(*)::int from seo_recommendations_cache where source_stamp is null'));
    assert.equal(stale, 0, 'the stamp the rows were built from is recorded on every row');
    const stamp = await asMember(() => scalar('select public.seo_recommendations_source_stamp()'));
    assert.ok(stamp, 'the stamp is not null for a company with runs and Search Console days');
    assert.equal(await asMember(() => scalar('select max(source_stamp) = public.seo_recommendations_source_stamp() from seo_recommendations_cache')), true);
  });

  await test('a new SERP run moves the stamp, so the next read rebuilds instead of serving yesterday', async () => {
    const before = await asMember(() => scalar('select public.seo_recommendations_source_stamp()'));
    await asRole('service_role', '', () => q(`insert into seo_serp_runs (company_entity_id, provider, observed_on, location_code, location_name, language_code, device, search_engine, depth, synced_at, completed_at)
      values ($1,'dataforseo','2026-10-02',2840,'United States','en','desktop','google',20,'2027-01-02T04:00:00Z','2027-01-02T04:00:00Z')`, [co]));
    const after = await asMember(() => scalar('select public.seo_recommendations_source_stamp()'));
    assert.ok(new Date(after) > new Date(before), `a completed run must move the stamp (${before} -> ${after})`);
    const rebuilt = await asMember(() => scalar('select public.refresh_seo_recommendations_cache()'));
    assert.notEqual(rebuilt, -1, 'the next reader rebuilds rather than being told the cache is current');
    assert.equal(await asMember(() => scalar('select max(source_stamp) = public.seo_recommendations_source_stamp() from seo_recommendations_cache')), true);
  });

  await test('a refresh writes only the caller\'s own company, and one company never sees another\'s cached rows', async () => {
    const mineBefore = await asMember(() => q(servedSql('seo_recommendations_v')));
    const theirs = await asRole('authenticated', outsider, () => scalar('select public.refresh_seo_recommendations_cache(true)'));
    assert.ok(theirs >= 0, 'the other company may refresh its own list');
    const served = await asRole('authenticated', outsider, () => q(servedSql('seo_recommendations_v')));
    assert.deepEqual(served, liveForOutsider, 'the other company is served its own derivation, not ours');
    // Their refresh must not have deleted, duplicated or added to ours.
    const mineAfter = await asMember(() => q(servedSql('seo_recommendations_v')));
    assert.deepEqual(mineAfter, mineBefore, 'another company refreshing changed our served list');
    const rowsOfOthers = await asMember(() => scalar('select count(*)::int from seo_recommendations_cache'));
    assert.equal(rowsOfOthers, mineBefore.length, 'a member reads only their own company\'s cached rows');
  });

  await test('the cache is read-only to the browser: no write grant, no write policy, nothing for anon', async () => {
    for (const privilege of ['insert', 'update', 'delete']) {
      assert.equal(await scalar(`select has_table_privilege('authenticated','public.seo_recommendations_cache',$1)`, [privilege]), false,
        `authenticated must not hold ${privilege.toUpperCase()} on the cache`);
    }
    assert.equal(await scalar("select has_table_privilege('anon','public.seo_recommendations_cache','select')"), false, 'anon reads nothing');
    assert.equal(await scalar("select count(*)::int from pg_policy where polrelid='public.seo_recommendations_cache'::regclass and polcmd <> 'r'"), 0,
      'the refresh function is the only writer, so there is no write policy');
    assert.equal(await scalar("select relrowsecurity from pg_class where oid='public.seo_recommendations_cache'::regclass"), true);
    await refused(() => asMember(() => q('insert into seo_recommendations_cache (company_entity_id, opportunity_class) values ($1, $2)', [co, 'defend'])),
      /permission denied/, 'a member writing their own recommendation into the cache');
  });

  await test('the refresh takes no company argument -- a caller cannot name someone else\'s company', async () => {
    const signatures = await q(`select pg_get_function_identity_arguments(oid) as args from pg_proc where proname='refresh_seo_recommendations_cache'`);
    assert.deepEqual(signatures.map((r) => r.args), ['p_force boolean'], 'exactly one signature, taking only the force flag');
    await refused(() => asMember(() => q('select public.refresh_seo_recommendations_cache($1)', [otherCo])),
      /invalid input (syntax )?for (type )?boolean|does not exist|cannot be matched/i, 'passing a company id to the refresh');
    assert.equal(await scalar("select prosecdef from pg_proc where proname='refresh_seo_recommendations_cache'"), true, 'definer, to be allowed to write');
    assert.equal(await scalar("select prosecdef from pg_proc where proname='seo_recommendations_source_stamp'"), false, 'the stamp is invoker');
  });

  await test('the live derivation is no longer readable in a browser; the cache is what a browser reads', async () => {
    await refused(() => asMember(() => q('select * from seo_recommendations_live_v')), /permission denied/, 'a member reading the 4.6s derivation');
    await refused(() => asRole('anon', '', () => q('select * from seo_recommendations_v')), /permission denied/, 'anon reading the served view');
  });

  await test('the committed seo_recommendations check still returns ok once the list is served from the cache', async () => {
    // The cache fragment's own check needs 20261208050000 too, so it is
    // asserted after that migration applies, further down.
    const { readSharedText } = await import('../lib/shared-file-fragments.mjs');
    const verifySql = await readSharedText('verify');
    const checks = splitSqlStatements(verifySql)
      .filter((s) => /as seo_recommendations\b/.test(s.text));
    assert.equal(checks.length, 1, 'the seo_recommendations check must be committed');
    for (const sql of checks) {
      const rows = await q(sql.text);
      assert.ok(rows.length > 0, 'a verification check must return evidence');
      for (const row of rows) assert.match(String(Object.values(row)[0]), /^(ok|OK:)/, JSON.stringify(row));
    }
    const row = await first("select description from silo_chat_schema_catalog where relname='seo_recommendations_v'");
    assert.ok(row.description.includes('EXACTLY strong'), 'the evidence_strength caveat survives the cache migration');
    assert.ok(row.description.includes('THREE ABSENCES STAY THREE STRINGS'), 'the absence caveat survives');
    assert.ok(row.description.includes('AS OF THE LAST RANK CHECK'), 'Ask SILO is told the list is as of the last sync, not live');
  });


  // -------------------------------------------------------------------------
  // 20261208050000: the six faults in the cache, fixed.
  // -------------------------------------------------------------------------
  function applyFixMutation(sql) {
    let effective = sql;
    if (mutation === 'cache-no-stamp-trigger') {
      // Both calls: the one the state table needs and the one the cache needs.
      effective = effective.replaceAll('select public.attach_stamp_company_entity_id_triggers();', 'select 1;');
    }
    if (mutation === 'cache-fingerprint-ignores-domains') {
      effective = effective.replace(`    (select concat_ws(':', count(*), max(d.created_at))
       from public.shopify_shop_domains d where d.company_entity_id = public.active_company_id())`, `    ''`);
    }
    if (mutation === 'cache-fingerprint-ignores-deletes') {
      effective = effective.replace(`    (select concat_ws(':', count(*), max(greatest(k.created_at, k.updated_at)))
       from public.seo_keyword_set k where k.company_entity_id = public.active_company_id()),`,
      `    (select max(greatest(k.created_at, k.updated_at))::text
       from public.seo_keyword_set k where k.company_entity_id = public.active_company_id()),`);
    }
    if (mutation === 'cache-empty-not-cached') {
      effective = effective.replace('  if not p_force and v_have is not null and v_have = v_print then',
        `  if not p_force and v_have is not null and v_have = v_print
     and exists (select 1 from public.seo_recommendations_cache c where c.company_entity_id = v_company) then`);
    }
    if (mutation === 'cache-fallback-unscoped') {
      effective = effective.replace(' where v.company_entity_id = public.active_company_id()\n   and not exists',
        ' where true\n   and not exists');
    }
    if (mutation === 'cache-fallback-always') {
      effective = effective.replace(`   and not exists (select 1 from public.seo_recommendations_cache_state s
                    where s.company_entity_id = public.active_company_id());`, ';');
    }
    return effective;
  }

  await test('the cache-fix migration (20261208050000) applies twice, cleanly', async () => {
    const sql = await readFile(new URL(`supabase/migrations/${CACHE_FIX_MIGRATION}`, root), 'utf8');
    const effective = applyFixMutation(sql);
    await db.exec(effective);
    await db.exec(effective);
    assert.equal(await scalar("select count(*)::int from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname='seo_recommendations_cache_state' and c.relkind='r'"), 1);
    assert.equal(await scalar("select count(*)::int from pg_proc where proname='seo_recommendations_source_fingerprint'"), 1);
    assert.equal(await scalar("select count(*)::int from pg_proc where proname='seo_recommendations_source_stamp'"), 0, 'the three-input stamp is gone, not left beside the fingerprint as a second answer');
    assert.equal(await scalar("select count(*)::int from information_schema.columns where table_schema='public' and table_name='seo_recommendations_cache' and column_name='source_stamp'"), 0, 'the cache no longer carries a currency column of its own');
  });

  // Fault 1: verify_v2_schema.sql check 6 requires this of every public base
  // table carrying company_entity_id, and production's verify was red on it.
  await test('both cache tables carry the stamp_company_entity_id trigger, exactly BEFORE INSERT FOR EACH ROW', async () => {
    for (const table of ['seo_recommendations_cache', 'seo_recommendations_cache_state']) {
      const t = await first(`select tg.tgtype, tg.tgenabled from pg_trigger tg join pg_class cl on cl.oid=tg.tgrelid
        join pg_namespace n on n.oid=cl.relnamespace
        where n.nspname='public' and cl.relname=$1 and tg.tgname='stamp_company_entity_id' and not tg.tgisinternal
          and tg.tgfoid='public.stamp_company_entity_id()'::regprocedure`, [table]);
      assert.ok(t, `${table} has no stamp_company_entity_id trigger`);
      assert.equal(t.tgtype, 7, `${table}: the trigger must be exactly ROW|BEFORE|INSERT`);
      assert.ok(['O', 'A'].includes(t.tgenabled), `${table}: the trigger must fire for ordinary inserts`);
    }
  });

  // Fault 2: the key asserted keyword x device, but the derivation's grain is
  // keyword x RUN IDENTITY. A manual rank check is a second identity.
  await test('a manual rank check does not break the refresh -- the grain is keyword x run identity, not keyword x device', async () => {
    await asRole('service_role', '', () => q(`insert into seo_serp_runs (company_entity_id, provider, observed_on, location_code, location_name, language_code, device, search_engine, depth, synced_at, completed_at)
      values ($1,'manual','2026-10-03',2840,'United States','en','desktop','google',20,'2027-02-02T04:00:00Z','2027-02-02T04:00:00Z')`, [co]));
    const runId = await scalar("select id from seo_serp_runs where provider='manual' and company_entity_id=$1", [co]);
    await asRole('service_role', '', async () => {
      await q(`insert into seo_serp_run_keywords (company_entity_id, run_id, keyword_id, result_count, synced_at)
        values ($1,$2,$3,2,'2027-02-02T04:00:00Z')`, [co, runId, kBackpacks]);
      await q(`insert into seo_serp_observations (company_entity_id, run_id, keyword_id, provider, observed_on, location_name, language_code, device, search_engine, result_type, position, domain, url, title, synced_at)
        values ($1,$2,$3,'manual','2026-10-03','United States','en','desktop','google','organic',6,'www.baseballism.com','https://www.baseballism.com/collections/backpacks','Backpacks','2027-02-02T04:00:00Z'),
               ($1,$2,$3,'manual','2026-10-03','United States','en','desktop','google','organic',1,'bl101.com','https://www.bl101.com/x','X','2027-02-02T04:00:00Z')`,
      [co, runId, kBackpacks]);
    });
    const built = await asMember(() => scalar('select public.refresh_seo_recommendations_cache(true)'));
    assert.ok(built > 0, 'the refresh completes with two run identities for one keyword and device');
    const served = await asMember(() => q(`select provider, count(*)::int n from seo_recommendations_v
      where keyword_id = $1 group by provider order by provider`, [kBackpacks]));
    assert.ok(served.length >= 2, `both identities are served, not one of them silently dropped: ${JSON.stringify(served)}`);
  });

  // Fault 3: two tabs after a sync.
  await test('one rebuild per company at a time: the refresh takes a per-company advisory lock', async () => {
    const src = await scalar("select prosrc from pg_proc where proname='refresh_seo_recommendations_cache'");
    assert.match(src, /pg_advisory_xact_lock/, 'the refresh serialises per company');
    assert.match(src, /hashtextextended\('seo_recommendations_cache:' \|\| v_company::text/, 'the lock is per company, not one global lock');
    // And the rows survive two refreshes in a row with no duplication.
    const before = await asMember(() => scalar('select count(*)::int from seo_recommendations_v'));
    await asMember(() => scalar('select public.refresh_seo_recommendations_cache(true)'));
    await asMember(() => scalar('select public.refresh_seo_recommendations_cache(true)'));
    assert.equal(await asMember(() => scalar('select count(*)::int from seo_recommendations_v')), before, 'a forced rebuild replaces the list, it never appends a second copy');
  });

  // Fault 4: zero rows is an answer, not "never computed".
  await test('a company with no opportunities is CACHED, not rebuilt on every load', async () => {
    // The other company has a keyword set with no SERP runs of its own, so its
    // derivation yields nothing. Before 20261208050000 it rebuilt every time.
    const emptyCo = await asRole('authenticated', outsider, () => scalar('select public.refresh_seo_recommendations_cache(true)'));
    assert.equal(emptyCo, 0, 'its list is legitimately empty');
    const again = await asRole('authenticated', outsider, () => scalar('select public.refresh_seo_recommendations_cache()'));
    assert.equal(again, -1, 'and the next page load is told the cache is current instead of re-deriving');
    const state = await asRole('authenticated', outsider, () => first('select row_count, source_fingerprint from seo_recommendations_cache_state'));
    assert.equal(state.row_count, 0, 'zero rows is recorded as the answer it is');
    assert.ok(state.source_fingerprint, 'with the fingerprint it was computed from');
  });

  // Fault 5: the fingerprint watches all six inputs, counts included.
  await test('changing which domains count as ours moves the fingerprint -- it decides the opportunity class, not just a number', async () => {
    const before = await asMember(() => scalar('select public.seo_recommendations_source_fingerprint()'));
    await asRole('service_role', '', () => q("insert into shopify_shop_domains (company_entity_id, shop_domain, host, kind) values ($1, 'added.myshopify.com', 'shop.example-added.com', 'myshopify')", [co]));
    const after = await asMember(() => scalar('select public.seo_recommendations_source_fingerprint()'));
    assert.notEqual(after, before, 'a new shop domain must move the fingerprint');
    assert.notEqual(await asMember(() => scalar('select public.refresh_seo_recommendations_cache()')), -1, 'so the next reader rebuilds');
  });

  await test('DELETING a keyword moves the fingerprint, which a timestamp alone cannot see', async () => {
    // Two throwaways, inserted in order, and the OLDER one is deleted: every
    // max(created_at)/max(updated_at) over the set is then unmoved, so only a
    // row count can tell that anything happened.
    const older = await asMember(() => scalar("insert into seo_keyword_set (company_entity_id, keyword, source, is_active, priority) values ($1,'zzz throwaway one','manual',false,9) returning id", [co]));
    const newer = await asMember(() => scalar("insert into seo_keyword_set (company_entity_id, keyword, source, is_active, priority) values ($1,'zzz throwaway two','manual',false,9) returning id", [co]));
    const before = await asMember(() => scalar('select public.seo_recommendations_source_fingerprint()'));
    const newestBefore = await asMember(() => scalar('select max(greatest(created_at, updated_at)) from seo_keyword_set where company_entity_id = $1', [co]));
    await asMember(() => q('delete from seo_keyword_set where id = $1', [older]));
    const newestAfter = await asMember(() => scalar('select max(greatest(created_at, updated_at)) from seo_keyword_set where company_entity_id = $1', [co]));
    assert.deepEqual(newestAfter, newestBefore, 'the test is only meaningful if no timestamp moved');
    const after = await asMember(() => scalar('select public.seo_recommendations_source_fingerprint()'));
    assert.notEqual(after, before, 'a deleted keyword must move the fingerprint even when it was not the newest row');
    await asMember(() => q('delete from seo_keyword_set where id = $1', [newer]));
  });

  // Fault 6: the Ask SILO gap -- an empty list must never mean "never computed".
  await test('a company that has never been cached is served the LIVE list, not an empty one', async () => {
    // What Ask SILO and the MCP see: they read seo_recommendations_v through a
    // SELECT-only path and cannot refresh anything.
    await asMember(() => scalar('select public.refresh_seo_recommendations_cache(true)'));
    const cached = await asMember(() => q(servedSql('seo_recommendations_v')));
    assert.ok(cached.length > 0, 'the cache has rows to compare against');
    await asRole('service_role', '', () => q('delete from seo_recommendations_cache_state where company_entity_id = $1', [co]));
    await asRole('service_role', '', () => q('delete from seo_recommendations_cache where company_entity_id = $1', [co]));
    const served = await asMember(() => q(servedSql('seo_recommendations_v')));
    assert.ok(served.length > 0, 'a never-cached company reads the derivation, not an empty list');
    assert.deepEqual(served, cached, 'and it is the same list, row for row, that the cache held a moment ago');
    assert.equal(await asMember(() => scalar('select count(*)::int from seo_recommendations_v where refreshed_at is not null')), 0,
      'a live row carries no refreshed_at, which is how a reader tells it from a cached one');
    // The fallback is a definer wrapper, so a reader must not be able to read
    // the derivation itself, nor another company's rows through the wrapper.
    await refused(() => asMember(() => q('select * from seo_recommendations_live_v')), /permission denied/, 'a member reading the derivation directly');
    const theirs = await asRole('authenticated', outsider, () => q('select distinct company_entity_id from seo_recommendations_uncached_v'));
    assert.deepEqual(theirs.map((r) => r.company_entity_id), [], 'a company WITH a state row gets nothing from the fallback');
  });

  await test('once that company is cached again the fallback goes quiet, and the cache is what is served', async () => {
    const rows = await asMember(() => scalar('select public.refresh_seo_recommendations_cache()'));
    assert.ok(rows > 0);
    const mine = await asMember(() => q('select distinct company_entity_id from seo_recommendations_uncached_v'));
    assert.deepEqual(mine.map((r) => r.company_entity_id), [], 'the fallback returns nothing for a cached company');
    assert.equal(await asMember(() => scalar('select count(*)::int from seo_recommendations_v where refreshed_at is null')), 0, 'every served row is a cached row again');
  });

  await test('the fallback hides nothing from RLS: it is a definer wrapper whose boundary is its own active_company_id() filter', async () => {
    assert.notEqual(await scalar("select coalesce('security_invoker=true' = any(reloptions), false) from pg_class where relname='seo_recommendations_uncached_v'"), true,
      'security_invoker must NOT be on the fallback: it is a definer wrapper on purpose, because authenticated cannot read the derivation');
    const def = await scalar("select pg_get_viewdef('public.seo_recommendations_uncached_v'::regclass, true)");
    // Not just "the text mentions active_company_id": the NOT EXISTS below
    // mentions it too, under the s. alias. The boundary is the unaliased
    // comparison in the view's own WHERE, over the derivation's rows.
    assert.match(def, /WHERE company_entity_id = active_company_id\(\)/,
      'the wrapper must filter the derivation by the caller\'s company; a definer wrapper without that serves every company to anyone');
    assert.match(def, /not \(exists/i, 'and it must still stop serving a company that has a cache');
    await refused(() => asRole('anon', '', () => q('select * from seo_recommendations_uncached_v')), /permission denied/, 'anon reading the fallback');
    assert.equal(await scalar("select count(*)::int from silo_chat_schema_catalog where relname in ('seo_recommendations_live_v','seo_recommendations_uncached_v') and is_hidden is not true"), 0,
      'neither relation is offered to Ask SILO: one it cannot read, one is an implementation detail');
  });

  await test('the cache-fix verify fragment returns ok', async () => {
    const { readSharedText } = await import('../lib/shared-file-fragments.mjs');
    const verifySql = await readSharedText('verify');
    const checks = splitSqlStatements(verifySql).filter((s) => /as seo_recommendations_cache_check\b/.test(s.text));
    assert.equal(checks.length, 1);
    for (const row of await q(checks[0].text)) assert.match(String(Object.values(row)[0]), /^OK:/, JSON.stringify(row));
  });

  console.log(`${passed} SEO recommendations database tests passed (local PostgreSQL only).`);
} finally {
  await db.close();
}
