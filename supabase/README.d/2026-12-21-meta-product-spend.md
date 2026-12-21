## Meta product-grain spend (20261221030000)

- `meta_product_performance_daily`: one row per campaign × product × day, written by the nightly ad sync.
  `product_ref` is Meta's `product_id` verbatim (`"<shopify variant id>, <title>"`); `product_variant_id`
  is the numeric half when there is one, null for a collection ad's tile card. `row_hash` is keyed on
  `product_ref`, not the parsed id, or two tile cards in one campaign on one day would collapse into one.
- `meta_product_performance_v`: `security_invoker`, joins `shopify_product_skus` by variant id through a
  LATERAL — a duplicated catalogue row would otherwise multiply the spend on every product it touched.
- `meta_product_spend(p_start, p_end, p_limit)`: SECURITY INVOKER. Ranks products by spend and joins
  `sales_by_day` over the SAME window, which is why it is a function and not a view. Rows Meta could not
  tie to a product keep their spend under their own key rather than disappearing.
- Reading: never report spend per variant. Meta charges a catalog ad to whichever size it rendered.
