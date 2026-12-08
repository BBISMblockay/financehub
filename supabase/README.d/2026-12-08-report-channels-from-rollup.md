## Report channel slicer served from the daily rollup (20261208060000)

`silo_report_channels_v` reads `silo_orders_day_v` — the rollup from
`20261204214500` — instead of 90 days of `shopify_orders`. Same name, same
columns, same order, same `security_invoker` and grants, same 90-day bound, and
proved to return the same rows for every company that has orders.

It was **8,426 ms to return twelve rows** on production for the biggest tenant,
against the 8 s an `authenticated` statement gets, because 121,324 order rows had
to be reached for one column. An index does not fix that: `shopify_orders`' pages
are almost never all-visible (the sync upserts constantly), so an index-only scan
still fetched 119,046 of 121,324 rows from the heap. 89 ms first run, 4 ms warm.

Two rules for anyone editing it:

- The window is the company's own **calendar day**, the grain the rollup is kept
  at, not an instant 90×24 h back. Sales by Channel is cut the same way.
- The live tail's bound inside `silo_orders_day_v` is a **scalar subquery** over
  the reader's own company. That is what lets the planner make it an index
  condition; a bound joined in per company measured 2,135 ms against 89 ms.

A session with no active company (service role, platform job) reads nothing here,
because `silo_orders_day_v` filters to `active_company_id()`. The only caller is
`v3/dashboard.html`'s filter bar, in a browser.
