## 2026-12-18 — The Today board guard is no longer skipped by its own dashboard suite

`guards-today-board` runs `v2/tests/browser/today-dashboard.test.js`, but the
`board` area pattern in `.github/workflows/v2-inventory-tests.yml` did not match
that path, so a change to that very suite skipped the job that runs it. The
suite arrived with #1855 and `scripts/tests/ci-scope-gate.test.mjs` has been red
on `main` since; `dashboard` is now in the pattern and the gate passes 15/15.
