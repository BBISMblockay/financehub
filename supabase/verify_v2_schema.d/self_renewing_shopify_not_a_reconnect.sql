-- ── A Shopify login that renews itself is not a reconnect (20261228073000) ──
-- Catalogs only. The rule is written out in both views and the watch, and one
-- of them losing it brings back a daily false alert.
with d as (
  select pg_get_viewdef(c.oid) as def
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relname in ('silo_connection_expiry_v', 'silo_connection_expiry_all_v')
  union all
  select pg_get_functiondef(p.oid)
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'silo_connection_expiry_watch'
)
select 'Self-renewing Shopify logins are not reconnects' as check_name,
       case
         when (select count(*) from d where def like '%client_credentials%'
                                        and def like '%shopify_client_credentials%'
                                        and def like '%sync_enabled%') = 3
           then 'ok applied'
         else 'MISSING: 20261228073000 is owed, or a later create or replace dropped its rule'
       end as result;
