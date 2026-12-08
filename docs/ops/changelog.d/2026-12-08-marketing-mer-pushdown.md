## 2026-12-08 — Marketing MER: 16.9 s to 0.25 s, same numbers

`v_marketing_mer_daily` FULL OUTER JOINed blended ad spend to Shopify online
revenue, and its `day_date` was `coalesce(sp.day_date, r.day_date)`. A filter on
that column cannot be pushed through a full join — either side may be the NULL
one — so the planner applied it above the join and every read aggregated the
**whole history** of `sales_by_day` for the workspace before keeping 90 days of
the result. Measured on production as `authenticated` for the biggest tenant,
with `/v2/marketing-overview.html`'s own 90-day query:

| | Time | Sales rows read |
|---|---|---|
| Before | **16,922 ms** | 1,280,685 |
| After | **250 ms** | 97,795 |

against an 8 s `authenticated` statement timeout — so this read was one busy
moment from cancelling, and `pg_stat_statements` already showed a 7.95 s max.

Migration `20261208110000_marketing_mer_daily_pushdown.sql` unions the two sides
and aggregates once, so `day_date` is a real grouping column and the planner
pushes a filter on it into both branches as an index condition
(`idx_marketing_kpis_daily_co_day`, `sales_by_day_co_day_cover_idx`). The fix is
the shape: no index, no cache, no stored copy.

One grant does change, and only because it was never deliberate: `anon` has
held SELECT on this view since `20260810230000`, which granted nothing and so
took Supabase's defaults (measured on production 2026-12-08). No row ever
reached `anon` through it — it is `security_invoker` and the policies under it
answer the caller — but every comparable view in this schema revokes `anon` by
hand, so this one does too. The same default also gave `authenticated` and
`service_role` the whole `arwdDxtm` set; those are revoked as well and SELECT is
granted back by name, so the ACL now says only what is true (DML on an aggregate
view is rejected regardless, so nothing is taken away).

Nothing else changes. Same name, same columns in the same order and types, same
zero-fill, a (company, day) present on only one side still appears, and
`v2/marketing-overview.html` is untouched. Proved on production before the
rewrite was written: across every company and all history both definitions
return 4,758 rows with `except` empty in both directions.

Tests: `scripts/tests/marketing-mer-pushdown-database.test.mjs` — 19 checks on
real PostgreSQL. It applies the original view, materialises its answer, applies
the new file over it and compares row for row, then pins the one-sided days, the
`bigint` column, the tenant key in the location join, the slugified match, the
GA4 exclusion, that `anon` is revoked and `authenticated` holds SELECT alone,
and that the day filter lands below the aggregate. 20 checks, 10 mutations, each
proved to fail the suite.
