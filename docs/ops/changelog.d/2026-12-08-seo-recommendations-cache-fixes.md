## 2026-12-08 — Six faults in the SEO recommendations cache, and the gap it left for Ask SILO

An independent review of what #1606 landed on `main` (its own review never
completed — Blake merged mid-cycle) found six. Each reproduced on production
before being fixed, in `20261208050000_seo_recommendations_cache_fixes.sql`:

1. **No stamp trigger** on `seo_recommendations_cache`. `verify_v2_schema.sql`'s
   check 6 returned `MISSING — no stamp trigger on: seo_recommendations_cache`
   on production, so `deployment-drift-check.yml` was red until this applied.
2. **A unique key that could not hold the derivation's grain** — keyword × run
   identity, not keyword × device. A tenant with a manual rank check would have
   collided and had its list frozen by a duplicate-key error both pages swallow.
   Index dropped.
3. **An unserialised delete+insert.** Two tabs after a sync could leave two
   copies of every row. Per-company advisory lock.
4. **Currency inferred from the presence of rows**, so a company with no
   opportunities re-ran the 4.6–6.1 s derivation on every page load — the exact
   failure the cache exists to fix. Currency now lives in
   `seo_recommendations_cache_state`, one row per company, where zero rows is an
   answer.
5. **A currency test watching three of six inputs.** The derivation also reads
   `page_inspections`, `seo_competitor_page_inspections` and
   `shopify_shop_domains` — and that last decides `is_own_domain`, hence
   `our_position` and the opportunity *class*, so a changed shop domain left a
   list that was wrong, not merely old, for up to a week. Replaced by
   `seo_recommendations_source_fingerprint()` over all six, each with a row
   count so a DELETE moves it.
6. **An empty list Ask SILO would read as "no opportunities."** Nothing seeds
   the cache but a browser opening the SEO pages, and `chat_run_readonly_query`
   is SELECT-only. `seo_recommendations_uncached_v` now serves the live
   derivation to a never-cached company — slow and correct instead of fast and
   wrong — and returns nothing once that company has a state row.

Both pages now read the refresh's `error` (supabase-js resolves rather than
throws, so the old `try/catch` could never see one) and log it, and SEO Studio
says "the list could not be rebuilt just now" instead of sending the reader
after a rank check they already have.
