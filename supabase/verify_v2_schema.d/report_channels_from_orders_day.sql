-- ── The report channel slicer is served from the rollup (20261208060000) ──
-- Every object is reached through to_regclass(), never a '...'::regclass cast:
-- a literal cast is resolved when the STATEMENT IS PARSED, so a CASE branch
-- that exists to say "this is missing" never runs -- the whole fragment raises
-- instead, and the drift check prints a relation-does-not-exist where it should
-- have printed the name of the migration to run. The base file documents the
-- same rule; a test below drops the view and asserts the message.
--
-- THE TENANT BOUNDARY IS NOT THIS VIEW'S security_invoker, which is worth
-- stating because the obvious reading is wrong. silo_orders_day_v carries NO
-- `with (security_invoker = ...)`, so PostgreSQL's default applies and it is
-- FALSE: it runs as its owner, RLS on silo_orders_day and shopify_channel_map
-- is bypassed through it, and the boundary is that view's own explicit
-- `company_entity_id = active_company_id()` filter. (20261204214500's comment
-- says the default is true. It is not; checked on production -- reloptions is
-- null.) So the check that actually guards a cross-tenant leak here is the
-- filter one. It COUNTS the filter rather than looking for one, because that
-- view carries it in three places -- the rolled-through CTE, the rolled branch
-- and the live tail -- and losing any ONE of them leaks: a substring test only
-- fires when all three go. Three is therefore the number, and a rewrite that
-- legitimately changes it has to come and change this line, which is the point.
--
-- The next one is the speed itself: back on shopify_orders the view returns the
-- RIGHT answer, so nothing visibly breaks except that the dropdown starts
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
    -- The FILTERS, not the mentions. A bare count of 'active_company_id' in
    -- this view's deparsed text is 6, not 3, because pg_get_viewdef writes each
    -- scalar subquery with an `AS active_company_id` alias -- so a threshold on
    -- that count would still pass with one branch's filter pulled out. This
    -- pattern matches the comparison itself and is exactly 3 on production.
    when (select count(*) from regexp_matches(
            pg_get_viewdef(to_regclass('public.silo_orders_day_v')),
            'company_entity_id = \(+\s*SELECT active_company_id', 'gi')) < 3
      then 'CRITICAL — silo_orders_day_v has lost a company filter. It is not security_invoker, so those filters ARE the tenant boundary, and silo_report_channels_v would hand every workspace every other workspace''s channel names'
    when pg_get_viewdef(to_regclass('public.silo_report_channels_v')) not ilike '%silo_orders_day_v%'
      then 'BROKEN: silo_report_channels_v is not reading silo_orders_day_v. On raw orders it was 8.4s of an 8s budget; on the rollup TABLE it silently loses the live tail. Run 20261208060000_report_channels_from_orders_day.sql'
    when pg_get_viewdef(to_regclass('public.silo_report_channels_v')) not ilike '%interval%'
      then 'BROKEN: silo_report_channels_v has lost its 90-day bound'
    when not exists (select 1 from pg_class c
                      where c.oid = to_regclass('public.silo_report_channels_v')
                        and 'security_invoker=true' = any (c.reloptions))
      then 'BROKEN: silo_report_channels_v is not security_invoker. Today the boundary is silo_orders_day_v''s own filters, so this leaks nothing by itself -- but the frozen verify base asserts it too, and it is what would carry RLS if that view were ever made invoker'
    when has_table_privilege('anon', 'public.silo_report_channels_v', 'select')
      then 'CRITICAL — anon can read silo_report_channels_v. Run: revoke all on public.silo_report_channels_v from anon;'
    when not has_table_privilege('authenticated', 'public.silo_report_channels_v', 'select')
      then 'BROKEN: authenticated cannot read silo_report_channels_v; the slicer would be empty'
    else 'OK: report channel slicer on the daily rollup (20261208060000)'
  end as report_channels_rollup_check;
