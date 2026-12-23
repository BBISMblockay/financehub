## Following up from a board (`20261223080000`)

- `20261223080000_follow_through_on_boards.sql`: `silo_record_types.waiting_query` answers what is still being waited on
  for the records on a board (approved and not paid, asked and not answered, emailed and not moved, given to someone).
  It is read each time; nothing is stored. `next_offer` names the Today watcher that brings the next ones.
  `po_headers.assigned_to` is who is on a PO, written by `beacon_assign_po()` as the caller under
  `po_builder_can_write()`, only to someone who can already open that PO. `assigned_over` keeps when the PO last changed
  before it was given away, so handing it over does not read as the PO moving.
