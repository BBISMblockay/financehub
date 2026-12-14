## 2026-12-14 — A scheduled job can wait longer than 25 seconds

`silo_cron_http` capped every outbound call at 25s. `shopify_live_refresh`
rebuilds one whole day of sales per run, which on a busy store measures 20-40s:
the rebuild finished on the worker, but the caller hung up, so
`silo_cron_call_once` wrote `outcome = 'error'` on a run that had worked —
about two runs in ten on production. The watchdog reads that log.

`silo_cron_jobs.timeout_ms` (5,000-120,000 ms, NULL = the 25s default) now sits
beside `overdue_minutes`: data, so an UPDATE changes it without a deploy.
`silo_cron_call_once` publishes the job's value on a transaction-local setting
and `silo_cron_http` reads it, clamps it and otherwise keeps the 25s it always
had — a stepping job calling `silo_cron_call` directly still gets 25s per step.
`shopify_live_refresh` is set to 60s. Migration `20261214180000`.
