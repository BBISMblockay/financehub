## 2026-12-14 — A dashboard tile that cannot finish in 8 seconds now shows its last result

Blake: *"this query timeout on dashboards happens daily, its gotta stop and be better."*

Every tile on `/v3/dashboard.html` ran its report as the signed-in reader, where
`authenticated` carries `statement_timeout = 8s`. Measured on production as a
profile whose active company is the biggest tenant: one real board's five tiles
share a saved report that reads `shopify_orders_v` and picks 59 rows out of
861,063 by a tag — **14,896 ms**. It could never draw, for anyone, on any open,
and no date range changed that.

- `silo_report_results` (20261214210000) holds the last result of a tile's
  query, **per person**, per resolved SQL, per page — a result computed under
  one reader's RLS is never offered to another.
- A read that runs out of time records the query and the board draws the last
  result with the time it was computed. `silo_report_cache_tick()`, on pg_cron
  every minute, recomputes those entries **as the person who wants them**, and
  only for the workspace the entry belongs to (role + JWT claims inside a
  sub-transaction that is rolled back). pg_cron's session carries the database
  default `statement_timeout` of 2 minutes instead of the reader's 8 seconds —
  that is the whole tick's ceiling, so it stops starting reports after 45
  seconds and leaves the rest for the next minute.
- A held result carries `auth_fingerprint`, a hash of the reader's
  policy-relevant authority (membership role for the company, and the global
  role / department / is_active the gates fall back to). It is checked by the
  read policy and by every one of the functions, so a reader demoted inside the
  same workspace does not keep the rows their old role could see: they are
  dropped and the entry is recomputed as whoever that person is now.
- A read that succeeds stores its rows too, so the held result stays current
  and a report that becomes fast again drops off the refresh a day later.
- Two tiles on one report now share one in-flight query. That board was running
  the same 15-second query five times over.
- The tile's error copy is one line again: the paragraph explaining the 8-second
  limit, narrowing the date range and daily rollups is gone.

The table grants `authenticated` **SELECT only**: the three
`silo_report_result_*` functions are SECURITY DEFINER and do the writing, so
their guards (one SELECT only, 300 entries a person, a page of rows at most)
are real rather than advisory — with an INSERT grant, PostgREST would let
anyone put a query of their own on the refresh list.

Tests: `scripts/tests/report-result-cache-database.test.mjs` (15 checks, 20
mutations), `v3/tests/browser/tile-timeout.test.js` (20 checks).
