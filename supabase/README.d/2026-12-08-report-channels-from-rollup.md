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

Three rules for anyone editing it:

- The bound is `current_date - 90` against the rollup's `day_date`.
  `current_date` is the **session's** date, not the company's, so this is a
  90-day window to within a local day — the same imprecision the old `now()`
  bound had. `public.silo_business_today()` would make it exact and is
  deliberately not used here, because it would change which channels are offered
  at the edge.
- The live tail's bound inside `silo_orders_day_v` is a **scalar subquery** over
  the reader's own company. That is what lets the planner make it an index
  condition; a bound joined in per company measured 2,135 ms against 89 ms.
- A company with no rollup rows reads its orders directly through the tail: still
  right, just at the old cost. A missing rollup must not empty a dropdown.

**The tenant boundary is not this view's `security_invoker`.**
`silo_orders_day_v` carries no `with (security_invoker = ...)`, so the PostgreSQL
default of **false** applies — it runs as its owner, RLS is bypassed through it,
and its own explicit `company_entity_id = active_company_id()` filter is the
boundary. The drift check reports CRITICAL if that filter goes missing. One
consequence: a session with no active company (service role, platform job) reads
nothing here. The only caller is `v3/dashboard.html`'s filter bar, in a browser.
