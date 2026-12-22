-- Ask SILO had no way to read a bank balance.
--
-- 2026-12-22: a cash board asked for on the canvas led with bills and
-- receivables and never showed a bank balance, though the workspace holds
-- four bank accounts (last known about $43.5k). The balances live only in
-- plaid_accounts, and 20260912052930 marks that table is_hidden in
-- silo_chat_schema_catalog -- which, since 20261030110000, is also the query
-- tool's allowlist. It is hidden for good reason: it carries the sync cursor
-- and lease columns. So no prompt wording could ever have made the model read
-- it; the guidance "a cash board leads with cash on hand" had nothing to read.
--
-- The fix is a view with only the business columns, described in the catalog
-- so "cash", "bank balance" and "cash on hand" find it. security_invoker, so
-- plaid_accounts' and plaid_connections' own policies (finance or exec of the
-- active company) are the boundary; a person who cannot see them sees nothing.
-- Cash on hand follows the cash-flow page (v2/cashflow.js allCashBalance):
-- depository only, a disconnected bank excluded, one total per currency.
-- plaid_accounts stays hidden. Generic: any company with a connected bank.

create or replace view public.bank_account_balances_v
with (security_invoker = true) as
select
  a.id,
  a.company_entity_id,
  coalesce(nullif(btrim(a.name), ''), a.official_name) as account_name,
  a.official_name,
  a.mask,
  c.institution_name,
  c.status as connection_status,
  a.type as account_type,
  a.subtype as account_subtype,
  a.iso_currency_code as currency,
  a.current_balance,
  a.available_balance,
  -- A disconnected bank keeps its accounts and their LAST balance (the
  -- disconnect only changes plaid_connections.status), so it is not cash held
  -- in a connected bank. Same rule as the cash-flow page's total.
  (a.type = 'depository' and c.status is distinct from 'disconnected') as is_cash,
  case when a.type = 'depository' and c.status is distinct from 'disconnected' then a.current_balance end as cash_balance,
  case when a.type in ('credit', 'loan') and c.status is distinct from 'disconnected' then a.current_balance end as owed_balance,
  a.balance_updated_at,
  a.last_synced_at,
  coalesce(a.last_error_code, c.last_error_code) as last_error_code
from public.plaid_accounts a
left join public.plaid_connections c
  on c.id = a.connection_id and c.company_entity_id = a.company_entity_id;

comment on view public.bank_account_balances_v is
  'One row per bank or card account with its latest balance. Cash on hand = sum(cash_balance) per currency; disconnected banks excluded. security_invoker: plaid_accounts and plaid_connections RLS apply. 20261222090000.';

revoke all on public.bank_account_balances_v from public, anon;
grant select on public.bank_account_balances_v to authenticated;

-- Ask SILO's map. The refresh adds the row with its columns on production; the
-- insert covers a database without the refresh function. Idempotent.
do $$
begin
  if to_regclass('public.silo_chat_schema_catalog') is null then
    return;
  end if;
  if to_regprocedure('public.refresh_chat_schema_catalog()') is not null then
    perform public.refresh_chat_schema_catalog();
  end if;
  insert into public.silo_chat_schema_catalog (relname, relkind, description, keywords, is_hidden, updated_at)
  values (
    'bank_account_balances_v', 'view',
    $d$Bank balances: one row per bank or card account, latest balance. CASH ON HAND = sum(cash_balance) GROUPED BY currency -- never add two currencies into one figure; show one total per currency. cash_balance is set only for checking/savings/money market (depository) accounts whose bank is still connected. connection_status = 'disconnected' means the bank was disconnected: current_balance is only its last known balance, never cash on hand -- say the bank is disconnected and show that balance separately with its date. owed_balance is what a connected credit card or loan account owes, never cash. balance_updated_at is when the bank last reported it: say "as of" that date, and flag a balance more than a few days old. last_error_code set = the connection needs attention. Use this for any cash, bank balance, runway or cash-position ask; payment_requests_v (bills) and receivables are what is coming in or going out, not cash held. Finance and executive users only; no rows for others.$d$,
    array['cash', 'cash on hand', 'bank', 'bank balance', 'balance', 'checking', 'savings', 'money market', 'credit card', 'runway', 'liquidity', 'cash position'],
    false, now()
  )
  on conflict (relname) do update
     set description = excluded.description,
         keywords = excluded.keywords,
         is_hidden = false,
         updated_at = now();
end $$;
