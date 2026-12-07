## 2026-12-07 — Repo — The four files every PR appended to are frozen; changes are fragments now

(new `scripts/lib/shared-file-fragments.mjs`, new `scripts/check-shared-fragments.mjs`, new
`scripts/build-post-merge.mjs`, new `scripts/tests/shared-file-fragments.test.mjs`, new
`docs/ops/changelog.d/`, `supabase/README.d/`, `supabase/verify_v2_schema.d/` and
`supabase/post_merge.d/` with their conventions, `scripts/verify-schema-remote.mjs`,
`docs/ops/CHANGELOG.md`, `supabase/{README.md,verify_v2_schema.sql,apply_all_post_merge.sql}`,
`.github/workflows/{sync-tests,deployment-drift-check}.yml`, `CLAUDE.md`, `supabase/CLAUDE.md`,
`.claude/skills/steward/SKILL.md`, and the five tests whose assertions depended on the old shape:
`scripts/tests/{ask-silo-actions,report-email-deliver,saved-report-archive-database,report-catalog-cleanup-database,affiliate-outreach-mcp-database,verify-schema-remote}.test.mjs`.)

Blake: *"just need to get merging faster, not rebase everything every time something merged."*

**Measured first, rather than guessed at.** Over the 25 merges to 2026-12-07, the files touched by the
most of them were not code: `docs/ops/CHANGELOG.md` in **23**, `supabase/verify_v2_schema.sql` in **15**,
`supabase/apply_all_post_merge.sql` in **14** and `supabase/README.md` in **14**. The fifth-placed file
was touched by 9, and everything from there down is genuine same-area work where a conflict means
something. Every one of those four edits was an **append at the end of the file** (the changelog's a
prepend at the top of its table), and that is the one edit git cannot merge: two branches adding
different text after the same last line conflict every time, whatever the text says. So each merge
obliged every other open PR to re-sync over bookkeeping it had nothing to do with.

**The fix is not a smarter merge, it is to stop writing to a shared line.** Each base file is now
**FROZEN** — nothing is added to it again, and the ~90 tests that read `verify_v2_schema.sql` and assert
their own check is present still find it — and a change drops **one new file** into the matching
directory: `docs/ops/changelog.d/`,
`supabase/verify_v2_schema.d/`, `supabase/post_merge.d/`, `supabase/README.d/`. Two PRs adding two files
conflict over nothing. Each directory carries its own `README.md` with the naming rule and the reason.

**Nothing about what runs changed.** `auto-apply-migrations.yml` takes its file set from the push's own
diff of `supabase/migrations/` and reads none of these four files, so merge-time apply and deploy are
untouched. The one consumer that had to change is the scheduled drift check:
`scripts/verify-schema-remote.mjs` now reads **base + fragments** (in filename order; order is not
load-bearing there, since every statement is sent on its own and only its own rows are read), so the set
of checks sent to production is the same set it always was. Each statement now carries the file it came
from, so a failure annotates the file a person can actually open. `VERIFY_SQL_PATH` still reads one named
file, which is what the existing tests use.

**Two things were deliberately moved rather than left as conventions nobody can enforce.** The rule
*"`20260922170000` must stay the LAST include in `apply_all_post_merge.sql`"* was kept by people
remembering it; that cleanup now lives in
`supabase/post_merge.d/99999999999999_record_report_catalog_cleanup.sql`, so **filename order keeps it
last** and a fragment at or above all-nines is refused by the check. And a rebuild has never actually
been runnable where the file says to run it — everything after line 15,813 of
`apply_all_post_merge.sql` is `\i migrations/...`, a psql client command the Supabase SQL editor does not
have — so `node scripts/build-post-merge.mjs` composes base + fragments with every include replaced by
the migration's own text (409 migrations, 6.8 MB), and `--list` prints just the order.

**One real fault fell out of writing the check:** the base file included
`migrations/20261123210000_plaid_multiple_feeds_per_qbo_account.sql`, and that file's real version is
`20261123200000` — `20261123210000` is the affiliate past-customer badge. A rebuild stopped dead there.
Fixed, and `scripts/check-shared-fragments.mjs` now resolves all 409 includes on every PR so the next
typo is caught in the diff rather than by someone rebuilding.

