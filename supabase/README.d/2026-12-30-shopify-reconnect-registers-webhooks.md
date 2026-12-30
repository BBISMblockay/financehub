## Reconnecting a Shopify store registers its order webhooks again (`20261230090000`)

Shopify drops a store's webhook subscriptions on uninstall, so the stamp from before proves nothing and held
registration back for up to a week. A trigger on `shopify_connections` clears
`shopify_live_state.webhooks_registered_at` and sets `webhooks_dropped_at` in the write that reconnects the
store: closed to active, or a new token stored together with a new scope check. The next sync registers and
stamps again. A trigger on `shopify_live_state` refuses a stamp at or before `webhooks_dropped_at`, which is
what a sync already running during the reconnect would write. **Any new way to connect a store must write
`access_token` and `scopes_checked_at` in one update.**

Tests: `scripts/tests/shopify-install-database.test.mjs`.
