## 2026-12-29 — CI — The 25 to 42 minute check jobs run four suites at a time

After the scoping, one long job still set the wait: Today board builds took 42
minutes, Ask SILO 36, the database shards 20 to 37. Each ran its suites one after
another on a four-core runner.

* `scripts/lib/at-once.sh`: a job keeps its steps and its last one runs them all,
  four at a time, each in its own copy of the checkout. Used by the seven
  database jobs and Ask SILO. Every step runs even after one fails, so one run
  names everything that is wrong.
* 22 browser sweeps go through `each-guard.sh`, four at a time. A guard's run
  ends at its first failed assertion instead of finishing the suite.
* Ask SILO's two longest sweeps are a job of their own.

No suite, assertion or guard was removed. To undo it, revert the merge. No
migration, no function deploy.
