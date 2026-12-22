## 2026-12-22 — The daily rollups rebuild by day, not from scratch

Found while answering Blake's "data load issues": the instance's **disk IO
balance was 0%** — burst credits fully spent since 12-14 — with CPU at 99% and
512 MB of cache against an 18 GB database. The compute was moved up the same
evening (Small → Large), which took the Attribution day query from **1,624 ms to
10.4 ms**. This is the other half: not spending the new headroom again.

Every sync run (every two hours, plus every integration bootstrap) used to:

* `delete from silo_sales_day where true` and `delete from silo_orders_day where
  true`, then re-aggregate ALL of `sales_by_day` (1.6M rows, 3.0 GB) and ALL of
  `shopify_orders` joined to a FULL aggregation of `shopify_order_lines` (3.2M
  rows, 3.6 GB);
* `delete from silo_product_day where true` and re-insert 874,451 rows, ordered.

About 7 GB read and a gigabyte rewritten, to fold in one day of new orders — and
it evicted the cache every two hours, which is why nothing a page needed was ever
warm.

`20261222001500_incremental_silo_rollups.sql` keeps the same zero-argument
functions (`verify_v2_schema.sql`'s frozen base probes them by exact signature)
and rebuilds only the keys whose source moved, from a watermark per rollup.
`rebuild_silo_rollups_full()` is the repair path and runs weekly, which is what
catches a wholly deleted day or an order edited onto a different day.

Two further faults were caught in review, both of which would have left the PR
looking bounded while reading whole tables anyway: the orders read was filtered
*above* a `materialized` CTE (an optimisation fence, so all 1.1M orders were
still spooled first), and the "a retitled SKU forces a full copy" guard read
timestamps that the catalog stage restamps on every row of every sync — so the
product copy would never have run incrementally at all. The guard is now a
fingerprint of the titles themselves.

The suite caught the first draft: it keyed orders on "processed in the last 45
days" rather than on what changed, so a history backfill was invisible until the
weekly rebuild. **A bounded-by-age window answers "what is recent", not "what
changed".** The orders rollup now keys on `shopify_orders.synced_at`, and the
migration builds the index that column never had.
