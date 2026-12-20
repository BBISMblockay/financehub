-- ── Beacon edit review (20261220030000) ──
select case
  when to_regprocedure('public.beacon_edit_record(text,uuid,jsonb,jsonb,uuid)') is null
    then 'MISSING beacon_edit_record'
  when has_function_privilege('anon', 'public.beacon_edit_record(text,uuid,jsonb,jsonb,uuid)', 'execute')
    then 'CRITICAL beacon_edit_record is callable signed out'
  when position('security definer' in lower(pg_get_functiondef(to_regprocedure('public.beacon_edit_record(text,uuid,jsonb,jsonb,uuid)')))) > 0
    then 'CRITICAL beacon_edit_record runs as its owner, not the person'
  when position('silo_operation_catalog' in pg_get_functiondef(to_regprocedure('public.beacon_edit_record(text,uuid,jsonb,jsonb,uuid)'))) = 0
    then 'BROKEN beacon_edit_record does not ask the caller''s catalog'
  when to_regprocedure('public.beacon_create_pilot_rewrite_outreach_draft()') is null
    then 'MISSING beacon_create_pilot_rewrite_outreach_draft (the rewrite row''s gate)'
  else 'OK' end as beacon_record_edit;
