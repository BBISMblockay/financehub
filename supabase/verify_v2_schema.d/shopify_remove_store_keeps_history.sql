-- ── Removing a Shopify store is not refused by its own data (20261215020000) ──
-- Four tables point at shopify_connections and must let go of it instead of
-- blocking the delete. Reads catalogs only: a plain table reference resolves
-- at PLAN time and would abort this file between a merge and its apply.
-- confdeltype: 'n' = set null, 'a' = no action, 'c' = cascade.
select
  case
    when to_regclass('public.shopify_connections') is null
      then 'MISSING: shopify_connections'
    when exists (
      select 1 from pg_constraint k
       where k.confrelid = to_regclass('public.shopify_connections')
         and k.conrelid in (to_regclass('public.shopify_orders'),
                            to_regclass('public.shopify_order_lines'),
                            to_regclass('public.shopify_draft_orders'),
                            to_regclass('public.shopify_payouts'))
         and k.confdeltype <> 'n')
      then 'BROKEN: a Shopify import table still blocks or cascades the delete of its connection '
           || '(20261215020000) -- Remove either fails or destroys imported sales'
    when (select count(*) from pg_constraint k
           where k.confrelid = to_regclass('public.shopify_connections')
             and k.conrelid in (to_regclass('public.shopify_orders'),
                                to_regclass('public.shopify_order_lines'),
                                to_regclass('public.shopify_draft_orders'),
                                to_regclass('public.shopify_payouts'))) < 4
      then 'BROKEN: a Shopify import table lost its connection_id foreign key'
    else 'ok'
  end as shopify_remove_store_keeps_history;
