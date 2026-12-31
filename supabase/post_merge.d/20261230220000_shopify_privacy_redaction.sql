-- 20261230220000: Shopify's deletion requests erase every copy of a customer,
-- and a notice that arrives after a reinstall leaves the new connection alone.
-- Re-runnable: functions, one column, one trigger, one index. Erases nothing.
\ir ../migrations/20261230220000_shopify_privacy_redaction.sql
