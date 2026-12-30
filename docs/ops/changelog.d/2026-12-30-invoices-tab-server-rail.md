## 2026-12-30 — Accounting — The Invoices tab follows the server's workspace, not the tab's cached one

Follow-up to #2048 (its independent review landed after the merge). With a Stripe
workspace cached in this browser tab, another tab switching the account to a
Shopify-billed one, and the profile or entity read failing here, the Accounting
strip kept the Invoices tab for the whole load. Invoicing itself refused.

`v2/nav-config.js` now asks one question for all three surfaces, about the
workspace the server has active (`active_company_id()`, then
`billing_source_for_company()`, then `billing_entitlement()`), and remembers the
answer under that workspace. `v2/silo-chrome.js` asks it too when the company
could not be reconciled. An older read can no longer overwrite a newer one.

`v2/accounting-suite.js` builds a new strip only when its tabs changed, and keeps
keyboard focus across the redraw. `invoicing.html` and `integrations.html` load
`nav-config.js` with a version so a cached copy cannot leave them without the
reader. Static files only.
