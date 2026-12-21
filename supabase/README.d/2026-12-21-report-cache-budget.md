## `silo_report_cache_tick(p_limit, p_budget_seconds, p_max_seconds)` — 20261221230000

The warm loop holds the whole instance while it runs, so what it may cost is a
correctness property. Three bounds, in the order they matter:

1. `p_budget_seconds` (12) against the 60-second schedule caps the duty cycle
   whatever lands in the queue, and an entry is only started if its last
   measured `duration_ms` still FITS that budget. One entry with no measurement
   yet may run per tick, because its cost cannot be priced before it runs.
2. `last_wanted_at` within 2 days: warming is for a board somebody still opens.
3. Due no sooner than 60× the report's own last run, floored at ten minutes.

An entry slower than `p_max_seconds` (60) is never started — pg_cron's session
carries the database statement timeout — and carries the reason in `last_error`.
It keeps serving the rows it already has. The only way out of that park is the
query itself getting cheaper: `note_timeout` clears `attempts`, not
`duration_ms`.

The two-argument signature is DROPPED by this migration. pg_cron calls the job
with no arguments, and two candidates with all-default parameters would be an
ambiguous call failing every minute.
