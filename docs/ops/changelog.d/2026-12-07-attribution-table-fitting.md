## 2026-12-07 — Marketing — The Attribution handoff grid fits the screen

Files: `v2/silo-attribution-journey-map.js`, `v2/silo-attribution-journey-map-ui.js`, `v2/silo-attribution.css`, `v2/silo-attribution.html`, `scripts/tests/silo-attribution-journey-map.test.mjs`, `v2/tests/browser/silo-attribution-overview.test.js`, `.github/workflows/attribution-tests.yml`, `docs/ops/silo-attribution.md`. Static files only, no migration, nothing deployed.

Blake, with a screenshot of the handoff grid on a real workspace: *"attribution: content tables need better fitting like the mockup had"*, then *"i think centering the title copy and limiting words there would be good too"*. The screenshot showed four separate faults at once, and each has its own cause.

**The row labels printed over their own numbers.** `th[scope=row]` was a bare `display:flex` cell with `white-space:nowrap`, so it sized itself to the longest channel name and overflowed: "Meta Social — Unspecified" sat on top of its count, and so did "Google Organic Shopping". The name is now a `.attr-rowname` span that truncates with an ellipsis inside its cell, with the full name on hover.

**The column headers were clipped**, reading "Unspecifie". They wrap now instead.

**Eighteen columns.** A workspace with eighteen channels makes an eighteen-column grid that no screen fits and no person reads. The grid shows the busiest `MATRIX_CAP` (10) channels by its own two totals and folds the rest into one row and one column, `Other channels`. **Nothing is dropped**: `foldMatrix()` merges the folded cells, keeps their orders, and a test asserts both totals and the cell count are unchanged by the fold — a handoff between two folded channels lands in the folded cell rather than disappearing. A workspace inside the cap is left exactly as it was, with no "Other channels" row at all.

**And the column widths were whatever the browser decided.** The grid is `table-layout:fixed` now with a declared `<colgroup>` — 168px for the name, 66px for each number — and a table minimum that fits them, inside the wrap that already scrolls sideways. Auto layout squeezed the name column to about 90px on a 390px phone whatever its `min-width` said, and every channel read "Or…".

Riding along, from the same two messages: the card titles are short and centred ("Channel handoffs", "Channels per order", "Where orders start and close"), and the explainer sentences under them are gone, which is the standing no-self-explaining rule. The one line kept is "N of M orders have a full visit history", because that is a fact about the workspace's own data rather than a description of the page.

Verified in a real browser at 1440px and at 390x844 against a fixture of eighteen channels with the same long names as Blake's screenshot: no clipped header, no label spilling its cell, no page-level horizontal overflow, and the grid scrolls inside its card on the phone. 10 unit checks and 29 browser checks; **21 mutations proved in CI**, two new (`matrixcap`, which stops folding, and `rownamespill`, which takes the truncation off the name).
