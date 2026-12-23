## Saved QuickBooks reports: who can read them (20261223230000)

`quickbooks_report_runs` holds the P&L, balance sheet, general ledger and trial
balance as QuickBooks returned them. Every member of the company could read it.
Now the select policy `quickbooks_report_runs_finance_read` asks for the active
company **and** `can_manage_journal_entries()` or `is_exec_or_owner()`, the same
gate as the QuickBooks ledger mirror.

- Writes are unchanged: only the service role writes.
- The `quickbooks-report` edge function runs with the service role, so it makes
  the same check as the caller before it fetches, reports and single journal
  entries alike.
- Saved reports and Ask SILO run as the reader, so for anyone else they return
  no rows. The catalog text tells SILO to say so.
- Replay: `20260827210000` recreates the open policy, so this file must come
  after it. `apply_all_post_merge.sql` keeps that order.
- Verify: `quickbooks_reports_finance_read` in `verify_v2_schema.d/`.
- Rollback: drop the policy and recreate `quickbooks_report_runs_active_select`
  with `using (company_entity_id = public.active_company_id())`, and remove the
  check in the edge function.
