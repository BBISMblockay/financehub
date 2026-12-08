-- Search Console top pages / top queries: serve them from a per-window cache
-- instead of aggregating the daily tables on every page load.
--
-- MEASURED 2026-12-08 on production as `authenticated`, with a profile whose
-- active company is the biggest Search Console tenant, which is how the
-- browser runs it (see docs: a service-role measurement is not the same plan):
--
--     search_console_top_pages(90)    9,437 ms   <-- past the 8 s cap, cold
--     search_console_top_queries(365) 3,871 ms
--     search_console_top_queries(28)  2,167 ms
--     search_console_top_pages(28)    1,705 ms
--     search_console_top_pages(365)   3,411 ms   (warm; the 90 above was cold)
--     search_console_overview(365)       50 ms   <-- already fine, untouched
--
-- `authenticated` has an 8 s statement_timeout, so the 90-day pick on
-- /v2/seo-overview.html does not merely feel slow: on a cold cache it is
-- cancelled, and the page shows its caught error.
--
-- WHERE THE TIME GOES. The 28-day queries call aggregates 125,418 current-window
-- rows and 102,910 prior-window rows to return 25. The scan is ALREADY the
-- right one -- an index-only scan of search_console_query_daily_co_day_cover_idx
-- with the company and the day range as index conditions -- and it heap-fetched
-- 121,522 of those 125,418 rows. That is the visibility map, not the index: the
-- nightly sync upserts the whole window every night, so those pages are never
-- all-visible, and a covering index cannot help. (The same was measured from
-- the other end on shopify_orders in 20261208060000.) The only way down is to
-- stop reading 228,000 rows for 25 answers.
--
-- WHY A CACHE IS HONEST HERE, the same argument 20261208043000 made for the
-- recommendations: every input moves on a schedule, never between page loads.
-- search_console_query_daily and search_console_page_daily are written by the
-- nightly Search Console sync; Google finalises two days back. Deriving the
-- top 200 on every load buys no freshness at all.
--
-- WHY THE WINDOW IS PART OF THE KEY, and not one fixed window as
-- 20260927170000's 28-day rollup is. The page offers 7, 28, 90 and 365 days
-- plus a custom range, and each window has its own prior window beside it, so
-- there is no single pre-aggregate the four picks can be summed from: a window
-- ends on the newest finalised day, not on a week or month boundary. The cache
-- is therefore keyed on (kind, days, end_day) and holds the top 200 -- the
-- most the live function will ever return -- so a smaller p_limit is a slice of
-- a warm key rather than a key of its own.
--
-- WHAT STAYS READ-ONLY, and why it is not one volatile RPC. Ask SILO reaches
-- these functions through chat_run_readonly_query(), which runs the statement
-- in a READ ONLY transaction (20260916120000), and silo_chat_schema_catalog
-- tells the model to prefer them. Nothing there inspects provolatile: what the
-- read-only transaction refuses is a function that WRITES. A reader that
-- refreshed the cache itself would therefore be refused, and the model would
-- lose the Search Console top lists. So:
--
--   * search_console_top_pages() and search_console_top_queries() keep their
--     names, signatures, column lists and STABLE read-only behaviour. They
--     serve the cache when it is current for the window asked for, and fall
--     back to the live derivation when it is not. Nothing that reads them
--     today has to change, and nothing gets a stale number.
--   * search_console_top_refresh() is the volatile one. It is SECURITY DEFINER
--     only to be allowed to write, takes no company argument, and derives
--     everything from active_company_id() -- SECURITY DEFINER changes the
--     role, not the session's JWT claims, so the company inside it is the
--     CALLER'S. /v2/seo-overview.html fires it alongside the two reads.
--   * search_console_top_warm(company, ...) is the SERVICE-ROLE one, and it is
--     what actually fixes the worst window. A browser cannot build every
--     window: `authenticated` has an 8 s statement_timeout, and a
--     `set statement_timeout` inside a function DOES NOT RAISE IT -- the timer
--     is armed when the top-level statement starts, before the function is
--     entered, which 20260915000000 measured on this very server and removed
--     such a clause for. Measured at the 200 rows the cache stores, the
--     365-day aggregate is 12.9 s (queries) and 7.6 s (pages), so a
--     browser-side warm of that window is always cancelled and writes nothing.
--     The nightly Search Console sync therefore warms the page's four presets
--     for every company as the service role, right where the fingerprint moves,
--     and the browser's own refresh is left for a custom range (small windows,
--     well inside 8 s) and as a safety net.
--
-- Generic by construction: no company, entity_key or id appears anywhere here.

-- ---------------------------------------------------------------------------
-- 1. The cache, and the state that says what it was built from.
-- ---------------------------------------------------------------------------
-- One table for both kinds. The two live functions return the same columns
-- except that pages carry a path beside the URL, so `item` is the page or the
-- query and `item_path` is null for a query.
create table if not exists public.search_console_top_cache (
  company_entity_id  uuid    not null,
  kind               text    not null,
  days               integer not null,
  end_day            date    not null,
  rank               integer not null,
  item               text    not null,
  item_path          text,
  clicks             bigint,
  impressions        bigint,
  ctr                numeric,
  "position"         numeric,
  days_present       integer,
  prior_clicks       bigint,
  prior_impressions  bigint,
  prior_ctr          numeric,
  prior_position     numeric,
  prior_days_present integer,
  clicks_change      bigint,
  clicks_change_pct  numeric,
  refreshed_at       timestamptz not null default now(),
  constraint search_console_top_cache_kind_check check (kind in ('page', 'query')),
  constraint search_console_top_cache_key
    primary key (company_entity_id, kind, days, end_day, rank)
);

