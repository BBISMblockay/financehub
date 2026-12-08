## 2026-12-08 — `silo_action_expire_overdue()` (20261208020000)

A card carries a 30-minute deadline and `silo_action_approve` refuses an expired one, but nothing
ever changed an expired card's status — it stayed `proposed`. Both one-open-card indexes count a
card as open purely by status and are scoped to the COMPANY, so a dead card permanently blocked the
identical ask for everyone in that workspace. Measured on production 2026-12-08 01:52: both open
cards in the system were already past their deadline.

This function closes this company's past-deadline `proposed` cards. `silo-action-run` calls it once
before drafting anything. It is SECURITY DEFINER because the card blocking you may be a coworker's,
which your own RLS will not let you update; what keeps it safe is the WHERE clause —
`active_company_id()`, `status = 'proposed'` (never an approved, running or `unknown` card, whose
outcome is the runner's to write) and `expires_at < now()` (never a live card). `authenticated` has
EXECUTE; `anon` and `public` do not.
