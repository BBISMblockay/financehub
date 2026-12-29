## Connecting a Shopify store starts its import (`20261229230000`)

`shopify_start_first_import(connection, user, reopened)` (service role only) switches a store's sync on and
queues its import. `shopify-oauth-callback` calls it; `shopify_claim_pending_install()` calls it through
`shopify_try_first_import()`, so a refused queue write undoes only the queueing and never the connection.
It leaves alone a store a person paused (`meta.sync_paused_at`) and a live store that has been imported.

Imported means a `sync_jobs` row with `job_type = 'history_import'` and `status = 'success'`. This function, the
worker and `v2/integration-enrolment.js` ask it the same way; a test holds the three together.
`integration_bootstrap_jobs.reimport` marks a store that was closed and connected again: the worker otherwise
cancels an import for a store that has been imported. Reusing a pending job restarts its failure budget by
raising `deferrals`; `attempts` never goes down, because it is the worker's ownership check.

Tests: `scripts/tests/shopify-install-database.test.mjs`.
