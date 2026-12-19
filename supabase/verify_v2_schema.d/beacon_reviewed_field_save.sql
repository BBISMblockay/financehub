-- ── Beacon field save with its receipt (20261219044000) ──
select case
  when to_regprocedure('public.beacon_record_field_receipt(text,text,uuid,text,text,text,text)') is not null
    then 'CRITICAL beacon_record_field_receipt still lets a client log an edit it did not make'
  when to_regprocedure('public.beacon_save_reviewed_field(text,text,uuid,text,text,text,jsonb,jsonb)') is null
    then 'MISSING beacon_save_reviewed_field'
  when has_function_privilege('anon', 'public.beacon_save_reviewed_field(text,text,uuid,text,text,text,jsonb,jsonb)', 'execute')
    then 'CRITICAL beacon_save_reviewed_field is callable signed out'
  when position('txid_current' in coalesce(pg_get_functiondef(to_regprocedure('public.beacon_field_receipt_check()')), '')) = 0
    then 'BROKEN beacon_field_receipts accepts a receipt without its change'
  else 'OK' end as beacon_reviewed_field_save;
