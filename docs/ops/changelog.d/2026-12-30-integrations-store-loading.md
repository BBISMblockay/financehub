## 2026-12-30 — Integrations — "No stores connected" is said only after the stores are read

The page's markup said "0 connected", "No stores connected" and offered "Add Shopify store" from the
first paint, so a workspace with a connected store looked disconnected until `shopify_connections`
answered, and for good when that read failed. The manual Shop domain / Client ID / Client secret form
was one press away the whole time.

`v2/integrations.html` now starts on "Loading stores…", with the totals as dashes and no way to add a
store. The read decides what follows: the stores, the same empty state and Add button as before,
"Admin access required", or "Stores could not be loaded" with Try again. A refresh that fails leaves
the rows already on screen alone, and the next read that works takes its message down.

Test: `v2/tests/browser/integrations-store-loading.test.js` records every frame from the press on the
Integrations tab to the store row, with 13 mutations. Static files only: no migration, no function
to deploy.
