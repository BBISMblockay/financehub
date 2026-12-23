-- ── Saved QuickBooks reports are finance, executives and owners only (20261223230000) ──
select
  case
    when to_regclass('public.quickbooks_report_runs') is null
      then 'MISSING: run 20260827210000_quickbooks_reports.sql'
    when not (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.quickbooks_report_runs'))
      then 'CRITICAL: row security is off on the saved QuickBooks reports'
    when exists (select 1 from pg_policy p
                  where p.polrelid = to_regclass('public.quickbooks_report_runs')
                    and p.polpermissive and p.polcmd in ('r', '*')
                    and (pg_get_expr(p.polqual, p.polrelid) not like '%can_manage_journal_entries%'
                      or pg_get_expr(p.polqual, p.polrelid) not like '%active_company_id%'))
      then 'CRITICAL: anyone in the company can read the saved QuickBooks reports, run 20261223230000_quickbooks_reports_finance_read.sql'
    when not exists (select 1 from pg_policy p
                      where p.polrelid = to_regclass('public.quickbooks_report_runs')
                        and p.polname = 'quickbooks_report_runs_finance_read')
      then 'MISSING: run 20261223230000_quickbooks_reports_finance_read.sql'
    else 'ok'
  end as quickbooks_reports_finance_read;
