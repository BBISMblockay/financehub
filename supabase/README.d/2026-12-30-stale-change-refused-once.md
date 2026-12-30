## 2026-12-30: a stale change is refused once

- `20261230070000_stale_change_is_refused_once.sql`: every function that raised `40001` for an out-of-date change raises
  `PT409` instead (HTTP 409). PostgREST retries `40001` without end, so the page hung and the call kept running.
