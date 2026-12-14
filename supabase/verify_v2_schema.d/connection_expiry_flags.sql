-- ── Reconnect flags before a grant dies (20261214220000) ──
-- The two expiry views, the daily watch and its cron entry. Catalogs only: a
-- plain reference to a table resolves at PLAN time, which would abort the whole
-- file between a merge and its apply.
with v as (
  select c.relname, c.reloptions::text as opts, pg_get_viewdef(c.oid) as def
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relname in ('silo_connection_expiry_v', 'silo_connection_expiry_all_v')
), f as (
  select p.proname, pg_get_functiondef(p.oid) as def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'silo_connection_expiry_watch'
)
select 'Reconnect flags before a grant dies' as check_name,
       case
         when (select count(*) from v) < 2 or not exists (select 1 from f)
           then 'not applied: 20261214220000 is owed'
         -- The workspace view is a definer wrapper, so its own company filter
         -- IS the tenant boundary. Without it the view answers for everyone.
         when not exists (
           select 1 from v
            where relname = 'silo_connection_expiry_v'
              and def like '%active_company_id()%')
           then 'CRITICAL: silo_connection_expiry_v lost its active_company_id() filter'
         when exists (
           select 1 from v
            where relname = 'silo_connection_expiry_v'
              and coalesce(opts, '') like '%security_invoker=true%')
           then 'CRITICAL: silo_connection_expiry_v is invoker now -- it reads token columns'
         -- The cross-tenant view is gated by that predicate and nothing else.
         when not exists (
           select 1 from v
            where relname = 'silo_connection_expiry_all_v'
              and def like '%is_platform_admin()%')
           then 'CRITICAL: silo_connection_expiry_all_v lost its is_platform_admin() gate'
         -- A token value must never leave either view.
         when exists (
           select 1 from v
            where def ~* '(access_token|refresh_token|auth_token)[^_]*$'
              and def !~* 'refresh_token is null')
           then 'CRITICAL: an expiry view selects a token value'
         when exists (select 1 from f where def not like '%conn_expiry:%')
           then 'CRITICAL: the watch lost its per-threshold event key -- it will bell every day'
         -- Without the end date in the key, a RENEWED connection reuses the old
         -- grant's keys and its warnings are swallowed.
         when exists (select 1 from f where def not like '%reconnect_at at time zone%')
           then 'CRITICAL: the event key no longer carries the grant''s end date -- a renewed connection is never warned again'
         when has_function_privilege('anon', 'public.silo_connection_expiry_watch()', 'execute')
           then 'CRITICAL: anon can run the expiry watch'
         when not exists (
           select 1 from public.silo_cron_jobs where job_key = 'connection_expiry_watch' and is_active)
           then 'CRITICAL: the connection_expiry_watch cron job is gone'
         else 'ok applied'
       end as result;
