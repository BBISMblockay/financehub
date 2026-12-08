## 2026-12-08 — SEO recommendations read from a cache instead of being derived per load

`/v2/seo-studio.html` was failing to load. Measured on production as the tenant's
own JWT, `seo_recommendations_v` took **4.58 s** and **6.09 s** on a second run,
against the 8 s an `authenticated` statement gets. Almost all of it was one
per-row `EXISTS` over `shopify_shop_domains` inside `seo_serp_observations_v` —
about 17,900 executions of a 32-row scan. An expression index does not help; the
planner keeps the seq scan because 32 rows is too small to index, and the cost is
the repetition.

Migration `20261208043000_seo_recommendations_cache.sql`:

- the derivation keeps its exact text, renamed to `seo_recommendations_live_v`,
  and is now service-role only
- `seo_recommendations_cache` holds one row per opportunity per company, with the
  `refreshed_at` and `source_stamp` it was built from; RLS, select-only for
  `authenticated`, no write grant and no write policy
- `refresh_seo_recommendations_cache()` rebuilds one company's rows when
  `seo_recommendations_source_stamp()` (its SERP runs, its last ingested Search
  Console day, its keyword set) has moved, and answers `-1` otherwise. It takes
  no company argument: it writes only where `active_company_id()` says, which is
  the caller's own company, because SECURITY DEFINER changes the role and not the
  session's JWT
- `seo_recommendations_v` keeps its name, its 31 columns and its order, and now
  reads the cache

The SEO Studio and the SEO Keywords tab call the refresh before they read, and
read what is there if it fails.

**Measured after, same tenant, same rows:** `seo_recommendations_v` **4.5 ms**,
the refresh **2.6 ms** when the cache is current. Equivalence proved with an md5
over every column of every row for both workspaces — 205 rows and 162 rows,
identical fingerprints.
