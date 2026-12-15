## shopify_order_lines_co_conn_type_order_title_idx (20261215220000)

`(company_entity_id, connection_id, product_type, order_id) INCLUDE (title)`, replacing
`shopify_order_lines_co_conn_type_order_idx`. The key columns and their order are unchanged, so
the Attribution category list (a loose index scan) and the category-only match keep their plans.
`title` rides along so that a category **plus** a title is answered in that one index-only scan
instead of going back to the table once per order the category left (16,272 probes and 8,704 ms
measured on the largest store). Nothing searches `title` by range, which is why it is an INCLUDE
column rather than a key.
