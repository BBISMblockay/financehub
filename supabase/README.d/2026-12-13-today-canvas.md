## Today as one canvas (20261213090000)

Three new tables behind `/v2/today.html`. None of them is `silo_board_blocks`,
whose rows are kept and still drive `/v2/today-board.html`.

- `silo_today_checks` — one declared SELECT a row, run in the browser through
  `chat_run_readonly_query` with `{{company}}` filled. Every row it returns
  carries the header columns `headline, stake_usd, stake_label, forecast,
  as_of, records, watch, open_href` plus the columns of ONE picture shape
  (runway, pace, depth, calendar, compare, match, cover; anything else draws
  as a table). Stake is dollars acting could save in 30 days, or NULL. Same
  shape CHECK as the board; no write policy, no write grant.
- `silo_record_types` — one card query per record type (product, po, vendor,
  launch), taking `{{company}}` and `{{keys}}` (an escaped `text[]` literal).
  `target_table` names the table whose `silo_action_capabilities` rows act on
  that record, which is how In motion finds what SILO can do. A workspace row
  overrides the shipped row of the same type.
- `silo_today_marks` — what a person decided ("Leave it": the story is quiet
  until the check's `watch` value moves) or set SILO watching after an action.
  A person inserts only their own mark in their own workspace and can change
  nothing but `cleared_at`, on their own mark.
