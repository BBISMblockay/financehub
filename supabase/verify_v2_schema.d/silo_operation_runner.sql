-- ── The operation runner (20261219020000) ──
-- A catalog row is approved by its own gate for the signed-in person, that
-- question is not client-callable, and a row is switched on only with a real
-- service behind it.
select case
  when to_regprocedure('public.silo_operation_may_run(uuid,uuid,text)') is null then 'MISSING silo_operation_may_run'
  when has_function_privilege('anon', 'public.silo_operation_may_run(uuid,uuid,text)', 'execute')
    or has_function_privilege('authenticated', 'public.silo_operation_may_run(uuid,uuid,text)', 'execute')
    then 'CRITICAL silo_operation_may_run is client-callable'
  when position('silo_operation_may_run' in pg_get_functiondef('public.silo_action_authority_ok(uuid,uuid,text,uuid,uuid)'::regprocedure)) = 0
    then 'BROKEN silo_action_authority_ok does not judge catalog_gate'
  when not exists (select 1 from pg_trigger where tgname = 'silo_operation_service_valid' and not tgisinternal)
    then 'BROKEN silo_operation_service_valid trigger missing'
  else 'OK' end as silo_operation_runner;
