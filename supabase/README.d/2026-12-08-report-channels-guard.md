## The tenant guard on silo_orders_day_v (20261208060000, hardened 2026-12-08)

`silo_orders_day_v` is a definer view: its own explicit
`company_entity_id = active_company_id()` filters are the tenant boundary, in
three places — the rolled-through CTE, the rolled branch and the live tail.
`verify_v2_schema.d/report_channels_from_orders_day.sql` guards them, and what it
can and cannot promise matters, because two earlier shapes failed open:

- a presence test fires only if every filter goes;
- counting the comparison and requiring `< 3` passes when one is pulled and a
  redundant one is added elsewhere.

It now requires **each set-operation leg** to carry at least one filter — that
arm, not the count, is what catches a new *unguarded* branch, which adds no
comparison for any count to see. The split is on `UNION`, `EXCEPT` and
`INTERSECT`, with or without `ALL`, because a leg attached with a bare `UNION` is
deparsed as `) UNION SELECT …` and hides inside the last `UNION ALL` segment. On
top of that: **exactly 2 legs**, a total of **at most 3**, and a total below 3 is
CRITICAL with the per-leg arm (a rewrite to fewer branches is a false alarm, which
is the safe direction). Remaining hole, pinned by a `KNOWN LIMIT` test: the CTE and
the rolled branch are on the same side and cannot be separated without treating
deparse indentation as a contract. **If you are editing one of these views, the
rule is that every branch filters on `active_company_id()`** — the check is a
backstop, not the rule.

A changed shape, or a filter ADDED, is reported on purpose so that a legitimate
rewrite has to come and change this check — but as its own `BROKEN:` message, not
as the `CRITICAL` leak, because every branch the check can see is still filtered.
