-- ── Beacon tool-up (20261219040000..043000) ──
-- Free values are checked by the database, a PO with lines saves by PO
-- Builder's rules, and a field receipt is read back as the person.
select case
  when to_regprocedure('public.silo_action_record_write_value_ok(text,text)') is null then 'MISSING silo_action_record_write_value_ok'
  when position('silo_action_record_write_value_ok' in pg_get_functiondef(to_regprocedure('public.silo_action_apply_record_write(uuid,text)'))) = 0
    then 'BROKEN silo_action_apply_record_write does not check a free value'
  when to_regprocedure('public.beacon_save_po_draft_lines(uuid,uuid,uuid,jsonb,text)') is null then 'MISSING beacon_save_po_draft_lines'
  when has_function_privilege('anon', 'public.beacon_save_po_draft_lines(uuid,uuid,uuid,jsonb,text)', 'execute')
    then 'CRITICAL beacon_save_po_draft_lines is callable signed out'
  when position('po_builder_can_write' in pg_get_functiondef(to_regprocedure('public.beacon_save_po_draft_lines(uuid,uuid,uuid,jsonb,text)'))) = 0
    then 'BROKEN beacon_save_po_draft_lines skips the PO Builder role'
  when to_regclass('public.beacon_field_receipts') is null then 'MISSING beacon_field_receipts'
  when not (select relrowsecurity from pg_class where oid = to_regclass('public.beacon_field_receipts'))
    then 'CRITICAL beacon_field_receipts has RLS off'
  when not exists (select 1 from pg_trigger where tgname = 'zz_beacon_field_receipt_check' and not tgisinternal)
    then 'BROKEN beacon_field_receipts keeps receipts without reading the record back'
  when has_table_privilege('authenticated', 'public.beacon_field_receipts', 'update')
    or has_table_privilege('authenticated', 'public.beacon_field_receipts', 'delete')
    then 'CRITICAL beacon_field_receipts can be edited'
  else 'OK' end as beacon_tool_up;
