## 2026-12-07 — Repo — main went red on the freeze the hour it landed, and the message now says what to do

(`docs/ops/CHANGELOG.md`, new `docs/ops/changelog.d/2026-12-07-attribution-overview-sizing.md`,
`scripts/check-shared-fragments.mjs`.)

#1586 froze the four shared files; #1585 merged twenty minutes later and **appended a row to
`docs/ops/CHANGELOG.md`**, because it was branched before the freeze and its checks had already
passed on a base that did not carry the new one. `main` went red on
`scripts/check-shared-fragments.mjs`, and every PR opened from it would have inherited that.

The row is moved into `changelog.d/` as its own file — #1585's own text, unchanged — and
`CHANGELOG.md` is back to the digest #1586 recorded, which needed no re-freeze and is itself the
proof the move was exact. The two PRs that merged after #1585 (#1579, #1587) had already adopted
the fragments on their own, so this was the only one.

**Nothing new is needed to stop it happening again, and it is worth saying why.** The check runs in
the Unit job of `sync-tests.yml`, whose `paths:` carry all four base files, so a PR that appends to
one now fails on its own PR before it can merge. The gap was only ever a PR branched before the
freeze existed: GitHub evaluates a PR's checks against head merged into base, so such a PR picks
the check up on its *next* run — but one whose checks are already green and that nobody re-runs
merges red. There are no open PRs left, so that window is closed by time rather than by code; a
required status check would close it permanently and that is Blake's repository setting, not an
agent's.

What this change does add is the sentence that was missing from the failure. It named the file and
the directory but not the move, so it read as "something is wrong" rather than as an instruction:
it now gives `git log -p -1 -- <file>` to see what changed, says to move the added block into a new
file in the fragment directory and put the base back as it was, and keeps `--freeze` for what it is
actually for — a deliberate correction to a base file, not an addition to it.
