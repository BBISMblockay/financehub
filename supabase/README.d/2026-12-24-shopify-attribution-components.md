## Shopify's gross, discounts and returns, for comparison (`20261224234500`)

- `shopify_attribution_components`: one row per store and store-local day, holding Shopify's own gross sales,
  discounts, returns and net per order, in cents. Discounts and returns are positive when they reduce sales. NULL is
  "Shopify did not give it", never zero. Written only by the nightly attribution run, after the day's net ledger has
  published; readable inside the company. **Not a sales source**: no figure or page reads it.
- `save_shopify_attribution_components()` (service role only) ties the figures to the publish they were read with
  (`ledger_extracted_at`). They are compared only while that publish is the current one, even if a newer one has the
  same total. A failed attempt writes only `attempted_at` and `unavailable_reason`, so earlier figures stay.
- `shopify_attribution_component_check(connection, start, end)` compares each metric on its own, by day and by order,
  as `match`, `differs` or `unavailable` with a reason. Up to 31 days, and an order is judged only when the range holds
  its whole life. An order's SILO returns are the refund rows `sales_by_day` carries for it, found by the row hash
  `buildRefundRow()` makes from the order id. It runs as the caller, so RLS applies.
