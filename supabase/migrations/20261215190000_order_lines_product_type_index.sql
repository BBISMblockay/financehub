-- Attribution's product filter: read a CATEGORY from the lines side (20261215190000).
--
-- Blake, 2026-12-15, with a screenshot of the Attribution page: "lots of this" --
-- "canceling statement due to statement timeout -- showing the full period", on
-- Category = T-Shirt over 30 days.
--
-- Two faults, measured on production the same day against Baseballism's largest
-- store (2,531,023 order lines, 69,754 orders in the chosen month):
--
--  1. The filter could not match. The Category control was filled from
--     products_master (132 types, which says "T-Shirt"); the lines it filters
--     say "T-Shirts" on all 345,549 of them. 46 of the catalogue's types appear
--     on no line at all. The page now fills that control from the ORDER LINES.
--  2. Finding out cost 2.5s warm and over the 8s statement timeout cold,
--     because the match probed shopify_order_lines once per order in the range.
--
-- Both want the same index. With it, "which orders ever bought this type" is an
-- INDEX-ONLY SCAN (cost 235,882 -> 23,329 on that store; the read it replaces
-- measured 6,852ms), and the control's own list is a LOOSE INDEX SCAN -- one
-- probe per distinct type, 91 of them -- instead of a distinct over 2.6M rows
-- (8.4s, measured 2026-12-11).
--
-- order_id is the last column so both reads stay index-only: the category scan
-- never visits the heap, and the type walk needs no row either.
--
-- Index only. No table, no policy, no grant, nothing to roll back.

create index if not exists shopify_order_lines_co_conn_type_order_idx
  on public.shopify_order_lines (company_entity_id, connection_id, product_type, order_id);
