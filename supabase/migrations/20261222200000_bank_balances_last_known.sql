-- The cash board (Test Company, 2026-12-22 19:05 UTC) led with "$43k (Money
-- Market)": every bank was disconnected, so cash_balance was empty, and the
-- model fell back to ONE account's last balance, with no date. The other two
-- deposit accounts ($110 + $210) were left out of the headline.
--
-- Adds last_known_cash_balance (a deposit account's last reported balance,
-- connected or not) at the end of the view, and tells the model: with no
-- connected cash, the headline is the SUM of that per currency, labelled last
-- known; every balance carries its as-of date. Nothing else changes: same
-- columns before it, same invoker boundary, cash_balance still connected-only.
-- Generic: any company with a bank feed.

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
  -- What a checking/savings/money market account last reported, whether or
  -- not its bank is still connected: the figure a board falls back to (and
  -- labels "last known") when no connected bank holds cash.
  a.balance_updated_at,
  a.last_synced_at,
  coalesce(a.last_error_code, c.last_error_code) as last_error_code,
  -- What a checking/savings/money market account last reported, whether or
  -- not its bank is still connected: the figure a board falls back to, and
  -- labels "last known", when no connected bank holds cash.
  case when a.type = 'depository' then a.current_balance end as last_known_cash_balance
from public.plaid_accounts a
left join public.plaid_connections c
  on c.id = a.connection_id and c.company_entity_id = a.company_entity_id;

comment on view public.bank_account_balances_v is
  'One row per bank or card account with its latest balance. Cash on hand = sum(cash_balance) per currency; disconnected banks excluded. security_invoker: plaid_accounts and plaid_connections RLS apply. 20261222200000.';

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
    $d$Bank balances: one row per bank or card account, latest balance. CASH ON HAND = sum(cash_balance) GROUPED BY currency -- never add two currencies into one figure; show one total per currency. cash_balance is set only for checking/savings/money market (depository) accounts whose bank is still connected. connection_status = 'disconnected' means the bank was disconnected: current_balance is only its last known balance, never cash on hand -- say the bank is disconnected. When no connected bank holds cash, the headline is LAST KNOWN CASH = sum(last_known_cash_balance) per currency, labelled last known, never one account's balance alone; a card's balance is never in it. owed_balance is what a connected credit card or loan account owes, never cash. balance_updated_at is when the bank last reported it: EVERY balance figure carries "as of" its balance_updated_at; a total of several accounts carries the OLDEST balance_updated_at among them (or the range, oldest to newest), never only the newest, and is called stale when that oldest date is more than a few days old. last_error_code set = the connection needs attention. Use this for any cash, bank balance, runway or cash-position ask; payment_requests_v (bills) and receivables are what is coming in or going out, not cash held. Finance and executive users only; no rows for others.$d$,
    array['cash', 'cash on hand', 'bank', 'bank balance', 'balance', 'checking', 'savings', 'money market', 'credit card', 'runway', 'liquidity', 'cash position'],
    false, now()
  )
  on conflict (relname) do update
     set description = excluded.description,
         keywords = excluded.keywords,
         is_hidden = false,
         updated_at = now();
end $$;
