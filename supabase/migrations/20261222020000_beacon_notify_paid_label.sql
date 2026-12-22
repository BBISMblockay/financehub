-- notify_payment_request runs payment-request-notify, which emails the
-- REQUESTER that their request was paid and refuses any request not marked
-- paid. It was labelled "Tell the approver or submitter" (20261219043000), so
-- SILO offered it for "ask Finance to approve" and the press always failed.
-- Name it for what it does. Re-runnable.
update public.silo_action_capabilities
   set label = 'Tell the requester it was paid',
       noun = 'tell the requester it was paid',
       phrases = array['tell the requester their bill was paid', 'send the paid confirmation']
 where capability = 'notify_payment_request'
   and service_ref = 'payment-request-notify';
