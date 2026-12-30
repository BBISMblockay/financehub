## 2026-12-30: a reinstalled Shopify store goes live again at once

Shopify removes a store's order webhooks when the app is uninstalled, but SILO kept the stamp from
before and re-registered them only a week later, so new orders waited for the nightly sync while
Integrations still said "Live". A stamp older than `shopify_connections.reopened_at` no longer counts:
the import that starts on reconnect registers the webhooks again, and Integrations says "Live" only
once it has. Found walking uninstall and reinstall on the development store.
