## Shopify's gross, discounts and returns, for comparison (`20261224234500`)

- `shopify_attribution_components`: one row per store and store-local day, holding Shopify's own gross sales,
  discounts, returns and net per order, in cents. Discounts and returns are positive when they reduce sales. NULL is
  "Shopify did not give it", never zero. Written only by the nightly attribution run, after the day's net ledger has
  published; readable inside the company. **Not a sales source**: no figure or page reads it.
- A failed attempt writes only `attempted_at` and `unavailable_reason`, so earlier figures stay.
- `shopify_attribution_component_check(connection, start, end)` compares each metric on its own, by day and by order,
  as `match`, `differs` or `unavailable` with a reason. Up to 31 days, and an order is judged only when the range holds
  its whole life. It runs as the caller, so RLS applies.
