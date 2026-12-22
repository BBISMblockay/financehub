-- ── SILO scheduled build runner safe refresh (20261222163014) ──
-- Versioned scheduled-build runner: do not reconnect the old parser during deployment.
select case
  when to_regprocedure('public.silo_build_claim_v2(integer)') is null
    or to_regprocedure('public.silo_build_store_run_v2(uuid, integer, jsonb, text, text, integer)') is null
    then 'MISSING safe silo_build runner'
  when has_function_privilege('service_role', 'public.silo_build_claim(integer)', 'execute')
    or has_function_privilege('service_role', 'public.silo_build_store_run(uuid, integer, jsonb, text, text, integer)', 'execute')
    then 'CRITICAL legacy runner still executable'
  when not has_function_privilege('service_role', 'public.silo_build_claim_v2(integer)', 'execute')
    or not has_function_privilege('service_role', 'public.silo_build_store_run_v2(uuid, integer, jsonb, text, text, integer)', 'execute')
    then 'CRITICAL safe runner lacks service grant'
  when has_function_privilege('authenticated', 'public.silo_build_claim_v2(integer)', 'execute')
    or has_function_privilege('anon', 'public.silo_build_claim_v2(integer)', 'execute')
    or has_function_privilege('authenticated', 'public.silo_build_store_run_v2(uuid, integer, jsonb, text, text, integer)', 'execute')
    or has_function_privilege('anon', 'public.silo_build_store_run_v2(uuid, integer, jsonb, text, text, integer)', 'execute')
    then 'CRITICAL safe runner exposed to a client'
  when pg_get_functiondef(to_regprocedure('public.silo_build_claim_v2(integer)')) not like '%current_setting(''role'', true)%'
    or pg_get_functiondef(to_regprocedure('public.silo_build_store_run_v2(uuid, integer, jsonb, text, text, integer)')) not like '%current_setting(''role'', true)%'
    then 'CRITICAL safe runner missing caller-role check'
  else 'OK'
end as silo_build_runner_safe_refresh;
