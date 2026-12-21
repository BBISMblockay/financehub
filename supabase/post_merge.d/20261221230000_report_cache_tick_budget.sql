-- 20261221230000: bound the report-cache warm loop -- duty cycle, 2-day want
-- window, cost backoff, and a per-entry ceiling -- so it cannot starve page
-- loads. Re-runnable; drops the superseded two-argument signature.
\ir ../migrations/20261221230000_report_cache_tick_budget.sql
