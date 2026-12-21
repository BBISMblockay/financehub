## `silo_report_cache_tick(p_limit, p_budget_seconds, p_max_seconds)` — 20261221230000

The warm loop holds the whole instance while it runs, so what it may cost is a
correctness property. Three bounds, in the order they matter:

1. **A duty cycle.** Only the FIRST entry of a tick may start without being
   priced; every later one must carry a `duration_ms` that still fits what is
   left of `p_budget_seconds` (12). The first entry is bounded instead by a
   `statement_timeout` of `p_max_seconds` (30) set on the impersonated read, so
   a tick costs at most about 30 of the 60 seconds between ticks and usually 12.
   Do NOT price the first entry as well: with a 12-second budget that makes
   every report between 12 and 30 seconds permanently undue — never warmed,
   never parked, nothing in `last_error` — and a real fleet averaged 13.6s.
2. `last_wanted_at` within 2 days: warming is for a board somebody still opens.
3. Due no sooner than 60× the report's own last run, floored at ten minutes.

A tick that declines every due entry on cost reports `declined`, so a queue
nothing fits is visible in `silo_cron_runs` rather than looking like a tick that
found nothing to do.

An entry slower than `p_max_seconds` is never started and carries the reason in
`last_error`; it keeps serving the rows it already has. `note_timeout` clears
`attempts` but not `duration_ms`, so that park holds until the query itself gets
cheaper — with one exception: `silo_report_result_get` clears `duration_ms` when
the reader's authority has moved, and the entry is then unmeasured again. The
statement timeout, not the park, is what bounds it on that path.

`p_max_seconds` must stay equal to `chat_run_readonly_query`'s own
`set local statement_timeout` (30s). The runner sets it AFTER this function
does, so where that set succeeds the runner's value governs; this one is the
backstop for the path the runner's own comment warns about, once the
transaction is read-only. A suite assertion pins the two together.

The two-argument signature is DROPPED by this migration. pg_cron calls the job
with no arguments, and two candidates with all-default parameters would be an
ambiguous call failing every minute — and for the same reason
`verify_v2_schema.d/silo_report_results.sql` now finds the function BY NAME
instead of by signature.
