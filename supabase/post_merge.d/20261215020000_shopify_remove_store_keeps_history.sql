-- 20261215020000: Remove on a Shopify store row was refused by its own
-- imported data. The four import tables now SET NULL on delete, as
-- shopify_customers and sync_jobs already did, so the sales stay.
-- Re-runnable; each constraint is dropped by name and recreated.
\ir ../migrations/20261215020000_shopify_remove_store_keeps_history.sql
