## A scheduled job records its own run (20261214050000)

`silo_cron_watchdog()` judges a job by the newest `ok`/`skipped` row in
`silo_cron_runs`. Only `silo_cron_call_once()` wrote one, so a job whose work
is plain SQL — `product_price_ref_refresh`, `product_cost_cache_refresh`, both
scheduled with `select public.<fn>();` as their cron command — had no run row
ever, was permanently overdue, and belled every platform admin daily. Both jobs
had in fact succeeded every single day; `cron.job_run_details` proves it.

- `silo_cron_run_sql(job_key, sql)` runs a SQL job and records `ok`, or `error`
  with the sqlstate. A failure no longer raises into `cron.job_run_details`
  (which nothing reads) — it lands on the row the watchdog reads.
- `silo_cron_define` **wraps** any command that does not record itself, so the
  next SQL job is reported without anyone remembering this.
- `silo_cron_jobs.records_itself` marks the two jobs whose body does its own
  bookkeeping (`silo_cron_watchdog`, `silo_routines_due`). **Sticky**: define
  never sets it back to false, because those jobs' own migrations call the
  five-argument define and re-apply would otherwise wrap them.
- Backfill: for any active job with no run row at all, the newest `succeeded`
  tick in `cron.job_run_details` (30 days) becomes its first row, so a job that
  was working all along is not reported once more after this applies.
- The watchdog's `event_key` carries the STALL (`last_good`, or `never`) instead
  of today's date, so one ongoing failure is one bell item until the job runs
  well again — and a new stall after a recovery is a new item.
