## 2026-12-10 — The wider rule set re-issued, because its version was already taken

`20261209233000_silo_routine_rules_wider.sql` merged in #1631 and never reached
production. Another branch's `20261209233000_mcp_catalog_key_header.sql` merged
minutes earlier and claimed that version, so the applier logged

```
skip    20261209233000_silo_routine_rules_wider.sql (version 20261209233000 already recorded)
```

and the auto-apply run went **green** having applied nothing. Verified against
production afterwards: 11 active capabilities and 5 finder rows, unchanged. Same
class as #1619 in December.

Re-issued as `20261210030000_silo_routine_rules_wider.sql`, body unchanged from
the reviewed one. The duplicate version on `main` goes away with it.

**And the recovery itself did not work, which is the more useful half.** A
re-issue is a ~93% similar rename, so with git's rename detection on, the
applier's `--diff-filter=A` diff reported neither an addition nor a deletion and
the file list came out **empty** — the second green run that applies nothing.
`auto-apply-migrations.yml` now passes `--no-renames`, so the new path is an
addition. A rename back onto an already-recorded version is still skipped,
because the applier checks the recorded version itself, so this cannot replay
history. Two tests pin it: one runs the real `git diff` both ways over a
re-issued file, the other asserts the flag is on the workflow's line.

Two rules worth keeping: re-check `main`'s newest migration version immediately
before **merging**, not only when branching; and a green auto-apply is not proof
that anything was applied — read the database.
