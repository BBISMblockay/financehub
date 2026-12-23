-- ── What is waited on reads only what a signed-in person may (20261223180000) ──
select
  case
    when exists (select 1 from public.silo_record_types t where t.waiting_query ~* 'select\s+\*\s+from\s+public\.po_vendor_emails')
      then 'BROKEN: following up on a PO is refused for everyone; run 20261223180000_follow_up_reads_vendor_emails.sql'
    when exists (select 1 from unnest(array['company_entity_id', 'po_header_id', 'status', 'sent_at', 'queued_by', 'to_email', 'cc_emails', 'subject']) c
                  where not has_column_privilege('authenticated', 'public.po_vendor_emails', c, 'select'))
      then 'BROKEN: a signed-in person may no longer read a column that following up on a PO uses'
    else 'ok'
  end as follow_up_reads_vendor_emails;
