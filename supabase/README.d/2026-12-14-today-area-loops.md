## Today: loops inside loops (20261214100000)

`silo_area_loops` — per business area, two declared SELECTs run as the reader
through `chat_run_readonly_query` (same guard as `silo_today_checks`):

- `stages_query` → `stage, sort, n, late, done, amount`
- `items_query` → `stage, record_type, record_key, title, detail, value_label, late, weight` (≤ 8 a stage, worst first)

Shipped rows (company NULL): `purchasing` (the company's `po_status_options`),
`ap` (request states in use, ordered by evidence), `launches` (placed by
evidence from `launch_stock_readiness_v`, not by status). A workspace row of
the same `area_key` overrides the shipped one. No write policy.

Also adds the `bill` record type (`payment_requests` by invoice number), so
`set_payment_request_state` is offered on a stuck bill.
