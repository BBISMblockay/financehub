-- ── The report channel slicer is served from the rollup (20261208060000) ──
-- Three ways this goes wrong, in order of how badly.
--
-- THE TENANT BOUNDARY IS NOT THIS VIEW'S security_invoker, which is worth
-- stating because the obvious reading is wrong. silo_orders_day_v carries NO
-- `with (security_invoker = ...)`, so PostgreSQL's default applies and it is
-- FALSE: it runs as its owner, RLS on silo_orders_day and shopify_channel_map
-- is bypassed through it, and the boundary is that view's own explicit
-- `company_entity_id = active_company_id()` filter, on both of its branches.
-- (20261204214500's comment says the default is true. It is not; checked on
-- production -- reloptions is null.) So the check that actually guards a
-- cross-tenant leak here is the third one: that the filter is still there.
-- The slicer's own security_invoker is still asserted, because the frozen base
-- file demands it and because it is what keeps the chain honest if the rollup
-- view is ever made invoker.
--
-- The second one is the speed itself: back on shopify_orders the view returns
-- the RIGHT answer, so nothing visibly breaks except that the dropdown starts
-- timing out again for the biggest tenant, which is the whole reason this
-- exists. It asks for silo_orders_day_v by its full name on purpose: reading
-- the rollup TABLE instead would also be fast and would also look right, and
-- would quietly drop the live tail, so a channel's first ever order would
-- appear in Sales by Channel and never in the dropdown that filters it.
select
  case
    when to_regclass('public.silo_report_channels_v') is null
      then 'MISSING: silo_report_channels_v is gone; a channel slicer has no choices to offer'
    when to_regclass('public.silo_orders_day_v') is null
      then 'MISSING: silo_orders_day_v, which the channel slicer now reads (20261204214500 not applied)'
    when (select pg_get_viewdef('public.silo_orders_day_v'::regclass)) not ilike '%active_company_id%'
      then 'CRITICAL — silo_orders_day_v has lost its company filter. It is not security_invoker, so that filter IS the tenant boundary, and silo_report_channels_v would hand every workspace every other workspace''s channel names'
    when (select pg_get_viewdef('public.silo_report_channels_v'::regclass)) not ilike '%silo_orders_day_v%'
      then 'BROKEN: silo_report_channels_v is not reading silo_orders_day_v. On raw orders it was 8.4s of an 8s budget; on the rollup TABLE it silently loses the live tail. Run 20261208060000_report_channels_from_orders_day.sql'
    when (select pg_get_viewdef('public.silo_report_channels_v'::regclass)) not ilike '%interval%'
      then 'BROKEN: silo_report_channels_v has lost its 90-day bound'
    when not exists (select 1 from pg_class c
                      where c.oid = 'public.silo_report_channels_v'::regclass
                        and 'security_invoker=true' = any (c.reloptions))
      then 'BROKEN: silo_report_channels_v is not security_invoker. Today the boundary is silo_orders_day_v''s own filter, so this leaks nothing by itself -- but the frozen verify base asserts it too, and it is what would carry RLS if that view were ever made invoker'
    when has_table_privilege('anon', 'public.silo_report_channels_v', 'select')
      then 'CRITICAL — anon can read silo_report_channels_v. Run: revoke all on public.silo_report_channels_v from anon;'
    when not has_table_privilege('authenticated', 'public.silo_report_channels_v', 'select')
      then 'BROKEN: authenticated cannot read silo_report_channels_v; the slicer would be empty'
    else 'OK: report channel slicer on the daily rollup (20261208060000)'
  end as report_channels_rollup_check;
