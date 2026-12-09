## 2026-12-09 — the auto-apply no longer refuses a migration for a word inside a string

`#1629` merged and nothing was applied: `scripts/lib/apply-migrations-core.mjs`
refused `20261209190000_silo_routine_rules.sql` with "uses VACUUM, which cannot
run inside a transaction" (run 48399521375). The file contains no VACUUM. It
contains the word, inside the quoted write-word list of the CHECK that holds a
stored finder query to SELECT-only — a migration that BANS a write word has to
name it, so every future file carrying such a list would have hit the same wall.

The CONCURRENTLY and VACUUM tests read the file with comments stripped and
nothing else, while the BEGIN/COMMIT test below them had always read it with
literals and bodies stripped. New `stripSqlStrings()` removes comments and every
quoted literal, at the top level and inside dollar-quoted bodies, and keeps the
bodies themselves as code. Bodies cannot be dropped the way `stripSqlBodies()`
drops them: 19 migrations define a `refresh materialized view concurrently`
function and several call it in the same file, which is exactly what the
CONCURRENTLY refusal exists for — `stripSqlBodies` here would have auto-applied
those. Five older migrations that said "written concurrently by another run" in a
message string were being refused for that word alone, and now are not.

Tests in `scripts/tests/apply-migrations.test.mjs`: a write word inside a quoted
string is not a refusal; CONCURRENTLY inside a function body still is; and the
real `20261209190000` file is appliable. Both halves mutation-proved — reading
the file with comments stripped alone fails the third, with bodies stripped fails
the second.

The applier catches itself up: its base is the head of the last SUCCESSFUL run of
the workflow, so the merge of this change re-picks `20261209190000` as added and
applies it. Nothing to apply by hand.
