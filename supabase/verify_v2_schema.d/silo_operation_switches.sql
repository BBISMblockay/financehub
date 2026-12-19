-- ── Action switches by role or department (20261219060000) ──
select case
  when to_regclass('public.silo_operation_switches') is null then 'MISSING silo_operation_switches'
  when not (select relrowsecurity from pg_class where oid = to_regclass('public.silo_operation_switches')) then 'CRITICAL silo_operation_switches has RLS off'
  when to_regprocedure('public.silo_operation_switched_off(uuid,uuid,text)') is null then 'MISSING silo_operation_switched_off'
  when has_function_privilege('authenticated', 'public.silo_operation_switched_off(uuid,uuid,text)', 'execute')
    or has_function_privilege('anon', 'public.silo_operation_switched_off(uuid,uuid,text)', 'execute')
    then 'CRITICAL silo_operation_switched_off answers about another person'
  when not exists (select 1 from pg_trigger where tgname = 'silo_action_request_switch_check' and not tgisinternal)
    then 'MISSING silo_action_request_switch_check trigger'
  when not exists (select 1 from pg_trigger where tgname = 'zz_beacon_field_receipt_switch_check' and not tgisinternal)
    then 'MISSING zz_beacon_field_receipt_switch_check trigger'
  when not exists (select 1 from pg_trigger where tgname = 'silo_api_write_switch_check' and not tgisinternal)
    then 'MISSING silo_api_write_switch_check trigger (connected apps would ignore switches)'
  when to_regprocedure('public.silo_operation_on_for_me(text)') is null then 'MISSING silo_operation_on_for_me'
  else 'OK' end as silo_operation_switches;
