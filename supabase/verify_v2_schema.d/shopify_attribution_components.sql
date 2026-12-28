-- ── Shopify gross, discounts and returns comparison (20261224234500) ──
-- Catalogs only, so it is safe between a merge and its apply.
select
  case
    when to_regclass('public.shopify_attribution_components') is null
      then 'MISSING: shopify_attribution_components (20261224234500 not applied)'
    when to_regprocedure('public.shopify_attribution_component_check(uuid, date, date)') is null
      then 'MISSING: shopify_attribution_component_check'
    when to_regprocedure('public.save_shopify_attribution_components(uuid, date, timestamptz, jsonb, text)') is null
      then 'MISSING: save_shopify_attribution_components'
    when has_function_privilege('authenticated', to_regprocedure('public.save_shopify_attribution_components(uuid, date, timestamptz, jsonb, text)'), 'execute')
      or has_function_privilege('anon', to_regprocedure('public.save_shopify_attribution_components(uuid, date, timestamptz, jsonb, text)'), 'execute')
      then 'CRITICAL: users can run save_shopify_attribution_components'
    when not (select relrowsecurity from pg_class where oid = to_regclass('public.shopify_attribution_components'))
      then 'CRITICAL: shopify_attribution_components has row level security off'
    when has_table_privilege('anon', to_regclass('public.shopify_attribution_components'), 'select')
      or has_table_privilege('authenticated', to_regclass('public.shopify_attribution_components'), 'insert, update, delete')
      then 'CRITICAL: shopify_attribution_components is open to anon or writable by users'
    when has_function_privilege('anon', to_regprocedure('public.shopify_attribution_component_check(uuid, date, date)'), 'execute')
      then 'CRITICAL: anon can run shopify_attribution_component_check'
    when (select prosecdef from pg_proc where oid = to_regprocedure('public.shopify_attribution_component_check(uuid, date, date)'))
      then 'CRITICAL: shopify_attribution_component_check ignores the caller''s company'
    else 'ok'
  end as shopify_attribution_components;
