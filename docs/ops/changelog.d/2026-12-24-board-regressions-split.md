## 2026-12-24 — CI — Board regressions split in two

- `Board regressions` passed its 25-minute cap on main (4aec3e9f), so the Today
  background and SILO builds suites never ran. Six suites moved to a new job,
  `Today watch regressions`. Every step still runs, once.
