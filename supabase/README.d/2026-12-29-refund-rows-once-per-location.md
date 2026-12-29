## A refund is subtracted once per order (`20261229170000`)

Refund rows in `sales_by_day` (`total_orders = 0`) are exempt from the day swap
and written by `row_hash`, which includes the location tag. An order fetched
again after its location was mapped therefore left its refund under both tags.

`shopify_drop_retagged_refunds(company, shop, source, refunds)` removes the old
copy after each write. It proves a copy by recomputing the hash with the order
id, never by day, SKU and amount, and removes nothing unless every current row
is present. `shopify_refund_row_hash()` must match `buildRefundRow()` in
`scripts/lib/shopify-sync-core.mjs`. The migration also removes the copies that
already existed, where the older row is certain to have been the whole
refund (its header lists the four conditions).

Tests: `scripts/tests/shopify-refund-retag-database.test.mjs`.
