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

### Defining a new scheduled job after this

- **Work is an edge-function call**: `silo_cron_define(key, purpose, schedule,
  'select public.silo_cron_call_once(...);', overdue)` — unchanged.
- **Work is plain SQL**: define it with the SQL as the command. It is wrapped
  for you; nothing to remember.
- **The body does its own `silo_cron_run_start`/`_finish`** (only
  `silo_cron_watchdog` and `silo_routines_due` today): set the flag in the SAME
  migration, and set it **before** the define, or the wrap has already been
  written to `cron.job`:

  ```sql
  insert into public.silo_cron_jobs (job_key, purpose, schedule, overdue_minutes, records_itself)
  values ('<key>', '<purpose>', '<schedule>', <minutes>, true)
  on conflict (job_key) do update set records_itself = true;
  select public.silo_cron_define('<key>', '<purpose>', '<schedule>', 'select public.<fn>();', <minutes>);
  ```

  Getting the order wrong is loud, not silent: `verify_v2_schema.d/silo_cron_run_recording.sql`
  reports BROKEN for a self-recording job whose command is wrapped.

Where a SQL job's failure now lives: `silo_cron_runs.detail.sqlstate`, **not**
`cron.job_run_details` — the wrapper catches the error so the run row survives
(pg_cron runs each job in its own transaction, so re-raising would roll the row
back), which means pg_cron records the tick as `succeeded` either way.
