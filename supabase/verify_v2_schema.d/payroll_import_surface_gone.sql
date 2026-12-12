-- ── The by-hand payroll import surface is gone (20261212110000) ────────────
-- Three tables and seven views landed a MANUAL upload that was retired
-- 2026-08-17; nothing wrote to them after that and nothing in the books reads
-- them. What this watches is the two ways a removal half-lands: the drop
-- applied while Ask SILO's catalog still OFFERS the relations (the model then
-- writes SQL against a table that is not there), and the Org Calendar branch
-- surviving the table (the view would have been cascaded away, or still
-- deep-links /payroll.html, a page retired with the upload).
--
-- Every reference below is through to_regclass / pg_class / pg_get_viewdef.
-- A plain reference to a dropped table resolves at PLAN time and would abort
-- this whole file between a merge and its apply.
select 'payroll import surface removed' as check_name,
  case
    when (select string_agg(c.relname, ', ' order by c.relname)
            from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind in ('r', 'v', 'm')
             and c.relname in (
               'payroll_import_batches', 'payroll_register_lines',
               'payroll_time_lines', 'payroll_combined_cost_v',
               'payroll_department_cost_v', 'payroll_employee_cost_v',
               'payroll_pay_type_summary_v', 'payroll_register_bucket_v',
               'payroll_register_monthly_v', 'payroll_time_daily_summary_v')) is not null
      then 'MISSING: a payroll import relation is still here -- run 20261212110000_drop_payroll_import_surface.sql'
    when to_regclass('public.silo_chat_schema_catalog') is not null
      and exists (select 1 from public.silo_chat_schema_catalog
                   where relname in (
                     'payroll_import_batches', 'payroll_register_lines',
                     'payroll_time_lines', 'payroll_combined_cost_v',
                     'payroll_department_cost_v', 'payroll_employee_cost_v',
                     'payroll_pay_type_summary_v', 'payroll_register_bucket_v',
                     'payroll_register_monthly_v', 'payroll_time_daily_summary_v'))
      then 'STALE: Ask SILO still offers a payroll relation that no longer exists -- the model will write SQL against a dropped table'
    when to_regclass('public.calendar_events_v') is null
      then 'CRITICAL: calendar_events_v is gone -- the payroll drop cascaded the Org Calendar away'
    when position('payroll_import_batches' in pg_get_viewdef('public.calendar_events_v'::regclass, true)) > 0
      then 'BROKEN: calendar_events_v still projects paydays from a table that is gone'
    when position('/payroll.html' in pg_get_viewdef('public.calendar_events_v'::regclass, true)) > 0
      then 'BROKEN: calendar_events_v still deep-links /payroll.html, a page retired 2026-08-17'
    when (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind = 'v'
             and c.relname = 'calendar_events_v'
             and 'security_invoker=true' = any(c.reloptions))= 0
      then 'CRITICAL: calendar_events_v is no longer security_invoker -- every branch would read as the view owner'
    else 'ok'
  end as status;
