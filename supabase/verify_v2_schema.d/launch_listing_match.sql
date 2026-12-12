-- ── Launch products linked to the listing they sell under (20261212100000) ──
-- Blake, 2026-12-12: a launch whose products sell under other names "reads as
-- false claims cause is ready technically". Stock is read under the confirmed
-- listing name, likely listings are offered, and a person confirms them through
-- one INVOKER function.
--
-- No new column or view is named directly: they resolve at PLAN time, and this
-- file must answer between the merge and the apply that creates them.
select
  case
    when not exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'launch_product_readiness'
         and column_name = 'listing_title')
      then 'MISSING: launch_product_readiness.listing_title (20261212100000 not applied)'
    when to_regprocedure('public.silo_launch_listing_candidates(uuid)') is null
      then 'MISSING: silo_launch_listing_candidates(uuid) (20261212100000 not applied)'
    when (select p.prosecdef from pg_proc p
           where p.oid = to_regprocedure('public.silo_launch_listing_candidates(uuid)'))
      then 'BROKEN: silo_launch_listing_candidates is SECURITY DEFINER -- it would read past the launch and stock RLS'
    when has_function_privilege('anon', 'public.silo_launch_listing_candidates(uuid)', 'execute')
      then 'BROKEN: anon can execute silo_launch_listing_candidates'
    when not exists (
      select 1 from pg_class c
       where c.oid = to_regclass('public.launch_stock_readiness_v')
         and pg_get_viewdef(c.oid) like '%listing_title%')
      then 'BROKEN: launch_stock_readiness_v reads stock by the launch name only, so a confirmed listing changes nothing'
    when to_regprocedure('public.silo_confirm_launch_listings(jsonb)') is null
      then 'MISSING: silo_confirm_launch_listings(jsonb) (20261212100000 not applied)'
    when (select p.prosecdef from pg_proc p
           where p.oid = to_regprocedure('public.silo_confirm_launch_listings(jsonb)'))
      then 'BROKEN: silo_confirm_launch_listings is SECURITY DEFINER -- it would write past the readiness RLS'
    when has_function_privilege('anon', 'public.silo_confirm_launch_listings(jsonb)', 'execute')
      then 'BROKEN: anon can execute silo_confirm_launch_listings'
    when not exists (
      select 1 from public.silo_board_blocks b
       where b.active and (to_jsonb(b) ->> 'kind') = 'match')
      then 'MISSING: no active match block -- Today cannot offer the listings (20261212100000 not applied)'
    else 'ok'
  end as launch_listing_match;
