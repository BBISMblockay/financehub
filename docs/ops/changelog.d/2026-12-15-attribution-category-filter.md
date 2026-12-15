## 2026-12-15 — Attribution: the Category filter matches, and stops timing out

Blake: *"lots of this"*, with `canceling statement due to statement timeout — showing
the full period` on Category = T-Shirt over 30 days.

The filter could never have matched. The Category control was filled from
`products_master` — which says **T-Shirt** — while the `shopify_order_lines` rows it
filters say **T-Shirts** on all 345,549 of them; 46 of that store's 132 catalogue types
appear on no order line at all. Finding that out cost 2.5s warm and over the 8s statement
timeout cold, because the match probed the lines once per order in the range (69,754 of
them).

- The Category list now comes from the order lines themselves, per store, as a loose index
  scan (one probe per distinct type, 91 on that store) instead of a distinct over 2.6M rows.
- A category match reads the lines side first through the new index and narrows by the
  period, so the length of the date range no longer decides whether it finishes.
- A title match is unchanged: `ilike` has no index to drive, so it stays period-first with
  the range-size gate.
- New index `shopify_order_lines_co_conn_type_order_idx` (migration 20261215190000).
