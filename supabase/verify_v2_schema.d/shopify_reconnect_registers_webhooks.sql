-- 20261230090000: connecting a Shopify store clears its order-webhook stamp.
select 'Reconnecting a Shopify store registers its order webhooks again' as check_name,
       case
         when to_regprocedure('public.shopify_start_first_import(uuid,uuid)') is null
           then 'MISSING: 20261229230000 is owed'
         when (select prosrc from pg_proc where oid = to_regprocedure('public.shopify_start_first_import(uuid,uuid)'))
              !~ 'set webhooks_registered_at = null'
           then 'MISSING: 20261230090000 is owed, or a later create or replace dropped it'
         else 'ok applied'
       end as result;
