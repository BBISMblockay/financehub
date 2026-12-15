-- 20261215020000: removing a Shopify store must not be refused by its own
-- imported data, and must not time out looking for it.
--
-- `Remove` on a store row in v2/integrations.html is a plain DELETE of the
-- shopify_connections row. Two separate things stopped it.
--
-- 1. THE DELETE RULE. Four tables point at the connection with no delete
--    rule, so once a store had imported anything the press failed with
--      violates foreign key constraint "shopify_orders_connection_id_fkey"
--    and there is no other way to remove the store.
--
-- 2. THE SEQUENTIAL SCAN, which is what a merchant actually hits first.
--    None of the four carries an index on connection_id, and on production
--    shopify_order_lines is 3.09M rows / 2.7 GB and shopify_orders 1.07M /
--    900 MB. Postgres must find the referencing rows whatever the delete
--    rule says, so the press died on
--      canceling statement due to statement timeout
--    even for a review store that had imported NOTHING. Measured
--    2026-12-15. SET NULL alone would have changed nothing: it still has to
--    find those rows. The two tables that were ever given a delete rule,
--    shopify_customers and sync_jobs, each got an index on connection_id in
--    the same breath; this finishes that pattern.
--
-- Every one of the four columns is already NULLABLE, so SET NULL is what the
-- schema was already shaped for: the sales SILO imported stay, the store
-- stops syncing, and the rows re-link on their own if the store is connected
-- again, because each table is unique on (shop_domain, ..., company_entity_id)
-- and never on connection_id.
--
-- CASCADE would be the other reading and it is the wrong one: a merchant
-- removing a store they no longer sell through would silently lose the sales
-- history their reports are built on. Nothing in the confirm offers that.
--
-- ON LOCKS. The constraint is added NOT VALID and validated separately:
-- ADD CONSTRAINT alone would scan 2.7 GB holding SHARE ROW EXCLUSIVE, which
-- blocks the nightly sync's writes and is itself a timeout risk inside the
-- applier's single transaction. NOT VALID takes the lock only for a catalog
-- write; VALIDATE CONSTRAINT then scans under a weaker lock that concurrent
-- writes do not queue behind.
--
-- ON THE INDEXES, which this file builds itself. A plain CREATE INDEX holds
-- SHARE on each table for the length of its build: reads continue, and the
-- only writes that queue are SILO's own Shopify sync, which retries. Nothing
-- a merchant's storefront does touches these tables. CREATE INDEX
-- CONCURRENTLY would avoid even that, but it cannot run inside a transaction
-- -- scripts/lib/apply-migrations-core.mjs refuses it by design, and the
-- Supabase SQL editor wraps a pasted script in one too, so by hand is not a
-- way around it either (observed 2026-12-15: ERROR 25001). A few minutes of
-- queued sync writes, once, is the cheaper trade than a by-hand step that
-- must not be forgotten before this applies.
--
-- supabase/queries/2026-12-15_shopify_connection_indexes.sql holds the
-- CONCURRENTLY form for anyone who would rather build them ahead of time on
-- a quiet database; `if not exists` below then finds them and does nothing.

-- Re-runnable: every step is guarded.
--
-- The four index builds and the four validating scans add up to several
-- minutes on 3.7 GB, inside the applier's one request. `set local` lasts only
-- for that implicit transaction, so it raises the ceiling for this file and
-- for nothing else. lock_timeout is the opposite choice, deliberately: rather
-- than sit behind a long-running writer while every other write to these
-- tables queues behind this one, give up after two minutes. The whole file is
-- one transaction, so giving up rolls back cleanly; auto-apply goes red and a
-- re-run applies it. Re-running is cheap; a stuck lock on shopify_orders is
-- not.
set local statement_timeout = '30min';
set local lock_timeout = '2min';

do $$
declare
  t text;
begin
  foreach t in array array[
    'shopify_orders', 'shopify_order_lines', 'shopify_draft_orders', 'shopify_payouts'
  ] loop
    execute format('create index if not exists %I on public.%I (connection_id)',
                   t || '_connection_idx', t);
  end loop;
end $$;

-- Fail rather than leave a delete that still times out: `if not exists` above
-- is satisfied by an index of ANY shape on that name, and a hand-built
-- CONCURRENTLY index that was interrupted is left INVALID and is not used.
do $$
declare
  t text;
  missing text[] := '{}';
begin
  foreach t in array array[
    'shopify_orders', 'shopify_order_lines', 'shopify_draft_orders', 'shopify_payouts'
  ] loop
    if not exists (
      select 1 from pg_index i
       where i.indrelid = format('public.%I', t)::regclass
         and i.indisvalid
         and i.indkey[0] = (select attnum from pg_attribute
                             where attrelid = format('public.%I', t)::regclass
                               and attname = 'connection_id')
    ) then
      missing := missing || t;
    end if;
  end loop;

  if cardinality(missing) > 0 then
    raise exception
      'No valid index leading on connection_id, so Remove would still time out: %',
      array_to_string(missing, ', ');
  end if;
end $$;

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
      || 'references public.shopify_connections(id) on delete set null not valid',
      t, t || '_connection_id_fkey');
    execute format('alter table public.%I validate constraint %I', t, t || '_connection_id_fkey');
  end loop;
end $$;
