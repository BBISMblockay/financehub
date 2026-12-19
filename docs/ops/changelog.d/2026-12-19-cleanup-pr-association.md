## 2026-12-19 — The merged-branch cleanup can actually see its own pull request

`scripts/cancel-branch-ci.mjs` required a run's `pull_requests` to hold exactly
one entry naming the closed PR. GitHub empties that array the moment a pull
request closes — which is the only moment this job ever runs — so the cleanup
was a permanent no-op. Proved on #1862's own close: the job ran green and
reported "nothing in flight" while a queued `v2 page tests` (34 jobs) and an
`in_progress` `Sync logic tests` of that exact branch and head commit sat in the
queue; all three of that branch's runs carried `pull_requests: []`, while an
open PR's run alongside carried its number. An empty array is now accepted —
event, repository, branch, exact head commit, workflow path, creation before
the close, and the fail-closed open-sibling check still carry the association —
and a non-empty one must still name the closed PR.
