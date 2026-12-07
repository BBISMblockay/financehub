# post_merge.d — one file per change, named for its migration

`supabase/apply_all_post_merge.sql` is **frozen**. Its inline SQL and its 408
remaining `\i migrations/...` includes stay exactly as they are; nothing is
appended to it again. (It had 409. The 409th was the report-catalog cleanup,
which moved to the stays-last fragment below — the only line taken out of the
base, and `node scripts/build-post-merge.mjs --list` still replays all 409.)

A migration joins the rebuild by **one new file here**:

```
supabase/post_merge.d/20261207180000_silo_action_history.sql
```

whose content is the note that used to go in `apply_all_post_merge.sql` plus
the include:

```sql
-- 20261207180000: one list of every executed action, and one card for many
-- records. Re-runnable; the backfill is keyed on the new index.
\ir ../migrations/20261207180000_silo_action_history_and_batches.sql
```

* Name: the **migration version**, an underscore, then a short lower-case
  name. Filename order is therefore apply order, which is the whole contract.
* `\ir` (include relative to this file), not `\i`. The base file's `\i` lines
  are relative to `supabase/`, which is where psql was expected to be run.
* `99999999999999_record_report_catalog_cleanup.sql` is the deliberate
  **stays-last** slot: that cleanup must run after everything that upserts the
  report catalog, and a version of all nines keeps it last by filename without
  anyone remembering the rule.
* One file per PR, even for two migrations: put both includes in it, in order.

Composing the whole rebuild as one runnable script, with every include
replaced by the migration's own text:

```
node scripts/build-post-merge.mjs > /tmp/rebuild.sql
node scripts/build-post-merge.mjs --list    # just the order
```

**Why.** 14 of the 25 merges to 2026-12-07 appended to the end of
`apply_all_post_merge.sql`. Nothing automated runs that file — it is the
documented manual rebuild path, and `supabase/README.md`'s quick start points at
`build-post-merge.mjs` now, because the base alone would replay 408 of 409 and
none of this directory — so this changes no behaviour.
`scripts/check-shared-fragments.mjs` fails the build if an include here or in
the base does not resolve to a real migration, if this directory loses its
stays-last slot, or if the base file changes at all.
