-- The review of a forward to bill pay shows the inbox and the files before the
-- press. A catalog row can carry one read-only query of facts (label, value),
-- run as the person through chat_run_readonly_query for the record picked. What
-- a row puts in `expected` goes back with the press, so the function refuses to
-- send anything else. It reads the rows payment-request-forward-melio sends from.
update public.silo_action_capabilities
   set inputs = inputs || jsonb_build_object('x-facts', $q$with inbox as (
  select (select btrim(s.bill_pay_forward_email) from public.company_settings s
           where s.company_entity_id = {{company}} and s.bill_pay_provider in ('melio', 'bill') and btrim(s.bill_pay_forward_email) <> '') as email
), bill as (
  select p.* from public.payment_requests p where p.id = {{record}} and p.company_entity_id = {{company}}
), sent as (
  select f.file_name, coalesce(f.file_path, '') || ' | ' || coalesce(f.file_url, '') as document, f.created_at, f.id
    from public.payment_request_files f join bill on bill.id = f.payment_request_id
   where f.file_path not like '%/confirmation/%'
), docs as (
  select * from sent
  union all
  select b.file_name, coalesce(b.file_path, '') || ' | ' || coalesce(b.file_url, ''), null, null from bill b
   where not exists (select 1 from sent) and coalesce(nullif(b.file_path, ''), nullif(b.file_url, '')) is not null
)
select 'To' as label, coalesce(i.email, 'Not set') as value, jsonb_build_object('to', i.email) as expected, 1 as place from inbox i, bill
union all
select 'File', coalesce(string_agg(coalesce(nullif(btrim(d.file_name), ''), 'invoice-document'), ', ' order by d.created_at, d.id) filter (where d.document is not null), 'None'),
       jsonb_build_object('files', coalesce(jsonb_agg(d.document) filter (where d.document is not null), '[]'::jsonb)), 2
  from bill left join docs d on true group by bill.id
 order by 4$q$::text)
 where capability = 'forward_bills' and inputs ->> 'x-silo-edge' = 'true';
