## 2026-12-22 — Inventory Overview timed out on one bare function call

Blake: *"inventory overview: canceling statement due to statement timeout /
inventory manager: seems fine"*.

`silo_business_today()` is STABLE, and a STABLE function written bare in a row
expression is evaluated **once per row**. Inventory Overview's stale-value
aggregate called it inside a `sum(case ...)` over `inventory_workboard_v`:
68,704 rows for Baseballism, so 68,704 calls.

Measured on production, same query, same login:

| Form | Time | Buffers |
|---|---|---|
| `last_sold_date < (public.silo_business_today() - 90)` | **8,447 ms** | 98,031 |
| `last_sold_date < ((select public.silo_business_today()) - 90)` | **257 ms** | 7,347 |

Wrapped in a scalar subquery it becomes an InitPlan and runs once. 33× faster,
and the page is back under the browser's 8-second cap. The same bare call in
`v2/demand-plan.js` (two places, over PO headers) is wrapped here too, before it
reaches the same size.

The rule, which is the same one `(select active_company_id())` follows
everywhere in this repo: **a function in a row expression goes in a scalar
subquery.** Nothing about the data or the plan changes — only how many times the
function runs.
