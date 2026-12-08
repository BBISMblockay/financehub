-- ── The resolved product cost cache (20261208100000) ─────────────────────────
-- Every object is reached through to_regclass()/to_regprocedure(), never a
-- literal cast: a literal is resolved when the STATEMENT IS PARSED, so a branch
-- written to say "this is missing" never runs and the whole fragment raises.
--
-- WHAT COULD GO WRONG, in the order this checks it:
--
--   * A company has no state row. Checked by the TRIGGER that keeps it true,
--     never by reading the table: a plain reference to a table this migration
--     creates resolves at PLAN time, so between a merge and its apply it would
--     abort the whole verify file instead of reporting.
--   * A staleness trigger is gone. That is the one failure that serves a WRONG
--     cost: the cache is only ever rebuilt because something marked it stale,
--     and nothing else notices. Each source table is named here, so a trigger
--     dropped by hand or lost to a table rebuild is reported.
--   * The trigger is a ROW trigger on a bulk table. A catalog sync writes tens
--     of thousands of shopify_product_skus rows, and per-row it would make
--     every sync pay for this cache.
--   * v_product_cost loses its live arm, so a company whose cache a trigger has
--     just marked stale gets nothing instead of a slow right answer.
--   * The cache is readable by anon or writable by authenticated.
--   * refresh_product_cost_cache takes a company, or the company-named writers
--     become reachable by a reader.
select
  case
    when to_regclass('public.product_cost_cache') is null
      then 'MISSING: product_cost_cache (20261208100000 not applied); the Margin page resolves every cost on every read, ~980ms twice a load'
    when to_regclass('public.product_cost_cache_state') is null
      then 'MISSING: product_cost_cache_state (20261208100000 not applied); nothing can say whether the cache is current'
    when to_regclass('public.v_product_cost') is null
      then 'BROKEN: v_product_cost is gone. Every margin read and every Ask SILO question about cost reads that name'
    when to_regclass('public.v_product_cost_live') is null
      then 'BROKEN: v_product_cost_live is gone. It is the live derivation the cache is built from AND the fallback for a stale company'
    when to_regprocedure('public.product_cost_cache_write(uuid, boolean)') is null
       or to_regprocedure('public.refresh_product_cost_cache()') is null
       or to_regprocedure('public.product_cost_cache_warm_all()') is null
      then 'BROKEN: a product cost cache writer is gone; nothing rebuilds the cache and every margin read takes the live path'
    when not exists (
      select 1 from pg_trigger g
       where g.tgrelid = to_regclass('public.entities')
         and not g.tgisinternal
         and g.tgfoid = to_regprocedure('public.product_cost_cache_state_seed()'))
      then 'CRITICAL — entities has lost its product_cost_cache_state seed trigger. A company without a state row has no row for the staleness protocol to lock, so its first rebuild could clear the flag over a sync it could not see'
    when exists (
      select 1 from (values ('po_lines'), ('po_costing_lines'), ('shopify_product_skus'),
                           ('products_master'), ('product_price_ref'), ('company_settings'),
                           ('product_cost_decisions')) as t(src)
       where not exists (
         select 1 from pg_trigger g
          where g.tgrelid = to_regclass('public.' || t.src)
            and not g.tgisinternal
            and g.tgfoid = to_regprocedure('public.product_cost_cache_mark_stale()')))
      then 'CRITICAL — ' || (
             select string_agg(t.src, ', ' order by t.src)
               from (values ('po_lines'), ('po_costing_lines'), ('shopify_product_skus'),
                            ('products_master'), ('product_price_ref'), ('company_settings'),
                            ('product_cost_decisions')) as t(src)
              where not exists (
                select 1 from pg_trigger g
                 where g.tgrelid = to_regclass('public.' || t.src)
                   and not g.tgisinternal
                   and g.tgfoid = to_regprocedure('public.product_cost_cache_mark_stale()'))
           ) || ' has lost its product_cost_cache staleness trigger. The cache is rebuilt only because a write marks it stale, so a changed cost would be served as current until the nightly job. Re-apply 20261208100000'
    when exists (
      select 1 from pg_trigger g
       where g.tgfoid = to_regprocedure('public.product_cost_cache_mark_stale()')
         and not g.tgisinternal
         and g.tgtype & 1 = 1)
      then 'BROKEN: a product_cost_cache staleness trigger is FOR EACH ROW. A catalog sync writes tens of thousands of rows in one statement; this must be statement level'
    when pg_get_viewdef(to_regclass('public.v_product_cost')) not ilike '%product_cost_cache%'
      then 'BROKEN: v_product_cost is not reading product_cost_cache. That is the whole speed-up (~980ms per read, twice a page load). Run 20261208100000'
    when pg_get_viewdef(to_regclass('public.v_product_cost')) not ilike '%v_product_cost_live%'
      then 'CRITICAL — v_product_cost has lost its live arm. A company whose cache is stale or never built would see NO cost of record rather than a slow one, and the Margin page would read zero COGS as though nothing were costed'
    when not exists (select 1 from pg_class c where c.oid = to_regclass('public.product_cost_cache') and c.relrowsecurity)
       or not exists (select 1 from pg_class c where c.oid = to_regclass('public.product_cost_cache_state') and c.relrowsecurity)
      then 'CRITICAL — row level security is off on a product cost cache table; one company would read another''s costs'
    when has_table_privilege('anon', 'public.product_cost_cache', 'select')
      then 'CRITICAL — anon can read product_cost_cache. Run: revoke all on public.product_cost_cache from anon;'
    when has_table_privilege('anon', to_regclass('public.v_product_cost'), 'select')
       or has_table_privilege('anon', to_regclass('public.v_product_cost_live'), 'select')
      then 'CRITICAL — anon can read the cost of record. Recreating v_product_cost makes a new relation, so it holds no grant of its own and falls back to Supabase''s defaults. Run: revoke all on public.v_product_cost, public.v_product_cost_live from anon;'
    when not has_table_privilege('authenticated', to_regclass('public.v_product_cost'), 'select')
      then 'BROKEN: authenticated cannot read v_product_cost; every margin read would fail with permission denied. Run: grant select on public.v_product_cost to authenticated;'
    when has_table_privilege('authenticated', 'public.product_cost_cache', 'insert')
       or has_table_privilege('authenticated', 'public.product_cost_cache', 'update')
       or has_table_privilege('authenticated', 'public.product_cost_cache', 'delete')
       or has_table_privilege('authenticated', 'public.product_cost_cache_state', 'insert')
       or has_table_privilege('authenticated', 'public.product_cost_cache_state', 'update')
       or has_table_privilege('authenticated', 'public.product_cost_cache_state', 'delete')
      then 'CRITICAL — authenticated can write a product cost cache table. Only the writer functions may. Run: revoke insert, update, delete on public.product_cost_cache, public.product_cost_cache_state from authenticated;'
    when has_function_privilege('authenticated', to_regprocedure('public.product_cost_cache_write(uuid, boolean)'), 'execute')
       or has_function_privilege('authenticated', to_regprocedure('public.product_cost_cache_warm_all()'), 'execute')
      then 'CRITICAL — authenticated can execute a company-named product cost cache writer. Only the service role may. Run: revoke all on function public.product_cost_cache_write(uuid, boolean), public.product_cost_cache_warm_all() from authenticated;'
    when not has_function_privilege('authenticated', to_regprocedure('public.refresh_product_cost_cache()'), 'execute')
      then 'BROKEN: authenticated cannot execute refresh_product_cost_cache; the Margin page would never warm its own cache'
    when not exists (select 1 from public.silo_cron_jobs j where j.job_key = 'product_cost_cache_refresh')
      then 'BROKEN: the nightly product_cost_cache_refresh job is not defined, so nothing rebuilds the cache for a workspace nobody opens'
    else 'OK: resolved product cost cache (20261208100000)'
  end as product_cost_cache_check;
