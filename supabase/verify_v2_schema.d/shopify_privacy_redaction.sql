-- ── Shopify privacy requests erase every copy (20261230220000) ──
-- Catalogs only, so this still parses between the merge and the apply.
select 'Shopify privacy requests erase every copy' as check_name,
       case
         when to_regprocedure('public.shopify_redact_customer(text,text,text,text[])') is null
           or to_regprocedure('public.shopify_redact_shop_step(text,integer,uuid)') is null
           or to_regprocedure('public.shopify_close_uninstalled(text,text,timestamptz)') is null
           or to_regprocedure('public.shopify_app_uninstalled(text,timestamptz)') is null
           or to_regclass('public.shopify_orders_shop_customer_idx') is null
           then 'MISSING: 20261230220000 is owed; the privacy webhook answers 500 without it'
         when exists (
           select 1 from pg_proc p cross join (values ('anon'), ('authenticated')) r(role)
            where p.pronamespace = 'public'::regnamespace
              and p.proname in ('shopify_redact_customer', 'shopify_redact_shop_step', 'shopify_close_uninstalled', 'shopify_app_uninstalled',
                                'shopify_settle_redacted_customers', 'shopify_drop_customer_prospects')
              and has_function_privilege(r.role, p.oid, 'execute'))
           then 'CRITICAL: a client role can erase a store''s customers'
         when not exists (select 1 from pg_trigger where tgrelid = to_regclass('public.shopify_connections')
                            and tgname = 'shopify_connections_authorized' and tgenabled <> 'D')
           then 'BROKEN: a reinstalled store is no longer told apart from the install it replaced'
         else 'ok applied'
       end as result;
