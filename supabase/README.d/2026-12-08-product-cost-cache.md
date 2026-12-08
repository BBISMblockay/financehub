## `product_cost_cache` / `product_cost_cache_state` (20261208090000)

The resolved cost of record per (company, sku), stored instead of derived on
every read. `v_product_cost` is unchanged in name, columns and order; it serves
the cache while that company's copy is current and falls back to
`v_product_cost_live` — the old definition under a new name — while it is not.
Exactly one arm can match, so no row is served twice and none is dropped; a
connection with no active company (service role, SILO MCP) matches neither and
reads the live derivation for every company, as this name did before.

What makes it stale is a **write**, not the clock: a statement-level trigger on
`po_lines`, `po_costing_lines`, `shopify_product_skus`, `products_master`,
`product_price_ref` and `company_settings` sets `stale`. Statement level is
deliberate — a catalog sync writes tens of thousands of rows in one statement —
and because a statement trigger cannot see which rows changed it marks every
company, which costs one extra rebuild and can never serve a changed cost as
current. A fingerprint was measured and rejected: over those six sources it
costs 810 ms, as much as the resolution it would be guarding.

`product_cost_decisions` is deliberately NOT in that list. It has a row-level
trigger that rebuilds that company immediately, and it cannot have both:
PostgreSQL fires row triggers before statement-level AFTER triggers, so a
statement trigger there would mark the cache stale again right after the
rebuild cleared it.

Writers: `refresh_product_cost_cache()` (authenticated; no company argument, so
a reader can only ever rebuild its own company, and only when the flag says it
is stale), `product_cost_cache_write(company, force)` and
`product_cost_cache_warm_all()` (service role only). The nightly job
`product_cost_cache_refresh` runs at `50 9 * * *`, ten minutes after
`product_price_ref_refresh`, because the ticket price is one of the inputs.
