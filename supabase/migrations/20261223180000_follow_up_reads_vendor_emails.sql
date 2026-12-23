-- What SILO is waiting on, for a purchase order, read every column of
-- po_vendor_emails. A signed-in person may read only some of them (the
-- document token and the claim are not theirs), so the whole read was refused
-- and nothing about a PO was ever followed up. It names the columns it uses.
update public.silo_record_types
   set waiting_query = replace(waiting_query, 'select * from public.po_vendor_emails v',
                               'select v.sent_at, v.queued_by, v.to_email, v.cc_emails, v.subject from public.po_vendor_emails v')
 where waiting_query like '%select * from public.po_vendor_emails v%';
