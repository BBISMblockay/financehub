## The payroll import surface was dropped (20261212080000)

`payroll_import_batches`, `payroll_register_lines`, `payroll_time_lines` and
their seven `payroll_*_v` read views are gone, with their policies, grants,
indexes, stamp triggers and their rows in `silo_chat_schema_catalog`. They
landed a BY-HAND upload retired 2026-08-17; nothing wrote to them afterwards.

Three things worth knowing before writing SQL near this:

- **"Payroll" in the schema no longer means a payroll table.** What is left is
  `payment_requests.request_type` / `payment_type = 'payroll_payment'` (the W-2
  route AP files for live-schedule hosts and moderators) and the
  `payroll_settlement` accounting treatment policed by
  `card_coding_account_fits()`, `plaid_guard_batch()`,
  `silo_ledger_blocker()`, `stage_card_transaction_reclass()` and
  `record_card_coding_suggestions()`. None of those read a dropped table.
  Payroll in the books comes from QuickBooks through `accounting_ledger_v`.

- **`calendar_events_v` is nine branches, not ten.** Its payday branch is gone.
  The branch was removed by operating on the LIVE definition
  (`pg_get_viewdef`, split on the deparser's `UNION ALL`, one branch dropped,
  `security_invoker` restated), the same stance as `20261204230000`, because
  four migrations have recreated that view and no file in the repo holds its
  current text. Any future surgery on it should do the same and fail closed.

- **A verify check that asserts a relation is GONE must not name it directly.**
  `supabase/verify_v2_schema.d/payroll_import_surface_gone.sql` reads
  `pg_class`, `to_regclass` and `pg_get_viewdef` only. A plain reference to a
  dropped table resolves at PLAN time and would abort the whole verify file —
  which is how a single bad reference once turned every row of the production
  check into nothing at all.

- **The seven views had an order.** Three read `payroll_combined_cost_v`, one
  reads `payroll_register_bucket_v`. Alphabetical drops would have been refused
  at the merge. Nothing in this repo holds those view definitions, so the order
  came from `pg_depend` on production — worth doing for any set of views being
  removed together, and worth putting in the fixture rather than the comment.

- **`apply_all_post_merge.sql` inlines pre-fragment migrations.** Dropping a
  relation is therefore not finished when its own migration is written: the
  frozen base carried three statements against these tables (policies from
  `20260714210000`, the index and the calendar branch from `20260810120000`),
  and the tables are created by no file the rebuild composes, so the rebuild
  would have aborted on the first of them. They were removed as a deliberate
  base correction with the digest re-pinned. **Check the composed rebuild**
  (`node scripts/build-post-merge.mjs`) for live references before dropping
  anything that has been in the schema a while.
