## 2026-12-18 — A merged branch gives its runners back

Blake, 2026-12-18: "local checks seems to be backed up again". It was not a
workflow fault. GitHub does not cancel a branch's queued or running workflow
runs when its pull request merges, and this repository does not delete merged
branches, so every merge left its whole CI fan-out in the queue testing code
already on main.

**A run row is not a job.** Measured at 20:10 UTC: eleven queued run rows were
**105 queued jobs** — one `v2 page tests` run is 34 jobs, `Sync logic tests` 7,
`Ask SILO tests` 9 — and two merged pull requests held 78 of them while main and
the live branch waited with five jobs running. Cancelling those four runs by hand
took the queue to 17 and the live branches started within the minute. Count the
real queue per queued run with `[.jobs[]|select(.status=="queued")]|length`,
never by the Actions page's run count.

`free-merged-branch-ci.yml` now does it on `pull_request: closed`. The job holds
`actions: write`, so what it may cancel is a pure function with a suite of its
own: that branch only, only runs still spending a slot, never the default
branch, never a fork's branch, never a run somebody started by hand (a
dispatched backfill killed mid-write leaves exactly the partial state the sync
scripts warn about), never itself and never a sibling copy of the same cleanup.
It does nothing at all while another pull request is still open on that branch,
and that question fails closed.

Three rows on this repo have been "queued" since August and December and hold no
job: GitHub answers `409 Cannot cancel a workflow run that has not been queued
yet`. They inflate the page's count and consume nothing.