alter table public.search_console_top_cache enable row level security;

do $$
begin
  if not exists (select 1 from pg_policy p
                  where p.polrelid = 'public.search_console_top_cache'::regclass
                    and p.polname = 'search_console_top_cache_select_company') then
    create policy search_console_top_cache_select_company
      on public.search_console_top_cache
      for select to authenticated
      using (company_entity_id = (select public.active_company_id()));
  end if;
end $$;

-- Supabase's default privileges hand every new public table to authenticated,
-- so the grant is revoked before SELECT is granted back -- otherwise the role
-- holds INSERT, refused today only by the absence of a policy.
revoke all on public.search_console_top_cache from public, anon, authenticated;
grant select on public.search_console_top_cache to authenticated;

-- EMPTINESS HAS TO BE CACHEABLE, which is why currency lives in its own table
-- rather than being inferred from the presence of rows (20261208050000 learned
-- this the hard way on the recommendations): a company whose window genuinely
-- has no returned queries would otherwise rebuild on every single page load,
-- which is the slow path this migration exists to remove.
create table if not exists public.search_console_top_cache_state (
  company_entity_id uuid    not null,
  kind              text    not null,
  days              integer not null,
  end_day           date    not null,
  fingerprint       text    not null,
  row_count         integer not null,
  refreshed_at      timestamptz not null default now(),
  constraint search_console_top_cache_state_kind_check check (kind in ('page', 'query')),
  constraint search_console_top_cache_state_key
    primary key (company_entity_id, kind, days, end_day)
);

alter table public.search_console_top_cache_state enable row level security;

do $$
begin
  if not exists (select 1 from pg_policy p
                  where p.polrelid = 'public.search_console_top_cache_state'::regclass
                    and p.polname = 'search_console_top_cache_state_select_company') then
    create policy search_console_top_cache_state_select_company
      on public.search_console_top_cache_state
      for select to authenticated
      using (company_entity_id = (select public.active_company_id()));
  end if;
end $$;

revoke all on public.search_console_top_cache_state from public, anon, authenticated;
grant select on public.search_console_top_cache_state to authenticated;

comment on table public.search_console_top_cache is
  'The top 200 pages or queries for one company, one kind and one window, as '
  'of the last Search Console sync. Written only by '
  'search_console_top_refresh(); read through search_console_top_pages() and '
  'search_console_top_queries(), which fall back to the live aggregate when '
  'the key is not current.';

comment on table public.search_console_top_cache_state is
  'What each cached (kind, days, end_day) key was built from. A key is current '
  'exactly while its fingerprint equals search_console_top_fingerprint(). '
  'row_count makes an empty answer cacheable, so a company with no returned '
  'rows does not rebuild on every page load.';

-- Both tables carry company_entity_id, so they take the project's stamping
-- triggers; verify check 6 is red without this.
select public.attach_stamp_company_entity_id_triggers();

-- ---------------------------------------------------------------------------
-- 2. What "still current" means.
-- ---------------------------------------------------------------------------
-- The top lists are a function of the daily Search Console tables and of which
-- property is ingested, and nothing else. The fingerprint watches, for the
-- caller's own company:
--
--   * the newest ingested day, and how many site-day rows there are -- so a
--     new day, or a deleted one, moves it;
--   * the newest synced_at -- so a BACKFILL that rewrites history without
--     adding a day moves it too, which a max(day_date) alone would miss;
--   * the set of properties -- the live functions withhold everything unless
--     exactly one property is ingested (property_scope), so a second property
--     appearing has to invalidate every key.
--
-- It reads search_console_site_daily only, never the query or page tables: it
-- is the small one (586 rows for the biggest tenant against 2.8 M query-days)
-- and this runs on every page load, so a max(synced_at) over the query table
-- would read millions of rows to answer "has anything changed".
--
-- That is safe because of a property of the SYNC, not of this cache, so it is
-- written down: scripts/lib/search-console-sync-core.mjs upserts the SITE rows
-- for every day it upserts page or query rows, in the same run and with the
-- same syncedAt, and its retirement sweep runs AFTER that site upsert. So a
-- query or page row cannot be written or retired without the site row's
-- synced_at moving. A hand-written change to the query table alone is not seen
-- until the next sync; the test pins that as a known limit. SECURITY INVOKER and no company argument, so
-- it answers for the caller's company and RLS is the boundary as usual.
create or replace function public.search_console_top_fingerprint(
  p_company uuid default null
)
returns text
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(
           max(s.day_date)::text, '-') || '|' ||
         -- EPOCH, not a timestamp cast: ::text renders in the session's
         -- TimeZone, and this fingerprint is WRITTEN by the service-role sync
         -- session and COMPARED in the browser's. One `Prefer: timezone=`
         -- header, one `alter role ... set timezone`, and every comparison
         -- would fail -- the cache would rebuild nightly, never hit, and the
         -- page would be exactly as slow as before with nothing red anywhere.
         coalesce(extract(epoch from max(s.synced_at))::text, '-') || '|' ||
         count(*)::text || '|' ||
         coalesce(string_agg(distinct s.site_url, ',' order by s.site_url), '-')
    from public.search_console_site_daily s
   where s.company_entity_id = coalesce(p_company, public.active_company_id())
