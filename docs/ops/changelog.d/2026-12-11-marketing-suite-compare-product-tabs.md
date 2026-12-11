## 2026-12-11 — Marketing suite: prior-period compare, Attribution product scope, sticky view tabs

Files: `v2/silo-period-compare.js`, `v2/silo-attribution-product-scope.js`, `v2/silo-attribution.html`,
`v2/silo-attribution.css`, `v2/silo-attribution-report.js`, `v2/silo-attribution-page.js`,
`v2/silo-attribution-overview-ui.js`, `v2/marketing-overview.html`,
`scripts/tests/silo-period-compare.test.mjs`, `scripts/tests/silo-attribution-product-scope.test.mjs`.
Static files only; no migration, nothing deployed.

Three UX upgrades from the Marketing suite mockup:

1. **Compare to** on Marketing Overview (default: prior period) and Attribution (default: off, to
   protect load time). KPI footnotes show ▲/▼ vs the equal-length prior window or the same dates
   last year. Attribution Channels adds a vs-prior column when a prior report loads.
2. **Product title + category** on Attribution. After the full-period reconciliation, matching
   `shopify_order_lines` rows scope Overview / Channels / Journeys / Orders together. A scoped net
   never claims a Shopify day tie-out.
3. **Sticky view tabs above KPIs** on both pages so switching tabs no longer relocates navigation.
