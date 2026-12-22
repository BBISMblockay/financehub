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
   row can commit well over an hour after the moment it is stamped with. The watermark is the time taken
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

**A retitled SKU moves every day, not just recent ones.** The matview groups on
a title resolved through `products_master` and `shopify_product_skus`, and
`apply_canonical_product_titles()` runs on every sync immediately before the
refresh — so one renamed product rewrites that product's rows across all of
history. `refresh_silo_product_day()` therefore checks those two change markers
and falls back to a full copy when either moved; without it, Top Products shows
the new title for recent days and the old one for older days.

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
