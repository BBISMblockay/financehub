-- ── SILO's notes say which bills are still open (20261223220000) ──
select
  case
    when exists (select 1 from public.silo_chat_schema_catalog
                  where relname = 'payment_requests_v'
                    and (description like '%Open AP is workflow_status in%' or description not like '%NOT PAID YET%''in_review''%''approved''%'))
      then 'MISSING: run 20261223220000_open_bills_include_approved.sql'
    else 'ok'
  end as open_bills_include_approved;
