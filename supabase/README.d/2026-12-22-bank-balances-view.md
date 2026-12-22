## Bank balances view

`bank_account_balances_v` (20261222090000): one row per connected bank or card account with its latest balance; `cash_balance` is set for depository accounts only, `owed_balance` for credit and loan. security_invoker over `plaid_accounts`, so finance/exec of the active company only. It is the model's way to cash on hand: `plaid_accounts` itself stays hidden from the catalog (and so from the query tool) because it carries the sync cursor and lease.
