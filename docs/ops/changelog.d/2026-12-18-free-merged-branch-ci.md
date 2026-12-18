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

`free-merged-branch-ci.yml` now does it on `pull_request_target: closed`, so the
workflow and the script both come from the base commit and nothing the closed
branch edited is executed with `actions: write`. Because the job holds that
permission, what it may cancel is a pure function with a suite of its own, and it
allows a run only when the run's own metadata names this exact closed pull
request, repository, branch and head commit, was created before the close, and
belongs to one of the three branch test workflows by repository path. Everything
else is out by construction: another branch, the default branch, a fork's branch,
a run somebody started by hand (a dispatched backfill killed mid-write leaves
exactly the partial state the sync scripts warn about), a run begun after the
close, and the cleanup itself. A run with missing or ambiguous association
metadata is left alone. It does nothing at all while a pull request is still open
on that branch, and that question fails closed, asked again immediately before
each cancellation.

The narrowing costs nothing real: the three workflows all carry
`cancel-in-progress: true` keyed on `github.ref`, so runs at an earlier commit of
the same branch are already cancelled by GitHub, and the head commit's fan-out is
the whole backlog a merge leaves behind.

Three rows on this repo have been "queued" since August and December and hold no
job: GitHub answers `409 Cannot cancel a workflow run that has not been queued
yet`. They inflate the page's count and consume nothing.
