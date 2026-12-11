## 2026-12-11 — Marketing suite: Attribution load/layout fixes (Blake findings 1–5, 8)

Files: `v2/silo-attribution-product-scope.js`, `v2/silo-attribution-report.js`,
`v2/silo-attribution-page.js`, `v2/silo-attribution.html`, `v2/silo-attribution.css`,
`v2/silo-attribution-overview-ui.js`, `v2/marketing-overview.html`.
Static files only; no migration, nothing deployed.

After both automatic review cycles: category types are one store-scoped RPC after first paint
(not a chunked probe before `draw()`); a ≥1000 product match refuses the filter without discarding
the landed report; scorecard share and order-table mobile rules use classes instead of brittle
`nth-child`; Marketing Overview compare defaults to off and isolates prior loads with
`Promise.allSettled`; Attribution view tabs sit inside `#results`.
