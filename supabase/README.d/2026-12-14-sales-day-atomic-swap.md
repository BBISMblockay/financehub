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
