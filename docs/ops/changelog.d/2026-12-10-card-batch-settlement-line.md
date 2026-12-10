## 2026-12-10 — A card batch always posts its settlement line

**What changed.** `approve_card_import_batch` appends the settlement line
(`card_sources.credit_qbo_account_id`) to every batch, including one whose
coded lines net to exactly $0.00, where it posts as a $0 Credit. The checks
that settlement account needs — a vendor on a payable, a customer on a
receivable — moved out of the same branch and now run on every approval.

**Why.** Baseballism's operating bank account is swept, so its September,
October and November 2026 batches each netted to $0.00 and the line was
skipped. All three monthly entries reached QuickBooks with no line on Umpqua
Bank – Checking – 2588: 602 lines and $8.2M of coded movement in November, and
nothing on the account the feed came from. In that account's register, and on
the balance sheet, the entry was simply not there.

**Scope.** Approval only; nothing already posted changes, and a batch that does
not net to zero posts exactly as before. Migration
`20261210204500_card_batch_settlement_line_always.sql`;
`scripts/tests/card-settlement-line-database.test.mjs` (5 checks, 3 mutations).
