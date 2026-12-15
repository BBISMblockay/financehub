## 2026-12-15 — Attribution: a cancelled read is retried, not fatal

Blake: *"Shared credit and journeys aren't available right now: canceling statement due to
statement timeout"*.

The edge log shows what happened: three `rpc/chat_run_readonly_query` POSTs from his browser
returned 500 inside 20ms of each other at 19:55:24, then more at 19:55:59 and 19:57:18 — the
journeys pool, cancelled mid-read. The journeys read splits a 30-day report into 35 requests, six
in flight; measured on production against Baseballism's largest store a 2,000-order request is
~310ms warm and ~1,060ms cold against a 2.8 GB table of journey JSON on an instance with 512 MB
of cache, so it is only ever cancelled under load. There was load: a client paging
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
  before its deadline. The window still holds six in flight, so the read does the same total work
  in about the same wall time. The retry is what saves the panel; this only makes a cancel rarer.
- A runner already in a backoff asks the window whether the read has failed on another request
  before it tries again, so a failed report fires nothing new.
- The retries are bounded **per read**, not per request: one shared budget of 6. A 31-day report
  where every day cancels would otherwise become 93 cancelled statements and three deadlines of
  spinner instead of one. A single straggler still gets its second go.

Static files only: no migration, nothing deployed. Ten mutations, including a browser one that
fails on the very line Blake saw.
