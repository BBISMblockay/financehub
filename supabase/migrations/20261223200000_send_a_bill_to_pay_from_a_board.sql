-- An approved bill followed up from a board: what is still to be paid says when
-- it went to bill pay, and offers SILO's existing forward until it did (the
-- catalog's forward_bills, to the inbox in company_settings).
update public.silo_record_types
   set waiting_query = replace(replace(waiting_query,
$a$to_char(y.created_at at time zone d.tz, 'Mon FMDD') as detail,
         'create_silo_task' as action, coalesce(b.due_date < d.today$a$,
$b$to_char(y.created_at at time zone d.tz, 'Mon FMDD')
           || coalesce(', sent to bill pay ' || to_char(f.at at time zone d.tz, 'Mon FMDD'), '') as detail,
         case when f.at is null and exists (select 1 from public.company_settings s where s.company_entity_id = {{company}}
                and lower(btrim(s.bill_pay_provider)) in ('melio', 'bill') and nullif(btrim(s.bill_pay_forward_email), '') is not null)
              then 'forward_bills' else 'create_silo_task' end as action, coalesce(b.due_date < d.today$b$),
$a$a.new_value = 'approved' order by a.created_at desc limit 1) y on true
   where b.is_open and b.status = 'approved'$a$,
$b$a.new_value = 'approved' order by a.created_at desc limit 1) y on true
    left join lateral (select max(x.created_at) as at from public.payment_request_activity x where x.payment_request_id = b.id and x.company_entity_id = {{company}}
                          and x.activity_type in ('forwarded_to_bill_pay', 'forwarded_to_melio')) f on true
   where b.is_open and b.status = 'approved'$b$)
 where record_type = 'bill' and company_entity_id is null and waiting_query not like '%forwarded_to_bill_pay%';

do $$
begin
  if not exists (select 1 from public.silo_record_types where record_type = 'bill' and company_entity_id is null
                  and waiting_query like '%forwarded_to_bill_pay%' and waiting_query like '%''forward_bills''%') then
    raise exception 'The bill follow-up query is not the one 20261223080000 wrote, so nothing was changed.';
  end if;
end $$;
