## 2026-12-18 — A fourth mutation pattern had gone stale

`Board regressions` was red on every branch: `mutation safeguardrun no longer
matches the source`. `silo-operation-catalog-database.test.mjs` looked for
`and cardinality(r.safeguards) = 0;` with a trailing semicolon, but the guard
sits mid-expression — `runnable := allowed and cardinality(r.safeguards) = 0`
continues on the next line with `and (...)` — so the pattern matched nothing and
the safeguard guard was never actually proved. Re-pinned on the text that is
there; the mutation now fails one assertion and the clean suite passes 14/14.

Fourth of its kind in two days (`nokeys`, `noretry`, `nolead` were the others).
**A mutation pattern is a copy of source it does not own**, so it rots whenever
that source is reformatted, and the failure mode is silent: the guard it was
meant to prove goes untested until the pattern stops matching entirely.
