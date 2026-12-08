## The Search Console top-N cache (20261208080000)

`search_console_top_pages()` and `search_console_top_queries()` serve
`search_console_top_cache` for a window whose fingerprint still matches, and
aggregate live otherwise — same columns, same numbers either way. They are
STABLE and SECURITY INVOKER on purpose: Ask SILO reads them through
`chat_run_readonly_query()`, which runs the statement in a **read-only
transaction** — so a reader that refreshed the cache itself would be refused —
and the cache's own RLS policy is the tenant boundary, restated as an explicit
`company_entity_id` predicate for any caller whose role bypasses RLS.

- **The key is `(company_entity_id, kind, days, end_day)`.** The page offers
  7, 28, 90 and 365 days plus a custom range, each with its own prior window, so
  no single pre-aggregate serves them. `search_console_top_window(p_days, p_end)`
  resolves that pair, and **both the refresh and the readers must ask there** —
  if they resolve it differently, keys are written and never found and the cache
  silently never hits.
- **`search_console_top_warm_all()` is what makes the big windows fast**, and it
  is service-role only, called by the nightly sync and the backfill. A browser
  cannot build them: `authenticated` is capped at 8s, a `set statement_timeout`
  inside a function does not raise that (20260915000000), and the 365-day
  aggregate is 12.9s at 200 rows.
- **`search_console_top_refresh()` is the reader's door**: no company argument,
  no force, so it can only rebuild its own company's stale key. One advisory
  lock per key. The page fires it alongside the reads, never before them.
- **Keys untouched for 30 days are swept** by the writer, because `end_day` is
  part of the key and a passed window can never match again. A reader may hold
  at most 200 keys: a window never seen before has no fingerprint to compare, so
  nothing else bounds how many a loop over `p_end` could write.
- **The sync's sweep forces a rebuild**, and raises with the counts if any key
  failed. It upserts the site rows before it retires superseded detail rows, so
  a browser refresh landing in that gap can stamp a current fingerprint onto
  pre-sweep rows; an unforced sweep would then believe it.
- **Both tables are hidden in `silo_chat_schema_catalog`** — since 20261030110000
  `is_hidden` is also the Developer API and SILO MCP allowlist — so nothing
  selects a stale key straight out of the plumbing instead of asking the RPC.
- **Currency lives in `search_console_top_cache_state`**, not in the presence of
  rows, so a window that genuinely has no returned rows is cached rather than
  rebuilt on every page load.
- **The fingerprint watches `search_console_site_daily` only** — the newest day,
  the newest `synced_at` **as an epoch** (a `::text` cast renders in the
  session's `TimeZone`, and this is written in the sync's session and compared in
  the browser's), the row count and the property set. That is safe
  because the sync writes a site row for every day it writes page or query rows,
  in the same run with the same `synced_at`. A hand-written change to the query
  table alone is not seen until the next sync.

The live aggregates are `search_console_top_pages_live()` and
`search_console_top_queries_live()`: the same text as before, renamed, and the
fallback for any window that is not cached.
