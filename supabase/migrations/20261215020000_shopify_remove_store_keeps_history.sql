-- 20261215020000: removing a Shopify store must not be refused by its own
-- imported data.
--
-- `Remove` on a store row in v2/integrations.html is a plain DELETE of the
-- shopify_connections row. Four tables point at it with no delete rule, so
-- the moment a store has imported anything the press fails with
--   violates foreign key constraint "shopify_orders_connection_id_fkey"
-- and there is no other way to remove the store. Measured on production
-- 2026-12-14 against a store with three orders.
--
-- Every one of those four columns is already NULLABLE, and the two tables
-- that were given a delete rule -- shopify_customers and sync_jobs -- both
-- chose SET NULL. This finishes that decision rather than inventing a new
-- one: the sales SILO already imported stay, the store stops syncing, and
-- the rows re-link on their own if the store is connected again, because
-- every one of these tables is unique on (shop_domain, ..., company_entity_id)
-- and never on connection_id.
--
-- CASCADE would be the other reading, and it is the wrong one: a merchant
-- removing a store they no longer sell through would silently lose the
-- year of sales history their reports are built on. Nothing in the confirm
-- offers that, and nothing undoes it.
--
-- Re-runnable: each constraint is dropped by name and recreated.

do $$
declare
  t text;
begin
  foreach t in array array[
    'shopify_orders', 'shopify_order_lines', 'shopify_draft_orders', 'shopify_payouts'
  ] loop
    execute format('alter table public.%I drop constraint if exists %I', t, t || '_connection_id_fkey');
    execute format(
      'alter table public.%I add constraint %I foreign key (connection_id) '
      || 'references public.shopify_connections(id) on delete set null',
      t, t || '_connection_id_fkey');
  end loop;
end $$;
