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
was built from. One writer core takes an explicit company, behind two doors:

- **`search_console_top_warm_all()`, service role, called by the nightly sync
  and by the backfill** — this is what actually fixes the big windows. A browser
  cannot build them: `authenticated` is capped at 8s, and a
  `set statement_timeout` inside a function does **not** raise that (the timer is
  armed before the function is entered — `20260915000000` measured it on this
  server and removed such a clause). At the 200 rows the cache stores the
  365-day aggregate is **12.9s for queries and 7.6s for pages**, so a
  browser-side warm of that window is always cancelled and writes nothing.
- **`search_console_top_refresh(kind, days, end)`, authenticated** — no company
  argument and no force, so a reader can only rebuild its own company's key and
  only when the fingerprint says it is stale. `/v2/seo-overview.html` fires it
  *alongside* the reads, never before them: awaiting a warm that cannot finish
  would make a cold window cost the aggregate twice, serially.

A `search_console_top_write` sweep drops any key untouched for 30 days: `end_day`
is part of the key and `synced_at` only moves forward, so a key for a window that
has passed can never match again, and without a sweep the table would grow by
four presets × two kinds × up to 200 rows per company per day forever.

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
rather than erroring. The live bodies are `20260910210000`'s own text with **one expression
parameterised** (`active_company_id()` → `coalesce(p_company, …)`) so the
service-role warm can name a company; they are revoked from `authenticated`, and
`search_console_top_fallback()` — definer, no company argument — is how a reader
reaches them for its own company. A test lifts the ORIGINAL text out of
`20260910210000`, applies it under a second name and asserts the two return the
same rows, which is what makes keeping a copy safe.

The readers branch in plpgsql rather than unioning the live call. Measured
rather than assumed: an uncorrelated `where not exists (hit)` over a
set-returning function becomes a one-time filter, so today the aggregate is
usually skipped — but that is a plan, not a contract, and an `if` is a promise.
A test parks the live aggregate behind the cache's back and asserts the served
answer is unchanged.

**Known limit, written down rather than left to be discovered:** the fingerprint
reads `search_console_site_daily` (586 rows) and not the 2.8M-row query table,
which is safe because of a property of the sync — `search-console-sync-core.mjs`
upserts the site rows for every day it upserts page or query rows, in the same
run with the same `synced_at`, and its retirement sweep runs after that. A
hand-written change to the query table alone is not seen until the next sync; a
test pins exactly that.

Review cycle 2 added four more guards, each a way the page could have gone back
to failing with nothing red anywhere: the sync's sweep **forces** a rebuild
(the sync upserts site rows before it retires superseded detail rows, so a
browser refresh landing in that gap would stamp a current fingerprint onto
pre-sweep rows); a sweep that fails any key now **raises with the counts**
instead of returning a key count a sync would log as success; the fingerprint
stores `synced_at` as an **epoch** rather than a timestamp cast, because it is
written in the sync's session and compared in the browser's and `::text` renders
in the session's `TimeZone`; and both cache tables are **hidden from the model
and the Developer API** (`is_hidden` is that allowlist since 20261030110000), so
nothing selects a stale key straight out of the plumbing. A reader may also hold
at most 200 keys, because a window never seen before has no fingerprint to
compare and nothing else bounded it.

29 checks in `scripts/tests/search-console-top-cache-database.test.mjs`, eighteen
mutations, all eighteen caught, plus an unknown mutation name — and the header's
mutation list is itself asserted against the code, so a documented command that
would abort fails the suite. A new drift-check
fragment covers the grants, RLS, the STABLE/invoker contract on the readers, the
definer refresh and the window resolver whose loss would make the cache silently
never hit.
