-- ── Beacon create review (20261220010000) ──
select case
  when to_regprocedure('public.beacon_create_record(text,jsonb,uuid)') is null
    then 'MISSING beacon_create_record'
  when has_function_privilege('anon', 'public.beacon_create_record(text,jsonb,uuid)', 'execute')
    then 'CRITICAL beacon_create_record is callable signed out'
  when position('security definer' in lower(pg_get_functiondef(to_regprocedure('public.beacon_create_record(text,jsonb,uuid)')))) > 0
    then 'CRITICAL beacon_create_record runs as its owner, not the person'
  when position('silo_operation_catalog' in pg_get_functiondef(to_regprocedure('public.beacon_create_record(text,jsonb,uuid)'))) = 0
    then 'BROKEN beacon_create_record does not ask the caller''s catalog'
  when not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'beacon_field_receipts_request')
    then 'MISSING beacon_field_receipts_request (a retried create would make a second record)'
  else 'OK' end as beacon_record_create;
