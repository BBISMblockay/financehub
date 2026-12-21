-- ── Beacon remaining actions (20261221010000) ──
-- Line costs, receiving and approval run as the person, never signed out,
-- each asking the workspace's off switch in the transaction that writes.
select case
  when to_regprocedure('public.beacon_save_po_line_costs(uuid,jsonb)') is null then 'MISSING beacon_save_po_line_costs'
  when to_regprocedure('public.beacon_receive_shipment(uuid,text,date,date,jsonb)') is null then 'MISSING beacon_receive_shipment'
  when to_regprocedure('public.beacon_approve_payment_request(uuid,text,numeric,date,text)') is null then 'MISSING beacon_approve_payment_request'
  when has_function_privilege('anon', 'public.beacon_save_po_line_costs(uuid,jsonb)', 'execute')
    or has_function_privilege('anon', 'public.beacon_receive_shipment(uuid,text,date,date,jsonb)', 'execute')
    or has_function_privilege('anon', 'public.beacon_approve_payment_request(uuid,text,numeric,date,text)', 'execute')
    then 'CRITICAL a remaining-actions save is callable signed out'
  when exists (select 1 from pg_proc p where p.oid in (to_regprocedure('public.beacon_save_po_line_costs(uuid,jsonb)'),
                 to_regprocedure('public.beacon_receive_shipment(uuid,text,date,date,jsonb)'),
                 to_regprocedure('public.beacon_approve_payment_request(uuid,text,numeric,date,text)')) and p.prosecdef)
    then 'CRITICAL a remaining-actions save runs as its owner, not the person'
  when position('silo_operation_on_for_me' in pg_get_functiondef(to_regprocedure('public.beacon_approve_payment_request(uuid,text,numeric,date,text)'))) = 0
    or position('amount_due is not distinct from' in pg_get_functiondef(to_regprocedure('public.beacon_approve_payment_request(uuid,text,numeric,date,text)'))) = 0
    then 'BROKEN beacon_approve_payment_request does not approve only what was reviewed'
  else 'OK' end as beacon_remaining_actions;
