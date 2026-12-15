-- 20261215020000: Remove on a Shopify store row was refused by its own
-- imported data, and before that timed out scanning for it. NEEDS THE FOUR
-- connection_id INDEXES FIRST (create index concurrently, outside any
-- transaction -- see supabase/README.d/2026-12-15-shopify-remove-store-keeps-history.md);
-- the migration refuses to apply without them. Re-runnable.
\ir ../migrations/20261215020000_shopify_remove_store_keeps_history.sql
