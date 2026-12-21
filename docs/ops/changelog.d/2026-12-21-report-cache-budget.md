## 2026-12-21 — The report warm loop can no longer starve the app

Blake: "data load issues", then "attribution loading". Attribution was not at
fault and neither was any other page: every browser read in SILO was being
cancelled at the 8 s cap, because `report_cache_refresh` — scheduled every
minute — had grown to **42 s a run** (3–5 s on 12-15, 14 s on 12-17, 45 s from
12-18) and was holding the disk for roughly three quarters of every hour.
`pg_stat_statements` had it at 390,238,149 blocks read, about 3 TB, an order of
magnitude past anything else on the instance; 93 of its 94 remembered entries
matched the due test at the same moment, averaging 13.6 s each, most of them
boards nobody had opened since 12-15.

`20261221230000_report_cache_tick_budget.sql` bounds the loop:

* **A duty cycle.** `p_budget_seconds` 45 → 12 against the 60-second schedule,
  and a later entry in the tick must carry a measurement that fits what is left
  — two 3-second reports no longer both start inside a 5-second budget. The
  first entry of a tick is bounded by a `statement_timeout` of `p_max_seconds`
  (30) instead, so a report dearer than one tick's budget still warms.
* **Only boards somebody still opens.** The want window is 2 days, not 14. An
  older entry keeps and still serves the rows it has.
* **Backoff by cost.** A report is due no sooner than 60× its last measured run,
  floored at the old ten minutes.
* **A report the database cannot finish is parked**, not started, with the
  reason in `last_error`. The 121 s kills were the TICK hitting pg_cron's own
  2-minute cap — a 45-second budget kept starting another report while any
  budget was left — which the first-entry rule is what stops.
* **Never-computed entries first**, so a board somebody has just opened is
  warmed ahead of measured work, and the unpriced slot is only given to an entry
  wanted in the last fifteen minutes — an abandoned runaway stops costing
  anything within the quarter hour.
* A tick that declines every due entry on cost now says `declined`, so a queue
  nothing fits is visible instead of looking like a tick with nothing to do.

Tested on real PostgreSQL in `scripts/tests/report-cache-budget-database.test.mjs`
(nine mutations, each caught). `verify_v2_schema.d/silo_report_results.sql`
now finds the tick by NAME: its old signature probe would have reported MISSING
for ever the hour this applied, turning the drift check permanently red.
