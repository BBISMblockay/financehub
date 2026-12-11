-- Seeding comes from the shared side of products only (20261210220000).
-- Patches affiliate_portal_seed_request in place, so it must run after
-- 20261120030000, which carries that function's live body.
\ir ../migrations/20261210220000_affiliate_seed_shared_products_only.sql
