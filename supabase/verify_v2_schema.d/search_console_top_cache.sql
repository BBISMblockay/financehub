-- ── The Search Console top-N cache (20261208080000) ──────────────────────────
-- Every object is reached through to_regclass() / to_regprocedure(), never a
-- '...'::regclass or '...'::regprocedure literal: a literal cast is resolved
-- when the STATEMENT IS PARSED, so a CASE branch written to say "this is
-- missing" never runs -- the whole fragment raises instead and the drift check
-- prints a does-not-exist where it should have printed the migration to run.
--
-- WHAT COULD GO WRONG HERE, in the order this checks it:
--
--   * The cache is readable by anon, or writable by authenticated. The refresh
--     function is the only writer; Supabase grants every new public table to
--     authenticated by default, so the migration revokes it, and a later
--     `grant all` would hand the role INSERT with no policy in the way.
--   * The two public functions stop being STABLE, which is how a reader that
--     WRITES gets caught. Ask SILO reads them through chat_run_readonly_query()
--     (20260916120000), which runs the statement in a READ ONLY transaction:
--     nothing there inspects provolatile, but a function that writes is
--     refused, and the model would lose the Search Console top lists entirely.
--   * The aggregates become reachable by authenticated. They take an explicit
--     company, so a reader holding EXECUTE on one could ask for another
--     company's rows outright; the only callers may be the definer fallback,
--     which pins the caller's own company, and the service-role warm.
--   * The fingerprint is gone. Then both readers raise 42883 and the page
--     fails outright -- worse than the slow path, and nothing else notices.
--   * The live fallbacks are gone. Then a company whose window is not cached
--     -- a new company, a custom date range, the minutes after a sync -- gets
--     an error instead of a slow answer.
--   * The readers and the refresh resolve the window differently. They key the
--     cache on (days, end_day) from search_console_top_window(), and if that
--     function goes, a key written by one is never found by the other and the
--     cache silently never hits: the page is exactly as slow as before and
--     nothing says so.
select
  case
    when to_regclass('public.search_console_top_cache') is null
      then 'MISSING: search_console_top_cache (20261208080000 not applied); the Search Console top lists are aggregated live, 9.4s cold for 90 days against an 8s limit'
    when to_regclass('public.search_console_top_cache_state') is null
      then 'MISSING: search_console_top_cache_state (20261208080000 not applied); without it an empty window is not cacheable and rebuilds on every page load'
    when to_regprocedure('public.search_console_top_window(integer, date, uuid)') is null
      then 'BROKEN: search_console_top_window is gone. The refresh and the readers each resolve (days, end_day) their own way, so no key is ever found and the cache silently never hits'
    when to_regprocedure('public.search_console_top_pages_live(integer, date, integer, uuid)') is null
       or to_regprocedure('public.search_console_top_queries_live(integer, date, integer, uuid)') is null
      then 'BROKEN: a live Search Console top-N fallback is gone. An uncached window -- a new company, a custom range, the minutes after a sync -- would error instead of answering slowly'
    when to_regprocedure('public.search_console_top_fingerprint(uuid)') is null
      then 'BROKEN: search_console_top_fingerprint is gone. Both readers raise 42883 and the SEO overview page fails outright, which is worse than the slow path it replaced'
    when to_regprocedure('public.search_console_top_refresh(text, integer, date)') is null
      then 'BROKEN: search_console_top_refresh is gone; a reader cannot warm its own window'
    when to_regprocedure('public.search_console_top_warm_all(integer[])') is null
      then 'BROKEN: search_console_top_warm_all is gone. The syncs call it, and it is the ONLY thing that can build the 365-day window: the browser is capped at 8s and that aggregate is 12.9s'
    when to_regprocedure('public.search_console_top_fallback(text, integer, date, integer)') is null
      then 'BROKEN: search_console_top_fallback is gone. The aggregates are not granted to authenticated, so an uncached window would raise instead of answering slowly'
    when has_table_privilege('anon', 'public.search_console_top_cache', 'select')
       or has_table_privilege('anon', 'public.search_console_top_cache_state', 'select')
      then 'CRITICAL — anon can read the Search Console top-N cache. Run: revoke all on public.search_console_top_cache, public.search_console_top_cache_state from anon;'
    when has_table_privilege('authenticated', 'public.search_console_top_cache', 'insert')
       or has_table_privilege('authenticated', 'public.search_console_top_cache', 'update')
       or has_table_privilege('authenticated', 'public.search_console_top_cache', 'delete')
       or has_table_privilege('authenticated', 'public.search_console_top_cache_state', 'insert')
       or has_table_privilege('authenticated', 'public.search_console_top_cache_state', 'update')
       or has_table_privilege('authenticated', 'public.search_console_top_cache_state', 'delete')
      then 'CRITICAL — authenticated can write the Search Console top-N cache. Only search_console_top_refresh() may write it. Run: revoke insert, update, delete on public.search_console_top_cache, public.search_console_top_cache_state from authenticated;'
    when not exists (select 1 from pg_class c where c.oid = to_regclass('public.search_console_top_cache') and c.relrowsecurity)
       or not exists (select 1 from pg_class c where c.oid = to_regclass('public.search_console_top_cache_state') and c.relrowsecurity)
      then 'CRITICAL — row level security is off on a Search Console top-N cache table; one company would read another''s top pages and queries'
    when (select p.provolatile from pg_proc p where p.oid = to_regprocedure('public.search_console_top_queries(integer, date, integer)')) <> 's'
       or (select p.provolatile from pg_proc p where p.oid = to_regprocedure('public.search_console_top_pages(integer, date, integer)')) <> 's'
      then 'BROKEN: a public Search Console top-N function is no longer STABLE. Ask SILO reads it through chat_run_readonly_query(), which is SELECT-only and refuses a volatile function'
    when (select p.prosecdef from pg_proc p where p.oid = to_regprocedure('public.search_console_top_refresh(text, integer, date)')) is not true
      then 'BROKEN: search_console_top_refresh is not SECURITY DEFINER, so it cannot write the cache it exists to write'
    when has_function_privilege('authenticated', to_regprocedure('public.search_console_top_pages_live(integer, date, integer, uuid)'), 'execute')
       or has_function_privilege('authenticated', to_regprocedure('public.search_console_top_queries_live(integer, date, integer, uuid)'), 'execute')
      then 'CRITICAL — authenticated can execute a Search Console top-N aggregate directly. They take an explicit company, so that is one call away from another company''s rows. Run: revoke all on function public.search_console_top_pages_live(integer, date, integer, uuid), public.search_console_top_queries_live(integer, date, integer, uuid) from authenticated;'
    when has_function_privilege('authenticated', to_regprocedure('public.search_console_top_write(uuid, text, integer, date, boolean)'), 'execute')
       or has_function_privilege('authenticated', to_regprocedure('public.search_console_top_warm_all(integer[])'), 'execute')
      then 'CRITICAL — authenticated can execute a company-named Search Console cache writer. Only the service role may. Run: revoke all on function public.search_console_top_write(uuid, text, integer, date, boolean), public.search_console_top_warm_all(integer[]) from authenticated;'
    when (select p.prosecdef from pg_proc p where p.oid = to_regprocedure('public.search_console_top_queries(integer, date, integer)')) is not false
       or (select p.prosecdef from pg_proc p where p.oid = to_regprocedure('public.search_console_top_pages(integer, date, integer)')) is not false
      then 'CRITICAL — a public Search Console top-N function has become SECURITY DEFINER. It reads the cache, whose RLS policy is the tenant boundary, so as definer it would serve every company''s rows to everyone'
    when not has_function_privilege('authenticated', to_regprocedure('public.search_console_top_refresh(text, integer, date)'), 'execute')
      then 'BROKEN: authenticated cannot execute search_console_top_refresh; the SEO overview page would take the live path on every load'
    when has_function_privilege('anon', to_regprocedure('public.search_console_top_refresh(text, integer, date)'), 'execute')
      then 'CRITICAL — anon can execute search_console_top_refresh. Run: revoke all on function public.search_console_top_refresh(text, integer, date) from anon;'
    else 'OK: Search Console top-N cache (20261208080000)'
  end as search_console_top_cache_check;
