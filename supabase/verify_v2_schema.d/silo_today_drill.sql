-- ── Today, a picture's part opens its records in place (20261215060000) ──
-- A drill is a declared SELECT run as the reader; only a migration may write
-- it. Approve is one INVOKER call; forward claims are written only by the
-- forward function. Reads catalogs only: a plain table reference resolves at
-- PLAN time and would abort this file between a merge and its apply.
select
  case
    when not exists (select 1 from pg_attribute a
                      where a.attrelid = to_regclass('public.silo_today_checks')
                        and a.attname = 'drill_query' and not a.attisdropped)
      then 'MISSING: silo_today_checks.drill_query (20261215060000 not applied)'
    when not exists (select 1 from pg_constraint k
                      where k.conrelid = to_regclass('public.silo_today_checks')
                        and k.conname = 'silo_today_checks_drill_shape')
      then 'BROKEN: silo_today_checks lost its drill guard -- a drill runs on a reader''s page'
    when to_regprocedure('public.silo_today_approve_payment_request(uuid)') is null
      then 'MISSING: silo_today_approve_payment_request (20261215060000 not applied)'
    when (select p.prosecdef from pg_proc p where p.oid = to_regprocedure('public.silo_today_approve_payment_request(uuid)'))
      then 'BROKEN: silo_today_approve_payment_request is SECURITY DEFINER -- it must run under the table''s RLS'
    when has_function_privilege('anon', 'public.silo_today_approve_payment_request(uuid)', 'execute')
      then 'BROKEN: anon can execute silo_today_approve_payment_request'
    when to_regprocedure('public.payment_request_claim_forward(uuid, uuid, uuid)') is null
      then 'MISSING: payment_request_claim_forward (20261215060000 not applied)'
    when has_function_privilege('authenticated', 'public.payment_request_claim_forward(uuid, uuid, uuid)', 'execute')
      or has_function_privilege('anon', 'public.payment_request_claim_forward(uuid, uuid, uuid)', 'execute')
      then 'BROKEN: a browser can call payment_request_claim_forward -- only the forward function claims'
    when to_regclass('public.payment_request_forward_claims') is null
      then 'MISSING: payment_request_forward_claims (20261215060000 not applied)'
    when not (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.payment_request_forward_claims'))
      then 'BROKEN: payment_request_forward_claims has RLS off'
    when has_table_privilege('authenticated', to_regclass('public.payment_request_forward_claims'), 'insert')
      or has_table_privilege('authenticated', to_regclass('public.payment_request_forward_claims'), 'update')
      or has_table_privilege('authenticated', to_regclass('public.payment_request_forward_claims'), 'delete')
      then 'BROKEN: authenticated can write a forward claim -- the claim is the no-double-send gate'
    when has_table_privilege('anon', to_regclass('public.payment_request_forward_claims'), 'select')
      then 'BROKEN: anon can read payment_request_forward_claims'
    else 'ok'
  end as silo_today_drill;
