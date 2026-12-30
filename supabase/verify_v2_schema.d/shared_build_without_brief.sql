-- ── A shared build's brief goes without its sentences (20261230050000) ──
-- Catalogs only, so this still parses between the merge and the apply.
select 'Shared builds keep their brief private' as check_name,
  case
    when to_regprocedure('public.silo_builds_shared(uuid)') is null
      then 'MISSING: silo_builds_shared(uuid) is owed'
    when pg_get_functiondef(to_regprocedure('public.silo_builds_shared(uuid)')) not like '%- ''lines'' - ''of''%'
      then 'CRITICAL: a shared build shows the workspace what its owner''s brief says'
    when has_function_privilege('anon', to_regprocedure('public.silo_builds_shared(uuid)'), 'execute')
      then 'CRITICAL: anon can read shared builds'
    else 'OK' end as status;