$$;

-- p_company is for the service-role warm, which has no active company. An
-- authenticated caller may pass one too, and learns nothing by it: this
-- returns a fingerprint of rows RLS would already let them read, and it is
-- never a grant of anything.
revoke all on function public.search_console_top_fingerprint(uuid) from public, anon;
grant execute on function public.search_console_top_fingerprint(uuid) to authenticated, service_role;

comment on function public.search_console_top_fingerprint(uuid) is
  'The newest ingested Search Console day, the newest synced_at, the site-day '
  'row count and the ingested properties for the active company, as one text. '
  'search_console_top_cache_state carries the fingerprint each cached window '
  'was built from, so a key is current exactly while the two agree.';

-- ---------------------------------------------------------------------------
-- 3. The window the cache is keyed on, resolved in ONE place.
-- ---------------------------------------------------------------------------
-- The live functions resolve a null p_end to the company's newest ingested
-- day. The refresh and the readers have to resolve it identically or a key
-- written by one is never found by the other, and the cache would silently
-- never hit. So both ask this.
create or replace function public.search_console_top_window(
  p_days integer default 28,
  p_end date default null,
  p_company uuid default null
)
returns table (days integer, end_day date)
language sql
stable
security invoker
set search_path = public
as $$
  with scope as (
    select case when count(distinct site_url) = 1 then min(site_url) end as site_url
      from public.search_console_site_daily
     where company_entity_id = coalesce(p_company, public.active_company_id())
  )
  select greatest(coalesce(p_days, 28), 1) as days,
         coalesce(p_end,
                  (select max(day_date) from public.search_console_site_daily
                    where company_entity_id = coalesce(p_company, public.active_company_id())
                      and site_url = (select site_url from scope))) as end_day
$$;

revoke all on function public.search_console_top_window(integer, date, uuid) from public, anon;
grant execute on function public.search_console_top_window(integer, date, uuid) to authenticated, service_role;

comment on function public.search_console_top_window(integer, date, uuid) is
  'The (days, end_day) a top-N call is really about: p_days floored at 1, and '
  'a null p_end resolved to the active company''s newest ingested day exactly '
  'as search_console_top_pages/_queries resolve it. The cache is keyed on this '
  'pair, so the refresh and the readers must both ask here.';

-- ---------------------------------------------------------------------------
-- 4. The live derivations, under new names and with an explicit company.
-- ---------------------------------------------------------------------------
-- These are 20260910210000's two bodies with ONE expression changed, in four
-- places each: `public.active_company_id()` became
-- `coalesce(p_company, public.active_company_id())`. Nothing else is retyped --
-- not a CTE, not the ORDER BY, not one rounding -- and the database test lifts
-- the ORIGINAL text out of 20260910210000, applies it under a second name and
-- asserts the two return the same rows for the same company. That is what makes
-- a copy safe to keep.
--
-- WHY A COMPANY ARGUMENT AT ALL: a service-role warm has no active company, so
-- without it active_company_id() returns null and the aggregate silently
-- produces nothing (20261208043000 hit the same wall from the other side and
-- chose to refresh as the reader instead; here the browser demonstrably cannot
-- build the 365-day window, so the warm has to run service-side).
--
-- WHO MAY PASS ONE: nobody who could learn anything by it. These two are
-- REVOKED from anon and authenticated -- the only callers are the definer
-- refresh, which passes the CALLER'S own company, and the service-role warm.
-- An authenticated session reaching them directly is refused by the grant, and
-- the drift check reports it if that ever changes.
create or replace function public.search_console_top_pages_live(
  p_days integer default 28,
  p_end date default null,
  p_limit integer default 25,
  p_company uuid default null
)
returns table (
  page text,
  page_path text,
  clicks bigint,
  impressions bigint,
  ctr numeric,
  "position" numeric,
  days_present integer,
  prior_clicks bigint,
  prior_impressions bigint,
  prior_ctr numeric,
  prior_position numeric,
  prior_days_present integer,
  clicks_change bigint,
  clicks_change_pct numeric
)
language sql
stable
security invoker
set search_path = public
as $$
with property_scope as (
  select case when count(distinct site_url) = 1 then min(site_url) end as site_url,
         count(distinct site_url) as property_count
  from public.search_console_site_daily
  where company_entity_id = coalesce(p_company, public.active_company_id())
), n as (select greatest(coalesce(p_days, 28), 1) as days, least(greatest(coalesce(p_limit, 25), 1), 200) as lim),
bounds as (
  select max(day_date) as max_day from public.search_console_site_daily
  where company_entity_id = coalesce(p_company, public.active_company_id())
    and site_url = (select site_url from property_scope)
),
w as (
  select coalesce(p_end, b.max_day) as e, coalesce(p_end, b.max_day) - (n.days - 1) as s,
         coalesce(p_end, b.max_day) - n.days as pe, coalesce(p_end, b.max_day) - (2 * n.days - 1) as ps
  from bounds b cross join n
),
cur as (
  select p.page, min(p.page_path) as page_path,
         sum(p.clicks) as clicks, sum(p.impressions) as impressions,
         sum(p.position * p.impressions) as pos_w, count(*) as days_present
  from public.search_console_page_daily p cross join w
  where p.company_entity_id = coalesce(p_company, public.active_company_id()) and p.site_url = (select site_url from property_scope) and p.day_date between w.s and w.e
  group by p.page
),
prev as (
  select p.page, sum(p.clicks) as clicks, sum(p.impressions) as impressions,
         sum(p.position * p.impressions) as pos_w, count(*) as days_present
  from public.search_console_page_daily p cross join w
  where p.company_entity_id = coalesce(p_company, public.active_company_id()) and p.site_url = (select site_url from property_scope) and p.day_date between w.ps and w.pe
  group by p.page
)
select c.page, c.page_path, c.clicks, c.impressions,
       case when c.impressions > 0 then round(c.clicks::numeric / c.impressions, 6) end as ctr,
       case when c.impressions > 0 then round(c.pos_w / c.impressions, 2) end as "position",
       c.days_present::integer,
       v.clicks as prior_clicks, v.impressions as prior_impressions,
       case when v.impressions > 0 then round(v.clicks::numeric / v.impressions, 6) end as prior_ctr,
       case when v.impressions > 0 then round(v.pos_w / v.impressions, 2) end as prior_position,
       v.days_present::integer as prior_days_present,
       case when v.clicks is null then null else c.clicks - v.clicks end as clicks_change,
       case when v.clicks is null or v.clicks = 0 then null
            else round((c.clicks - v.clicks)::numeric / v.clicks, 4) end as clicks_change_pct
