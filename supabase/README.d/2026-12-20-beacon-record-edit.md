## Canvas edit review (20261220030000)

The create review's twin for an existing record. A catalog row whose `inputs` carry `"x-silo-edit": true`
declares its editable properties (no linked records) and `x-target` `{find_by, show, where, order}`: how
the person picks the record (newest first) and the conditions it must still meet (`where`, e.g. a draft
is still a draft). `service_args.update.fixed` holds what the page always sets (`$me`, `$now`).
`beacon_edit_record(capability, id, values, expect, request)` (INVOKER) changes only declared columns,
only when the caller's catalog says the row runs here and the record still holds `expect` (locked, read as
them); NULL = not saved; a receipt is kept in the same transaction; a repeated request returns its first
answer. First row: `rewrite_outreach_draft` (Affiliate Studio's draft editor: subject + message of a
draft), gated by the canvas pilot like the creates.
