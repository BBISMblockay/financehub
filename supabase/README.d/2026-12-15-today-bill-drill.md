## Today: a picture's part opens its records in place (20261215060000)

`silo_today_checks` gains `drill_by` + `drill_query`. A press on one part of a
check's picture (a bar, keyed by the check's own `drill_by` column) runs
`drill_query` as the reader with `{{company}}` and `{{key}}` (the pressed
value, a quoted literal). `silo_today_checks_drill_shape` holds it to one
SELECT/WITH with both placeholders and no write word; both columns are null or
both are set.

Shipped: `money.bills_due` drills by `day` into that day's open bills. Rows
carry `can` (the actions each bill may take) and `batch` (the actions THIS
reader may run, `[]` unless `current_user_can_manage_payment_requests()`):
`approve_for_payment` (workflow_status -> approved, the queue another finance
member pays from) and `forward_to_bill_pay` (the existing
`payment-request-forward-melio` function, only when the company has a bill-pay
inbox). Forwarded = a `forwarded_to_bill_pay`/`forwarded_to_melio` activity or
`melio_forwarded_at`; a forwarded bill is never offered again. The receipt is
the drill re-read: a row counts as done only when its status came back as the
action's `done`. Test: `scripts/tests/silo-today-drill-database.test.mjs`.

Review of #1721 added two guards. `silo_today_approve_payment_request(uuid)`
(INVOKER) does the guarded move and its activity row in ONE call, so an
approval never stands without its trail. `payment_request_forward_claims`
(PK = the bill) is written only by `payment-request-forward-melio` when called
with `once: true` (Today): it refuses a closed or already-forwarded bill,
claims before sending through `payment_request_claim_forward` (locks the live request row, refuses closed or forwarded, a second claim gets 409), marks `sent` before logging,
and releases the claim only when the provider refused the send. A claim left
`sending` is an unknown delivery: the drill shows "forward unconfirmed" and
offers nothing; a person checks the inbox and re-sends from Request Manager.
Request Manager's own forward (no `once`) is unchanged.
