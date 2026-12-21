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

**A `statement_timeout` set inside a function body is never armed.** It is armed
when the top-level statement starts and never re-armed, so a function that sets
200 ms and then sleeps two seconds returns its two seconds (measured on
PostgreSQL 16). That is why the ceiling is in the scheduler's command and not in
the tick, and it also means `chat_run_readonly_query`'s own `set local
statement_timeout = '30s'` has never capped anything. Plain `set`, not `set
local`: SET LOCAL outside a transaction block does nothing, and whether pg_cron
wraps a multi-statement command in one is not worth betting a ceiling on. A
suite assertion keeps `p_max_seconds` equal to what the scheduler arms.

**What a killed tick loses.** The ceiling kills the whole statement, so the
transaction rolls back and the `attempts` claim goes with it: the tick learns
nothing and that entry is due again next minute. Only an UNMEASURED entry can
reach that (a measured one over the ceiling is parked before it is started),
and the batch takes never-computed entries FIRST, so a board somebody has just
opened is warmed rather than queued behind measured work. What bounds the
runaway is the other half of the rule: the unpriced slot is only given to an
entry wanted in the last fifteen minutes, so an abandoned board stops costing
anything within the quarter hour instead of every minute for ever. A durable
claim would need the tick to be a PROCEDURE that can COMMIT, which cannot be
combined with the armed ceiling and is untestable under PGlite — a cron role
carrying its own `statement_timeout` is the follow-up.

**Known, not fixed here:** `duration_ms` is written verbatim from a
client-supplied `p_ms` by `silo_report_result_save`, which `authenticated` may
call, so a reader can declare their own slow report cheap and be scheduled as
such. The scheduler's ceiling is what keeps that survivable. A server-measured
cost the client cannot write is owed.

The two-argument signature is DROPPED by this migration. pg_cron calls the job
with no arguments, and two candidates with all-default parameters would be an
ambiguous call failing every minute — and for the same reason
`verify_v2_schema.d/silo_report_results.sql` now finds the function BY NAME
instead of by signature.
