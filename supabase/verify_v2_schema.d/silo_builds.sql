-- ── SILO builds (20261222030000) ──
-- Builds and their versions have RLS; versions are never client-written; the
-- runner's calls are closed to people; the owner-read stays INVOKER; the
-- build claim in active_company_id() checks whose build it is.
select case
  when to_regclass('public.silo_builds') is null or to_regclass('public.silo_build_versions') is null then 'MISSING silo_builds'
  when exists (select 1 from pg_class where oid in (to_regclass('public.silo_builds'), to_regclass('public.silo_build_versions')) and not relrowsecurity) then 'CRITICAL silo_builds RLS off'
  when has_table_privilege('authenticated', 'public.silo_build_versions', 'insert') or has_table_privilege('authenticated', 'public.silo_build_versions', 'update')
    or has_column_privilege('authenticated', 'public.silo_builds', 'next_run_at', 'update')
    or has_column_privilege('authenticated', 'public.silo_builds', 'created_by', 'update') then 'CRITICAL silo_builds writable beyond the owner''s content'
  when to_regprocedure('public.silo_build_claim(integer)') is null or to_regprocedure('public.silo_build_read_as_owner(uuid, text)') is null
    or to_regprocedure('public.silo_build_store_run(uuid, integer, jsonb, text, text, integer)') is null
    or to_regprocedure('public.silo_build_owner_connections(uuid)') is null then 'MISSING silo_builds runner functions'
  when has_function_privilege('authenticated', 'public.silo_build_claim(integer)', 'execute')
    or has_function_privilege('authenticated', 'public.silo_build_read_as_owner(uuid, text)', 'execute')
    or has_function_privilege('anon', 'public.silo_build_read_as_owner(uuid, text)', 'execute')
    or has_function_privilege('authenticated', 'public.silo_build_owner_connections(uuid)', 'execute')
    or has_function_privilege('authenticated', 'public.silo_build_store_run(uuid, integer, jsonb, text, text, integer)', 'execute') then 'CRITICAL silo_builds runner calls open to clients'
  when (select prosecdef from pg_proc where oid = to_regprocedure('public.silo_build_read_as_owner(uuid, text)')) then 'CRITICAL silo_build_read_as_owner must not be SECURITY DEFINER'
  when pg_get_functiondef(to_regprocedure('public.active_company_id()')) not like '%b.created_by = (select auth.uid())%' then 'CRITICAL active_company_id build claim does not check the owner'
  when exists (select 1 from pg_policy where polrelid = to_regclass('public.silo_builds') and polcmd in ('r', '*')
                and pg_get_expr(polqual, polrelid) like '%shared%') then 'CRITICAL silo_builds rows readable by a shared reader'
  when pg_get_functiondef(to_regprocedure('public.silo_build_claim(integer)')) like '%current_user <> ''service_role''%'
    or pg_get_functiondef(to_regprocedure('public.silo_build_store_run(uuid, integer, jsonb, text, text, integer)')) like '%current_user <> ''service_role''%'
    then 'BROKEN silo_build runner check reads current_user inside a definer function: the runner is refused (20261222100000)'
  when to_regprocedure('public.silo_builds_shared(uuid)') is null then 'MISSING silo_builds_shared'
  when has_function_privilege('anon', 'public.silo_builds_shared(uuid)', 'execute')
    or pg_get_functiondef(to_regprocedure('public.silo_builds_shared(uuid)')) like '%b.rows%' then 'CRITICAL silo_builds_shared opens rows or anon'
  else 'OK'
end as silo_builds;
