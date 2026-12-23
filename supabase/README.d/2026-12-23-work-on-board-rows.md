## Working on a board's rows (`20261223020000`)

- `20261223020000_work_on_board_rows.sql`: `silo_record_types` says which result columns name a record
  (`key_columns`, or `alias_columns` through `alias_query`) and which actions its row offers (`row_actions`).
  `beacon_set_bill_due_date()` and `beacon_assign_bill()` run as the caller under the `edit_payment_request` gate and
  refuse a bill that changed since it was read.
