-- ── Bank balances: last known cash (20261222200000) ──
-- A disconnected bank's deposit balances total as last known cash; a card never does.
select case
  when not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'bank_account_balances_v' and column_name = 'last_known_cash_balance')
    then 'MISSING bank_account_balances_v.last_known_cash_balance'
  when not coalesce((select 'security_invoker=true' = any(reloptions) from pg_class where oid = to_regclass('public.bank_account_balances_v')), false)
    then 'CRITICAL bank_account_balances_v is not security_invoker'
  when not exists (select 1 from public.silo_chat_schema_catalog where relname = 'bank_account_balances_v' and not is_hidden and description like '%LAST KNOWN CASH%')
    then 'MISSING last known cash guidance in the chat catalog'
  else 'OK'
end as bank_balances_last_known;
