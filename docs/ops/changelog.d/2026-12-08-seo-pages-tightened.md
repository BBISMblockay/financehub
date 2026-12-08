## 2026-12-08 — Marketing/SEO — The four SEO pages are denser, filterable, and stop explaining themselves

**What was wrong.** SEO Studio set a 30px detail title over 18px boxes, 38px KPI
numbers and a ~190px queue card led by a 132px band of product photos, so about
three of 149 opportunities fitted on a screen; "Up next" could only be paged six
at a time, with no way to search it or narrow it. All four pages carried copy
that described the page rather than the reader's data — a "One page at a time…"
subtitle, a four-sentence paragraph under "The demand", two card feet of method
prose on Search performance, a 150-word scoring essay under Recommendations, and
an intro paragraph on Tasks.

Three faults came out of the same read, all live before this change:

* `seo-overview.html` hid **every** numeric table header (`.seo-table-adv th.num`
  without `.adv`), while the cells stayed, so Clicks, Change, Impr., CTR and Pos.
  read as five unlabelled columns of numbers until "More columns" was pressed.
* The Queries table's Prior and Days **cells** carried no `.adv`, so they showed
  while their headers did not.
* Beacon's `.bcn-table th` is right-aligned and wants `.bcn-th-left` for word
  columns; these tables never carried it, so every word header sat over
  left-aligned cells. `.sk-strip` likewise set `display:flex` without a
  direction, and `.bcn-card` is a flex **column**, so the Keywords freshness
  strip stacked its facts and centred them.

**What it does now.** Studio: 19px title, 12px box padding, 22px KPI numbers,
52px queue rows (34px thumb, title, path, small pills, the one number that
matters on the right), a 302px rail, and a filter block over the queue — search,
status, evidence, impressions, and sort by opportunity / impressions / best rank
/ A–Z, with a count that reads "12 of 149". Search performance: tighter grid, the
chart capped at 200px, one line of this-window facts in place of each `<details>`
foot, and a search / minimum-clicks / sort bar over Top search results. Keywords:
search, status and source over the keyword set; search and observed-state over
the rankings. Tasks: a search beside the state chips, and a row's lead action is
flat rather than a filled primary. Every filter runs over rows already loaded and
sends no query — each suite asserts the query count is unchanged.

**Files.** `v2/seo-studio.html`, `v2/seo-overview.html`, `v2/seo-keywords.html`,
`v2/seo-tasks.html`; tests `v2/tests/browser/seo-studio.test.js`,
`seo-tasks.test.js`, and two new suites, `seo-keywords-filters.test.js` and
`seo-search-performance-tops.test.js`.

**Measured.** All eight SEO browser suites green (seo-studio 87 checks,
seo-tasks 46, seo-keywords-filters 20, seo-search-performance-tops 24), plus
`scripts/tests/seo-overview.test.mjs`, `seo-suite.test.mjs`,
`performance-suite.test.mjs` and `marketing-charts.test.mjs`. Every page was
rendered in a real browser against the fake Supabase and read back against the
signed-off mockup.

**Applies or deploys on merge.** Neither: static files only, no migration and no
edge function.
