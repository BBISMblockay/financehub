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
-- The INDEXES ARE NOT BUILT HERE. A plain CREATE INDEX holds SHARE on
-- shopify_order_lines for the whole build, and CREATE INDEX CONCURRENTLY
-- cannot run inside a transaction, which scripts/lib/apply-migrations-core.mjs
-- refuses by design. They are built by hand, before this is applied, and this
-- file REFUSES TO APPLY WITHOUT THEM rather than leave a delete that still
-- times out. The exact statements are in supabase/README.d/ and in the PR.
--
-- Re-runnable: every step is guarded.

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
         and i.indkey[0] = (select attnum from pg_attribute
                             where attrelid = format('public.%I', t)::regclass
                               and attname = 'connection_id')
    ) then
      missing := missing || t;
    end if;
  end loop;

  if cardinality(missing) > 0 then
    raise exception
      'Build the connection_id indexes first, or Remove still times out: %. '
      'Run, one at a time, outside any transaction: %',
      array_to_string(missing, ', '),
      (select string_agg(
         format('create index concurrently if not exists %I on public.%I (connection_id);',
                x || '_connection_idx', x), ' ')
         from unnest(missing) as x);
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
