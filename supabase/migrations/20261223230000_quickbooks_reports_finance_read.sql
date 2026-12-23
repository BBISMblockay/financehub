-- Saved QuickBooks reports (P&L, balance sheet, ledger) are read by finance,
-- executives and owners only.
--
-- quickbooks_report_runs was readable by every member of the company, so
-- anyone could ask SILO for the P&L. Blake decided on 2026-12-23 who should.
-- The gate is the one the QuickBooks ledger mirror already uses
-- (20261125150000), judged for the active company. Writes are unchanged: only
-- the service role writes here. The quickbooks-report edge function carries
-- the same check, because it fetches with the service role.
--
-- Re-runnable, and must follow 20260827210000, which creates the open policy.

drop policy if exists quickbooks_report_runs_active_select on public.quickbooks_report_runs;
drop policy if exists quickbooks_report_runs_finance_read on public.quickbooks_report_runs;
create policy quickbooks_report_runs_finance_read
  on public.quickbooks_report_runs for select
  to authenticated
  using (company_entity_id = (select public.active_company_id())
    and ((select public.can_manage_journal_entries()) or (select public.is_exec_or_owner())));

-- An empty read here usually means "not yours to see". SILO reads this text
-- before it queries, so it can say which it is.
update public.silo_chat_schema_catalog
   set description = description || ' Only finance, executives and owners can read these rows: for anyone else the table is empty, so say they do not have access to the saved QuickBooks reports rather than that none exist.'
 where relname = 'quickbooks_report_runs'
   and description not like '%Only finance, executives and owners can read%';
