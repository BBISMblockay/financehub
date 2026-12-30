## 2026-12-29 — CI — Checks run what a change can reach, and main's runs finish

460 runs over 14 hours took about 12,000 runner minutes. The 20 Affiliate Studio
shards were a quarter of it and started for any stylesheet; every database job
started for any page or test; and the next merge cancelled 14 of main's 17 page
runs and 22 of its 26 logic runs.

* `scripts/lib/ci-scope.mjs` follows a changed script or stylesheet to the pages
  that load it, and an ordinary page or test to the database jobs that read it.
  Schema, functions, scripts, sign-in, permission and money pages, manifests, the
  workflow itself and anything unknown still run everything.
* `scripts/lib/ci-passed.mjs`: one verdict a workflow, always runs, fails closed.
* Only a newer commit on the same pull request supersedes a run. A push to main
  is judged on what it changed; everything runs once a day.
* `scripts/lib/each-guard.sh` runs a sweep several guards at once, after the
  untouched suite has passed at the same load. Affiliate Studio's 289 guards take
  8 runners instead of 20. The same for the five long Ask SILO sweeps.
* A closed pull request now gives back every test workflow it started.

No assertion or guard was removed. To undo it, revert the merge: nothing outside
the repository changed. No migration, no function deploy.
