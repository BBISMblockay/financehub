-- 20261214050000: which of a brand's own channels and referring sites look
-- like affiliate code discovery -- the daily source summary the nightly run
-- writes, the suggestions the Setup panel reads, and the "not a leak" list.
-- Re-runnable: create if not exists, create or replace, and no data of its
-- own apart from what the nightly run recomputes.
\ir ../migrations/20261214050000_affiliate_leak_suggestions.sql
