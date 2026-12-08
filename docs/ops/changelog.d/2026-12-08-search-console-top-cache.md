## 2026-12-08 — Search Console top pages and queries: a per-window cache

The 90-day pick on `/v2/seo-overview.html` did not merely feel slow. Measured on
production as `authenticated`, with a profile whose active company is the biggest
Search Console tenant:

| Call | Time |
|---|---|
| `search_console_top_pages(90)` | **9,437 ms cold** — past the 8s limit, so cancelled |
| `search_console_top_queries(365)` | 3,871 ms |
| `search_console_top_pages(365)` | 3,411 ms warm |
| `search_console_top_queries(28)` | 2,167 ms |
| `search_console_top_pages(28)` | 1,705 ms |
| `search_console_overview(365)` | 50 ms — already fine, untouched |

The 28-day queries call aggregates 125,418 current-window rows and 102,910
prior-window rows to return 25. The plan is already the right one — an index-only
scan with the company and the day range as index conditions — and it heap-fetched
121,522 of those rows, because the nightly sync upserts the whole window and the
visibility map never settles. No index fixes that; the only way down is to stop
reading 228,000 rows for 25 answers.

**What changed.** `search_console_top_cache` holds the top 200 for one company,
one kind and one window, with `search_console_top_cache_state` carrying what it
was built from. `search_console_top_refresh(kind, days, end)` rebuilds one key
when the fingerprint has moved — definer only to be allowed to write, no company
argument, one advisory lock per key so two tabs do not both pay — and
`/v2/seo-overview.html` calls it for both kinds before it reads.

**The window is part of the key** because the page offers 7, 28, 90 and 365 days
plus a custom range, each with its own prior window beside it, and a window ends
on the newest finalised day rather than on a week or month boundary, so there is
no single pre-aggregate the picks can be summed from. A smaller `p_limit` is a
slice of a warm key, not a key of its own.

**`search_console_top_pages()` and `search_console_top_queries()` keep their
names, signatures, columns and STABLE read-only behaviour.** They serve the cache
when the window is current and aggregate live when it is not, so Ask SILO — which
reaches them through `chat_run_readonly_query()`, a SELECT-only engine that
refuses a volatile function — is unchanged, and an uncached window answers slowly
rather than erroring. The live bodies were moved to `*_live` with
`ALTER FUNCTION ... RENAME`, so not a line of either aggregate was retyped.

The readers branch in plpgsql rather than unioning the live call: a set-returning
function in the `FROM` of a branch is executed and then filtered, so a SQL union
would pay the 9s aggregate on every cache hit. A test deletes the live function
behind the cache's back and asserts the served answer is unchanged, and a
`union-not-branch` mutation puts the union back.

**Known limit, written down rather than left to be discovered:** the fingerprint
reads `search_console_site_daily` (586 rows) and not the 2.8M-row query table,
which is safe because of a property of the sync — `search-console-sync-core.mjs`
upserts the site rows for every day it upserts page or query rows, in the same
run with the same `synced_at`, and its retirement sweep runs after that. A
hand-written change to the query table alone is not seen until the next sync; a
test pins exactly that.

20 checks in `scripts/tests/search-console-top-cache-database.test.mjs`, eleven
mutations, all eleven caught, plus an unknown mutation name. A new drift-check
fragment covers the grants, RLS, the STABLE/invoker contract on the readers, the
definer refresh and the window resolver whose loss would make the cache silently
never hit.
