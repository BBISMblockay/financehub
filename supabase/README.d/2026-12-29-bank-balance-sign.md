## The bank watch writes a balance below zero as -$1,000 (`20261229184000`)

Rewrites one expression in the `cash.below_bills` offer (check and backtest) and in the started copies,
`cash.below_bills.w…`. Words only. A later migration that replaces that query must keep the sign outside
the `$`.

Tests: `scripts/tests/silo-today-watch-all-database.test.mjs`, section G.
