## 2026-12-29 — "Today board guards" runs as three jobs

The job passed its 60 minute limit on main (d34a9dd) and was cancelled before its last guards ran. The same 31 suite steps now run in three parallel parts (canvas, builds, findings), under 30 minutes each. `scripts/tests/ci-scope-gate.test.mjs` fails if a step names no part that runs.
