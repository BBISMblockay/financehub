-- ── A finding's words follow its records (20261224020000) ──
select case
  when pg_get_functiondef(to_regprocedure('public.silo_check_keep(uuid, uuid, jsonb, text[])')) not like '%v_stale%' then 'MISSING silo_check_keep basis'
  when (select count(*) from public.silo_today_checks where company_entity_id is null and query like '%as basis%'
         and check_key in ('ap.bill_no_file', 'money.bills_due', 'purchasing.late_orders', 'purchasing.runs_out', 'marketing.spend_up_return_down', 'marketing.ads_out_of_stock')) < 6 then 'MISSING basis on a check'
  when has_function_privilege('authenticated', 'public.silo_check_keep(uuid, uuid, jsonb, text[])', 'execute') then 'CRITICAL silo_check_keep open to clients'
  else 'OK'
end as silo_findings_stay_current;
