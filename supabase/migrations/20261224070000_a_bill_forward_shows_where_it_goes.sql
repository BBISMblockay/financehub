-- The review of a forward to bill pay shows the inbox and the files before the
-- press. A catalog row can carry one read-only query of facts (label, value),
-- run as the person through chat_run_readonly_query for the record picked.
-- It reads the same rows payment-request-forward-melio sends from.
update public.silo_action_capabilities
   set inputs = inputs || jsonb_build_object('x-facts', $q$select 'To' as label, coalesce((
         select nullif(btrim(s.bill_pay_forward_email), '') from public.company_settings s
          where s.company_entity_id = {{company}} and s.bill_pay_provider in ('melio', 'bill')), 'Not set') as value, 1 as place
union all
select 'File', coalesce((
         select string_agg(coalesce(nullif(btrim(f.file_name), ''), 'invoice-document'), ', ' order by f.created_at, f.id)
           from public.payment_request_files f
          where f.payment_request_id = p.id and f.file_path not like '%/confirmation/%'),
         case when p.file_path is not null or p.file_url is not null then coalesce(nullif(btrim(p.file_name), ''), 'invoice-document') end,
         'None'), 2
  from public.payment_requests p where p.id = {{record}} and p.company_entity_id = {{company}}
 order by 3$q$::text)
 where capability = 'forward_bills' and inputs ->> 'x-silo-edge' = 'true';
