## 2026-12-11 — Attribution product filter: a wide date range refuses instead of timing out

Files: `v2/silo-attribution-product-scope.js`, `v2/silo-attribution-report.js`,
`scripts/tests/silo-attribution-product-scope.test.mjs`,
`v2/tests/browser/silo-attribution-overview.test.js`,
`.github/workflows/attribution-tests.yml`. Static only.

The product/category match reads the period from the day ledger and probes the order-line
index once per order in it, so its cost is set by the DATE RANGE and nothing else. Measured
on a live 2.6M-line store: 30 days / 71,025 ledger entries ran 1.3s warm and 3.9s cold, a
full year / 336,131 took 40.5s. `authenticated` carries `statement_timeout = 8s`, so a long
range did not fail slowly — it timed out, and the filter looked broken.

The range's size is now measured in the same statement (212ms; it reads only the day rows)
and the join sits behind an uncorrelated scalar subquery on it, which Postgres resolves to a
one-time filter — so an over-size range skips the join entirely and comes back in 38ms with
`period_orders` and a refusal on the scope chip row that says to shorten the dates. The cap
is 80,000 orders in the range, which keeps the common month well inside the ceiling. The id
capture is bounded by a `limit` too, so a search matching 42,000 orders no longer builds two
42,000-element arrays for the `case` to discard. Four mutations pin it.
