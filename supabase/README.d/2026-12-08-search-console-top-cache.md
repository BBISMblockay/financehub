## The Search Console top-N cache (20261208080000)

`search_console_top_pages()` and `search_console_top_queries()` serve
`search_console_top_cache` for a window whose fingerprint still matches, and
aggregate live otherwise — same columns, same numbers either way. They are
STABLE and SECURITY INVOKER on purpose: Ask SILO reads them through
`chat_run_readonly_query()`, which is SELECT-only and refuses a volatile
function, and the cache's own RLS policy is the tenant boundary.

- **The key is `(company_entity_id, kind, days, end_day)`.** The page offers
  7, 28, 90 and 365 days plus a custom range, each with its own prior window, so
  no single pre-aggregate serves them. `search_console_top_window(p_days, p_end)`
  resolves that pair, and **both the refresh and the readers must ask there** —
  if they resolve it differently, keys are written and never found and the cache
  silently never hits.
- **Only `search_console_top_refresh()` writes**, and it writes only the caller's
  own company: it takes no company argument, and SECURITY DEFINER changes the
  role, not the session's JWT claims. One advisory lock per key.
- **Currency lives in `search_console_top_cache_state`**, not in the presence of
  rows, so a window that genuinely has no returned rows is cached rather than
  rebuilt on every page load.
- **The fingerprint watches `search_console_site_daily` only** — the newest day,
  the newest `synced_at`, the row count and the property set. That is safe
  because the sync writes a site row for every day it writes page or query rows,
  in the same run with the same `synced_at`. A hand-written change to the query
  table alone is not seen until the next sync.

The live aggregates are `search_console_top_pages_live()` and
`search_console_top_queries_live()`: the same text as before, renamed, and the
fallback for any window that is not cached.
