## 2026-12-24 — Operations — Workflow log lines carry counts and statuses, not amounts

The nightly attribution run and the affiliate commission run log each result through `logJson()`
(`scripts/lib/public-log.mjs`), which leaves money fields out at any depth. Counts, ids, dates and statuses are
unchanged, and so is everything written to the database. No migration, no edge function.
