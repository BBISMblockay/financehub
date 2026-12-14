## A scheduled job's own HTTP timeout (20261214180000)

`silo_cron_jobs.timeout_ms` (5,000–120,000 ms, NULL = 25s) is how long
`silo_cron_call_once` waits for that job's function. It sits beside
`overdue_minutes` for the same reason: a property of one job, data rather than
code, changeable with an UPDATE and no deploy.

`silo_cron_call_once` publishes the value with
`set_config('silo.cron_timeout_ms', …, true)` — transaction-local, and pg_cron
gives each command its own transaction — and `silo_cron_http` reads it, clamps
it to the same range and falls back to 25s. `silo_cron_http` still knows
nothing about jobs, which is why the value arrives this way rather than as an
argument; the frozen verify base also asserts both signatures by name, so a new
defaulted argument would make every existing call ambiguous.

A stepping job (auto-pay) calls `silo_cron_call` itself and keeps 25s per step:
that cap is what stops a hung endpoint holding the worker through a loop.

Set today: `shopify_live_refresh` at 60,000, because it rebuilds one whole day
of sales inside the call and a busy store's today measures 20–40s. The rebuild
always finished; the caller hanging up was recording `outcome = 'error'` on
about two runs in ten, and the watchdog reads that log.
