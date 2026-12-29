## The requester hears that a bill was approved (`20261229160000`)

`tg_notify_payment_request()` posts `payment_request.approved` to `created_by`
when a request becomes `approved`, unless they approved it themselves or it was
`paid` (a reopened one). Off until `entities.meta.bill_approved_notice = 'on'`.

A later migration that replaces the function must start from this one, not from
`20261201230000`.

Tests: `scripts/tests/notification-bell-database.test.mjs`, section I.