from cur c
left join prev v on v.page = c.page
cross join n
order by c.clicks desc, c.impressions desc, c.page
limit (select lim from n);
$$;

create or replace function public.search_console_top_queries_live(
  p_days integer default 28,
  p_end date default null,
  p_limit integer default 25,
  p_company uuid default null
)
returns table (
  query text,
  clicks bigint,
  impressions bigint,
  ctr numeric,
  "position" numeric,
  days_present integer,
  prior_clicks bigint,
  prior_impressions bigint,
  prior_ctr numeric,
  prior_position numeric,
  prior_days_present integer,
  clicks_change bigint,
  clicks_change_pct numeric
)
language sql
stable
security invoker
set search_path = public
as $$
with property_scope as (
  select case when count(distinct site_url) = 1 then min(site_url) end as site_url,
         count(distinct site_url) as property_count
  from public.search_console_site_daily
  where company_entity_id = coalesce(p_company, public.active_company_id())
), n as (select greatest(coalesce(p_days, 28), 1) as days, least(greatest(coalesce(p_limit, 25), 1), 200) as lim),
bounds as (
  select max(day_date) as max_day from public.search_console_site_daily
  where company_entity_id = coalesce(p_company, public.active_company_id())
    and site_url = (select site_url from property_scope)
),
w as (
  select coalesce(p_end, b.max_day) as e, coalesce(p_end, b.max_day) - (n.days - 1) as s,
         coalesce(p_end, b.max_day) - n.days as pe, coalesce(p_end, b.max_day) - (2 * n.days - 1) as ps
  from bounds b cross join n
),
cur as (
  select q.query, sum(q.clicks) as clicks, sum(q.impressions) as impressions,
         sum(q.position * q.impressions) as pos_w, count(*) as days_present
  from public.search_console_query_daily q cross join w
  where q.company_entity_id = coalesce(p_company, public.active_company_id()) and q.site_url = (select site_url from property_scope) and q.day_date between w.s and w.e
  group by q.query
),
prev as (
  select q.query, sum(q.clicks) as clicks, sum(q.impressions) as impressions,
         sum(q.position * q.impressions) as pos_w, count(*) as days_present
  from public.search_console_query_daily q cross join w
  where q.company_entity_id = coalesce(p_company, public.active_company_id()) and q.site_url = (select site_url from property_scope) and q.day_date between w.ps and w.pe
  group by q.query
)
select c.query, c.clicks, c.impressions,
       case when c.impressions > 0 then round(c.clicks::numeric / c.impressions, 6) end as ctr,
       case when c.impressions > 0 then round(c.pos_w / c.impressions, 2) end as "position",
       c.days_present::integer,
       v.clicks as prior_clicks, v.impressions as prior_impressions,
       case when v.impressions > 0 then round(v.clicks::numeric / v.impressions, 6) end as prior_ctr,
       case when v.impressions > 0 then round(v.pos_w / v.impressions, 2) end as prior_position,
       v.days_present::integer as prior_days_present,
       case when v.clicks is null then null else c.clicks - v.clicks end as clicks_change,
       case when v.clicks is null or v.clicks = 0 then null
            else round((c.clicks - v.clicks)::numeric / v.clicks, 4) end as clicks_change_pct
from cur c
left join prev v on v.query = c.query
cross join n
order by c.clicks desc, c.impressions desc, c.query
limit (select lim from n);
$$;

comment on function public.search_console_top_pages_live(integer, date, integer, uuid) is
  'The top pages aggregated from search_console_page_daily at read time: 1.7 s '
  'for 28 days and 7.6 s for 365 at 200 rows on the biggest tenant, 2026-12-08, '
  'against an 8 s limit for `authenticated`. 20260910210000''s body with one '
  'expression parameterised. Not granted to authenticated: '
  'search_console_top_pages() serves the cache and reaches this only through a '
  'definer that pins the caller''s own company.';

comment on function public.search_console_top_queries_live(integer, date, integer, uuid) is
  'The top queries aggregated from search_console_query_daily at read time: '
  '2.2 s for 28 days and 12.9 s for 365 at 200 rows on the biggest tenant, '
  '2026-12-08. 20260910210000''s body with one expression parameterised. Not '
  'granted to authenticated.';

