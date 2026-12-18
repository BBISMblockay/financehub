-- ── The operation catalog (20261219010000) ──
-- Every row has a shape; only a card row is active; money / approve / post /
-- reverse are pressed by a person; no broad gate; the read functions exist,
-- are closed to anon, and list_operations is on the API path.
select case
  when to_regprocedure('public.silo_operation_catalog(text)') is null
    or to_regprocedure('public.silo_api_list_operations()') is null then 'MISSING silo operation catalog functions'
  when has_function_privilege('anon', 'public.silo_operation_catalog(text)', 'execute')
    or has_function_privilege('anon', 'public.silo_api_list_operations()', 'execute') then 'CRITICAL operation catalog open to anon'
  when position('/rpc/silo_api_list_operations' in pg_get_functiondef('public.silo_api_path_allowed()'::regprocedure)) = 0
    then 'BROKEN silo_api_list_operations not on silo_api_path_allowed()'
  when not exists (select 1 from pg_constraint where conname = 'silo_operation_active_is_card')
    or not exists (select 1 from pg_constraint where conname = 'silo_operation_person_presses_money')
    or not exists (select 1 from pg_constraint where conname = 'silo_operation_agent_only_reads')
    or not exists (select 1 from pg_constraint where conname = 'silo_operation_gate_not_broad')
    then 'CRITICAL operation catalog rule constraint missing'
  when not exists (select 1 from pg_trigger where tgname = 'silo_operation_gate_valid' and not tgisinternal)
    then 'BROKEN silo_operation_gate_valid trigger missing'
  else 'OK' end as silo_operation_catalog;
