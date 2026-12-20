## Canvas create review (20261220010000)

A catalog row whose `inputs` carry `"x-silo-create": true` is a create form: JSON Schema properties
(`title`, `maxLength`, `enum` + `x-enumLabels`, `format: date`, `pattern`, `required`, `x-order`), a
property with `x-record` `{table, find_by, column, copy}` links another record the person picks, and
`x-sets` maps a choice to columns (`$now`, `$me`). `service_args.insert` = `{title, fixed}`.
`beacon_create_record(capability, values, request)` (INVOKER) inserts only declared columns as the
caller, only when `silo_operation_catalog('canvas')` says the row is runnable for them, writes a
`beacon_field_receipts` row in the same transaction, and returns the first record again for a repeated
request id. Declared today: `create_ad_idea`, `create_marketing_item`, `create_launch`, `log_sample`
(gated `po_builder_can_write`). A new create is a row update, not code.
