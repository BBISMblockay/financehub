## SEO Studio: the queue goes up before Shopify, and a timed-out read is retried

**What was wrong.** Blake, minutes after #1600 went live: "Seo studio load failing
now … Or multiple attempts." The page loaded on the second or third press of
Refresh.

Measured on production, as `authenticated` with Blake's own claims so RLS and
`active_company_id()` are the real ones: `seo_recommendations_v` runs **4.58 s**
against the **8 s** a browser statement is allowed (it was 3.32 s when
20261118210000 was applied, 2026-11-18). On top of that read the page waited for
two more round trips — Shopify's titles for the whole queue and the photos for
the open page — before it drew anything at all, so a slow moment on the database
read as a page that does not load.

**What it does now.**

- The queue is rendered as soon as the recommendations are grouped. Shopify's
  names and photos are read afterwards and the queue is drawn again when they
  land, so a row shows the name its path gives for a moment rather than nothing.
  The open page's own Shopify settings are still read before its detail, because
  the detail *is* those settings.
- A read that comes back with a statement timeout (57014) is tried once more.
  Only a timeout: a missing table or a refused read would fail the same way
  twice. Exactly one retry, pinned by a test.

**Not fixed here.** The 4.58 s is the real problem and it is a shared view, so it
is its own piece of work. From this plan: `seo_serp_run_keywords` is bitmap
scanned 450 times (7,988 heap blocks a loop) and `seo_serp_observations_v`'s
per-row `EXISTS` over `shopify_shop_domains` sequentially scans it ~11,500 times.

**Files.** `v2/seo-studio.html`; `v2/tests/browser/seo-studio-slow-load.test.js`
(new); `v2/tests/lib/harness.js` gains `failOnce`, which makes the first read of
a table fail with 57014.

**Measured.** 7 checks in the new suite, three mutations proved (drop the retry,
move the titles back in front of the first render, drop the retry's bound). All
112 browser suites and all 51 unit suites green.

**Applies or deploys on merge.** Neither: static files only.
