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
-- these functions through chat_run_readonly_query(), which is SELECT-only, and
-- silo_chat_schema_catalog tells the model to prefer them. A function that
-- writes could not be called there at all. So:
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
--     CALLER'S. /v2/seo-overview.html calls it before the two reads.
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
create or replace function public.search_console_top_fingerprint()
returns text
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(
           max(s.day_date)::text, '-') || '|' ||
         coalesce(max(s.synced_at)::text, '-') || '|' ||
         count(*)::text || '|' ||
         coalesce(string_agg(distinct s.site_url, ',' order by s.site_url), '-')
    from public.search_console_site_daily s
   where s.company_entity_id = public.active_company_id()
$$;

revoke all on function public.search_console_top_fingerprint() from public, anon;
grant execute on function public.search_console_top_fingerprint() to authenticated, service_role;

comment on function public.search_console_top_fingerprint() is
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
  p_end date default null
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
     where company_entity_id = public.active_company_id()
  )
  select greatest(coalesce(p_days, 28), 1) as days,
         coalesce(p_end,
                  (select max(day_date) from public.search_console_site_daily
                    where company_entity_id = public.active_company_id()
                      and site_url = (select site_url from scope))) as end_day
$$;

revoke all on function public.search_console_top_window(integer, date) from public, anon;
grant execute on function public.search_console_top_window(integer, date) to authenticated, service_role;

comment on function public.search_console_top_window(integer, date) is
  'The (days, end_day) a top-N call is really about: p_days floored at 1, and '
  'a null p_end resolved to the active company''s newest ingested day exactly '
  'as search_console_top_pages/_queries resolve it. The cache is keyed on this '
  'pair, so the refresh and the readers must both ask here.';

-- ---------------------------------------------------------------------------
-- 4. The live derivations keep their exact text, under new names.
-- ---------------------------------------------------------------------------
-- ALTER FUNCTION ... RENAME, not a retype: not one line of either body is
-- rewritten here, so a cached list cannot drift from the list that has been
-- running since 20260910210000. Guarded so a second apply is a no-op.
do $$
begin
  if to_regprocedure('public.search_console_top_pages_live(integer, date, integer)') is null then
    execute 'alter function public.search_console_top_pages(integer, date, integer)'
            ' rename to search_console_top_pages_live';
  end if;
  if to_regprocedure('public.search_console_top_queries_live(integer, date, integer)') is null then
    execute 'alter function public.search_console_top_queries(integer, date, integer)'
            ' rename to search_console_top_queries_live';
  end if;
end $$;

-- The grants follow the rename, and they stay: the live functions are the
-- FALLBACK that the public ones call when a window is not cached, and they are
-- SECURITY INVOKER, so a caller reaching them directly sees exactly what RLS
-- allows -- the same rows, just slowly.
comment on function public.search_console_top_pages_live(integer, date, integer) is
  'The top pages aggregated from search_console_page_daily at read time: 1.7 s '
  'for 28 days and 9.4 s cold for 90 on the biggest tenant, 2026-12-08, '
  'against an 8 s limit. search_console_top_pages() serves the cache and only '
  'falls back to this.';

comment on function public.search_console_top_queries_live(integer, date, integer) is
  'The top queries aggregated from search_console_query_daily at read time: '
  '2.2 s for 28 days and 3.9 s for 365 on the biggest tenant, 2026-12-08. '
  'search_console_top_queries() serves the cache and only falls back to this.';

-- ---------------------------------------------------------------------------
-- 5. The refresh.
-- ---------------------------------------------------------------------------
-- SECURITY DEFINER for one reason: to be allowed to write the cache. It takes
-- no company argument and derives everything from active_company_id(), which
-- is the CALLER'S company. Returns the number of rows the key now holds, or
-- -1 when it was already current and nothing was done.
create or replace function public.search_console_top_refresh(
  p_kind text,
  p_days integer default 28,
  p_end date default null,
  p_force boolean default false
)
returns integer
language plpgsql
security definer
set search_path = public
set statement_timeout = '60s'
as $$
declare
  v_company uuid := public.active_company_id();
  v_fp      text := public.search_console_top_fingerprint();
  v_days    integer;
  v_end     date;
  v_have    text;
  v_rows    integer;
