## 2026-12-21 — Meta spend per product, beside what that product actually sold

Marketing Performance has a **Products** tab. The Meta sync asked for no breakdown at all, so ad grain was
the floor and nothing said which products the catalog ads were pushing. It now makes a third, fail-soft
request (`breakdowns=product_id`, campaign grain) into `meta_product_performance_daily`, and
`meta_product_spend()` sets that spend beside the product's own `sales_by_day` for the same window.

Two things the measurement changed about the design. Meta charges a catalog ad's spend to whichever
variant it rendered — 89% of one real product's spend landed on a single size — so every number on the
tab is rolled to the product and the size split is drill-down only. And Meta's claimed revenue runs well
above real sales, because it credits a product that appeared in the ad; a row is flagged on SILO's own
net sales, never on Meta's claim.
