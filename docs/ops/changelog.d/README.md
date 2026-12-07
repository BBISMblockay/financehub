# changelog.d — one file per change

`docs/ops/CHANGELOG.md` is **frozen**. Everything resolved before 2026-12-07 is
in it and stays there; nothing is appended to it again.

A change writes **one new file here** instead:

```
docs/ops/changelog.d/2026-12-07-cost-above-price-guard.md
```

* Name: `YYYY-MM-DD-short-slug.md`, lower case, hyphens only. The date is when
  the fix landed, so the directory sorts oldest to newest on its own.
* Start with a `## ` heading: `## 2026-12-07 — Purchasing — A cost at or above
  the selling price is refused`.
* Then the same prose the CHANGELOG table rows carry: what was wrong, what it
  now does, every file touched, what was measured, what the review cycles
  found, and whether it applies or deploys on merge.
* One file per PR. A follow-up PR writes its own file; it does not edit an
  earlier one unless the earlier one is wrong.

**Why.** Appending to the end of one shared file is the one edit git cannot
merge: 23 of the 25 merges to 2026-12-07 touched `CHANGELOG.md`, so every open
PR had to be re-synced after every merge over text that had nothing to do with
the work. Two PRs adding two files here conflict over nothing.

Reading the log: this directory in name order, newest last, then
`../CHANGELOG.md` for everything older. `node scripts/check-shared-fragments.mjs`
checks the naming and the heading, and fails if `../CHANGELOG.md` itself changes
at all -- that is what makes the freeze real rather than a request.
