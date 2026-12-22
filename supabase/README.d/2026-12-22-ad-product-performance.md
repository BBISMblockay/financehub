## `ad_product_performance_daily` — ad spend at product grain, every platform (20261222000000)

One row per platform × campaign × product × day, written by the nightly ad-platforms sync (service
role) and read-only to clients, scoped by RLS to the active company.

- `platform` ('meta_ads', 'google_ads', …) is the reason this table replaced
  `meta_product_performance_daily` one day after that shipped: a new platform is a fetcher plus a
  value here, never another copy of this shape.
- `product_ref` is the platform's own product id, verbatim, and is what `row_hash` keys on.
  `product_id` / `product_variant_id` are the Shopify ids parsed out of it, never guessed:
  Google's `shopify_<cc>_<pid>_<vid>` supplies both, Meta's `"<variant id>, <title>"` only the
  variant, and an unmatched feed item neither.
- `ad_product_performance_v` joins the catalogue in ONE de-duplicated pass (`DISTINCT ON`),
  hash-joined. Not a lateral and not a lookup per id: `shopify_product_skus` has no index reaching
  either Shopify id without `shop_domain`, so a per-row probe walks every shop — measured at 865 ms
  cold for ten product ids, which is how three probe runs died on the 8s timeout.
- `meta_product_performance_v` survives as a view over this table, same columns, for anything still
  reading Meta's name.
- `ad_product_spend(p_start, p_end, p_limit)` ranks products for a window with SILO's own
  `sales_by_day` beside them, returning `platform_spend` / `platform_claimed` as jsonb maps so a new
  platform needs no migration and no page change. SECURITY INVOKER; `anon` is revoked explicitly,
  because `revoke … from public` does not reach it.

**Never report spend per variant.** Both platforms charge a feed ad's spend to whichever variant
rendered — 89% of one product's Meta spend landed on a single size. The variant id is a join key;
everything a person reads rolls to the product.
