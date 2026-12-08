-- ── SEO recommendations served from a cache (20261208043000) ──────────────
-- The cache is a plain table with its own policy, so the ways it could go
-- wrong are the ordinary ones: the table or its policy missing (the Studio
-- then shows an empty queue, not an error), a client able to WRITE its own
-- recommendations, or the refresh function gaining a company argument -- it
-- derives the company from active_company_id() precisely so that no caller
-- can name someone else's.
select
  case
    when to_regclass('public.seo_recommendations_cache') is null
      then 'MISSING: seo_recommendations_cache (20261208043000 not applied)'
    when to_regclass('public.seo_recommendations_live_v') is null
      then 'MISSING: seo_recommendations_live_v (the live derivation the refresh reads)'
    when to_regprocedure('public.refresh_seo_recommendations_cache(boolean)') is null
      then 'MISSING: refresh_seo_recommendations_cache'
    when to_regprocedure('public.seo_recommendations_source_stamp()') is null
      then 'MISSING: seo_recommendations_source_stamp'
    when not exists (select 1 from pg_policy p
                      where p.polrelid = 'public.seo_recommendations_cache'::regclass
                        and p.polname = 'seo_recommendations_cache_select_company')
      then 'MISSING: seo_recommendations_cache_select_company policy'
    when exists (select 1 from pg_policy p
                  where p.polrelid = 'public.seo_recommendations_cache'::regclass
                    and p.polcmd <> 'r')
      then 'CRITICAL: seo_recommendations_cache has a write policy; only the refresh function writes it'
    when has_table_privilege('authenticated', 'public.seo_recommendations_cache', 'insert')
      or has_table_privilege('authenticated', 'public.seo_recommendations_cache', 'update')
      or has_table_privilege('authenticated', 'public.seo_recommendations_cache', 'delete')
      then 'CRITICAL: authenticated can write seo_recommendations_cache'
    when has_table_privilege('anon', 'public.seo_recommendations_cache', 'select')
      then 'CRITICAL: anon can read seo_recommendations_cache'
    when exists (select 1 from pg_proc pr
                  where pr.oid = to_regprocedure('public.refresh_seo_recommendations_cache(boolean)')
                    and pr.proargtypes::text like '%2950%')
      then 'CRITICAL: refresh_seo_recommendations_cache takes a uuid; the company must come from active_company_id()'
    when not exists (select 1 from pg_class c
                      where c.oid = 'public.seo_recommendations_v'::regclass
                        and 'security_invoker=true' = any (c.reloptions))
      then 'CRITICAL: seo_recommendations_v is not security_invoker; the cache policy would not apply'
    else 'OK: SEO recommendations cache (20261208043000)'
  end as seo_recommendations_cache_check;
