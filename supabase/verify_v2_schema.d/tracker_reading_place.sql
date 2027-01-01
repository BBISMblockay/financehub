-- ── Where a scheduled tracker got to in a mailbox (20270101165000) ──
select 'Tracker reading place' as check_name,
  case
    when to_regclass('public.silo_build_reading') is null or to_regprocedure('public.silo_build_store_run_v3(uuid,integer,jsonb,text,text,integer,jsonb)') is null
      then 'MISSING: 20270101165000_tracker_reading_place.sql is owed, and trackers of recent mail fail until it is applied'
    when not (select relrowsecurity from pg_class where oid = to_regclass('public.silo_build_reading'))
      or has_table_privilege('anon', 'public.silo_build_reading', 'select') or has_table_privilege('authenticated', 'public.silo_build_reading', 'select')
      then 'BROKEN: silo_build_reading is readable by more than the runner'
    when has_function_privilege('anon', 'public.silo_build_store_run_v3(uuid,integer,jsonb,text,text,integer,jsonb)', 'execute')
      or has_function_privilege('authenticated', 'public.silo_build_store_run_v3(uuid,integer,jsonb,text,text,integer,jsonb)', 'execute')
      then 'BROKEN: silo_build_store_run_v3() can be called by more than the runner'
    else 'ok'
  end as result;
