## 2026-12-22 — Cash board reads right

- A build's grid shows amounts as money (`$1,250`), right-aligned under their header; a date in a column named for a due date that is already behind today carries a Past due pill.
- `bank_account_balances_v.last_known_cash_balance` (20261222200000): with every bank disconnected, a cash board leads with the total of the deposit accounts' last balances per currency, labelled last known, never one account; every balance carries its as-of date.
- Build guidance: type each column by what it holds; a board leads with the source's total and says when a figure is not current; an open-items list keeps rows with an empty date. A total of several balances is dated by its oldest balance. Number and rate cells keep every digit the source gave.
