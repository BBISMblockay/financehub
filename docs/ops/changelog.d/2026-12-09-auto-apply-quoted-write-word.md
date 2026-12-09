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
quoted literal, and keeps dollar-quoted bodies as code, read the same way. It
reads ONE CHARACTER AT A TIME, in the order the server reads it, because a regex
pass cannot: matching dollar quotes first pairs the `$$` of
`select '$$'; vacuum analyze t; select '$$';` into one body and swallows the
VACUUM between them, and the guard then passes a file it exists to refuse
(review cycle 1). Cycle 2 found the second one: `\'` ends nothing inside an
`E'...'` string, so `select E'\''; vacuum analyze t;` left the literal open to
the next lone quote and swallowed the statement again. A backslash escapes the
next character in an E-string and is an ordinary character in a standard one
(`standard_conforming_strings`), so reading either as the other fails open in one
direction or the other, and both directions are now pinned by tests. A file that
does not read as SQL at all -- an unterminated literal, comment or body -- is
refused rather than read, because no guard below it means anything. The one
exception is a dollar-quoted body that does not parse, which 11 migrations have
(a doc comment with an apostrophe in it): that body is kept RAW, so a write word
in prose there is a needless refusal, which is the safe direction. Bodies cannot be dropped the way `stripSqlBodies()`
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

`auto-apply-migrations.yml` now also triggers on the applier's own files. A
change to the applier is exactly when a migration it REFUSED becomes appliable,
and such a change touches no migration -- so on the old `supabase/**`-only
filter the merge of this fix would have started no run at all and the owed apply
would have waited for an unrelated merge (review cycle 1). With the path added,
the merge starts a run, and the base being the head of the last SUCCESSFUL run
is what makes that run re-pick `20261209190000` as added and apply it. Nothing
to apply by hand.
