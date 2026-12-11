-- 20261210190000: a program that is not active reverses a refund and never
-- accrues a new commission, so the nightly run can record every non-draft
-- program's orders without any of them paying. Re-states
-- affiliate_accrue_commissions; re-runnable.
\ir ../migrations/20261210190000_affiliate_closed_program_reversals.sql
