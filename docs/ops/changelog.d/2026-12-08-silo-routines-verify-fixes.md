## 2026-12-08 — Two verify checks that could not run, and one that asked the wrong function

The routines merge (#1625) turned the deployment drift check red with nothing wrong in the database.
Three faults, all in `verify_v2_schema.d/`, none in the migration:

- `silo_action_expire_overdue.sql` asserted all three of the sweep's guards (company, deadline,
  proposed-only) against `silo_action_expire_overdue()`. Since `20261208230000` that function
  delegates to `silo_action_expire_overdue_for(company)` — the clock has no active company — so the
  deadline and proposed-only guards live on the writer now. The check asks each function for the
  guard it actually holds, and names the writer as a check of its own.
- `silo_routines.sql` called `pg_get_constraintdef(c)` instead of `pg_get_constraintdef(c.oid)`
  (twice), so two statements could not run at all.
- The same fragment read `silo_cron_jobs.command`, a column that does not exist: the registry holds
  the key, purpose, schedule and overdue window, while the COMMAND lives in `cron.job`. It now joins
  the two by `jobname`, as the base file does, and also fails when a registry row has no cron entry
  or the two schedules disagree — a job that is "scheduled" and never runs.

A statement that cannot run is reported as "could not run", which reads at a glance exactly like the
race the drift check has against every merge's auto-apply — which is why these reached production. So
**the fragments are now executed by a test**: `AH` in `scripts/tests/ask-silo-actions-database.test.mjs`
splits both fragments with the same splitter the drift check uses and runs every statement against the
fixture, asserting `ok`. Reintroducing either fault fails the suite (both proved). The clock statement
is skipped there, because pg_cron is not installed on PGlite; all four statements were run against
production by hand and return `ok`.
