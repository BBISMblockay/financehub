-- ── Attribution product filter index (20261215190000, 20261215220000) ──
-- Without it the Category filter reads the connection's whole line history
-- (6.8s measured) and the category list is a distinct over every line (8.4s).
-- Two things are checked, and both have been broken by a change before:
--   * the KEY column order -- company, connection, type, then order_id last, or
--     neither read stays index-only;
--   * `title` carried as an INCLUDE column -- without it the title has to be
--     checked against the table once per order the category left (16,272 probes
--     and 8.7s measured on the largest store).
-- 20261215220000 replaced ..._type_order_idx with ..._type_order_title_idx.
select
  case
    when to_regclass('public.shopify_order_lines_co_conn_type_order_title_idx') is null
      then 'MISSING: shopify_order_lines_co_conn_type_order_title_idx (20261215220000 not applied)'
    when (select pg_get_indexdef(to_regclass('public.shopify_order_lines_co_conn_type_order_title_idx')))
         not like '%(company_entity_id, connection_id, product_type, order_id) INCLUDE (title)'
      then 'BROKEN: shopify_order_lines_co_conn_type_order_title_idx is not (company, connection, type, order_id) INCLUDE (title)'
    when to_regclass('public.shopify_order_lines_co_conn_type_order_idx') is not null
      then 'BROKEN: the superseded shopify_order_lines_co_conn_type_order_idx is still present (20261215220000 drops it)'
    else 'ok'
  end as shopify_order_lines_product_type_index;
