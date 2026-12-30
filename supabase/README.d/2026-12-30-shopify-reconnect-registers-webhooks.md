## Reconnecting a Shopify store registers its order webhooks again (`20261230090000`)

`shopify_start_first_import()`, which every install, reinstall and in-app connect calls, now clears
`shopify_live_state.webhooks_registered_at`. Shopify drops the subscriptions on uninstall, so the old stamp
proved nothing and held registration back for up to a week. The next sync registers them and stamps again.
It clears the stamp for a paused or already imported store too, because those also lost theirs.

Tests: `scripts/tests/shopify-install-database.test.mjs`.
