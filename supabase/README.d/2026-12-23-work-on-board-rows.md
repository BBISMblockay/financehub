## Working on a board's rows (`20261223020000`)

- `20261223020000_work_on_board_rows.sql`: `silo_record_types` says which result columns name a record
  (`key_columns`, or `alias_columns` through `alias_query`), which actions its row offers (`row_actions`), what about it
  needs a person (`needs_query`) and which date can be moved (`date_columns`, saved by `date_action`).
  `beacon_set_bill_due_date()` and `beacon_assign_bill()` run as the caller under the `edit_payment_request` gate and
  refuse a bill that changed since it was read.
  `payment_request_activity`'s insert policy now also takes a line from anyone who may change bills
  (`current_user_can_manage_payment_requests()`): a finance member who is not an admin had every such change, approvals
  included, rolled back by its log line.
