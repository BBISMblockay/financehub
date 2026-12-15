## 2026-12-15 — Attribution: a cancelled read is retried, not fatal

Blake: *"Shared credit and journeys aren't available right now: canceling statement due to
statement timeout"*.

The journeys read splits a 30-day report into 35 requests, six in flight. Measured on production
against Baseballism's largest store, a 2,000-order request is ~310ms with the pages warm and
~1,060ms cold, against a 2.8 GB table of journey JSON on an instance with 512 MB of cache — so
the slowest of six in flight sits within reach of the browser's 8s `statement_timeout` as soon as
anything else is working. At 19:55 UTC something was: a client paging
`inventory_on_hand_current_v` through `silo_api_query` at 10–18s a page, one page every 12
seconds, for ten minutes (302s of database time in one ten-minute bucket).

**One cancelled request out of 35 threw away the other 34**, because `inFlight` raises the first
failure — so the panel said nothing was available rather than showing the report it had.

- `retrying()` in `v2/silo-attribution-pool.js`: three attempts, doubling wait with jitter, and
  **only** for a CANCEL (SQLSTATE 57014, or that wording). A syntax error, a refused scope or an
  unexpected shape still fails on the first answer; repeating those only repeats them.
- Used by all three big reads: the journeys batches, the per-day ledger read (one cancelled day
  out of 31 used to lose the whole period) and the product/category match.
- A journeys batch is **1,000 orders, not 2,000**, so one statement has half as much to finish
  inside the cap. The window still holds six in flight, so the read does the same total work in
  about the same wall time.

Static files only: no migration, nothing deployed. Ten mutations, including a browser one that
fails on the very line Blake saw.
