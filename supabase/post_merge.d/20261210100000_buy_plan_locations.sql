-- 20261210100000: locations on the buy plan -- where the stock stands against
-- where it sells (buy_plan_locations_v, buy_plan_location_categories_v), plus
-- the setting for stock that does not count as coverage
-- (buy_plan_settings.excluded_location_tags). Re-runnable: one add column if
-- not exists, one constraint dropped and recreated, and three views.
-- It RECREATES buy_plan_v with one extra column, so it has to run after
-- 20261210060000 -- which filename order already guarantees.
\ir ../migrations/20261210100000_buy_plan_locations.sql
