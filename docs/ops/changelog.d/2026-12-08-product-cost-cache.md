## 2026-12-08 — Product Margin reads a stored cost of record

`/v2/product-margin.html` cost about 2.7 s warm and 5.8 s cold against the 8 s
`authenticated` statement timeout, and roughly three quarters of each of its two
slow reads was the same work: resolving the cost of record for every SKU
(`v_product_cost`, ~980 ms for 8,349 SKUs on the biggest tenant), done twice per
load. The sales side was never the cost — the same 30-day aggregate over
`sales_by_day` is 53 ms.

Migration `20261208120000_product_cost_cache.sql`:

- `product_cost_cache` holds the resolved row per (company, sku) — the same 28
  columns `v_product_cost` returns, in the same order — and
  `product_cost_cache_state` says whether one company's copy is current. Both
  are select-only for `authenticated` and scoped by RLS.
- The live derivation keeps its exact text under the name
  `v_product_cost_live` (a rename, not a rewrite, so a cached cost cannot drift
  from the cost that has been running). `v_product_cost` keeps its name,
  columns and order, and serves the cache while that company's copy is current,
  falling back to the live derivation while it is not.
- **Currency is a flag, not a fingerprint.** The two caches shipped earlier the
  same day compare a fingerprint of their sources; measured here, the cheapest
  honest fingerprint over the sources costs **810 ms** — as much as the thing it
  would guard. So a statement-level trigger on each source (`po_lines`,
  `po_costing_lines`, `shopify_product_skus`, `products_master`,
  `product_price_ref`, `company_settings`, `product_cost_decisions`) marks the
  cache stale and does nothing else. Statement level because a catalog sync
  writes 64,926 rows for one tenant and must not pay per row; it marks every
  company, because a statement trigger cannot see which rows changed.
- **The flag is protected by a row lock, not by hope.** The trigger writes every
  state row unconditionally, and the rebuild takes that row `for update` before
  it reads a single source — so a rebuild that overlaps an uncommitted sync
  either waits for it or is marked stale again after it commits, instead of
  committing pre-sync costs as current. The cost is contention: a transaction
  writing a source holds one row per company until it commits.
- A person's pick is one of those sources, so a stale cache serves it through
  the live arm on their very next read — no forced rebuild inside the click, and
  no row trigger rebuilding once per row when a company is deleted.
- `refresh_product_cost_cache()` is the browser's door and takes no company
  argument; `product_cost_cache_write(company, force)` and
  `product_cost_cache_warm_all()` are service-role only.
  `silo_cron_define('product_cost_cache_refresh', …, '50 9 * * *', …)` runs the
  sweep ten minutes after the nightly ticket-price refresh it reads. The
  migration does **not** warm the cache itself: it holds the trigger DDL locks
  on all seven source tables, and auto-apply runs at whatever hour a merge
  lands, so warming there would block every tenant's writes to those tables for
  the length of the sweep. The first load of each workspace takes the live path,
  exactly as it does today.
- `v_product_cost` now returns the **active company's** rows and nothing else,
  whichever arm answers, with no exemption for a caller that has no active
  company. A connection that means to read every company — the service role, a
  measurement — reads `v_product_cost_live` and names the company itself.

`/v2/product-margin.html` fires `refresh_product_cost_cache` without awaiting
it, so the load that finds the cache stale is no slower than today and the next
one is fast.

Tests: `scripts/tests/product-cost-cache-database.test.mjs` — 51 checks on real
PostgreSQL, 27 mutations, applying `20261206050000` → `20261207183000` →
`20261208120000` verbatim and then the new file twice; plus `nowarm` on
`v2/tests/browser/product-margin.test.js`.
