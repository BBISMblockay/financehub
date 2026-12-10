-- 20261210060000: the category buy plan behind the Inventory Manager's Buy
-- plan tab -- a plan from the workspace's own projections, then its frozen
-- per-category forecast, then that category's run rate, against everything on
-- hand and on order. Re-runnable; two tables with if not exists and one
-- create or replace view.
\ir ../migrations/20261210060000_buy_plan.sql
