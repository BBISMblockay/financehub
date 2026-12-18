## 2026-12-18 — The merged-branch cleanup could not start

`free-merged-branch-ci.yml` fired on all four pull requests closed after it
merged and every run ended `startup_failure`: no job, no log, nothing cancelled.
The step passed the repository as `GITHUB_REPOSITORY`, and **Actions refuses any
`env` name with the `GITHUB_` prefix**, rejecting the run before a step starts.
A reserved name is not a runtime error, so nothing about it appears in a log —
`startup_failure` with no job is the whole symptom, and the only way to see it
is the run list.

It now passes `TARGET_REPO`; the script prefers that and falls back to the
automatic `GITHUB_REPOSITORY` for a by-hand run inside a checkout.

**Worth carrying: a workflow that fires and immediately `startup_failure`s shows
no red check on any pull request**, because no check run is created. The four
closed pull requests all looked clean while the cleanup had never run once.
Check `gh api .../actions/workflows/<file>/runs` for a new workflow's first few
firings rather than trusting the absence of a red.
