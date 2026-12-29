## 2026-12-29 — The board guards all run again

#1988 split "Today board guards" into three parts and #1990 cut the same job in two. Git merged both without a conflict, and six guard steps ended up in a job with no parts, where `if: matrix.part == ...` is never true: skipped, never red. The three-part job has them all again, and `scripts/tests/ci-scope-gate.test.mjs` fails on a job that reads a matrix value it does not have.
