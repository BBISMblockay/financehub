-- Run this BY HAND, once, before migration 20261215020000 is applied (i.e. before
-- that PR merges — merging auto-applies it).
--
-- Why it is not a migration: `create index concurrently` cannot run inside a
-- transaction, and scripts/lib/apply-migrations-core.mjs refuses any migration
-- containing CONCURRENTLY because each migration is applied as one implicit
-- transaction. Building these without CONCURRENTLY would hold an ACCESS
-- EXCLUSIVE lock on a 2.7 GB table for the length of the build.
--
-- Why they are needed: removing a Shopify store deletes the connection row, and
-- every child row has to be found by connection_id. None of these four tables was
-- indexed on it, so each delete was a sequential scan — shopify_order_lines is
-- ~3.09M rows / 2.7 GB and shopify_orders ~1.07M rows / 900 MB. The press failed
-- with "canceling statement due to statement timeout" even on a store with zero
-- orders. Migration 20261215020000 refuses to apply until all four exist.
--
-- CONCURRENTLY takes no write lock: safe to run against the live database.
-- Run them one at a time; shopify_order_lines takes the longest.

create index concurrently if not exists shopify_orders_connection_idx
  on public.shopify_orders (connection_id);

create index concurrently if not exists shopify_order_lines_connection_idx
  on public.shopify_order_lines (connection_id);

create index concurrently if not exists shopify_draft_orders_connection_idx
  on public.shopify_draft_orders (connection_id);

create index concurrently if not exists shopify_payouts_connection_idx
  on public.shopify_payouts (connection_id);

-- Check all four landed as valid (indisvalid false means a build was interrupted;
-- drop that index and build it again):
--   select indexrelid::regclass as index, indisvalid
--     from pg_index
--    where indexrelid::regclass::text in (
--            'shopify_orders_connection_idx',
--            'shopify_order_lines_connection_idx',
--            'shopify_draft_orders_connection_idx',
--            'shopify_payouts_connection_idx');
