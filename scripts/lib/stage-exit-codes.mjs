// scripts/lib/stage-exit-codes.mjs -- the exit codes a sync script uses to
// tell the first-connect drainer something an exit code alone would lose.
//
// A bootstrap stage is a child process (see scripts/integration-bootstrap.mjs),
// so its whole report to the drainer is an exit code. Zero means "this stage
// did its work" and anything else means "it failed" -- which leaves no way to
// say the two things that are neither:
//
//   DEFERRED (75) -- another sync holds this connection's lease. Nothing was
//     attempted and nothing is wrong; the row goes back to pending without
//     spending a retry.
//
//   NOTHING TO DO (76) -- the stage ran, found that the SERVER is not
//     configured to reach this provider, and imported nothing. Measured on
//     production 2026-12-04: Baseballism's Amazon Ads first sync exited 0
//     after `[skip] AMAZON_ADS_CLIENT_ID/SECRET not set`, so the queue
//     recorded `kpis done in 1s` and the Integrations page said "Amazon Ads
//     first sync complete" over an empty table. A first sync that imported
//     nothing must never read as one that worked, so this code makes the
//     drainer record the stage SKIPPED with its reason -- which the page
//     already renders as a warning naming the missing prerequisite.
//
// Both are for a TARGETED run (one connection, dispatched by the drainer). A
// nightly sweeping every connection must keep exiting 0 when it skips one of
// many, because there the skip is not the run's outcome.
export const STAGE_EXIT_DEFERRED = 75;
export const STAGE_EXIT_NOTHING_TO_DO = 76;
