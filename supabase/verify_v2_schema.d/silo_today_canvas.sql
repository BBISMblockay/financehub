-- ── Today as one canvas: checks, record types and marks (20261213090000) ──
-- Two tables hold SQL a page runs (only a migration writes them); the third is
-- the first thing on Today a browser writes, and only a person's own row.
-- No row of these tables is read here: a plain table reference resolves at
-- PLAN time and would abort this file between a merge and its apply.
select
  case
    when to_regclass('public.silo_today_checks') is null
      or to_regclass('public.silo_record_types') is null
      or to_regclass('public.silo_today_marks') is null
      then 'MISSING: Today canvas tables (20261213090000 not applied)'
    when exists (select 1 from pg_class c
                  where c.oid in (to_regclass('public.silo_today_checks'),
                                  to_regclass('public.silo_record_types'),
                                  to_regclass('public.silo_today_marks'))
                    and not c.relrowsecurity)
      then 'BROKEN: a Today canvas table has RLS off'
    when exists (select 1 from pg_policy p
                  where p.polrelid in (to_regclass('public.silo_today_checks'),
                                       to_regclass('public.silo_record_types'))
                    and p.polcmd <> 'r')
      then 'BROKEN: a write policy on Today checks or record types -- a browser could choose the SQL a page runs'
    when has_table_privilege('authenticated', to_regclass('public.silo_today_checks'), 'insert')
      or has_table_privilege('authenticated', to_regclass('public.silo_today_checks'), 'update')
      or has_table_privilege('authenticated', to_regclass('public.silo_record_types'), 'insert')
      or has_table_privilege('authenticated', to_regclass('public.silo_record_types'), 'update')
      then 'BROKEN: authenticated can write Today checks or record types'
    when has_table_privilege('anon', to_regclass('public.silo_today_checks'), 'select')
      or has_table_privilege('anon', to_regclass('public.silo_record_types'), 'select')
      or has_table_privilege('anon', to_regclass('public.silo_today_marks'), 'select')
      then 'BROKEN: anon can read a Today canvas table'
    when has_table_privilege('authenticated', to_regclass('public.silo_today_marks'), 'update')
      or has_table_privilege('authenticated', to_regclass('public.silo_today_marks'), 'delete')
      then 'BROKEN: authenticated can rewrite or delete a Today mark (only cleared_at may change)'
    when not exists (select 1 from pg_policy p
                      where p.polrelid = to_regclass('public.silo_today_marks') and p.polcmd = 'a'
                        and pg_get_expr(p.polwithcheck, p.polrelid) like '%auth.uid()%'
                        and pg_get_expr(p.polwithcheck, p.polrelid) like '%active_company_id()%')
      then 'BROKEN: a Today mark can be written in another name or workspace'
    else 'ok'
  end as silo_today_canvas;
