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
flat rather than a filled primary. Every filter narrows rows already loaded and
sends no query — each suite asserts the query count is unchanged. On Studio the
photos for rows a filter reveals are a separate, debounced load, and Shopify's
own page titles are now read for the whole queue at load, so searching a
collection title finds a page the reader has not paged down to yet.

**Files.** `v2/seo-studio.html`, `v2/seo-overview.html`, `v2/seo-keywords.html`,
`v2/seo-tasks.html`; tests `v2/tests/browser/seo-studio.test.js`,
`seo-tasks.test.js`, and two new suites, `seo-keywords-filters.test.js` and
`seo-search-performance-tops.test.js`.

**Review cycle 1** found nine things and all nine are fixed here: the Top
search results sort reorders the top 25 **by clicks** and the foot now says so;
a `clicks_change` of NULL ("not returned") sorted among the zeroes and now sorts
last; a table emptied by a filter kept printing its foot; a sort counted as a
filter, so a window with no data blamed the reader's controls; Studio's search
read a path-derived name until a row's photos loaded; filtering fired a media
load per keystroke; a missing-category cluster's impressions are a 90-day total
and were compared against 28-day figures unlabelled; the queue's rank showed the
best keyword rather than the observed range; and the Keywords rankings foot
counted the filtered rows as though they were the tracked set.

**Review cycle 2** found ten more, all fixed here. The two that could show a
wrong number: `products_master` is one row per SKU, not per product, so the
flat 600-row cap on the title read silently left the handles past it with a
path-derived name — it is paged now; and the Keywords tracking foot said
"Mondays, 09:15 UTC" while `seo-serp-sync.yml` is `cron: "37 8-23/3 * * 1"`,
six Monday slots from 08:37. The rest: a reload restores the filter controls,
so Studio, Search performance and Tasks now read them before the first render;
the Top-results feet and the Prior/Change headers say which window they measure
against; a Studio photo load that wrote something now repaints even if a newer
one started; the four-tile row is a class, so a phone can rewrap it; the
keyword-set facts worth keeping (a capped run asks the highest-priority, oldest
keywords first; Depth 20 yields about 16-19 organic results) are back beside
their own inputs rather than as a paragraph; Refresh opens the first page of
the FILTERED queue; and a 90-day cluster total no longer clears a 28-day
minimum or leads the impressions sort — it sorts last, the way a missing value
does. Five mutations pin the new behaviour.

**Automated review** then found one more, fixed here: at boot the queue asked
for the photos of the first twelve rows of the UNFILTERED queue, so a reload
that restored a filter whose matches sit past the first 24 pages drew them
blank until a control changed. The new `seo-studio-restored-filter.test.js`
serves the page with its search box already filled, the way a browser restores
it, and pins both the first render and those photos.

**Measured.** All seven SEO browser suites green (seo-studio 92 checks,
seo-tasks 46, seo-keywords-filters 22, seo-search-performance-tops 30,
seo-search-performance-range 17, seo-keywords-task 9,
seo-studio-restored-filter 6), plus
`scripts/tests/seo-overview.test.mjs`, `seo-suite.test.mjs`,
`performance-suite.test.mjs` and `marketing-charts.test.mjs`. Every page was
rendered in a real browser against the fake Supabase and read back against the
signed-off mockup.

**Applies or deploys on merge.** Neither: static files only, no migration and no
edge function.
