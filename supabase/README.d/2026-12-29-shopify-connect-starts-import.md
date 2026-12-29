## Connecting a Shopify store starts its import (`20261229230000`)

`shopify_start_first_import(connection, user, reopened)` (service role only) switches a store's sync on and
queues its import. Both connect paths call it: `shopify_claim_pending_install()` and `shopify-oauth-callback`.
It leaves alone a store a person paused (`meta.sync_paused_at`) and a live store that already has import history.

`integration_bootstrap_jobs.reimport` marks a store that was closed and connected again: the worker otherwise
cancels an import for a store with history. Job types that are not an import (`test_connection`,
`inventory_snapshot`, `live_day_refresh`) are listed in this function, the worker and
`v2/integration-enrolment.js`; a test holds the three together.

Tests: `scripts/tests/shopify-install-database.test.mjs`.
