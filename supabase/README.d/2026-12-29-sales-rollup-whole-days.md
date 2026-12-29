## The sales rollup rebuilds whole days (`20261229160000`)

`refresh_silo_daily_rollups()` rebuilds `silo_sales_day` by company-day instead
of company-location-day, so a day re-fetched under a new location tag drops its
old one. The migration clears the `silo_sales_day` watermark once, so the next
sync repairs days already counted twice.

Tests: `scripts/tests/silo-daily-rollups-database.test.mjs`.
