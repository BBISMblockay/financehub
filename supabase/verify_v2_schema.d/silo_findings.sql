-- ── SILO's findings (20261224010000) ──
-- Own rows only, while the person's grant is live and their access is what it
-- was; no client writes; the runner's calls are closed to people.
select case
  when to_regclass('public.silo_findings') is null or to_regclass('public.silo_check_runs') is null then 'MISSING silo_findings'
  when exists (select 1 from pg_class where oid in (to_regclass('public.silo_findings'), to_regclass('public.silo_check_runs')) and not relrowsecurity) then 'CRITICAL silo_findings RLS off'
  when has_table_privilege('authenticated', 'public.silo_findings', 'insert') or has_table_privilege('authenticated', 'public.silo_findings', 'update')
    or has_table_privilege('authenticated', 'public.silo_check_runs', 'select') or has_table_privilege('anon', 'public.silo_findings', 'select') then 'CRITICAL silo_findings open to clients'
  when not exists (select 1 from pg_policy where polrelid = to_regclass('public.silo_findings') and pg_get_expr(polqual, polrelid) like '%silo_findings_shown%') then 'CRITICAL silo_findings shown without a live grant'
  when to_regprocedure('public.silo_check_read(uuid, uuid)') is null or to_regprocedure('public.silo_finding_read(uuid, uuid, text, integer)') is null then 'MISSING silo_findings functions'
  when (select bool_or(prosecdef) from pg_proc where oid in (to_regprocedure('public.silo_check_read(uuid, uuid)'), to_regprocedure('public.silo_finding_read(uuid, uuid, text, integer)'))) then 'CRITICAL silo_findings reads must not be SECURITY DEFINER'
  when has_function_privilege('authenticated', 'public.silo_check_read(uuid, uuid)', 'execute') or has_function_privilege('anon', 'public.silo_check_claim(integer)', 'execute')
    or has_function_privilege('authenticated', 'public.silo_check_keep(uuid, uuid, jsonb, text[])', 'execute')
    or has_function_privilege('authenticated', 'public.silo_finding_mine(uuid)', 'execute') then 'CRITICAL silo_findings runner calls open to clients'
  when pg_get_functiondef(to_regprocedure('public.silo_delegate_grant_start(integer)')) not like '%today_checks%' then 'MISSING silo_findings consent'
  else 'OK'
end as silo_findings;
