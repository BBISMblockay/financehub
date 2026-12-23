-- ── Working on a board's rows (20261223020000) ──
select
  case
    when to_regprocedure('public.beacon_set_bill_due_date(uuid,date,date)') is null
      or to_regprocedure('public.beacon_assign_bill(uuid,uuid,uuid)') is null
      or not exists (select 1 from pg_attribute a where a.attrelid = to_regclass('public.silo_record_types') and a.attname = 'row_actions' and not a.attisdropped)
      then 'MISSING: run 20261223020000_work_on_board_rows.sql'
    when has_function_privilege('anon', to_regprocedure('public.beacon_set_bill_due_date(uuid,date,date)'), 'execute')
      or has_function_privilege('anon', to_regprocedure('public.beacon_assign_bill(uuid,uuid,uuid)'), 'execute')
      then 'CRITICAL: anon can change a bill'
    when exists (select 1 from pg_proc p where p.prosecdef
                  and p.oid in (to_regprocedure('public.beacon_set_bill_due_date(uuid,date,date)'), to_regprocedure('public.beacon_assign_bill(uuid,uuid,uuid)')))
      then 'BROKEN: a bill change from a board no longer runs as the person'
    when not exists (select 1 from pg_policy p where p.polrelid = to_regclass('public.payment_request_activity') and p.polcmd = 'a'
                      and pg_get_expr(p.polwithcheck, p.polrelid) like '%current_user_can_manage_payment_requests%')
      then 'BROKEN: a finance member''s change to a bill is refused by its own activity line'
    else 'ok'
  end as work_on_board_rows;
