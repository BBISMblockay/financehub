-- 20261215020000: Remove on a Shopify store row was refused by its own
-- imported data, and before that timed out scanning for it. Builds the four
-- connection_id indexes itself (plain CREATE INDEX: reads continue, and the
-- only writes that queue are SILO's own Shopify sync) and refuses to finish
-- unless all four came out valid. Re-runnable.
\ir ../migrations/20261215020000_shopify_remove_store_keeps_history.sql
