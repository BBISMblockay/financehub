## 2026-12-31 — CI — Long jobs stop when their run is cancelled

The eight jobs that run their steps four at a time ended in an `if: always()` step, which GitHub leaves
running after a cancel, so a replaced or merged pull request's job kept its machine for minutes. The
step is `!cancelled()` now: it still runs whatever failed before it, and a cancelled job still counts
as not passed.
