-- ── Today, kept answers (20261215100000) ──
-- Personal rows: a reader sees, adds and removes only their own; nobody
-- updates one; anon reads nothing. Reads catalogs only.
select
  case
    when to_regclass('public.silo_today_kept') is null
      then 'MISSING: silo_today_kept (20261215100000 not applied)'
    when not (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.silo_today_kept'))
      then 'BROKEN: silo_today_kept has RLS off'
    when has_table_privilege('anon', to_regclass('public.silo_today_kept'), 'select')
      then 'BROKEN: anon can read silo_today_kept'
    when has_table_privilege('authenticated', to_regclass('public.silo_today_kept'), 'update')
      then 'BROKEN: authenticated can update a kept answer -- rows are added and removed, never rewritten'
    when not exists (select 1 from pg_policy p
                      where p.polrelid = to_regclass('public.silo_today_kept') and p.polcmd = 'r'
                        and pg_get_expr(p.polqual, p.polrelid) like '%created_by = auth.uid()%')
      then 'BROKEN: silo_today_kept is readable beyond its own person'
    else 'ok'
  end as silo_today_kept;