begin
  if v_company is null then
    return -1;
  end if;
  if p_kind is null or p_kind not in ('page', 'query') then
    raise exception 'search_console_top_refresh: kind must be page or query, not %', p_kind
      using errcode = '22023';
  end if;

  select w.days, w.end_day into v_days, v_end
    from public.search_console_top_window(p_days, p_end) w;

  -- No ingested day at all: there is no window to cache, and no rows to serve.
  if v_end is null then
    return -1;
  end if;

  -- One refresh at a time per company and key. Without it, two tabs opening
  -- together both find the key stale and both run the 9 s aggregate; with it
  -- the second waits and finds the cache the first one wrote. Transaction
  -- scoped, so it is released by the commit either way.
  perform pg_advisory_xact_lock(hashtextextended(
    'search_console_top_cache:' || v_company::text || ':' || p_kind || ':'
    || v_days::text || ':' || v_end::text, 0));

  select s.fingerprint into v_have
    from public.search_console_top_cache_state s
   where s.company_entity_id = v_company
     and s.kind = p_kind and s.days = v_days and s.end_day = v_end;

  if not p_force and v_have is not null and v_have = v_fp then
    return -1;
  end if;

  -- delete + insert inside the caller's transaction: MVCC shows every other
  -- reader the previous list until it commits, so no page sees a half-built
  -- window.
  delete from public.search_console_top_cache c
   where c.company_entity_id = v_company
     and c.kind = p_kind and c.days = v_days and c.end_day = v_end;

  if p_kind = 'page' then
    insert into public.search_console_top_cache (
      company_entity_id, kind, days, end_day, rank, item, item_path,
      clicks, impressions, ctr, "position", days_present,
      prior_clicks, prior_impressions, prior_ctr, prior_position,
      prior_days_present, clicks_change, clicks_change_pct)
    select v_company, 'page', v_days, v_end,
           row_number() over (order by t.clicks desc, t.impressions desc, t.page),
           t.page, t.page_path,
           t.clicks, t.impressions, t.ctr, t."position", t.days_present,
           t.prior_clicks, t.prior_impressions, t.prior_ctr, t.prior_position,
           t.prior_days_present, t.clicks_change, t.clicks_change_pct
      from public.search_console_top_pages_live(v_days, v_end, 200) t;
  else
    insert into public.search_console_top_cache (
      company_entity_id, kind, days, end_day, rank, item, item_path,
      clicks, impressions, ctr, "position", days_present,
      prior_clicks, prior_impressions, prior_ctr, prior_position,
      prior_days_present, clicks_change, clicks_change_pct)
    select v_company, 'query', v_days, v_end,
           row_number() over (order by t.clicks desc, t.impressions desc, t.query),
           t.query, null,
           t.clicks, t.impressions, t.ctr, t."position", t.days_present,
           t.prior_clicks, t.prior_impressions, t.prior_ctr, t.prior_position,
           t.prior_days_present, t.clicks_change, t.clicks_change_pct
      from public.search_console_top_queries_live(v_days, v_end, 200) t;
  end if;

  get diagnostics v_rows = row_count;

  insert into public.search_console_top_cache_state
         (company_entity_id, kind, days, end_day, fingerprint, row_count, refreshed_at)
  values (v_company, p_kind, v_days, v_end, v_fp, v_rows, now())
  on conflict (company_entity_id, kind, days, end_day)
    do update set fingerprint = excluded.fingerprint,
                  row_count   = excluded.row_count,
                  refreshed_at = excluded.refreshed_at;

  return v_rows;
end;
$$;

revoke all on function public.search_console_top_refresh(text, integer, date, boolean) from public, anon;
grant execute on function public.search_console_top_refresh(text, integer, date, boolean) to authenticated, service_role;

comment on function public.search_console_top_refresh(text, integer, date, boolean) is
  'Rebuilds one (kind, days, end_day) key of search_console_top_cache for the '
  'ACTIVE COMPANY from the live aggregate when the fingerprint has moved, and '
  'returns the row count; -1 means already current, or no company, or no '
  'ingested day. Definer to be allowed to write, never to widen what the '
  'caller can see: it takes no company argument, and SECURITY DEFINER changes '
  'the role, not the session''s JWT claims.';

-- ---------------------------------------------------------------------------
-- 6. The two public functions keep their names, signatures and columns.
-- ---------------------------------------------------------------------------
-- Everything that reads them -- /v2/seo-overview.html, the report engine, Ask
-- SILO through chat_run_readonly_query() -- goes on calling the same thing,
-- and they stay STABLE and read-only so the SELECT-only engine can.
--
-- WHY plpgsql AND NOT ONE SQL UNION of the cache and the live call: a set-
-- returning function in the FROM of a branch is EXECUTED and then filtered, so
-- `union all select ... from live(...) where not exists (hit)` would pay the
-- 9 s aggregate on every cache hit -- the exact cost this removes. A branch in
-- plpgsql does not run the other arm at all.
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
  v_days integer;
  v_end  date;
  v_lim  integer := least(greatest(coalesce(p_limit, 25), 1), 200);
begin
  select w.days, w.end_day into v_days, v_end
    from public.search_console_top_window(p_days, p_end) w;

  if v_end is not null and exists (
       select 1 from public.search_console_top_cache_state s
        where s.kind = 'query' and s.days = v_days and s.end_day = v_end
          and s.fingerprint = public.search_console_top_fingerprint()) then
    return query
      select c.item, c.clicks, c.impressions, c.ctr, c."position", c.days_present,
             c.prior_clicks, c.prior_impressions, c.prior_ctr, c.prior_position,
             c.prior_days_present, c.clicks_change, c.clicks_change_pct
        from public.search_console_top_cache c
       where c.kind = 'query' and c.days = v_days and c.end_day = v_end
         and c.rank <= v_lim
       order by c.rank;
    return;
  end if;

  return query select * from public.search_console_top_queries_live(p_days, p_end, p_limit);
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
  v_days integer;
  v_end  date;
  v_lim  integer := least(greatest(coalesce(p_limit, 25), 1), 200);
begin
  select w.days, w.end_day into v_days, v_end
    from public.search_console_top_window(p_days, p_end) w;

  if v_end is not null and exists (
       select 1 from public.search_console_top_cache_state s
        where s.kind = 'page' and s.days = v_days and s.end_day = v_end
          and s.fingerprint = public.search_console_top_fingerprint()) then
    return query
      select c.item, c.item_path, c.clicks, c.impressions, c.ctr, c."position",
             c.days_present, c.prior_clicks, c.prior_impressions, c.prior_ctr,
             c.prior_position, c.prior_days_present, c.clicks_change,
             c.clicks_change_pct
        from public.search_console_top_cache c
       where c.kind = 'page' and c.days = v_days and c.end_day = v_end
         and c.rank <= v_lim
       order by c.rank;
    return;
  end if;

  return query select * from public.search_console_top_pages_live(p_days, p_end, p_limit);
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
  'p_end); a read-only caller cannot and does not need to.',
    updated_at = now()
where relname = 'search_console_site_daily'
  and coalesce(description, '') not like '%TOP-N CACHE (20261208080000)%';

select public.refresh_chat_schema_catalog();
