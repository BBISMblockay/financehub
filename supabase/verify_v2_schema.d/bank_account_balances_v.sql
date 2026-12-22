-- ── Bank balances view (20261222090000) ──
-- Ask SILO's only read of a bank balance: invoker (plaid_accounts RLS is the
-- boundary), no sync plumbing, closed to anon, in the catalog and unhidden.
select case
  when to_regclass('public.bank_account_balances_v') is null then 'MISSING bank_account_balances_v'
  when not coalesce((select 'security_invoker=true' = any(reloptions) from pg_class where oid = to_regclass('public.bank_account_balances_v')), false)
    then 'CRITICAL bank_account_balances_v is not security_invoker'
  when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'bank_account_balances_v'
                and column_name in ('cursor', 'sync_lease_id', 'sync_lease_expires_at', 'provider_account_id')) then 'CRITICAL bank_account_balances_v exposes sync plumbing'
  when pg_get_viewdef(to_regclass('public.bank_account_balances_v')) not like '%disconnected%' then 'CRITICAL bank_account_balances_v counts a disconnected bank as cash'
  when has_table_privilege('anon', 'public.bank_account_balances_v', 'select') then 'CRITICAL bank_account_balances_v readable by anon'
  when not exists (select 1 from public.silo_chat_schema_catalog where relname = 'bank_account_balances_v' and not is_hidden) then 'MISSING bank_account_balances_v in the chat catalog'
  else 'OK'
end as bank_account_balances_v;
