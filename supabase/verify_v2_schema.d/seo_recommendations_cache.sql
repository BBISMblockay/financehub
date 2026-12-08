-- ── SEO recommendations served from a cache (20261208043000, 20261208050000) ──
-- The cache is a plain table with its own policy, so the ways it could go
-- wrong are the ordinary ones: the table or its policy missing (the Studio
-- then shows an empty queue, not an error), a client able to WRITE its own
-- recommendations, or the refresh function gaining a company argument -- it
-- derives the company from active_company_id() precisely so that no caller
-- can name someone else's. Two more since 20261208050000: the state row is
-- what makes "no opportunities" distinguishable from "never computed", so
-- losing it would make an empty list a lie; and the fallback that serves a
-- never-cached company is a DELIBERATE definer wrapper whose only tenant
-- boundary is its own `= active_company_id()`, so that line is the boundary.
select
  case
    when to_regclass('public.seo_recommendations_cache') is null
      then 'MISSING: seo_recommendations_cache (20261208043000 not applied)'
    when to_regclass('public.seo_recommendations_live_v') is null
      then 'MISSING: seo_recommendations_live_v (the live derivation the refresh reads)'
    when to_regprocedure('public.refresh_seo_recommendations_cache(boolean)') is null
      then 'MISSING: refresh_seo_recommendations_cache'
    when to_regprocedure('public.seo_recommendations_source_fingerprint()') is null
      then 'MISSING: seo_recommendations_source_fingerprint (20261208050000 not applied)'
    when to_regclass('public.seo_recommendations_cache_state') is null
      then 'MISSING: seo_recommendations_cache_state (20261208050000 not applied)'
    when to_regclass('public.seo_recommendations_uncached_v') is null
      then 'MISSING: seo_recommendations_uncached_v; a never-cached workspace would read an empty list as "no opportunities"'
    when not exists (select 1 from pg_policy p
                      where p.polrelid = 'public.seo_recommendations_cache'::regclass
                        and p.polname = 'seo_recommendations_cache_select_company')
      then 'MISSING: seo_recommendations_cache_select_company policy'
    when not exists (select 1 from pg_policy p
                      where p.polrelid = 'public.seo_recommendations_cache_state'::regclass
                        and p.polname = 'seo_recommendations_cache_state_select_company')
      then 'MISSING: seo_recommendations_cache_state_select_company policy'
    when exists (select 1 from pg_policy p
                  where p.polrelid in ('public.seo_recommendations_cache'::regclass,
                                       'public.seo_recommendations_cache_state'::regclass)
                    and p.polcmd <> 'r')
      then 'CRITICAL: the recommendations cache has a write policy; only the refresh function writes it'
    when has_table_privilege('authenticated', 'public.seo_recommendations_cache', 'insert')
      or has_table_privilege('authenticated', 'public.seo_recommendations_cache', 'update')
      or has_table_privilege('authenticated', 'public.seo_recommendations_cache', 'delete')
      or has_table_privilege('authenticated', 'public.seo_recommendations_cache_state', 'insert')
      or has_table_privilege('authenticated', 'public.seo_recommendations_cache_state', 'update')
      or has_table_privilege('authenticated', 'public.seo_recommendations_cache_state', 'delete')
      then 'CRITICAL: authenticated can write the recommendations cache; a reader could invent their own opportunities'
    when has_table_privilege('anon', 'public.seo_recommendations_cache', 'select')
      or has_table_privilege('anon', 'public.seo_recommendations_cache_state', 'select')
      or has_table_privilege('anon', 'public.seo_recommendations_uncached_v', 'select')
      then 'CRITICAL: anon can read the recommendations cache'
    when has_table_privilege('authenticated', 'public.seo_recommendations_live_v', 'select')
      then 'CRITICAL: authenticated can read seo_recommendations_live_v; that derivation is 4.6-6.1 s and no browser may read it'
    when exists (select 1 from pg_proc pr
                  where pr.oid = to_regprocedure('public.refresh_seo_recommendations_cache(boolean)')
                    and pr.proargtypes::text like '%2950%')
      then 'CRITICAL: refresh_seo_recommendations_cache takes a uuid; the company must come from active_company_id()'
    when not exists (select 1 from pg_class c
                      where c.oid = 'public.seo_recommendations_v'::regclass
                        and 'security_invoker=true' = any (c.reloptions))
      then 'CRITICAL: seo_recommendations_v is not security_invoker; the cache policy would not apply'
    when exists (select 1 from pg_class c
                  where c.oid = 'public.seo_recommendations_uncached_v'::regclass
                    and 'security_invoker=true' = any (c.reloptions))
      then 'CRITICAL: seo_recommendations_uncached_v is security_invoker, so authenticated reading it gets permission denied on the derivation; it is a deliberate definer wrapper'
    when position('active_company_id' in pg_get_viewdef('public.seo_recommendations_uncached_v'::regclass, true)) = 0
      then 'CRITICAL: seo_recommendations_uncached_v lost its active_company_id() filter; a definer wrapper without it serves every company''s recommendations to anyone'
    else 'OK: SEO recommendations cache (20261208043000, 20261208050000)'
  end as seo_recommendations_cache_check;
