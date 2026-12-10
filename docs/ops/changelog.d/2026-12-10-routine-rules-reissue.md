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
the reviewed one, with its header rewritten so git records an ADDED file — the
applier only ever considers `--diff-filter=A`, so a pure rename would be skipped
a second time. The duplicate version on `main` goes away with it.

Two rules worth keeping: re-check `main`'s newest migration version immediately
before **merging**, not only when branching; and a green auto-apply is not proof
that anything was applied — read the database.
