-- ── Buy plan locations (20261210100000) ─────────────────────────────────────
-- Every object is reached through to_regclass(), never a literal cast: a
-- literal is resolved when the STATEMENT IS PARSED, so a branch written to say
-- "this is missing" would never run and the whole file would raise between a
-- merge and its apply.
--
-- WHAT COULD GO WRONG, in the order this checks it:
--
--   * The migration is not applied, so the Buy plan tab's Locations section
--     has nothing to read.
--   * Either location view loses security_invoker, which would serve one
--     workspace's stock placement and sales by location to another.
--   * buy_plan_locations_v starts carrying what is on order. Purchase orders
--     have no destination, so any per-location number for them is invented,
--     and the one number on that section that must stay company-wide is the
--     one a reader would most like divided.
--   * buy_plan_v stops honouring excluded_location_tags, so stock a workspace
--     has told the plan to ignore counts as coverage again and the open to buy
--     goes quietly to zero.
--   * buy_plan_v stops reporting what it held out (on_hand_excluded), so the
--     page cannot say which units it is not counting.
--   * The setting loses its sanity constraint and a null or empty tag reaches
--     the `= any(...)` test, where it matches nothing and the exclusion
--     silently stops working.
select
  case
    when to_regclass('public.buy_plan_locations_v') is null
      then 'MISSING: buy_plan_locations_v (20261210100000 not applied); the Buy plan tab cannot say where the stock is against where it sells'
    when to_regclass('public.buy_plan_location_categories_v') is null
      then 'MISSING: buy_plan_location_categories_v (20261210100000 not applied); a location cannot be opened to see which categories are stranded there'
    when coalesce((select option_value from pg_options_to_table(
                     (select reloptions from pg_class where oid = to_regclass('public.buy_plan_locations_v')))
                    where option_name = 'security_invoker'), 'false') <> 'true'
      then 'CRITICAL: buy_plan_locations_v is not security_invoker, so one workspace''s stock placement and sales by location are served to another'
    when coalesce((select option_value from pg_options_to_table(
                     (select reloptions from pg_class where oid = to_regclass('public.buy_plan_location_categories_v')))
                    where option_name = 'security_invoker'), 'false') <> 'true'
      then 'CRITICAL: buy_plan_location_categories_v is not security_invoker, so one workspace''s stock by location and category is served to another'
    when exists (
      select 1 from pg_attribute a
       where a.attrelid = to_regclass('public.buy_plan_locations_v')
         and a.attnum > 0 and not a.attisdropped
         and a.attname in ('on_order', 'on_order_late', 'open_to_buy', 'position_units'))
      then 'BROKEN: buy_plan_locations_v now carries a per-location number for stock on order or to buy; purchase orders have no destination, so that number is invented'
    when (select count(*) from pg_attribute a
           where a.attrelid = to_regclass('public.buy_plan_locations_v')
             and a.attnum > 0 and not a.attisdropped
             and a.attname in ('location_tag', 'units_window', 'on_hand',
                               'plan_units', 'gap_units', 'cover_days',
                               'share_units_pct', 'placement', 'is_excluded')) < 9
      then 'BROKEN: buy_plan_locations_v no longer answers where the stock is against where it sells'
    when (select count(*) from pg_attribute a
           where a.attrelid = to_regclass('public.buy_plan_v')
             and a.attnum > 0 and not a.attisdropped
             and a.attname = 'on_hand_excluded') = 0
      then 'BROKEN: buy_plan_v no longer reports the stock it held out of coverage, so the page cannot say which units it is not counting'
    when position('excluded_tags' in pg_get_viewdef(to_regclass('public.buy_plan_v'))) = 0
      then 'BROKEN: buy_plan_v stopped honouring excluded_location_tags; stock a workspace told the plan to ignore counts as coverage again and the open to buy goes to zero'
    when (select count(*) from pg_attribute a
           where a.attrelid = to_regclass('public.buy_plan_settings')
             and a.attnum > 0 and not a.attisdropped
             and a.attname = 'excluded_location_tags') = 0
      then 'MISSING: buy_plan_settings.excluded_location_tags (20261210100000 not applied); a workspace cannot say which locations'' stock does not count'
    when not exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('public.buy_plan_settings')
         and c.conname = 'buy_plan_settings_excluded_sane')
      then 'BROKEN: buy_plan_settings lost the check on excluded_location_tags; a null or empty tag matches no location and the exclusion silently stops working'
    when has_table_privilege('anon', 'public.buy_plan_locations_v', 'select')
      or has_table_privilege('anon', 'public.buy_plan_location_categories_v', 'select')
      then 'CRITICAL: anon can read the buy plan location views'
    else 'ok buy plan locations: stock against sales per location, nothing on order divided between them, and excluded stock held out of coverage and named'
  end as buy_plan_locations;
