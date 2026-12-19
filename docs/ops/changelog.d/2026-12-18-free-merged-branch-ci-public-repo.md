## 2026-12-18 — The merged-branch cleanup runs at last: `pull_request_target` is refused on a public repository

Every firing of `free-merged-branch-ci.yml` since it merged ended
`startup_failure`. #1860 guessed the reserved `GITHUB_` env prefix and was
wrong — proved wrong by opening and closing a docs-only pull request with that
fix on `main` and watching it fail again. The run page's own annotation says it:

> GitHub restricts `pull_request_target` on public repositories by default. To
> allow the event trigger, configure an Actions policy.

**This repository is public.** So the workflow is back on `pull_request:
types: [closed]`, which needs no policy and needs none whether the repository
is public or private — it keeps working when this one is made private.

What that costs is in the workflow's header rather than hidden: for a
`pull_request` event GitHub takes the YAML from the **head**, so a branch that
edits that file runs its own version of it with `actions: write`. The checkout
is pinned to the default branch, which covers the script but not the workflow.
The real bound is push access: the job refuses a fork, a fork cannot hold
`actions: write`, and anyone who can push here can already put a workflow on
`main`. `github.sha` is the merge ref for this event and carries the branch's
edits, so the checkout names the default branch outright instead.

**Two things worth carrying, both about how this hid for an hour.** A workflow
that fires and immediately startup-fails creates **no check run**, so it shows
no red on any pull request — four closed pull requests looked clean while the
cleanup had never run once. And from a cloud session the reason is unreadable:
`/actions/runs/{id}/logs` 404s because no job ran, `rerun` answers "cannot be
retried", and `/actions/permissions` is blocked. The run page's annotation is
the only place it is written down. For a new workflow, read
`gh api repos/.../actions/workflows/<file>/runs` for its first firings, and open
the run page when one is a startup failure.
