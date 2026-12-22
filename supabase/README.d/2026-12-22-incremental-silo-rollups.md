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

1. **Re-read the last 15 minutes on every run.** The watermark is the time taken
   BEFORE the read, never `max(synced_at)` of what was read; a row committing
   just after the read would otherwise be skipped for ever. The overlap costs
   nothing, because those are the keys the next run would touch anyway.
2. **An empty target is never built, whatever the watermark says.** Somebody
   truncates a rollup to force a rebuild, the watermark survives, and every later
   run folds yesterday into an empty table. The guard is a `not exists` per
   rollup.
3. **A touched DAY is re-aggregated whole**, not just the rows that changed: the
   stored row is the day's total.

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
