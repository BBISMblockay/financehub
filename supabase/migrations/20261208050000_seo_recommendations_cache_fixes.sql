-- Five faults in 20261208043000 (applied the same hour), and the gap it left
-- for Ask SILO. Found by an independent review of the merged change; each one
-- is reproduced on production before it is fixed here.
--
-- 1. NO STAMP TRIGGER on seo_recommendations_cache. verify_v2_schema.sql's
--    check 6 requires a `stamp_company_entity_id` BEFORE INSERT trigger on
--    every public base table carrying company_entity_id, with a seven-table
--    allowlist this is not on. Reproduced: that check returns
--    "MISSING - no stamp trigger on: seo_recommendations_cache" on production
--    right now, so deployment-drift-check.yml is red until this applies.
--
-- 2. THE UNIQUE KEY CANNOT HOLD THE DERIVATION'S GRAIN. The key was
--    (company, opportunity_class, keyword_id, device, keyword), but the
--    landscape's grain is keyword x RUN IDENTITY = provider x device x
--    location_name x language_code x search_engine. A company that records a
--    manual rank check (record_manual_serp_*, provider 'manual') has two
--    identities for one device, the live view emits two rows that collide, and
--    the refresh then raises duplicate key FOREVER -- with both pages
--    swallowing the error, that tenant's list freezes at its last good
--    rebuild. Only dataforseo runs exist today, which is why nothing has
--    broken yet. The index goes: the cache is rebuilt delete+insert from one
--    SELECT, so uniqueness was never what kept it honest, and the grain it
--    asserted was the wrong grain.
--
-- 3. TWO REFRESHES FOR ONE COMPANY COULD COLLIDE. Delete + insert with no
--    lock: the second transaction blocks on the first's rows, resumes, deletes
--    nothing (its snapshot predates the first's inserts) and then inserts a
--    second copy of every row. Two open tabs after a sync is all it takes.
--    pg_advisory_xact_lock makes one wait for the other and find the cache
--    current.
--
-- 4. A COMPANY WITH NO OPPORTUNITIES REBUILT ON EVERY LOAD. "Already current"
--    was inferred from the presence of rows, so a workspace whose derivation
--    legitimately yields zero rows -- every tracked keyword top-3, or Search
--    Console history not landed yet -- re-ran the whole 4.6-6.1 s derivation
--    on every single page load, which is the exact failure 20261208043000
--    exists to fix. Currency now lives in its own row per company, so zero
--    rows is a cached answer like any other.
--
-- 5. THE CURRENCY TEST WATCHED THREE INPUTS; THE DERIVATION READS SIX. It also
--    reads page_inspections and seo_competitor_page_inspections (the four
--    captured-title/h1 columns) and, through seo_serp_observations_v's
--    is_own_domain, shopify_shop_domains -- which decides our_position and
--    competitor_*, hence which class a keyword falls in. So a person clicking
--    page-inspect, or a workspace adding a shop domain, left a list that was
--    WRONG rather than merely old, for up to a week. And a timestamp cannot
--    see a DELETE: deleting a keyword that was not the most recently touched
--    moved nothing. The currency test becomes a FINGERPRINT over all six
--    inputs, with a row count beside each timestamp so a delete moves it.
--    Measured on production before choosing it: every one of these tables is
--    tiny per company (58 page inspections, 0 competitor inspections, 32 shop
--    domains in the whole database), so the fingerprint stays a few
--    milliseconds, which is what it has to be to run on every page load.
--
-- 6. ASK SILO AND THE MCP COULD READ AN EMPTY LIST AS "no opportunities".
--    Nothing seeds the cache but a browser opening the SEO pages, and
--    chat_run_readonly_query is SELECT-only, so it cannot refresh. A workspace
--    whose first SEO question arrives before anyone opens the page would have
--    read an empty list -- the absence-is-not-zero mistake this view family
--    pins everywhere else. seo_recommendations_v now falls back to the live
--    derivation for a company that has never been cached, which is slow and
--    correct instead of fast and wrong, and the fallback disappears the moment
--    that company has a cache row.
--
-- Not fixed here, deliberately: the stamp follows the newest INGESTED Search
-- Console day, not the 28-day rollup the recommendations actually read. A sync
-- whose refresh_search_console_query_rollup_mv() failed (logged and continued,
-- by design) can therefore land day D while the rollup still holds D-1, and a
-- list built from the older rollup is stamped current until the next ingest.
-- Reading the rollup's own window per company instead costs 176 ms on every
-- page load, against a one-day window of staleness in a case the sync already
-- reports. Recorded in docs/ops/bugs.md rather than paid for on every load.

-- ---------------------------------------------------------------------------
-- 2. The unique key that could not hold the derivation's grain.
-- ---------------------------------------------------------------------------
drop index if exists public.seo_recommendations_cache_key;

-- ---------------------------------------------------------------------------
-- 1 + 4. Currency as a row of its own, so zero rows is an answer -- and the
-- stamp trigger check 6 requires on every company-scoped base table, which
-- 20261208043000 did not call for the cache.
-- ---------------------------------------------------------------------------
-- source_stamp on the cache carried the currency timestamp and has no meaning
-- now that a fingerprint on its own row does: dropped rather than left as a
-- second, disagreeing answer to "is this current".
alter table public.seo_recommendations_cache drop column if exists source_stamp;
create table if not exists public.seo_recommendations_cache_state (
  company_entity_id  uuid primary key,
  refreshed_at       timestamptz not null default now(),
  source_fingerprint text not null,
  row_count          integer not null default 0
);

alter table public.seo_recommendations_cache_state enable row level security;

do $$
begin
  if not exists (select 1 from pg_policy p
                  where p.polrelid = 'public.seo_recommendations_cache_state'::regclass
                    and p.polname = 'seo_recommendations_cache_state_select_company') then
    create policy seo_recommendations_cache_state_select_company
      on public.seo_recommendations_cache_state
      for select to authenticated
      using (company_entity_id = (select public.active_company_id()));
  end if;
end $$;

revoke all on public.seo_recommendations_cache_state from public, anon, authenticated;
grant select on public.seo_recommendations_cache_state to authenticated;

comment on table public.seo_recommendations_cache_state is
  'One row per company once its SEO recommendations have been computed: when, '
  'from which input fingerprint, and how many rows resulted (zero is a real '
  'answer). Its PRESENCE is what makes seo_recommendations_v serve the cache '
  'instead of falling back to the live derivation; written only by '
  'refresh_seo_recommendations_cache().';

select public.attach_stamp_company_entity_id_triggers();

-- ---------------------------------------------------------------------------
-- 5. The currency test: a fingerprint over all six inputs, counts included.
-- ---------------------------------------------------------------------------
-- Replaces seo_recommendations_source_stamp(), which answered a timestamptz
-- over three of them. A text fingerprint can carry a row count beside each
-- timestamp, which is the only way a DELETE moves it.
drop function if exists public.seo_recommendations_source_stamp();

create or replace function public.seo_recommendations_source_fingerprint()
returns text
language sql
stable
security invoker
set search_path = public
as $$
  select md5(concat_ws('|',
    -- The rank checks.
    (select concat_ws(':', count(*), max(greatest(r.synced_at, r.completed_at, r.created_at)))
       from public.seo_serp_runs r where r.company_entity_id = public.active_company_id()),
    -- The newest Search Console day ingested. Not the rollup's own window,
    -- which the recommendations read: that costs 176 ms per page load. See the
    -- header.
    (select max(s.day_date)::text
       from public.search_console_site_daily s where s.company_entity_id = public.active_company_id()),
    -- The keyword set, with its count, so a deleted keyword moves the
    -- fingerprint even when it was not the most recently touched row.
    (select concat_ws(':', count(*), max(greatest(k.created_at, k.updated_at)))
       from public.seo_keyword_set k where k.company_entity_id = public.active_company_id()),
    -- Our own captured titles and H1s.
    (select concat_ws(':', count(*), max(i.created_at))
       from public.page_inspections i where i.company_entity_id = public.active_company_id()),
    -- The competitors'.
    (select concat_ws(':', count(*), max(ci.created_at))
       from public.seo_competitor_page_inspections ci where ci.company_entity_id = public.active_company_id()),
    -- Which domains count as ours: this decides our_position and competitor_*,
    -- so it decides the opportunity CLASS, not just a number on it.
    (select concat_ws(':', count(*), max(d.created_at))
       from public.shopify_shop_domains d where d.company_entity_id = public.active_company_id())
  ))
$$;

grant execute on function public.seo_recommendations_source_fingerprint() to authenticated, service_role;

comment on function public.seo_recommendations_source_fingerprint() is
  'A fingerprint of everything this company''s SEO recommendations are derived '
  'from: its rank checks, its last ingested Search Console day, its keyword '
  'set, its own and its competitors'' page captures, and which domains count '
  'as its own -- each with a row count, so a DELETE moves it too. '
  'seo_recommendations_cache_state carries the fingerprint its rows were built '
  'from, and the two agreeing is what "still current" means.';

-- ---------------------------------------------------------------------------
-- 3 + 4. The refresh: serialised per company, currency from the state row.
-- ---------------------------------------------------------------------------
create or replace function public.refresh_seo_recommendations_cache(p_force boolean default false)
returns integer
language plpgsql
security definer
set search_path = public
set statement_timeout = '60s'
as $$
declare
  v_company uuid := public.active_company_id();
  v_print   text;
  v_have    text;
  v_rows    integer;
begin
  if v_company is null then
    return -1;
  end if;

  -- One rebuild per company at a time. Two tabs opening after a sync used to
  -- race delete against insert and leave two copies of every row; now the
  -- second waits and then finds the cache current. Transaction-scoped, so it
  -- is released whatever happens next.
  perform pg_advisory_xact_lock(hashtextextended('seo_recommendations_cache:' || v_company::text, 0));

  v_print := public.seo_recommendations_source_fingerprint();

  select s.source_fingerprint into v_have
    from public.seo_recommendations_cache_state s
   where s.company_entity_id = v_company;

  -- Current already. A company with no opportunities at all has a state row
  -- with row_count 0 and is current like any other; before 20261208050000
  -- currency was inferred from the presence of rows, so that company rebuilt
  -- on every page load.
  if not p_force and v_have is not null and v_have = v_print then
    return -1;
  end if;

  delete from public.seo_recommendations_cache c where c.company_entity_id = v_company;

  insert into public.seo_recommendations_cache (
    company_entity_id, opportunity_class, class_label, keyword_id, keyword,
    keyword_cluster, provider, device, location_name, our_position, our_url,
    our_page_type, competitor_domain, competitor_url, competitor_position,
    competitor_page_type, paa_questions, our_captured_title, our_captured_h1,
    competitor_captured_title, competitor_captured_h1, sc_clicks_28d,
    sc_impressions_28d, search_console_avg_position_28d, observation_runs,
    movement, is_at_risk, observed_single_run, score, evidence_strength,
    suggested_action, refreshed_at
  )
  select v.company_entity_id, v.opportunity_class, v.class_label, v.keyword_id,
         v.keyword, v.keyword_cluster, v.provider, v.device, v.location_name,
         v.our_position, v.our_url, v.our_page_type, v.competitor_domain,
         v.competitor_url, v.competitor_position, v.competitor_page_type,
         v.paa_questions, v.our_captured_title, v.our_captured_h1,
         v.competitor_captured_title, v.competitor_captured_h1, v.sc_clicks_28d,
         v.sc_impressions_28d, v.search_console_avg_position_28d,
         v.observation_runs, v.movement, v.is_at_risk, v.observed_single_run,
         v.score, v.evidence_strength, v.suggested_action, now()
    from public.seo_recommendations_live_v v
   -- The live view is SECURITY INVOKER and the invoker here is this function's
   -- owner, so RLS does not scope it: the company filter has to be explicit.
   where v.company_entity_id = v_company;

  get diagnostics v_rows = row_count;

  insert into public.seo_recommendations_cache_state
    (company_entity_id, refreshed_at, source_fingerprint, row_count)
  values (v_company, now(), v_print, v_rows)
  on conflict (company_entity_id) do update
    set refreshed_at = excluded.refreshed_at,
        source_fingerprint = excluded.source_fingerprint,
        row_count = excluded.row_count;

  return v_rows;
end;
$$;

revoke execute on function public.refresh_seo_recommendations_cache(boolean) from public, anon;
grant execute on function public.refresh_seo_recommendations_cache(boolean) to authenticated, service_role;

comment on function public.refresh_seo_recommendations_cache(boolean) is
  'Rebuilds this company''s SEO recommendations from seo_recommendations_live_v '
  'when seo_recommendations_source_fingerprint() has moved, and returns the row '
  'count; -1 means the cache was already current. One rebuild per company at a '
  'time (advisory lock). Writes only the caller''s own company -- it takes no '
  'company argument. Definer to be allowed to write, never to widen what the '
  'caller can see.';

-- ---------------------------------------------------------------------------
-- 6. The fallback: a company that has never been cached is served the live
--    derivation, not an empty list.
-- ---------------------------------------------------------------------------
-- `authenticated` cannot read seo_recommendations_live_v (it is 4.6-6.1 s and
-- nothing in a browser should read it), so the fallback is a deliberate
-- definer wrapper, the same pattern as search_console_query_rollup_28d_v: its
-- tenant boundary is the explicit `= active_company_id()` below, which is the
-- caller's own company because SECURITY DEFINER changes the role and not the
-- session's JWT. It returns nothing at all once that company has a state row,
-- and the NOT EXISTS is uncorrelated so the planner settles it once, before
-- the derivation is touched.
create or replace view public.seo_recommendations_uncached_v
with (security_invoker = false) as
select v.company_entity_id, v.opportunity_class, v.class_label, v.keyword_id,
       v.keyword, v.keyword_cluster, v.provider, v.device, v.location_name,
       v.our_position, v.our_url, v.our_page_type, v.competitor_domain,
       v.competitor_url, v.competitor_position, v.competitor_page_type,
       v.paa_questions, v.our_captured_title, v.our_captured_h1,
       v.competitor_captured_title, v.competitor_captured_h1, v.sc_clicks_28d,
       v.sc_impressions_28d, v.search_console_avg_position_28d,
       v.observation_runs, v.movement, v.is_at_risk, v.observed_single_run,
       v.score, v.evidence_strength, v.suggested_action
  from public.seo_recommendations_live_v v
 where v.company_entity_id = public.active_company_id()
   and not exists (select 1 from public.seo_recommendations_cache_state s
                    where s.company_entity_id = public.active_company_id());

revoke all on public.seo_recommendations_uncached_v from public, anon, authenticated;
grant select on public.seo_recommendations_uncached_v to authenticated;

comment on view public.seo_recommendations_uncached_v is
  'The live SEO recommendations for the active company, and ONLY while that '
  'company has never been cached (no seo_recommendations_cache_state row). It '
  'is what stops a never-opened workspace reading an empty list as "no '
  'opportunities" through Ask SILO or the MCP, which cannot refresh the cache '
  'because they are SELECT-only. Deliberate definer wrapper: its tenant '
  'boundary is its own `= active_company_id()`. Seconds, by nature -- it is '
  'the derivation.';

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
union all
select company_entity_id, opportunity_class, class_label, keyword_id, keyword,
       keyword_cluster, provider, device, location_name, our_position, our_url,
       our_page_type, competitor_domain, competitor_url, competitor_position,
       competitor_page_type, paa_questions, our_captured_title, our_captured_h1,
       competitor_captured_title, competitor_captured_h1, sc_clicks_28d,
       sc_impressions_28d, search_console_avg_position_28d, observation_runs,
       movement, is_at_risk, observed_single_run, score, evidence_strength,
       -- NULL refreshed_at is how a reader tells a live row from a cached one.
       suggested_action, null::timestamptz as refreshed_at
  from public.seo_recommendations_uncached_v;

grant select on public.seo_recommendations_v to authenticated;

comment on view public.seo_recommendations_v is
  'SEO opportunities for the active company, as of the last rank check and '
  'Search Console sync. Served from seo_recommendations_cache, which '
  'refresh_seo_recommendations_cache() rebuilds when its inputs move; '
  'refreshed_at says when a row was computed. A company that has never been '
  'cached is served the live derivation instead, with refreshed_at NULL, so an '
  'empty list always means "no opportunities" and never "never computed". The '
  'derivation itself is seo_recommendations_live_v, which takes seconds and no '
  'browser reads.';

select public.refresh_chat_schema_catalog();

-- Ask SILO should not be offered either relation it cannot read: the
-- derivation is revoked from authenticated, and the fallback only ever returns
-- rows for a company with no cache. AFTER the catalog refresh, which writes
-- the rows this hides.
update public.silo_chat_schema_catalog
   set is_hidden = true, updated_at = now()
 where relname in ('seo_recommendations_live_v', 'seo_recommendations_uncached_v')
   and is_hidden is distinct from true;
