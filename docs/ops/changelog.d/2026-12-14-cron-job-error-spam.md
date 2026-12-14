## 2026-12-14 — Scheduled job alerts tell the truth, and repeat once

- `product_price_ref_refresh` and `product_cost_cache_refresh` had succeeded every day since
  2026-12-08 and were reported as stopped twice a day anyway: a job scheduled with plain SQL as its
  cron command wrote no `silo_cron_runs` row, and that row is the only thing the watchdog reads.
- `silo_cron_run_sql()` now runs such a job and records it, `silo_cron_define` wraps any command
  that does not record itself, and a SQL job's FAILURE is visible for the first time (sqlstate on
  the run row, instead of raising into `cron.job_run_details`, which nothing reads).
- One ongoing failure is now one bell item: the watchdog's event key carries the job's last good run
  rather than today's date, so a week-long outage stops being seven items. A new stall after a
  recovery still raises a fresh one.
- Migration `20261214050000`, which also backfills the run rows pg_cron already recorded.
