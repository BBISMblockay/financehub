-- ── Beacon PO line quantities (20261221030000) ──
-- The canvas changes PO line quantities as the person, behind the pilot gate.
select case
  when to_regprocedure('public.beacon_save_po_line_qty(uuid,jsonb)') is null then 'MISSING beacon_save_po_line_qty'
  when to_regprocedure('public.beacon_create_pilot_edit_po_lines()') is null then 'MISSING beacon_create_pilot_edit_po_lines'
  when has_function_privilege('anon', 'public.beacon_save_po_line_qty(uuid,jsonb)', 'execute')
    then 'CRITICAL the PO line quantity save is callable signed out'
  when exists (select 1 from pg_proc p where p.prosecdef and p.oid = to_regprocedure('public.beacon_save_po_line_qty(uuid,jsonb)'))
    then 'CRITICAL the PO line quantity save runs as its owner, not the person'
  when not exists (select 1 from public.silo_action_capabilities c
      where c.capability = 'edit_po_lines' and c.gate = 'beacon_create_pilot_edit_po_lines')
    then 'BROKEN edit_po_lines is not behind its pilot gate'
  else 'OK' end as beacon_po_line_qty;
