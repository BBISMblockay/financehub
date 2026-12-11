## 2026-12-11 — No return on spend under a product scope

Files: `v2/silo-attribution-report.js`, `v2/silo-attribution-overview-ui.js`,
`v2/silo-attribution.html`, `v2/tests/browser/silo-attribution-overview.test.js`,
`.github/workflows/attribution-tests.yml`. Static only.

Marketing spend is always the whole store's. With a product filter on, Attribution's net
sales is a slice of it, so sales ÷ spend is not a return — and the page was showing one in
the Return on spend KPI, in the scorecard's Return column, in its total and in the prose
findings. #1648 taught `buildSummaryPrompt` to say the figure is not meaningful under scope
while leaving all four on screen. They are withheld now ("Not available under product
scope") and come back when the filter comes off. Three mutations pin it.

The one finding that judges spend went the same way (review cycle 1): "Meta Ads spent $X
with no sales · check its tracking links" used store-wide spend against a scoped net, so a
channel selling other products but not the filtered one was blamed for its UTMs. Suppressed
under scope, with its own regression case and mutation.
