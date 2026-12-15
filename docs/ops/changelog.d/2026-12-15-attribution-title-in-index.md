## 2026-12-15 — Attribution: category + title in one index-only scan

Blake, on the live page: *"cat and product filtering still tough but working somewhat"*, then
*"timeouts, if you do product title plus category combo, cancels etc just not the greatest
loading"*.

Measured on production as `authenticated`, 30 days, Baseballism Online, Category = T-Shirts with
the title "vintage": **8,704 ms** for 323 matching orders. Narrowing to the category was already
cheap — an index-only scan of 344,298 entries, ~10,500 buffers. The cost was everything after it:
because `title` was not in the index, the title had to be checked against the **table**, once per
order the category left — 16,272 probes, ~83,000 buffers.

- Migration `20261215220000` replaces `shopify_order_lines_co_conn_type_order_idx` with
  `..._type_order_title_idx`: the same key columns in the same order, plus `title` as an
  **INCLUDE** column. Verified with hypopg before building, under RLS: the whole filter becomes
  one index-only scan with the title as a filter on the index tuple and no heap access.
- `matchingOrdersQuery` asks for the category and the title **together** in the `lines` CTE, so
  the `exists` is gone and `matched` is only the intersection with the period. The two shapes
  agree by construction — the `exists` wanted the type and the title on one line, which is
  exactly what the scan asks of a line — and the PGlite suite proves it on real tables,
  including the order whose type and title sit on different lines.
- **A title over a category is no longer refused for a wide range.** The gate existed for the
  per-order probe; the index scan is bounded by the category, not the period (the index carries
  no date), so "T-Shirts" is the same 345,549 entries over a year as over a month.

Three new mutations: `titleprobe`, `notitleinindex`, `keepoldindex`.

**Ordering note:** static files deploy on merge and the migration applies just after, so for the
few minutes between them a category-plus-title read runs the new shape against the OLD index —
and without `title` in the index that read is slower than the 8,704 ms it replaces, because it
must go to the heap for every line in the category rather than once per matching order. The same
is true, permanently, if the apply fails and rolls back, so a red `auto-apply-migrations` run on
this file has to be re-run and not left: re-applying `20261215220000` is the whole fix. The page
still answers in that state — the read is slow, not wrong — and a read the engine cancels now
retries (#1741) before the filter gives up.
