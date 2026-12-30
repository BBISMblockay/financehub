-- ── Connecting a Shopify store starts its first import (20261229230000) ──
-- Catalogs only, so this still parses between the merge and the apply.
select 'Connecting a Shopify store starts its import' as check_name,
       case
         when to_regprocedure('public.shopify_start_first_import(uuid,uuid)') is null
           or to_regprocedure('public.shopify_try_first_import(uuid,uuid)') is null
           or not exists (select 1 from pg_attribute
                           where attrelid = to_regclass('public.shopify_connections')
                             and attname = 'reopened_at' and not attisdropped)
           then 'MISSING: 20261229230000 is owed'
         when has_function_privilege('authenticated', to_regprocedure('public.shopify_start_first_import(uuid,uuid)'), 'execute')
           or has_function_privilege('anon', to_regprocedure('public.shopify_start_first_import(uuid,uuid)'), 'execute')
           or has_function_privilege('authenticated', to_regprocedure('public.shopify_try_first_import(uuid,uuid)'), 'execute')
           or has_function_privilege('anon', to_regprocedure('public.shopify_try_first_import(uuid,uuid)'), 'execute')
           then 'CRITICAL: a client role can execute shopify_start_first_import()'
         when not exists (select 1 from pg_trigger where tgrelid = to_regclass('public.shopify_connections')
                            and tgname = 'shopify_connections_reopened' and tgenabled <> 'D')
           then 'BROKEN: a reconnected store no longer records when it was reopened'
         when (select count(*) from regexp_matches(
                 (select prosrc from pg_proc where oid = to_regprocedure('public.shopify_claim_pending_install(text,uuid,uuid)')),
                 'shopify_try_first_import', 'g')) < 2
           then 'BROKEN: a later create or replace of shopify_claim_pending_install() stopped starting the import'
         else 'ok applied'
       end as result;
