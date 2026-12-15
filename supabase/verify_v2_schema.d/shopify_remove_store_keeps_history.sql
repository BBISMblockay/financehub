-- ── Removing a Shopify store is not refused by its own data (20261215020000) ──
-- Four tables point at shopify_connections. Each must let go of it instead of
-- blocking or cascading the delete, AND carry an index on connection_id --
-- without one the delete scans 2.7 GB and dies on the statement timeout,
-- whatever the delete rule says. Reads catalogs only: a plain table reference
-- resolves at PLAN time and would abort this file between a merge and its
-- apply. confdeltype: 'n' = set null, 'a' = no action, 'c' = cascade.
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
    when (select count(*) from pg_index i
           join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
          where i.indisvalid
            and i.indrelid in (to_regclass('public.shopify_orders'),
                               to_regclass('public.shopify_order_lines'),
                               to_regclass('public.shopify_draft_orders'),
                               to_regclass('public.shopify_payouts'))
            and a.attname = 'connection_id') < 4
      then 'BROKEN: a Shopify import table has no index on connection_id (20261215020000) -- '
           || 'Remove scans the whole table and dies on the statement timeout'
    else 'ok'
  end as shopify_remove_store_keeps_history;
