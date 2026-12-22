## 2026-12-22 — Marketing — Google Shopping spend at product grain, in one table with Meta's

Sammie asked for Google's product ids the day Meta's product spend shipped ("I think Google's is
the same as well with the product ids"). It is, and the mapping is cleaner — so rather than a second
table a day after the first, there is now ONE product-grain table with a `platform` column.

**Measured on a live account before any of this was written** (read-only probe, PRs #1902–#1905,
customer 7373491765, 30 days):

- $68,396 of $194,609 account spend (35%) carries a product: Shopping $41,636, Performance Max
  $23,015, Demand Gen $3,844. SEARCH's $93,424 returns nothing under the product segment and never
  will, so this can never replace the campaign-level KPI sync and the two are never added.
- `segments.product_item_id` is refused outright on the `campaign` resource
  (`PROHIBITED_SEGMENT_IN_SELECT_OR_WHERE_CLAUSE`), so it is a THIRD query against
  `shopping_performance_view` — exactly as Meta's product call is a third insights request.
- Google's item id is `shopify_<cc>_<productId>_<variantId>`. All 833 product ids parsed out of one
  account's 3,232 such ids matched `shopify_product_skus`: a 100% hit rate.
- 539 ids (4%, $2,729) are bare 15–20 digit numbers that match nothing. They are kept with both ids
  null and Google's own label. They are deliberately NOT matched on title: every sampled title
  exists in SILO under up to eleven product ids across as many shop domains, so a title fallback
  would charge one shop's spend to another shop's product.

**Schema** — `20261222000000_ad_product_performance.sql`: `ad_product_performance_daily`
(platform × campaign × product × day), `ad_product_performance_v`, `ad_product_spend(start, end,
limit)` returning one row per product with a `platform_spend` jsonb map. Yesterday's
`meta_product_performance_daily` rows are copied across with `platform='meta_ads'` before the table
is dropped, in the same transaction, and `meta_product_performance_v` is recreated over the shared
table so its columns and readers are unchanged. `meta_product_spend()` is gone; its one caller moved.

**Sync** — `fetchGoogleProductLevelRows` and `parseGoogleProductItemId` in
`scripts/lib/ad-platforms-sync-core.mjs`, written fail-soft into the `google_ads` branch of
`runConnectionSync` after the KPI upsert, so a refused product query can never cost an account its
spend. Meta's writer and Google's now share one `writeAdProductRows()`. Re-copied verbatim to the
edge-function pin.

**UI** — the Products tab of `/v2/marketing-overview.html` renders one column per platform that
actually spent in the window, ordered by spend, plus a total; a platform that did not advertise a
product shows an em dash, never $0. Each platform's claimed revenue stands on its own and is never
summed, because two platforms credit the same order. The drill-down names which platform bought
each campaign.
