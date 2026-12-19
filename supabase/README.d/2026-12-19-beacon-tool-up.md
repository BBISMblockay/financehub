## Beacon tool-up (20261219040000..043000)

- `record_write.value_type` (`date` | `text`, with `max_length`) declares a free-value save.
  `silo_action_record_write_value_ok(capability, value)` judges it (a real date 2000..2100, or trimmed
  text with no control characters within the length); `silo_action_apply_record_write` re-checks it and
  casts to the column's own type.
- `beacon_save_po_draft_lines(company, request, factory, lines, notes)`: 1 to 50 distinct catalog lines,
  PO Builder's role and name, one PO per request id (a retry with other lines is refused).
- `beacon_field_receipts`: one row per Beacon field edit. A BEFORE INSERT trigger re-reads the record as
  the inserting person and keeps the receipt only if the record holds the value now; actor and time are
  set by the database; nobody updates or deletes. `beacon_record_field_receipt(...)` is the write.
- 20261219043000 adds the page actions to `silo_action_capabilities` (all `active = false`), re-points 15
  rows to the service that really saves, and marks the reviewed-field rows `canvas`.
