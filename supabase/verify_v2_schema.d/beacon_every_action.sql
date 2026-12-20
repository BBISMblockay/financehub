-- ── Every member action from the canvas (20261220040000) ──
select case
  when to_regprocedure('public.beacon_save_record(text,text,uuid,jsonb,jsonb,uuid)') is null then 'MISSING beacon_save_record'
  when to_regprocedure('public.beacon_call(text,jsonb,uuid)') is null then 'MISSING beacon_call'
  when to_regprocedure('public.beacon_edge_request(text,jsonb,uuid)') is null then 'MISSING beacon_edge_request'
  when to_regprocedure('public.beacon_work_refusal(text,text)') is null then 'MISSING beacon_work_refusal (user actions only)'
  when has_function_privilege('anon', 'public.beacon_save_record(text,text,uuid,jsonb,jsonb,uuid)', 'execute')
    or has_function_privilege('anon', 'public.beacon_call(text,jsonb,uuid)', 'execute')
    or has_function_privilege('anon', 'public.beacon_edge_request(text,jsonb,uuid)', 'execute')
    then 'CRITICAL a canvas action review is callable signed out'
  when position('security definer' in lower(pg_get_functiondef(to_regprocedure('public.beacon_save_record(text,text,uuid,jsonb,jsonb,uuid)')))) > 0
    or position('security definer' in lower(pg_get_functiondef(to_regprocedure('public.beacon_call(text,jsonb,uuid)')))) > 0
    then 'CRITICAL a canvas action review runs as its owner, not the person'
  when position('silo_operation_catalog' in pg_get_functiondef(to_regprocedure('public.beacon_save_record(text,text,uuid,jsonb,jsonb,uuid)'))) = 0
    or position('silo_operation_catalog' in pg_get_functiondef(to_regprocedure('public.beacon_call(text,jsonb,uuid)'))) = 0
    or position('silo_operation_catalog' in pg_get_functiondef(to_regprocedure('public.beacon_edge_request(text,jsonb,uuid)'))) = 0
    then 'BROKEN a canvas action review does not ask the caller''s catalog'
  when position('platform_admin' in pg_get_functiondef(to_regprocedure('public.beacon_work_refusal(text,text)'))) = 0
    then 'BROKEN beacon_work_refusal no longer refuses platform actions'
  else 'OK' end as beacon_every_action;
