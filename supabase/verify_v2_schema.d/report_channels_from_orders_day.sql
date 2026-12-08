-- ── The report channel slicer is served from the rollup (20261208060000) ──
-- Three ways this goes wrong, in order of how badly. The view could be gone,
-- and the slicer then has no choices at all. It could be back on
-- shopify_orders -- which still returns the right answer, so nothing visibly
-- breaks except that the dropdown starts timing out again for the biggest
-- tenant, which is the whole reason this exists. Or it could have lost
-- security_invoker, which would hand every workspace every other workspace's
-- channel names, since the view carries no company filter of its own.
--
-- The rollup it now depends on is checked by its own arm (20261204214500);
-- this one only asserts that this view is the one reading it.
select
  case
    when to_regclass('public.silo_report_channels_v') is null
      then 'MISSING: silo_report_channels_v is gone; a channel slicer has no choices to offer'
    when to_regclass('public.silo_orders_day_v') is null
      then 'MISSING: silo_orders_day_v, which the channel slicer now reads (20261204214500 not applied)'
    when (select pg_get_viewdef('public.silo_report_channels_v'::regclass)) not ilike '%silo_orders_day%'
      then 'BROKEN: silo_report_channels_v is back on raw orders; it was 8.4s of an 8s budget that way. Run 20261208060000_report_channels_from_orders_day.sql'
    when (select pg_get_viewdef('public.silo_report_channels_v'::regclass)) not ilike '%interval%'
      then 'BROKEN: silo_report_channels_v has lost its 90-day bound'
    when not exists (select 1 from pg_class c
                      where c.oid = 'public.silo_report_channels_v'::regclass
                        and 'security_invoker=true' = any (c.reloptions))
      then 'CRITICAL: silo_report_channels_v is not security_invoker; it has no company filter of its own, so every workspace would see every other workspace''s channels'
    when has_table_privilege('anon', 'public.silo_report_channels_v', 'select')
      then 'CRITICAL: anon can read silo_report_channels_v. Run: revoke all on public.silo_report_channels_v from anon;'
    when not has_table_privilege('authenticated', 'public.silo_report_channels_v', 'select')
      then 'BROKEN: authenticated cannot read silo_report_channels_v; the slicer would be empty'
    else 'OK: report channel slicer on the daily rollup (20261208060000)'
  end as report_channels_rollup_check;
