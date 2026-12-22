-- ── Ad spend at product grain, every platform (20261222000000) ──
-- Supersedes verify_v2_schema.d/meta_product_performance.sql, whose table
-- 20261222000000 copies across and drops. Those checks are kept here, applied
-- to the shared table, plus the ones the platform column adds.
--
-- Reads catalogs only: a plain table reference resolves at PLAN time and would
-- abort this file between a merge and its apply.
--
-- The checks worth stating out loud:
--   * The table must be RLS-ON with a company policy. It carries one row per
--     platform x campaign x product x day for every workspace, so an unscoped
--     read would hand one company another's product mix and spend.
--   * Both views must be security_invoker. A definer view over an RLS table is
--     a hole shaped exactly like the table.
--   * ad_product_spend() must be INVOKER, and anon must not reach it. As
--     definer it would read every workspace's sales_by_day through a function
--     any member can call.
select
  case
    when to_regclass('public.ad_product_performance_daily') is null
      then 'MISSING: ad_product_performance_daily (20261222000000 not applied)'
    when not exists (select 1 from pg_class
                      where oid = 'public.ad_product_performance_daily'::regclass and relrowsecurity)
      then 'CRITICAL: ad_product_performance_daily has RLS OFF -- every workspace reads every other workspace''s product spend'
    when not exists (select 1 from pg_policy
                      where polrelid = 'public.ad_product_performance_daily'::regclass)
      then 'CRITICAL: ad_product_performance_daily has RLS on and NO policy'
    -- Without the platform column every platform's spend is one undated heap:
    -- this is the column the whole table exists for.
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'ad_product_performance_daily'
                        and column_name = 'platform')
      then 'MISSING: ad_product_performance_daily.platform'
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'ad_product_performance_daily'
                        and column_name = 'product_variant_id')
      then 'MISSING: ad_product_performance_daily.product_variant_id -- Meta''s only join to the catalogue'
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'ad_product_performance_daily'
                        and column_name = 'product_id')
      then 'MISSING: ad_product_performance_daily.product_id -- Google''s own product id'
    -- product_ref is what row_hash is keyed on, and what keeps an unmatched
    -- feed item from collapsing into its neighbour.
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'ad_product_performance_daily'
                        and column_name = 'product_ref')
      then 'MISSING: ad_product_performance_daily.product_ref'
    -- The insert backstop. Without it a sync writing with a bad company id
    -- lands rows nobody can read and RLS cannot scope.
    when not exists (select 1 from pg_trigger
                      where tgrelid = 'public.ad_product_performance_daily'::regclass
                        and not tgisinternal)
      then 'CRITICAL: ad_product_performance_daily has no stamp trigger -- attach_stamp_company_entity_id_triggers() was not re-run'
    else 'ok'
  end as ad_product_performance_table;

select
  case
    when to_regclass('public.ad_product_performance_v') is null
      then 'MISSING: ad_product_performance_v (20261222000000 not applied)'
    when not exists (
      select 1 from pg_class c
       where c.oid = 'public.ad_product_performance_v'::regclass
         and c.reloptions @> array['security_invoker=true'])
      then 'CRITICAL: ad_product_performance_v is not security_invoker -- it reads past RLS'
    when not has_table_privilege('authenticated', 'public.ad_product_performance_v', 'select')
      then 'MISSING: authenticated cannot select ad_product_performance_v -- the Products tab drill-down is dead'
    when has_table_privilege('anon', 'public.ad_product_performance_v', 'select')
      then 'CRITICAL: anon can select ad_product_performance_v'
    -- Kept for anything still reading Meta's name. If it ever stops being
    -- invoker it is the same hole by another door.
    when to_regclass('public.meta_product_performance_v') is not null
      and not exists (
        select 1 from pg_class c
         where c.oid = 'public.meta_product_performance_v'::regclass
           and c.reloptions @> array['security_invoker=true'])
      then 'CRITICAL: meta_product_performance_v is not security_invoker -- it reads past RLS'
    else 'ok'
  end as ad_product_performance_view;

select
  case
    when not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'ad_product_spend')
      then 'MISSING: ad_product_spend() (20261222000000 not applied)'
    when exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'ad_product_spend' and p.prosecdef)
      then 'CRITICAL: ad_product_spend() is SECURITY DEFINER -- it would read every workspace''s sales'
    when not has_function_privilege('authenticated',
           'public.ad_product_spend(date, date, integer)', 'execute')
      then 'MISSING: authenticated cannot execute ad_product_spend() -- the Products tab is dead'
    when has_function_privilege('anon',
           'public.ad_product_spend(date, date, integer)', 'execute')
      then 'CRITICAL: anon can execute ad_product_spend()'
    else 'ok'
  end as ad_product_spend_function;
