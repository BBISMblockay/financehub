-- ── Reconnecting a Shopify store clears its order-webhook stamp (20261230090000) ──
select 'Reconnecting a Shopify store registers its order webhooks again' as check_name,
       case
         when not exists (select 1 from pg_trigger t where t.tgname = 'shopify_connections_forget_webhooks'
                             and t.tgrelid = to_regclass('public.shopify_connections') and t.tgenabled = 'O')
           then 'MISSING: 20261230090000 is owed (a reconnect keeps the old stamp)'
         when not exists (select 1 from pg_trigger t where t.tgname = 'shopify_live_state_stale_stamp'
                             and t.tgrelid = to_regclass('public.shopify_live_state') and t.tgenabled = 'O')
           then 'MISSING: 20261230090000 is owed (a late stamp is accepted)'
         else 'ok applied'
       end as result;
