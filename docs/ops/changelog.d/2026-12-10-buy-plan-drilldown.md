## 2026-12-10 — Buy plan: a category opens into its titles, a title into its sizes

`supabase/migrations/20261210170000_buy_plan_drilldown.sql` adds
`buy_plan_titles_v` and `buy_plan_sizes_v`, and `v2/buy-plan.js` lets a category
row on the Buy plan tab be opened into its titles and a title into its sizes.

The category's plan is divided by net-sales share, and the category's own open to
buy is divided by the same share into `buy_units` — the only quantity to order.
`gap_units` is signed and is a mix signal: title-level shortfalls do not net off
(119,269 units against a 4,736-unit category open to buy on production), which is
what the earlier per-title page was rejected for. Sizes are grouped by SKU and
weighted by units over the stock-series bucket nearest the workspace's mix window.
Whole units are allocated by largest remainder at both levels, so the children sum
to exactly what the parent was given: rounding each child's share on its own would
ask for 3 units of a 2-unit open to buy split three ways.

`20261210060000_buy_plan.sql` now drops `buy_plan_v` with `cascade`, because the
new views build on it and the composed rebuild re-runs every file.
