-- SEO Studio: serve the recommendations from a cache instead of deriving them
-- on every page load.
--
-- Blake, 2026-12-08, minutes after the SEO pages redesign went live: "Seo
-- studio load failing now", then "Or multiple attempts". Measured the same
-- hour on production, as `authenticated` with a profile whose active company
-- is the biggest SEO tenant -- which is how the browser runs it:
--
--     seo_recommendations_v        4,579 ms, and 6,092 ms on a second run
--
-- `authenticated` has an 8 s statement_timeout, so that is not slow, it is a
-- page that fails whenever the database has a busy moment. The same query was
-- 3,320 ms when 20261118210000 was applied on 2026-11-18, so it is drifting
-- back up as the SERP history grows.
--
-- WHERE THE TIME GOES, from EXPLAIN (ANALYZE, TIMING OFF) of the whole view:
--   * seo_serp_observations_v recomputes is_own_domain with a per-row EXISTS
--     over shopify_shop_domains, a regexp_replace per row -- about 17,900
--     executions for one page load, each a seq scan of 32 rows.
--   * the `base` CTE evaluates the landscape once per keyword: 450 rows, each
--     sorting the latest and the previous run's observations.
-- An expression index on shopify_shop_domains was tried first and the planner
-- correctly ignores it: 32 rows is too small for an index to beat a scan. The
-- cost is the 17,900 repetitions, not the scan.
--
-- WHY CACHING IS HONEST HERE. Every input changes on a schedule, never between
-- page loads: seo_serp_runs and seo_serp_observations are written by the
-- weekly rank check, and the Search Console rollups by the nightly sync.
-- Deriving them per load buys no freshness at all. Blake chose this over a
-- rewrite that stays live (2026-12-08).
--
-- WHY THE REFRESH IS NOT A SERVICE-SIDE REBUILD FOR EVERY COMPANY, which is
-- what the SILO daily rollups do (20261204214500). The recommendations read
-- search_console_query_rollup_28d_v, a `security_invoker = false` wrapper
-- whose whole tenant boundary is `where company_entity_id =
-- active_company_id()`, over a matview `authenticated` cannot read. A sync
-- running as the service role has no active company, so that wrapper returns
-- nothing to it: a service-side rebuild silently produces rows with no Search
-- Console figures at all, which is most of the recommendations. Measured:
-- reading the view as the owner gives 25 rows for the tenant whose own user
-- sees 205. Bypassing the wrapper would mean either reading its matview
-- around the boundary or widening the boundary itself, and that boundary is
-- not worth touching for a cache.
--
-- So the refresh runs AS THE READER instead, and the function is SECURITY
-- DEFINER only to be allowed to write: SECURITY DEFINER changes the role, not
-- the session's JWT, so active_company_id() inside it is still the caller's
-- own company -- which is exactly why active_company_id() itself can be a
-- definer function. The first person to open the page after a sync pays for
-- the rebuild once (and PR #1604 made that load survive); everyone after them
-- reads the cache. Nobody can refresh another company's rows: the function
-- takes no company argument and writes only where active_company_id() says.
--
-- WHY A TABLE AND NOT A MATERIALIZED VIEW, as 20261204214500 settled: a
-- matview refresh holds an AccessExclusiveLock for the whole rebuild, is
-- all-companies by nature, and cannot be refreshed concurrently from a
-- migration (apply-migrations-core.mjs refuses the word). A plain table
-- carries RLS, so the tenant boundary stays the ordinary
-- `company_entity_id = active_company_id()` policy.
--
-- Generic by construction: no company, entity_key or id appears anywhere here.

-- ---------------------------------------------------------------------------
-- 1. The cache.
-- ---------------------------------------------------------------------------
create table if not exists public.seo_recommendations_cache (
  company_entity_id               uuid not null,
  opportunity_class               text not null,
  class_label                     text,
  keyword_id                      uuid,
  keyword                         text,
  keyword_cluster                 text[],
  provider                        text,
  device                          text,
  location_name                   text,
  our_position                    integer,
  our_url                         text,
  our_page_type                   text,
  competitor_domain               text,
  competitor_url                  text,
  competitor_position             integer,
  competitor_page_type            text,
  paa_questions                   jsonb,
  our_captured_title              text,
  our_captured_h1                 text[],
  competitor_captured_title       text,
  competitor_captured_h1          text[],
  sc_clicks_28d                   bigint,
  sc_impressions_28d              bigint,
  search_console_avg_position_28d numeric,
  observation_runs                integer,
  movement                        integer,
  is_at_risk                      boolean,
  observed_single_run             boolean,
  score                           numeric,
  evidence_strength               text,
  suggested_action                text,
  refreshed_at                    timestamptz not null default now(),
  source_stamp                    timestamptz
);

-- NULLS NOT DISTINCT: keyword_id and device are both null on a
-- missing_category row (it is a cluster of keywords, not one keyword), and a
-- plain unique index would treat each of those as distinct from itself and
-- let the same cluster land twice.
create unique index if not exists seo_recommendations_cache_key
  on public.seo_recommendations_cache
     (company_entity_id, opportunity_class, keyword_id, device, keyword)
  nulls not distinct;

-- The page reads one company's whole list in score order.
create index if not exists seo_recommendations_cache_co_score_idx
  on public.seo_recommendations_cache (company_entity_id, score desc nulls last);

alter table public.seo_recommendations_cache enable row level security;

do $$
begin
  if not exists (select 1 from pg_policy p
                  where p.polrelid = 'public.seo_recommendations_cache'::regclass
                    and p.polname = 'seo_recommendations_cache_select_company') then
    create policy seo_recommendations_cache_select_company
      on public.seo_recommendations_cache
      for select to authenticated
      using (company_entity_id = (select public.active_company_id()));
  end if;
end $$;

-- No write policy of any kind: the refresh function is the only writer, and
-- it is definer. Supabase's default privileges hand every new public table to
-- authenticated, so the grant has to be revoked before SELECT is granted back
-- -- otherwise the role holds INSERT, refused today only by the absence of a
-- policy.
revoke all on public.seo_recommendations_cache from public, anon, authenticated;
grant select on public.seo_recommendations_cache to authenticated;

comment on table public.seo_recommendations_cache is
  'SEO Studio recommendations as of the last sync, written by '
  'refresh_seo_recommendations_cache() and read through '
  'seo_recommendations_v. refreshed_at is when the rows were computed; '
  'source_stamp is how fresh the SERP runs and Search Console rollups were '
  'when they were, and is what decides whether a rebuild is due.';

-- ---------------------------------------------------------------------------
-- 2. What "still current" means.
-- ---------------------------------------------------------------------------
-- The recommendations are a function of three things and nothing else: the
-- SERP runs, the Search Console 28-day rollup, and the keyword set. One
-- timestamp over the three says whether a cached list is still the list the
-- live derivation would produce. SECURITY INVOKER and no company argument, so
-- it answers for the caller's own company and RLS is the boundary as usual.
create or replace function public.seo_recommendations_source_stamp()
returns timestamptz
language sql
stable
security invoker
set search_path = public
as $$
  select greatest(
    (select max(greatest(r.synced_at, r.completed_at, r.created_at))
       from public.seo_serp_runs r
      where r.company_entity_id = public.active_company_id()),
    -- The newest Search Console day INGESTED, not the rollup's own window:
    -- the rollup is derived from these days, so it cannot move without one,
    -- and this is an index-only scan of one row (2.6 ms) where a max over the
    -- rollup itself reads every keyword of the company (176 ms, on every page
    -- load, to answer "has anything changed").
    (select max(s.day_date)::timestamptz
       from public.search_console_site_daily s
      where s.company_entity_id = public.active_company_id()),
    (select max(greatest(k.created_at, k.updated_at))
       from public.seo_keyword_set k
      where k.company_entity_id = public.active_company_id())
  )
$$;

grant execute on function public.seo_recommendations_source_stamp() to authenticated, service_role;

comment on function public.seo_recommendations_source_stamp() is
  'The newest of: this company''s SERP runs, its last ingested Search Console '
  'day, and its keyword set -- the three things the recommendations are a '
  'function of. seo_recommendations_cache carries the stamp it was built '
  'from, so a cached list is current exactly while the two agree.';

-- ---------------------------------------------------------------------------
-- 3. The refresh.
-- ---------------------------------------------------------------------------
-- SECURITY DEFINER for one reason: to be allowed to write the cache. It takes
-- no company argument and derives everything from active_company_id(), which
-- is the CALLER'S company -- SECURITY DEFINER changes the role, not the
-- session's JWT claims. Returns the number of rows the company's list now
-- holds, or -1 when the cache was already current and nothing was done.
create or replace function public.refresh_seo_recommendations_cache(p_force boolean default false)
returns integer
language plpgsql
security definer
set search_path = public
set statement_timeout = '60s'
as $$
declare
  v_company uuid := public.active_company_id();
  v_stamp   timestamptz := public.seo_recommendations_source_stamp();
  v_have    timestamptz;
  v_rows    integer;
begin
  if v_company is null then
    return -1;
  end if;

  select max(c.source_stamp) into v_have
    from public.seo_recommendations_cache c
   where c.company_entity_id = v_company;

  -- Current already. `is not distinct from` so that a company with no runs
  -- and no Search Console data yet (stamp null) is not rebuilt on every load.
  if not p_force and v_have is not distinct from v_stamp
     and exists (select 1 from public.seo_recommendations_cache c
                  where c.company_entity_id = v_company) then
    return -1;
  end if;

  -- delete + insert in one statement pair inside the caller's transaction:
  -- MVCC shows every other reader the previous list until it commits, so no
  -- page sees an empty queue mid-rebuild.
  delete from public.seo_recommendations_cache c where c.company_entity_id = v_company;

  insert into public.seo_recommendations_cache (
    company_entity_id, opportunity_class, class_label, keyword_id, keyword,
    keyword_cluster, provider, device, location_name, our_position, our_url,
    our_page_type, competitor_domain, competitor_url, competitor_position,
    competitor_page_type, paa_questions, our_captured_title, our_captured_h1,
    competitor_captured_title, competitor_captured_h1, sc_clicks_28d,
    sc_impressions_28d, search_console_avg_position_28d, observation_runs,
    movement, is_at_risk, observed_single_run, score, evidence_strength,
    suggested_action, refreshed_at, source_stamp
  )
  select v.company_entity_id, v.opportunity_class, v.class_label, v.keyword_id,
         v.keyword, v.keyword_cluster, v.provider, v.device, v.location_name,
         v.our_position, v.our_url, v.our_page_type, v.competitor_domain,
         v.competitor_url, v.competitor_position, v.competitor_page_type,
         v.paa_questions, v.our_captured_title, v.our_captured_h1,
         v.competitor_captured_title, v.competitor_captured_h1, v.sc_clicks_28d,
         v.sc_impressions_28d, v.search_console_avg_position_28d,
         v.observation_runs, v.movement, v.is_at_risk, v.observed_single_run,
         v.score, v.evidence_strength, v.suggested_action, now(), v_stamp
    from public.seo_recommendations_live_v v
   -- The live view is SECURITY INVOKER, and the invoker here is this
   -- function's owner, so RLS does not scope it: the company filter has to be
   -- explicit, or one company's refresh would write another's rows.
   where v.company_entity_id = v_company;

  get diagnostics v_rows = row_count;
  return v_rows;
end;
$$;

revoke execute on function public.refresh_seo_recommendations_cache(boolean) from public, anon;
grant execute on function public.refresh_seo_recommendations_cache(boolean) to authenticated, service_role;

comment on function public.refresh_seo_recommendations_cache(boolean) is
  'Rebuilds this company''s SEO recommendations from seo_recommendations_live_v '
  'when seo_recommendations_source_stamp() has moved, and returns the row '
  'count; -1 means the cache was already current. Writes only the caller''s '
  'own company -- it takes no company argument. Definer to be allowed to '
  'write, never to widen what the caller can see.';

-- ---------------------------------------------------------------------------
-- 4. The live derivation keeps its exact text, under a new name.
-- ---------------------------------------------------------------------------
-- A rename, not a rewrite: not one of the six branches is retyped here, so
-- the cached list cannot drift from the list that has been running. Dependent
-- objects follow the rename.
do $$
begin
  if to_regclass('public.seo_recommendations_live_v') is null then
    execute 'alter view public.seo_recommendations_v rename to seo_recommendations_live_v';
  end if;
end $$;

-- Nothing in the browser reads it any more: it is 4.6 to 6.1 s, which is the
-- whole reason this migration exists. The refresh function reads it as its
-- owner.
revoke all on public.seo_recommendations_live_v from public, anon, authenticated;

comment on view public.seo_recommendations_live_v is
  'The SEO recommendations derived from the SERP runs and Search Console at '
  'read time -- 4.6 to 6.1 s for the biggest tenant on 2026-12-08, against an '
  '8 s limit, which is why nothing in a browser reads it. '
  'refresh_seo_recommendations_cache() reads it on the reader''s behalf and '
  'seo_recommendations_v serves the result.';

-- ---------------------------------------------------------------------------
-- 5. seo_recommendations_v keeps its name, its columns and their order.
-- ---------------------------------------------------------------------------
-- Everything that reads the recommendations -- /v2/seo-studio.html, the SEO
-- Keywords tab, the report engine, the MCP server -- goes on reading this
-- name. security_invoker = true, so the cache's own policy is the tenant
-- boundary, exactly as the base tables' policies were before.
create or replace view public.seo_recommendations_v
with (security_invoker = true) as
select company_entity_id, opportunity_class, class_label, keyword_id, keyword,
       keyword_cluster, provider, device, location_name, our_position, our_url,
       our_page_type, competitor_domain, competitor_url, competitor_position,
       competitor_page_type, paa_questions, our_captured_title, our_captured_h1,
       competitor_captured_title, competitor_captured_h1, sc_clicks_28d,
       sc_impressions_28d, search_console_avg_position_28d, observation_runs,
       movement, is_at_risk, observed_single_run, score, evidence_strength,
       suggested_action, refreshed_at
  from public.seo_recommendations_cache
 order by score desc nulls last;

grant select on public.seo_recommendations_v to authenticated;

comment on view public.seo_recommendations_v is
  'SEO opportunities for the active company, in score order, as of the last '
  'rank check and Search Console sync. Served from '
  'seo_recommendations_cache; refresh_seo_recommendations_cache() rebuilds it '
  'when either of those moves. refreshed_at says when a row was computed. '
  'The live derivation is seo_recommendations_live_v, which takes seconds and '
  'no browser reads.';

-- Ask SILO's own catalog entry keeps every absence-and-vocabulary caveat it
-- carries (verify_v2_schema.sql pins six of them by text); it only gains the
-- one new fact about this list, that it is as of the last sync rather than of
-- this instant. Guarded by its own text, so re-applying adds it once.
update public.silo_chat_schema_catalog
   set description = description
         || ' The list is served from seo_recommendations_cache and is AS OF '
         || 'THE LAST RANK CHECK AND SEARCH CONSOLE SYNC, not of this moment: '
         || 'refreshed_at on every row says when it was computed. Never '
         || 'present it as live.',
       updated_at = now()
 where relname = 'seo_recommendations_v'
   and description not like '%AS OF THE LAST RANK CHECK%';

select public.refresh_chat_schema_catalog();
