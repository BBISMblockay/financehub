## Today: loops inside loops (20261214130000)

`silo_area_loops` — per business area, two declared SELECTs run as the reader
through `chat_run_readonly_query` (same guard as `silo_today_checks`):

- `stages_query` → `stage, sort, n, late, done, amount`
- `items_query` → `stage, record_type, record_key, title, detail, value_label, late, weight` (≤ 8 a stage, worst first)

Shipped rows (company NULL): `purchasing` (the company's `po_status_options`),
`ap` (request states in use, ordered by evidence), `launches` (placed by
evidence from `launch_stock_readiness_v`, not by status). A workspace row of
the same `area_key` overrides the shipped one. No write policy.

An item's `record_key` is the row's id, never a name (the action resolver matches names with
ILIKE, and invoice numbers repeat). Launch items carry no record type: their stage is evidence
and the only launch write sets a status, which cannot move them. Also adds the `bill` record
type (`payment_requests`, keyed by id).
