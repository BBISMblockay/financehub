-- SILO's own notes on payment_requests_v said "Open AP is workflow_status in
-- ('new','needs_info')". Two more statuses are waiting for approval or for
-- payment, and one is on its way: a bill in review was missing from every
-- "open bills" answer, and a bill left the board the moment it was approved,
-- while it was still owed. Text only; no row of anyone's changes.

begin;

update public.silo_chat_schema_catalog set
  description = $d$AP payment requests, with vendor and assignee names already resolved. Columns: amount_due, due_date, invoice_number, request_type, payment_type, location, the attached file, and workflow_status. NOT PAID YET, so open, unpaid or owed, is all five of 'new', 'in_review', 'needs_info', 'approved' and 'processing': write it as coalesce(completed, false) = false and coalesce(workflow_status, 'new') not in ('paid', 'rejected', 'cancelled'), and never list only some of them. Waiting for approval is 'new', 'in_review' and 'needs_info'; 'approved' and 'processing' are approved and still owed. 'paid', 'rejected' and 'cancelled' are finished. completed / date_completed are the older completion flags, kept in step with workflow_status. melio_forwarded_at means it was forwarded for payment, NOT that it cleared the bank.$d$
where relname = 'payment_requests_v';

update public.silo_chat_schema_catalog set
  description = $d$AP payment/approval requests and status. Prefer payment_requests_v for names/enrichment, and for what counts as open.$d$
where relname = 'payment_requests';

commit;
