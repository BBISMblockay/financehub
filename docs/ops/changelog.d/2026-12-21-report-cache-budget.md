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

* **A hard duty cycle.** `p_budget_seconds` 45 → 12 against the 60-second
  schedule, and the budget is now priced against what each entry COSTS rather
  than against whether any is left — two 4-second reports no longer both start
  inside a 5-second budget. Only one entry whose cost is not yet known runs per
  tick.
* **Only boards somebody still opens.** The want window is 2 days, not 14. An
  older entry keeps and still serves the rows it has.
* **Backoff by cost.** A report is due no sooner than 60× its last measured run,
  floored at the old ten minutes.
* **A report the database cannot finish is parked**, not started: pg_cron's
  session carries the 2-minute statement timeout, so those runs only spent the
  instance. `last_error` says so, once.

Tested on real PostgreSQL in `scripts/tests/report-cache-budget-database.test.mjs`
(six mutations, each caught).
