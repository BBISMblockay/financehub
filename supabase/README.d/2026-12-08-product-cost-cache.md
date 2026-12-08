## `product_cost_cache` / `product_cost_cache_state` (20261208100000)

The resolved cost of record per (company, sku), stored instead of derived on
every read. `v_product_cost` is unchanged in name, columns and order; it serves
the cache while that company's copy is current and falls back to
`v_product_cost_live` — the old definition under a new name — while it is not.
Exactly one arm can match, so no row is served twice and none is dropped; a
connection with no active company (service role, SILO MCP) matches neither and
reads the live derivation for every company, as this name did before.

What makes it stale is a **write**, not the clock: a statement-level trigger on
`po_lines`, `po_costing_lines`, `shopify_product_skus`, `products_master`,
`product_price_ref`, `company_settings` and `product_cost_decisions` sets
`stale`. Statement level is
deliberate — a catalog sync writes tens of thousands of rows in one statement —
and because a statement trigger cannot see which rows changed it marks every
company, which costs one extra rebuild and can never serve a changed cost as
current. A fingerprint was measured and rejected: over those sources it costs
810 ms, as much as the resolution it would be guarding.

The flag is protected by a row lock. The trigger writes every state row
unconditionally and `product_cost_cache_write()` takes that row `for update`
BEFORE it reads any source, so a rebuild overlapping an uncommitted sync either
waits for it or is re-marked stale after it commits — never commits pre-sync
costs as current. Either half alone is the bug, and both are shape-checked by
the suite, because a single connection cannot reproduce the race. The cost is
contention: a transaction writing a source holds one state row per company until
it commits (the one long window is `refresh_product_price_ref()` at 09:40 UTC).

A person's pick is a source like the rest: a stale cache resolves it through the
live arm, so the person sees the cost they chose on their next read without a
forced rebuild inside their click, and without a row trigger that would rebuild
once per row when a company is deleted or a backfill writes in bulk.

Both arms of `v_product_cost` name the reader's company, so a reader's row set
does not change with cache freshness (`po_lines`' select policy is
`using (true)`, so the live path alone is visible across tenants). The view is
also granted explicitly: recreating it under a name whose ACL went with the
rename makes a NEW relation, which would otherwise fall back to Supabase's
defaults and hand `anon` the cost of record.

Every company gets a `product_cost_cache_state` row up front, and a statement
trigger on `entities` keeps that true: a company without one has no row for the
protocol to lock, so its very first rebuild could clear the flag over its very
first sync. The trigger takes the rows in company order, because the sweep walks
companies in that order — otherwise the two deadlock.

`product_cost_cache_warm_all()` warns and returns a count when SOME companies
fail, because the sweep is one transaction and raising would roll back every
company it had just built. It raises when it built nothing at all, since there
is nothing to lose then and the cron watchdog only sees that the job ran.

The migration does not warm the cache: it holds the trigger DDL locks on all
seven source tables, so a sweep inside it would block every tenant's writes to
those tables for its duration, at whatever hour a merge auto-applies. The 09:50
job and the page's own door build it.

`v_product_cost` returns the active company's rows and nothing else, whichever
arm answers; with no active company it is empty. Read `v_product_cost_live` and
name the company to measure or to read across tenants. The two cache tables are
hidden in `silo_chat_schema_catalog`, which is also the Developer API and SILO
MCP allowlist.

Writers: `refresh_product_cost_cache()` (authenticated; no company argument, so
a reader can only ever rebuild its own company, and only when the flag says it
is stale), `product_cost_cache_write(company, force)` and
`product_cost_cache_warm_all()` (service role only). The nightly job
`product_cost_cache_refresh` runs at `50 9 * * *`, ten minutes after
`product_price_ref_refresh`, because the ticket price is one of the inputs.
