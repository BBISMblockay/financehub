-- ── Today forward: only bills a person approved (20261215080000) ──
-- Catalog only: reads the claim function's own source.
select
  case
    when to_regprocedure('public.payment_request_claim_forward(uuid, uuid, uuid)') is null
      then 'MISSING: payment_request_claim_forward (20261215060000 not applied)'
    when (select position('unapproved' in p.prosrc) from pg_proc p
           where p.oid = to_regprocedure('public.payment_request_claim_forward(uuid, uuid, uuid)')) = 0
      then 'MISSING: payment_request_claim_forward does not refuse unapproved bills (20261215080000 not applied)'
    else 'ok'
  end as silo_today_forward_approved_only;
