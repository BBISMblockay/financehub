## SEO recommendations cache, corrected (20261208050000)

Six faults in `20261208043000`, applied the same day and found by an
independent review of the merged change.

- `seo_recommendations_cache` had **no `stamp_company_entity_id` trigger**, which
  `verify_v2_schema.sql`'s check 6 requires of every public base table carrying
  `company_entity_id`. Production's verify was red on exactly that line.
- Its unique key was `(company, opportunity_class, keyword_id, device, keyword)`,
  but the derivation's grain is keyword × **run identity** (provider × device ×
  location_name × language_code × search_engine). A company recording a manual
  rank check emits two colliding rows, the refresh then raises duplicate-key
  forever, and both pages swallow it: that tenant's list freezes. The index is
  dropped — the cache is rebuilt delete+insert from one SELECT, so uniqueness
  was never what kept it honest.
- The refresh takes a **per-company advisory lock**. Two tabs opening after a
  sync could previously delete against each other's snapshot and leave two
  copies of every row.
- Currency moved to **`seo_recommendations_cache_state`**, one row per company.
  It used to be inferred from the presence of rows, so a workspace whose
  derivation yields zero rows re-ran the whole 4.6–6.1 s derivation on every
  page load.
- `seo_recommendations_source_stamp()` → **`seo_recommendations_source_fingerprint()`**,
  over all six inputs the derivation reads (rank checks, last ingested Search
  Console day, keyword set, our page captures, competitors' captures, and which
  domains count as ours — that last one decides the opportunity *class*), each
  with a row count so a DELETE moves it.
- **`seo_recommendations_uncached_v`** serves the live derivation to a company
  that has never been cached, so an empty `seo_recommendations_v` always means
  "no opportunities" and never "never computed". Ask SILO and the MCP read
  through `chat_run_readonly_query`, which is SELECT-only and cannot refresh.
  Deliberate definer wrapper; its tenant boundary is its own
  `= active_company_id()`.

Known and accepted: the fingerprint follows the newest **ingested** Search
Console day, not the 28-day rollup the recommendations read, so a sync whose
rollup refresh failed can leave a list built from the older rollup stamped
current for a day. Reading the rollup's window per company costs 176 ms on every
page load. In `docs/ops/bugs.md`.
