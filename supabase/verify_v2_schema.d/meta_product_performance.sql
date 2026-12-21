-- ── Meta product-grain spend (20261221030000) ──
-- Reads catalogs only: a plain table reference resolves at PLAN time and would
-- abort this file between a merge and its apply.
--
-- The checks worth stating out loud:
--   * The table must be RLS-ON with a company policy. It carries one row per
--     campaign x product x day for every workspace, so an unscoped read would
--     hand one company another's product mix and spend.
--   * meta_product_performance_v must be security_invoker. A definer view over
--     an RLS table is a hole shaped exactly like the table.
--   * meta_product_spend() must be INVOKER. As definer it would read every
--     workspace's sales_by_day through a function any member can call.
select
  case
    when to_regclass('public.meta_product_performance_daily') is null
      then 'MISSING: meta_product_performance_daily (20261221030000 not applied)'
    when not exists (select 1 from pg_class
                      where oid = 'public.meta_product_performance_daily'::regclass and relrowsecurity)
      then 'CRITICAL: meta_product_performance_daily has RLS OFF -- every workspace reads every other workspace''s product spend'
    when not exists (select 1 from pg_policy
                      where polrelid = 'public.meta_product_performance_daily'::regclass)
      then 'CRITICAL: meta_product_performance_daily has RLS on and NO policy'
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'meta_product_performance_daily'
                        and column_name = 'product_variant_id')
      then 'MISSING: meta_product_performance_daily.product_variant_id -- the only join to the catalogue'
    -- product_ref is what row_hash is keyed on, and what keeps an unmatched
    -- collection tile card from collapsing into its neighbour.
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'meta_product_performance_daily'
                        and column_name = 'product_ref')
      then 'MISSING: meta_product_performance_daily.product_ref'
    else 'ok'
  end as meta_product_performance_table;

select
  case
    when to_regclass('public.meta_product_performance_v') is null
      then 'MISSING: meta_product_performance_v (20261221030000 not applied)'
    when not exists (
      select 1 from pg_class c
       where c.oid = 'public.meta_product_performance_v'::regclass
         and c.reloptions @> array['security_invoker=true'])
      then 'CRITICAL: meta_product_performance_v is not security_invoker -- it reads past RLS'
    when not has_table_privilege('authenticated', 'public.meta_product_performance_v', 'select')
      then 'MISSING: authenticated cannot select meta_product_performance_v -- the Products tab drill-down is dead'
    else 'ok'
  end as meta_product_performance_view;

select
  case
    when not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'meta_product_spend')
      then 'MISSING: meta_product_spend() (20261221030000 not applied)'
    when exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'meta_product_spend' and p.prosecdef)
      then 'CRITICAL: meta_product_spend() is SECURITY DEFINER -- it would read every workspace''s sales'
    when not has_function_privilege('authenticated',
           'public.meta_product_spend(date, date, integer)', 'execute')
      then 'MISSING: authenticated cannot execute meta_product_spend() -- the Products tab is dead'
    when has_function_privilege('anon',
           'public.meta_product_spend(date, date, integer)', 'execute')
      then 'CRITICAL: anon can execute meta_product_spend()'
    else 'ok'
  end as meta_product_spend_function;
