-- ── Typing on a saved build is one version a sitting (20261229020000) ──
select case
  when to_regprocedure('public.silo_build_before_write()') is null then 'MISSING silo_build_before_write'
  when pg_get_functiondef(to_regprocedure('public.silo_build_before_write()')) not like '%v_typing%' then 'MISSING silo_build_before_write keeps a version for every cell typed'
  when has_function_privilege('authenticated', 'public.silo_build_before_write()', 'execute') then 'CRITICAL silo_build_before_write open to clients'
  else 'OK'
end as silo_builds_typing_versions;
