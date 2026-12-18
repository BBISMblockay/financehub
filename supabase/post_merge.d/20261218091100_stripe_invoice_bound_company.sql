-- 20261218091100: invoicing reads the company from the same caller snapshot
-- that authorized it. Re-runnable: create or replace on one helper.
\ir ../migrations/20261218091100_stripe_invoice_bound_company.sql
