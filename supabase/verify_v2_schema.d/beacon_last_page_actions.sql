-- ── Beacon last page actions (20261221020000) ──
-- Comp requests, payment request edits, marking a bill paid and confirming a
-- delivery run as the person; the Stripe refresh refuses an older status.
select case
  when to_regprocedure('public.beacon_file_comp_request(uuid,text,text,boolean,text,text,text,text,date,uuid)') is null then 'MISSING beacon_file_comp_request'
  when to_regprocedure('public.beacon_decide_comp_request(uuid,text,text,text,uuid)') is null then 'MISSING beacon_decide_comp_request'
  when to_regprocedure('public.beacon_edit_payment_request(uuid,numeric,numeric,text,text,text,text,uuid)') is null then 'MISSING beacon_edit_payment_request'
  when to_regprocedure('public.beacon_mark_bill_paid(uuid,numeric,text,uuid)') is null then 'MISSING beacon_mark_bill_paid'
  when to_regprocedure('public.beacon_confirm_receiving(uuid,jsonb,date,uuid)') is null then 'MISSING beacon_confirm_receiving'
  when has_function_privilege('anon', 'public.beacon_file_comp_request(uuid,text,text,boolean,text,text,text,text,date,uuid)', 'execute')
    or has_function_privilege('anon', 'public.beacon_decide_comp_request(uuid,text,text,text,uuid)', 'execute')
    or has_function_privilege('anon', 'public.beacon_edit_payment_request(uuid,numeric,numeric,text,text,text,text,uuid)', 'execute')
    or has_function_privilege('anon', 'public.beacon_mark_bill_paid(uuid,numeric,text,uuid)', 'execute')
    or has_function_privilege('anon', 'public.beacon_confirm_receiving(uuid,jsonb,date,uuid)', 'execute')
    then 'CRITICAL a last-page-actions save is callable signed out'
  when exists (select 1 from pg_proc p where p.prosecdef and p.oid in (
      to_regprocedure('public.beacon_file_comp_request(uuid,text,text,boolean,text,text,text,text,date,uuid)'), to_regprocedure('public.beacon_decide_comp_request(uuid,text,text,text,uuid)'), to_regprocedure('public.beacon_edit_payment_request(uuid,numeric,numeric,text,text,text,text,uuid)'), to_regprocedure('public.beacon_mark_bill_paid(uuid,numeric,text,uuid)'), to_regprocedure('public.beacon_confirm_receiving(uuid,jsonb,date,uuid)')))
    then 'CRITICAL a last-page-actions save runs as its owner, not the person'
  when position('array_position' in pg_get_functiondef(to_regprocedure('public.stripe_sync_invoice(uuid,text,jsonb,timestamptz)'))) = 0
    then 'BROKEN stripe_sync_invoice accepts a status older than the one stored'
  else 'OK' end as beacon_last_page_actions;
