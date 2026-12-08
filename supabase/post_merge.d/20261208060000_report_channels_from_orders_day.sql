-- 20261208060000: the report channel slicer reads silo_orders_day_v (the same
-- daily rollup Sales by Channel reads) instead of 90 days of shopify_orders.
-- It was 8,426 ms on production to return twelve rows, against the 8s an
-- `authenticated` statement gets, because 121,324 order rows had to be reached
-- for one column. No index fixes that: the table's visibility map always lags
-- the sync, so an index-only scan still fetched 119,046 of 121,324 rows from
-- the heap. 89 ms first run, 4 ms warm, proved to return the same rows for
-- every company that has orders.
\ir ../migrations/20261208060000_report_channels_from_orders_day.sql
