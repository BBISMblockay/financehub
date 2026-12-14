## A day's sales are swapped, not deleted and refilled (20261214190000)

`sales_by_day_rebuild` is staging for one day-rebuild: `(token, company_entity_id,
row jsonb, staged_at)`, service-role only, RLS on, no policy for anybody. The
sync stages its rows there in chunks and then calls
`shopify_commit_sales_day_rebuild(p_token, p_company, p_shop, p_source, p_start,
p_end)`, which in ONE transaction deletes that shop's sales rows for that source
inside the window and inserts the staged rows `on conflict (row_hash)`.

Why staging rather than one payload: a rebuild covers a contiguous run of days
and one busy day alone reaches 3,147 rows.

Why `total_orders > 0` on the delete: refund rows are dated by the refund's own
date, come from orders the rebuild's fetch never covered, and are immutable and
additive. They are refreshed by hash, never purged.

The function is SECURITY INVOKER on purpose — only the service role calls it,
and the service role already bypasses RLS, so a definer here would be a second
way into `sales_by_day` for anybody who ever gained EXECUTE.

It takes `pg_advisory_xact_lock` on company + shop + source before the delete.
Atomicity alone is not enough: two rebuilds of one day (the nightly run and the
minute refresh, each from its own fetch) would otherwise interleave so that the
later one's DELETE never sees the earlier one's INSERT, and a line cancelled
between the fetches survives both swaps. Keyed per shop rather than per window
because rebuild windows overlap partially. Proved by
`scripts/tests/sales-day-swap-concurrency.test.mjs`, two real connections.

`p_synced_at` is the stamp of the fetch the caller is carrying. Under the same
lock the swap collects the days whose stored rows are NEWER than it and leaves
those days untouched, reporting them as `superseded_days` — otherwise a slow
nightly run would undo a day the minute refresh had just corrected. Per day, not
per window, so a run whose newest day was overtaken still rebuilds the rest.
NULL means no judgement, for a caller with no fetch of its own. The
six-argument shape is dropped in the same migration: left in place a caller
omitting the stamp would resolve to it and skip the check.
