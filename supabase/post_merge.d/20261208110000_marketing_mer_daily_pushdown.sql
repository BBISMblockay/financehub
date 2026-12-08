-- 20261208110000: the MER view is UNION ALL + GROUP BY, so a day filter
-- reaches both base tables (16.9 s to 0.25 s for 90 days).
\ir ../migrations/20261208110000_marketing_mer_daily_pushdown.sql
