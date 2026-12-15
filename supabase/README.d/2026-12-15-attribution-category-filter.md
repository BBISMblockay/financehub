## Attribution product filter — `shopify_order_lines_co_conn_type_order_idx` (20261215190000)

`(company_entity_id, connection_id, product_type, order_id)`. Two reads depend on it, both
index-only, both on the Attribution page's product scope
(`v2/silo-attribution-product-scope.js`):

- the Category control's list, as a loose index scan over the distinct types a store's own
  order lines hold — never `products_master`, whose wording disagrees with the lines;
- a category match, read from the lines side and narrowed by the period, rather than one
  probe per order in the range.

A title match does not use it: `ilike '%…%'` has no btree to drive, so that path stays
period-first and keeps its range-size gate.
