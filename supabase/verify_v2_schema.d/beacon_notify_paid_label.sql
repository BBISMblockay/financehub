-- ── notify_payment_request is the paid confirmation (20261222020000) ──
-- It must not read as a way to ask the approver, which it cannot do.
select case
  when exists (select 1 from public.silo_action_capabilities
                where capability = 'notify_payment_request' and label ilike '%approver%')
    then 'MISSING 20261222020000: notify_payment_request still offered as an approver message'
  else 'OK' end as beacon_notify_paid_label;
