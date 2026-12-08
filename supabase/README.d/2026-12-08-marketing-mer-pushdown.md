## `v_marketing_mer_daily` is UNION ALL + GROUP BY (20261208110000)

Not a FULL OUTER JOIN any more, and the reason is the only thing worth
remembering here: the view's `day_date` used to be `coalesce(sp.day_date,
r.day_date)`, and a filter on a column like that cannot be pushed through a full
join, so every read aggregated the workspace's whole `sales_by_day` history and
then kept the days it was asked for — 16,922 ms for 90 days on the biggest
tenant, against an 8 s `authenticated` timeout. Unioned and aggregated once,
`day_date` is a grouping key, the filter reaches both base tables as an index
condition, and the same query is 250 ms.

Semantics are unchanged by construction: a (company, day) on only one side still
produces a row with 0 on the other, the zero-fill still covers a platform row
with no amounts (`spend` is nullable, and `sum()` of one NULL is NULL), the
grouping carries `company_entity_id`, the location join still matches
`slugify(location_code)` as the Shopify sync writes it, and GA4 rows are still
excluded from blended spend. `online_order_lines` keeps an explicit `::bigint`
because `sum(bigint)` is numeric.

`anon` is revoked here: it had held SELECT since `20260810230000` only because
that file granted nothing and took Supabase's defaults, and
`create or replace view` keeps an existing ACL. Nothing reached `anon` through
the view, but the drift fragment beside it reports CRITICAL when a public role
holds SELECT on a revenue view, which is the right default to keep. The same
default had also given `authenticated` and `service_role` the full `arwdDxtm`
set, so those are revoked too and SELECT granted back by name.

If a future edit reintroduces a full join, or groups by day without the company,
`supabase/verify_v2_schema.d/marketing_mer_daily_pushdown.sql` says so by name —
worth having, because such an edit keeps the numbers right and only stops the
page loading.
