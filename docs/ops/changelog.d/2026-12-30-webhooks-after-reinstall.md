## 2026-12-30: a reinstalled Shopify store goes live again at once

Shopify removes a store's order webhooks when the app is uninstalled, but SILO kept the stamp from
before and re-registered them only a week later, so new orders waited for a scheduled sync while
Integrations still said "Live". Connecting now clears `shopify_live_state.webhooks_registered_at`
(`20261230090000`), so the sync it starts registers them again. Found walking uninstall and reinstall
on the development store.
