## The SILO daily rollups are incremental — 20261222001500

`refresh_silo_daily_rollups()` and `refresh_silo_product_day()` keep their
ZERO-ARGUMENT signatures on purpose: the frozen `verify_v2_schema.sql` probes
them with `to_regprocedure('public.refresh_silo_daily_rollups()')`, which matches
an argument list exactly, so adding even `p_full boolean default false` makes
that probe return null and turns the daily drift check red for ever.

How each rollup decides what to rebuild:

| Rollup | Keyed on | Grain re-aggregated |
|---|---|---|
| `silo_sales_day` | `sales_by_day.synced_at` | (company, location, day) |
| `silo_product_day` | `sales_by_day.synced_at` | (company, day) |
| `silo_orders_day` | `shopify_orders.synced_at` | (company, day), every order on it |

Three rules that are not obvious and are each pinned by a test:

1. **Re-read the last six hours on every run.** Not fifteen minutes: `synced_at`
   is not commit time — the Shopify sync stamps every row of a run with one
   timestamp taken when the run STARTED, and a run takes up to 75 minutes, so a
   row can commit well over an hour after the moment it is stamped with.
   The watermark is the time taken
   The watermark is the time taken BEFORE the read, never `max(synced_at)` of
   what was read; a row committing just after the read would otherwise be
   skipped for ever.
2. **A company with no rollup rows has never been built, whatever the watermark
   says** — and the test is PER COMPANY, because the realistic repair in a
   multi-tenant database is to delete one company's rows and let the next sync
   rebuild them. A global `not exists` sees the other twenty companies' rows,
   trusts the watermark, and leaves that company partial for a week.
3. **A touched DAY is re-aggregated whole**, not just the rows that changed: the
   stored row is the day's total.
4. **Every read is DRIVEN from the touched keys**, through
   `sales_by_day_company_day_idx`, `shopify_orders_co_processed_idx` and
   `sales_by_product_title_daily_mv_day_idx`. An `exists (... is not distinct
   from ...)` is neither an index qual nor a join key, so a filter written that
   way leaves no plan that can reach the table by key and every run scans it
   whole. Only `location_tag` is nullable, and its null-safe test is applied
   after the index has cut the rows to one company-day.
5. **One rebuild at a time**, on `pg_advisory_xact_lock`. The orchestrator and an
   integration bootstrap can run together, and two runs sharing a day would each
   delete under their own snapshot and then both insert, failing one on the
   rollup's unique key.

**A retitled SKU moves every day, not just recent ones.** The matview groups on
a title resolved through `products_master` and `shopify_product_skus`, and
`apply_canonical_product_titles()` runs on every sync immediately before the
refresh — so one renamed product rewrites that product's rows across all of
history. `refresh_silo_product_day()` therefore falls back to a full copy when the titles
move — but it asks that question with a **fingerprint, not a timestamp**. The
first version read `products_master.updated_at` and
`shopify_product_skus.last_seen_at`; the catalog stage of the same sync upserts
every row of both with `now`, so that guard was true on every run and the
function never ran incrementally at all. Measured 2026-12-22: 10,081 of 30,081
`products_master` rows restamped within six hours, with no title changed. The
hash is over ~105k short rows and is exact — true when a title changed, false
when a row was touched.

**The orders read is DRIVEN from the touched days**, through
`shopify_orders_co_processed_idx`, with a ±1 day bracket because the key is a
company-local date and the index is on a UTC timestamp. The first version put the
date expression in a `materialized` CTE and tested the touched set above it —
`materialized` is an optimisation fence, so every run still read and spooled all
1.1M orders before anything was filtered.

What the increment cannot see, and what covers it: a day whose source rows are
all deleted (nothing left to read), and an order whose `shopify_processed_at` was
edited onto another day (the day it left is not in the touched set). Both are
repaired by `rebuild_silo_rollups_full()`, which clears the watermarks and does
what these functions used to do every two hours — scheduled WEEKLY as
`silo_rollups_full_rebuild`. Run it by hand after any history backfill.

**The trap the suite caught.** The first draft avoided indexing
`shopify_orders.synced_at` by keying orders on "processed in the last 45 days"
instead. That is a different question: a backfill, or any sync importing an older
order, moves a day outside the window, and the rollup ignored it until the weekly
rebuild. The index is built by the migration — one scan of a 970 MB table, once.
