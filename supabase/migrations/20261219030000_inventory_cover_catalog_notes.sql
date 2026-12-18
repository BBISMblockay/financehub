-- Ask SILO's map pointed at inventory columns that nothing fills.
--
-- 2026-12-18: a Beacon dashboard ask for "inventory cover" read
-- inventory_on_hand_current_v.qty_sold_30d / avg_qty_sold_per_day /
-- est_days_before_oos, found them NULL on every row (68,245 of 68,245 for the
-- workspace that asked) and reported cover as "not computable". Those three
-- columns are carried from an old import that no sync writes; the velocity
-- SILO does compute lives in inventory_workboard_v (sold_30, avg_day_*,
-- days_oos) and, by product type, in demand_coverage_by_type_v.weeks_of_cover.
-- The workboard's own description even said to "compute sell-through from
-- qty_sold_30d". Schema facts belong in the catalog, so the fix is here.
-- Idempotent: each note is appended only if it is not there yet.

update public.silo_chat_schema_catalog
   set description = description || E'\n\nEMPTY COLUMNS: qty_sold_30d, avg_qty_sold_per_day and est_days_before_oos are carried from an old import and nothing fills them -- NULL there means not measured, never zero sales. For units sold, run rate and days of cover use inventory_workboard_v (sold_30, avg_day_7/30/90, days_oos, check velocity_matched) or, by product type, demand_coverage_by_type_v.weeks_of_cover.',
       updated_at = now()
 where relname = 'inventory_on_hand_current_v'
   and description not like '%EMPTY COLUMNS: qty_sold_30d%';

update public.silo_chat_schema_catalog
   set description = replace(description, 'compute sell-through from qty_sold_30d and total_available_quantity', 'compute sell-through from sold_30 and total_available_quantity')
         || case when description like '%EMPTY COLUMNS: qty_sold_30d%' then '' else
            E'\n\nEMPTY COLUMNS: qty_sold_30d, avg_qty_sold_per_day and est_days_before_oos pass through from inventory_on_hand and are never filled. Use sold_30 (units, 30 days), avg_day_30 (units/day) and days_oos (days of cover at the 30-day rate, falling back to 7-day; NULL = no recent sales or unmatched).' end,
       updated_at = now()
 where relname = 'inventory_workboard_v';
