-- 20261208110000: a stored connected-app answer is read only by the person it
-- was fetched for (a tool list also by whoever may use the connection).
-- Re-runnable: drop policy if exists, then create.
\ir ../migrations/20261208110000_silo_mcp_results_owner_read.sql
