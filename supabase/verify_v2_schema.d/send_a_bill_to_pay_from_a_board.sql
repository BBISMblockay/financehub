-- ── A bill being followed up can go to bill pay (20261223200000) ──
select
  case when exists (select 1 from public.silo_record_types where record_type = 'bill' and company_entity_id is null
                     and waiting_query like '%forwarded_to_bill_pay%' and waiting_query like '%''forward_bills''%')
    then 'ok' else 'MISSING: run 20261223200000_send_a_bill_to_pay_from_a_board.sql' end as send_a_bill_to_pay_from_a_board;
