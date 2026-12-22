## 2026-12-22 — bank balances: last known cash

- `20261222200000_bank_balances_last_known.sql` — `bank_account_balances_v` adds `last_known_cash_balance` (a deposit account's last reported balance, connected or not) at the end of the view. The catalog description now says: with no connected cash, a cash headline is the sum of it per currency, labelled last known, and every balance carries its as-of date.
