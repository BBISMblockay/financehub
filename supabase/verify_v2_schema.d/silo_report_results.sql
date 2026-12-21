-- ── Remembered dashboard results (20261214210000) ──
-- A result here was computed under ONE person's RLS, so the three properties
-- worth checking on production are: the table is private to its requester, the
-- refresh is nobody's to call, and the refresh is still SECURITY INVOKER --
-- Postgres refuses `set role` inside a security-definer function, so a tick
-- that became one would read every report as its owner instead of as the
-- person, and serve rows RLS refused. Catalogs only: a plain table reference
-- resolves at PLAN time and would abort this file between a merge and its apply.
select
  case
    when to_regclass('public.silo_report_results') is null
      then 'MISSING: silo_report_results (20261214210000 not applied)'
    when not (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.silo_report_results'))
      then 'CRITICAL: silo_report_results has RLS off -- one reader''s rows would reach another'
    when has_table_privilege('anon', to_regclass('public.silo_report_results'), 'select')
      then 'BROKEN: anon can read silo_report_results'
    -- SELECT only. With INSERT or UPDATE, PostgREST lets a signed-in user put
    -- any query of their own on the refresh list and make it due every minute,
    -- and the three functions' guards become advisory.
    when has_table_privilege('authenticated', to_regclass('public.silo_report_results'), 'insert')
      or has_table_privilege('authenticated', to_regclass('public.silo_report_results'), 'update')
      or has_table_privilege('authenticated', to_regclass('public.silo_report_results'), 'delete')
      then 'CRITICAL: authenticated can write silo_report_results directly -- the refresh queue is then client-controlled'
    -- BOTH expressions, separately: a USING that still tests requested_by
    -- would hide a WITH CHECK that stopped doing so, which is how a reader
    -- would be able to re-stamp their own entry onto somebody else.
    when exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.silo_report_results')
         and (coalesce(pg_get_expr(p.polqual, p.polrelid), '') !~ 'requested_by')
         and (coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') !~ 'requested_by'))
      then 'CRITICAL: a policy on silo_report_results does not test requested_by'
    when exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.silo_report_results')
         and p.polwithcheck is not null
         and pg_get_expr(p.polwithcheck, p.polrelid) !~ 'requested_by')
      then 'CRITICAL: a silo_report_results write policy accepts a row it does not test requested_by on'
    -- A held result is tied to the authority it was computed under, not only
    -- to the person: a policy that stopped testing auth_fingerprint would show
    -- a demoted reader the rows they could see before.
    when not exists (
      select 1 from pg_attribute a
       where a.attrelid = to_regclass('public.silo_report_results')
         and a.attname = 'auth_fingerprint' and a.attnum > 0 and not a.attisdropped)
      then 'MISSING: silo_report_results.auth_fingerprint (20261214210000 not applied)'
    when to_regprocedure('public.silo_report_auth_fingerprint()') is null
      then 'MISSING: silo_report_auth_fingerprint (20261214210000 not applied)'
    when not exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.silo_report_results')
         and p.polcmd in ('r', '*')
         and coalesce(pg_get_expr(p.polqual, p.polrelid), '') ~ 'auth_fingerprint')
      then 'CRITICAL: no read policy on silo_report_results checks auth_fingerprint -- a demoted reader keeps the rows computed under their old role'
    -- Found BY NAME, not by signature: 20261221230000 changed the argument list
    -- (and dropped the old one, which pg_cron's no-argument call requires), and
    -- a signature spelled out here would have reported MISSING for ever the
    -- hour that applied. What this fragment is about is the function's
    -- authority, which no argument list changes.
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                      where n.nspname = 'public' and p.proname = 'silo_report_cache_tick')
      then 'MISSING: silo_report_cache_tick (20261214210000 not applied)'
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'silo_report_cache_tick' and p.prosecdef)
      then 'CRITICAL: silo_report_cache_tick is SECURITY DEFINER -- it cannot impersonate and would read every report as its owner'
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'silo_report_cache_tick'
                    and has_function_privilege('authenticated', p.oid, 'execute'))
      then 'BROKEN: authenticated can run the dashboard refresh'
    when to_regprocedure('public.silo_report_result_get(text, integer)') is null
      or to_regprocedure('public.silo_report_result_note_timeout(text, integer, text)') is null
      or to_regprocedure('public.silo_report_result_save(text, integer, jsonb, integer)') is null
      then 'MISSING: a silo_report_result_* function (20261214210000 not applied)'
    else 'ok'
  end as silo_report_results;
