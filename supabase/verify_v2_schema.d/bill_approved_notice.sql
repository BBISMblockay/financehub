-- ── The requester hears that a bill was approved (20261229160000) ──
select
  case
    when to_regprocedure('public.tg_notify_payment_request()') is null
      then 'MISSING: run 20261201230000_notification_bell.sql'
    when (select prosrc from pg_proc where oid = to_regprocedure('public.tg_notify_payment_request()')) not like '%payment_request.approved%'
      then 'MISSING: run 20261229160000_bill_approved_notice.sql'
    when (select prosrc from pg_proc where oid = to_regprocedure('public.tg_notify_payment_request()')) not like '%bill_approved_notice%'
      then 'BROKEN: the approval notice no longer waits for its workspace switch'
    when has_function_privilege('anon', to_regprocedure('public.tg_notify_payment_request()'), 'execute')
      or has_function_privilege('authenticated', to_regprocedure('public.tg_notify_payment_request()'), 'execute')
      then 'STALE: re-run 20261229160000_bill_approved_notice.sql: a browser role can execute the trigger function'
    else 'ok'
  end as bill_approved_notice;
