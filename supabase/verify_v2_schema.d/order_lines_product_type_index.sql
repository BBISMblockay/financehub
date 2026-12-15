-- ── Attribution product filter index (20261215190000) ──
-- Without it the Category filter reads the connection's whole line history
-- (6.8s measured) and the category list is a distinct over every line (8.4s).
-- The column ORDER is the check that matters: company, connection, type, then
-- order_id last, or neither read stays index-only.
select
  case
    when to_regclass('public.shopify_order_lines_co_conn_type_order_idx') is null
      then 'MISSING: shopify_order_lines_co_conn_type_order_idx (20261215190000 not applied)'
    when (select pg_get_indexdef(to_regclass('public.shopify_order_lines_co_conn_type_order_idx')))
         not like '%(company_entity_id, connection_id, product_type, order_id)'
      then 'BROKEN: shopify_order_lines_co_conn_type_order_idx no longer ends on order_id'
    else 'ok'
  end as shopify_order_lines_product_type_index;
