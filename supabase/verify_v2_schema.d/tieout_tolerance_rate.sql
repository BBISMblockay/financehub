-- ── A tie-out may allow a share of the total (20261229001000) ──
-- Catalogs only, so this still parses between the merge and the apply.
select 'Report tie-outs honour tolerance_rate' as check_name,
       case
         when not exists (select 1 from pg_attribute
                           where attrelid = to_regclass('public.silo_report_tieouts')
                             and attname = 'tolerance_rate' and not attisdropped)
           then 'MISSING: 20261229001000 is owed'
         when not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                           where n.nspname = 'public' and p.proname = 'run_report_tieouts'
                             and pg_get_functiondef(p.oid) like '%t.tolerance_rate * greatest(abs(l), abs(r))%')
           then 'BROKEN: a later create or replace of run_report_tieouts() dropped tolerance_rate'
         else 'ok applied'
       end as result;