**Review cycle 1 found the one thing the freeze was not:** `apply_all_post_merge.sql` did lose a line —
the final catalog-cleanup include, moved to the all-nines fragment — and **five tests read the base
directly to assert order against it**. Three were found and fixed while building; two were not, and both
would have turned `main` red on merge: `report-catalog-cleanup-database.test.mjs` asserted the base's last
`\i` line IS that cleanup (it is now `20261207193000_silo_action_undo_race.sql`), and
`affiliate-outreach-mcp-database.test.mjs` compared two `indexOf` values where the cleanup's is now `-1`,
so `940655 < -1` read as the migration being out of order. Both now read
`rebuildIncludeOrder()` — base plus `post_merge.d/` in filename order — which is the only honest place to
ask that question. The review also caught the structural guards in `verify-schema-remote.test.mjs`
(balanced quotes, no statement swallowed, every `case` closed) pinned against the frozen base alone, so
they covered the one file where no new check will ever be written while a fragment with an unbalanced
quote or a `;` inside a message string would have reached production; they read base + fragments now.
And the **stays-last guard had no mutation** — the test that appeared to cover it used the `badinclude`
mutation, whose injected fragment sorts *below* all-nines, so the one guard replacing a rule people had to
remember was unproved. `stayslast` injects `99999999999999_zzz_injected.sql` and is the seventh mutation.
Two stale labels fell out of the same read: `20261123210000` named the Plaid multiple-feeds migration in
`supabase/README.md` and in the base's own comment, and that version is the affiliate past-customer badge.

**Review cycle 2 found that FROZEN was a request, not a rule.** The check asserted only that the FROZEN
banner was still PRESENT in each base file — and an append after the banner leaves it there, so the one
edit this whole arrangement exists to prevent passed CI silently (proved: a `select` appended to
`verify_v2_schema.sql` left the check at exit 0 and even reached production through the composed read).
The check now pins each base file's **sha256**, so any change to one fails with the file named and the
fragment directory to write in instead. A deliberate correction is still allowed and is now *visible*:
change the file, run `node scripts/check-shared-fragments.mjs --freeze`, commit the new digest beside it —
a line a reviewer sees, which is the whole difference. `appended` is the mutation.

The same cycle found **three places where the documented rebuild had quietly become wrong**, because the
base file really did lose one line: `supabase/README.md`'s quick start, `docs/agents/architecture.md` and
the drift check's own remediation message all told a person to run `apply_all_post_merge.sql`, which now
replays 408 of 409 migrations and none of `post_merge.d/` — so a rebuilt database would keep exactly the
retired report-catalog rows that cleanup exists to trim. All three point at
`node scripts/build-post-merge.mjs` now. And `docs/agents/working-method.md`, which `CLAUDE.md` names as
the required method, still said *"Add the table to `verify_v2_schema.sql`"* and to the other two files in
steps 6-8: a session would have followed it, appended to all three, and — before the digest fix — nothing
would have failed. Two more guards were vacuous: the stays-last rule rejected a fragment sorting after the
slot but never asserted the **slot exists**, so deleting it dropped the cleanup out of the rebuild
entirely with the checker content (`noslot`); and the structural guards in `verify-schema-remote.test.mjs`
split the *concatenation* while the runner splits each source separately, so a fragment with no section
header of its own inherited the base's last header in the test and was logged as "(no section header)"
in production.

**What the check pins (Unit job of `sync-tests.yml`): the FROZEN sentinel is still in each base file
(deleting the line that tells the next PR where to write is how the convention is lost), each directory
has its note, every fragment matches its directory's naming rule, every `\i`/`\ir` resolves to a real
migration, nothing sorts at or past the stays-last slot, every statement in a verify fragment is
SELECT/WITH — anything else makes the drift check exit 2 and stop the **whole** production check rather
than fail one row — and a markdown fragment leads with a `## ` heading so the directory reads as a log
with nothing assembling it, and above all **every base file's digest**. 32 checks, plus nine mutations proved to fail in CI.
**The mutations inject a bad repository state and never disable a check**, because a mutation that
switched a check off would pass for free whenever the directory it guards happened to be empty — which is
exactly how a sweep credits itself with coverage it does not have. There is a check asserting that too.

Conventions updated where a session will look: `CLAUDE.md`, `supabase/CLAUDE.md` and the `/steward`
run-table. No migration, no function, no app or database behaviour; nothing to apply or deploy.