revoke all on function public.search_console_top_pages_live(integer, date, integer, uuid) from public, anon, authenticated;
revoke all on function public.search_console_top_queries_live(integer, date, integer, uuid) from public, anon, authenticated;
grant execute on function public.search_console_top_pages_live(integer, date, integer, uuid) to service_role;
grant execute on function public.search_console_top_queries_live(integer, date, integer, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 5. The live fallback an authenticated reader CAN reach.
-- ---------------------------------------------------------------------------
-- A window that is not cached must still answer -- a new company, a custom
-- range, the minutes after a sync. The readers are SECURITY INVOKER, so they
-- cannot call the revoked aggregates; this definer does it for them and pins
-- the company to the CALLER'S OWN, which is the whole reason it may exist. It
-- takes no company argument, exactly like the refresh.
create or replace function public.search_console_top_fallback(
  p_kind text,
  p_days integer default 28,
  p_end date default null,
  p_limit integer default 25
)
returns table (
  item text,
  item_path text,
  clicks bigint,
  impressions bigint,
  ctr numeric,
  "position" numeric,
  days_present integer,
  prior_clicks bigint,
  prior_impressions bigint,
  prior_ctr numeric,
  prior_position numeric,
  prior_days_present integer,
  clicks_change bigint,
  clicks_change_pct numeric
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_company uuid := public.active_company_id();
begin
  if v_company is null then
    return;
  end if;
  if p_kind = 'page' then
    return query
      select t.page, t.page_path, t.clicks, t.impressions, t.ctr, t."position",
             t.days_present, t.prior_clicks, t.prior_impressions, t.prior_ctr,
             t.prior_position, t.prior_days_present, t.clicks_change, t.clicks_change_pct
        from public.search_console_top_pages_live(p_days, p_end, p_limit, v_company) t;
  elsif p_kind = 'query' then
    return query
      select t.query, null::text, t.clicks, t.impressions, t.ctr, t."position",
             t.days_present, t.prior_clicks, t.prior_impressions, t.prior_ctr,
             t.prior_position, t.prior_days_present, t.clicks_change, t.clicks_change_pct
        from public.search_console_top_queries_live(p_days, p_end, p_limit, v_company) t;
  else
    raise exception 'search_console_top_fallback: kind must be page or query, not %', p_kind
      using errcode = '22023';
  end if;
end;
$$;

revoke all on function public.search_console_top_fallback(text, integer, date, integer) from public, anon;
grant execute on function public.search_console_top_fallback(text, integer, date, integer) to authenticated, service_role;

comment on function public.search_console_top_fallback(text, integer, date, integer) is
  'The live Search Console top-N aggregate for the ACTIVE COMPANY, for a window '
  'the cache does not hold. Definer because the aggregates are not granted to '
  'authenticated; it takes no company argument, so it can only ever answer for '
  'the caller''s own company.';

-- ---------------------------------------------------------------------------
-- 5b. Writing the cache: one core, two doors.
-- ---------------------------------------------------------------------------
-- The core takes an explicit company and is reachable by nobody but the two
-- doors below. SECURITY DEFINER to be allowed to write.
create or replace function public.search_console_top_write(
  p_company uuid,
  p_kind text,
  p_days integer,
  p_end date,
  p_force boolean
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_fp   text;
  v_days integer;
  v_end  date;
  v_have text;
  v_rows integer;
begin
  if p_company is null then
    return -1;
  end if;
  if p_kind is null or p_kind not in ('page', 'query') then
    raise exception 'search_console_top_write: kind must be page or query, not %', p_kind
      using errcode = '22023';
  end if;

  select w.days, w.end_day into v_days, v_end
    from public.search_console_top_window(p_days, p_end, p_company) w;

  -- No ingested day at all: there is no window to cache, and no rows to serve.
  if v_end is null then
    return -1;
  end if;

  -- One write at a time per company and key. Without it, two tabs opening
  -- together both find the key stale and both run the aggregate; with it the
  -- second waits and finds what the first wrote. Transaction scoped, so it is
  -- released by the commit either way.
  perform pg_advisory_xact_lock(hashtextextended(
    'search_console_top_cache:' || p_company::text || ':' || p_kind || ':'
    || v_days::text || ':' || v_end::text, 0));

  -- The fingerprint is read AFTER the lock and BEFORE the aggregate, so a sync
  -- landing mid-rebuild costs an extra rebuild next time and can never leave a
  -- key that claims to be newer than the rows it holds.
  v_fp := public.search_console_top_fingerprint(p_company);

  select s.fingerprint into v_have
    from public.search_console_top_cache_state s
   where s.company_entity_id = p_company
     and s.kind = p_kind and s.days = v_days and s.end_day = v_end;

  if not p_force and v_have is not null and v_have = v_fp then
    return -1;
  end if;

  -- A NEW key is the one case a reader can ask for repeatedly: for a window
  -- never seen before v_have is null, so the "only when it is stale" guard
  -- above does not apply, and p_days/p_end are whatever the caller sent. The
  -- page's four presets rewrite the same keys forever, and a custom range is
  -- one more; a loop over p_end is what this bounds. 200 keys is far more than
  -- any person browses in 30 days, and the sweep below retires the unused.
  if v_have is null
     and (select count(*) from public.search_console_top_cache_state s2
           where s2.company_entity_id = p_company) >= 200 then
    return -1;
  end if;

  -- delete + insert inside the caller's transaction: MVCC shows every other
  -- reader the previous list until it commits, so no page sees a half-built
  -- window.
  delete from public.search_console_top_cache c
   where c.company_entity_id = p_company
     and c.kind = p_kind and c.days = v_days and c.end_day = v_end;

  if p_kind = 'page' then
    insert into public.search_console_top_cache (
      company_entity_id, kind, days, end_day, rank, item, item_path,
      clicks, impressions, ctr, "position", days_present,
      prior_clicks, prior_impressions, prior_ctr, prior_position,
      prior_days_present, clicks_change, clicks_change_pct)
    select p_company, 'page', v_days, v_end,
           row_number() over (order by t.clicks desc, t.impressions desc, t.page),
           t.page, t.page_path,
           t.clicks, t.impressions, t.ctr, t."position", t.days_present,
           t.prior_clicks, t.prior_impressions, t.prior_ctr, t.prior_position,
           t.prior_days_present, t.clicks_change, t.clicks_change_pct
      from public.search_console_top_pages_live(v_days, v_end, 200, p_company) t;
  else
    insert into public.search_console_top_cache (
      company_entity_id, kind, days, end_day, rank, item, item_path,
      clicks, impressions, ctr, "position", days_present,
      prior_clicks, prior_impressions, prior_ctr, prior_position,
      prior_days_present, clicks_change, clicks_change_pct)
    select p_company, 'query', v_days, v_end,
           row_number() over (order by t.clicks desc, t.impressions desc, t.query),
           t.query, null,
           t.clicks, t.impressions, t.ctr, t."position", t.days_present,
           t.prior_clicks, t.prior_impressions, t.prior_ctr, t.prior_position,
           t.prior_days_present, t.clicks_change, t.clicks_change_pct
      from public.search_console_top_queries_live(v_days, v_end, 200, p_company) t;
  end if;

  get diagnostics v_rows = row_count;

  insert into public.search_console_top_cache_state
         (company_entity_id, kind, days, end_day, fingerprint, row_count, refreshed_at)
  values (p_company, p_kind, v_days, v_end, v_fp, v_rows, now())
  on conflict (company_entity_id, kind, days, end_day)
    do update set fingerprint = excluded.fingerprint,
                  row_count   = excluded.row_count,
                  refreshed_at = excluded.refreshed_at;

  -- RETENTION. end_day is part of the key and synced_at only ever moves
  -- forward, so every key for a window that has passed is dead the moment a
  -- new day lands: nothing would ever read it and nothing else deletes it.
  -- Left alone that is four presets x two kinds x up to 200 rows per company
  -- per day, forever, plus a row for every custom range anyone ever picked.
  -- Keys untouched for 30 days go; a window still being asked for is rewritten
  -- by this function and keeps its refreshed_at current.
  delete from public.search_console_top_cache c
   where c.company_entity_id = p_company
     and c.refreshed_at < now() - interval '30 days';
  delete from public.search_console_top_cache_state s
   where s.company_entity_id = p_company
     and s.refreshed_at < now() - interval '30 days';

  return v_rows;
end;
$$;

revoke all on function public.search_console_top_write(uuid, text, integer, date, boolean) from public, anon, authenticated;
grant execute on function public.search_console_top_write(uuid, text, integer, date, boolean) to service_role;

comment on function public.search_console_top_write(uuid, text, integer, date, boolean) is
  'Rebuilds one (company, kind, days, end_day) key of search_console_top_cache '
  'from the live aggregate when the fingerprint has moved, and returns the row '
  'count; -1 means already current, no company, or no ingested day. Not granted '
  'to authenticated: search_console_top_refresh() is the door for a reader, and '
  'it passes the caller''s own company.';

-- DOOR ONE: a reader warming its own window. No company argument and no force,
-- so an authenticated session can only ever rebuild its own company's key, and
-- only when the fingerprint says the key is stale -- it cannot be made to run
-- the aggregate on demand.
create or replace function public.search_console_top_refresh(
  p_kind text,
  p_days integer default 28,
  p_end date default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
begin
  return public.search_console_top_write(
    public.active_company_id(), p_kind, p_days, p_end, false);
end;
$$;

revoke all on function public.search_console_top_refresh(text, integer, date) from public, anon;
grant execute on function public.search_console_top_refresh(text, integer, date) to authenticated, service_role;

comment on function public.search_console_top_refresh(text, integer, date) is
  'Warms one window of the Search Console top-N cache for the ACTIVE COMPANY. '
  'Definer to be allowed to write, never to widen what the caller can see: it '
  'takes no company argument, and SECURITY DEFINER changes the role, not the '
  'session''s JWT claims. A browser call is bounded by the role''s 8s '
  'statement_timeout, which a `set statement_timeout` inside a function does '
  'NOT raise (20260915000000), so the 365-day window is warmed by the sync '
  'instead -- this is for a custom range and as a safety net.';

-- DOOR TWO: the nightly sync, as the service role, where there is a real time
-- budget. This is what makes the big windows fast at all. It warms the four
-- windows /v2/seo-overview.html offers, for every company that has ingested a
-- Search Console day, and returns how many keys it rebuilt. Each key is its own
-- statement from the caller's point of view, and nothing here is company-
-- specific: the list comes from the data.
create or replace function public.search_console_top_warm_all(
  p_days integer[] default array[7, 28, 90, 365]
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_days    integer;
  v_kind    text;
  v_built   integer := 0;
  v_failed  integer := 0;
  v_rows    integer;
begin
  -- ORDERED, because the advisory locks below are held until this whole sweep
  -- commits and the nightly and a manual backfill overlap with no concurrency
  -- gate (20260914130000). Two sweeps enumerating companies in different
  -- orders would each hold a key the other wants.
  for v_company in
    select distinct s.company_entity_id from public.search_console_site_daily s
     order by 1
  loop
    foreach v_days in array coalesce(p_days, array[7, 28, 90, 365]) loop
      foreach v_kind in array array['page', 'query'] loop
        -- One company's missing data, or one window too slow even here, must
        -- not stop the rest of the sweep.
        begin
          -- FORCED, deliberately. search-console-sync-core.mjs upserts the
          -- site rows BEFORE it retires superseded page and query rows, so for
          -- the length of that gap the site table already carries the run's new
          -- synced_at. A browser refresh landing in the gap would build a key
          -- from pre-sweep rows and stamp it with the post-sync fingerprint,
          -- and an unforced warm here would then find it "current" and leave
          -- the retired rows in the served list until the next night.
          v_rows := public.search_console_top_write(v_company, v_kind, v_days, null, true);
          if v_rows >= 0 then v_built := v_built + 1; end if;
        exception
          -- A CANCEL IS NOT A DATA ERROR. plpgsql's `others` already does not
          -- catch query_canceled (PostgreSQL excludes it, along with
          -- assert_failure), so this arm is explicit rather than load-bearing
          -- for a timeout -- measured, because the first version of this
          -- comment claimed `others` would swallow one. It IS load-bearing for
          -- admin_shutdown, which `others` does catch, and it says in the file
          -- which failures must never be turned into a warning: without it,
          -- the sync would log success while the windows a browser cannot
          -- build were never built. 20261204170000 carries the same guard.
          when query_canceled or admin_shutdown then
            raise;
          when others then
            v_failed := v_failed + 1;
            raise warning 'search_console_top_warm_all: % % %d failed: %',
              v_company, v_kind, v_days, sqlerrm;
        end;
      end loop;
    end loop;
  end loop;
  -- Success and partial failure must be distinguishable by the caller, not
  -- only in the server log, which no sync ever reads: a key that failed is a
  -- window a browser cannot build for itself.
  if v_failed > 0 then
    raise exception 'search_console_top_warm_all: % keys built, % failed (see the server log for each)',
      v_built, v_failed using errcode = 'data_exception';
  end if;
  return v_built;
end;
$$;

revoke all on function public.search_console_top_warm_all(integer[]) from public, anon, authenticated;
grant execute on function public.search_console_top_warm_all(integer[]) to service_role;

comment on function public.search_console_top_warm_all(integer[]) is
  'Warms the Search Console top-N cache for every company that has ingested a '
  'day, for the windows the SEO overview page offers. Called by the Search '
  'Console sync after it writes, which is where the fingerprint moves. Service '
  'role only: it names a company, so no reader may call it. One failure is '
  'warned and skipped, never fatal to the sweep.';

-- ---------------------------------------------------------------------------
-- 6. The two public functions keep their names, signatures and columns.
-- ---------------------------------------------------------------------------
-- Everything that reads them -- /v2/seo-overview.html, the report engine, Ask
-- SILO through chat_run_readonly_query() -- goes on calling the same thing,
-- and they stay STABLE and read-only so the SELECT-only engine can.
--
-- WHY plpgsql AND NOT ONE SQL UNION of the cache and the live call. Measured,
-- because the first version of this comment claimed more than is true: an
-- UNCORRELATED `where not exists (hit)` over a set-returning function becomes a
-- one-time filter, so today the aggregate is usually skipped on a hit. "Usually
-- skipped" is a PLAN, though, and a plan is not a contract -- make that test
-- correlated, or let the planner cost it differently, and every cache hit pays
-- the aggregate, which is the exact cost this migration removes. An `if` is a
-- promise instead of a hope, and it also lets each kind read only its own
-- columns.
--
-- The cache is read as the CALLER, so its own RLS policy is the tenant
-- boundary, exactly as the daily tables' policies are on the live path.
create or replace function public.search_console_top_queries(
  p_days integer default 28,
  p_end date default null,
  p_limit integer default 25
)
returns table (
  query text,
  clicks bigint,
  impressions bigint,
  ctr numeric,
  "position" numeric,
  days_present integer,
  prior_clicks bigint,
  prior_impressions bigint,
  prior_ctr numeric,
  prior_position numeric,
  prior_days_present integer,
  clicks_change bigint,
  clicks_change_pct numeric
)
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_company uuid := public.active_company_id();
  v_days    integer;
  v_end     date;
  v_lim     integer := least(greatest(coalesce(p_limit, 25), 1), 200);
begin
  select w.days, w.end_day into v_days, v_end
    from public.search_console_top_window(p_days, p_end) w;

  -- The company is RESTATED on both reads, as 20260910210000 restates it on
  -- every aggregate. The cache's select policy is the boundary for an
  -- authenticated reader, and this changes nothing for them; it is what keeps
  -- the answer right for a caller whose role BYPASSES RLS -- service_role, or
  -- the owner inside some future definer wrapper -- which would otherwise see
  -- every company's state row and be served every company's rows in one list.
  if v_end is not null and exists (
       select 1 from public.search_console_top_cache_state s
        where s.company_entity_id = v_company
          and s.kind = 'query' and s.days = v_days and s.end_day = v_end
          and s.fingerprint = public.search_console_top_fingerprint(v_company)) then
    return query
      select c.item, c.clicks, c.impressions, c.ctr, c."position", c.days_present,
             c.prior_clicks, c.prior_impressions, c.prior_ctr, c.prior_position,
             c.prior_days_present, c.clicks_change, c.clicks_change_pct
        from public.search_console_top_cache c
       where c.company_entity_id = v_company
         and c.kind = 'query' and c.days = v_days and c.end_day = v_end
         and c.rank <= v_lim
       order by c.rank;
    return;
  end if;

  return query
    select f.item, f.clicks, f.impressions, f.ctr, f."position", f.days_present,
           f.prior_clicks, f.prior_impressions, f.prior_ctr, f.prior_position,
           f.prior_days_present, f.clicks_change, f.clicks_change_pct
      from public.search_console_top_fallback('query', p_days, p_end, p_limit) f;
end;
$$;

create or replace function public.search_console_top_pages(
  p_days integer default 28,
  p_end date default null,
  p_limit integer default 25
)
returns table (
  page text,
  page_path text,
  clicks bigint,
  impressions bigint,
  ctr numeric,
  "position" numeric,
  days_present integer,
  prior_clicks bigint,
  prior_impressions bigint,
  prior_ctr numeric,
  prior_position numeric,
  prior_days_present integer,
  clicks_change bigint,
  clicks_change_pct numeric
)
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_company uuid := public.active_company_id();
  v_days    integer;
  v_end     date;
  v_lim     integer := least(greatest(coalesce(p_limit, 25), 1), 200);
begin
  select w.days, w.end_day into v_days, v_end
    from public.search_console_top_window(p_days, p_end) w;

  if v_end is not null and exists (
       select 1 from public.search_console_top_cache_state s
        where s.company_entity_id = v_company
          and s.kind = 'page' and s.days = v_days and s.end_day = v_end
          and s.fingerprint = public.search_console_top_fingerprint(v_company)) then
    return query
      select c.item, c.item_path, c.clicks, c.impressions, c.ctr, c."position",
             c.days_present, c.prior_clicks, c.prior_impressions, c.prior_ctr,
             c.prior_position, c.prior_days_present, c.clicks_change,
             c.clicks_change_pct
        from public.search_console_top_cache c
       where c.company_entity_id = v_company
         and c.kind = 'page' and c.days = v_days and c.end_day = v_end
         and c.rank <= v_lim
       order by c.rank;
    return;
  end if;

  return query
    select f.item, f.item_path, f.clicks, f.impressions, f.ctr, f."position",
           f.days_present, f.prior_clicks, f.prior_impressions, f.prior_ctr,
           f.prior_position, f.prior_days_present, f.clicks_change,
           f.clicks_change_pct
      from public.search_console_top_fallback('page', p_days, p_end, p_limit) f;
end;
$$;

revoke all on function public.search_console_top_pages(integer, date, integer) from public, anon;
revoke all on function public.search_console_top_queries(integer, date, integer) from public, anon;
grant execute on function public.search_console_top_pages(integer, date, integer) to authenticated, service_role;
grant execute on function public.search_console_top_queries(integer, date, integer) to authenticated, service_role;

comment on function public.search_console_top_queries(integer, date, integer) is
  'Top returned queries for a window, served from search_console_top_cache '
  'when that window is current and aggregated live when it is not. Same '
  'columns and same numbers as before 20261208080000; call '
  'search_console_top_refresh(''query'', p_days, p_end) first to make the fast '
  'path the one taken.';

comment on function public.search_console_top_pages(integer, date, integer) is
  'Top pages for a window, served from search_console_top_cache when that '
  'window is current and aggregated live when it is not. Same columns and same '
  'numbers as before 20261208080000; call '
  'search_console_top_refresh(''page'', p_days, p_end) first to make the fast '
  'path the one taken.';

-- ---------------------------------------------------------------------------
-- 7. Tell Ask SILO's model what changed, and what it may call.
-- ---------------------------------------------------------------------------
-- chat_run_readonly_query() is SELECT-only, so the model can read these two
-- and never refresh them: on a cold window it gets the right answer slowly,
-- which is the same thing it got before this migration.
update public.silo_chat_schema_catalog
set description = coalesce(description, '') ||
  ' TOP-N CACHE (20261208080000): search_console_top_pages/_queries serve '
  'search_console_top_cache for a window whose fingerprint still matches, and '
  'aggregate live otherwise -- same columns, same numbers either way. The '
  'browser warms a window with search_console_top_refresh(kind, p_days, '
  'p_end) and the nightly sync warms the four preset windows for every '
  'company; a read-only caller cannot and does not need to.',
    updated_at = now()
where relname = 'search_console_site_daily'
  and coalesce(description, '') not like '%TOP-N CACHE (20261208080000)%';

select public.refresh_chat_schema_catalog();

-- The refresh lists every public relation, and since 20261030110000 is_hidden
-- is also the allowlist for the Developer API and the SILO MCP's
-- describe_tables/query. These two are PLUMBING: a model that found them would
-- select straight from them and get whatever keys happen to be stored --
-- several windows mixed together, and up to 30 days of keys whose fingerprint
-- no longer matches -- instead of the RPC that checks currency. The sibling
-- cache hides its own the same way (20261208050000).
update public.silo_chat_schema_catalog
   set is_hidden = true, updated_at = now()
 where relname in ('search_console_top_cache', 'search_console_top_cache_state')
   and is_hidden is not true;
