-- ── A forward to bill pay shows its inbox and files first (20261224070000) ──
select
  case when exists (select 1 from public.silo_action_capabilities where capability = 'forward_bills'
                     and inputs ->> 'x-facts' like '%bill_pay_forward_email%' and inputs ->> 'x-facts' like '%payment_request_files%')
    then 'ok' else 'MISSING: run 20261224070000_a_bill_forward_shows_where_it_goes.sql' end as a_bill_forward_shows_where_it_goes;
