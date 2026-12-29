## A tracker tells its owner, and a record goes to a teammate (`20261229190000`)

Two switches in `entities.meta`, both off: `tracker_notices` and `handoffs`.

**Findings.** `silo_build_store_run_v2` stores a scheduled run's rows and its
notice in one transaction: `tracker.found` (once per run, for rows not told
before, by `silo_builds.notify`: null, `{"when":"value","column":…}`,
`{"when":"any"}` or `{"when":"never"}`) and `tracker.stuck` (the first failure
of a run of them). `silo_build_told` is the memory of which rows were told.
`silo_build_notice_rule()` and `noticeRule` in `v2/canvas-items.mjs` say the
same default.

**Handing over.** A handoff is a `launch_tasks` row with `record_type`,
`record_key` and `record_label`; there is no second task table. It is private
to the two people. `silo_person_can_open()` says again, for the other person,
what the read policies of `payment_requests` and `po_headers` say; change one
and change the other (the verify check compares them). Nobody gains access to
a record by being sent it, and email text never goes along.

`tg_notify_payment_request()` was replaced starting from `20261229173000`; the
next change to it must start from this one.

At the table, whatever page writes it: a task with a record is always private to
the two people on it, its sender never changes, only the person who has it can
change whether it is done, and `handoff_rev` counts every change but `sort_order`; Task Manager saves such a
task against it too. A change names
the revision it was made from, so one that went away and came back is refused.

Tests: `scripts/tests/tracker-findings-handoffs-database.test.mjs`,
`v2/tests/browser/canvas-items.test.js`. Rollback: turn both switches off.
