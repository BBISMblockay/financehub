## 2026-12-08 -- A merge whose diff cannot be read stops, instead of deploying nothing and reading green

`auto-apply-migrations.yml` works out what a push added from two `git diff` commands. Each was the
head of a pipeline ending in `|| true` (there for grep's "no match" exit), which also forgave git
itself failing: both lists came out empty, nothing was applied or deployed, and the run was green.
The base is checked to exist first, so this was unlikely, but it was silent.

- Each `git diff` now writes straight to a file with nothing after it to forgive a failure.
- The run summary says the diff could not be worked out, rather than "No function changed".
- `scripts/tests/deploy-edge-functions.test.mjs` pins both (10 checks).
