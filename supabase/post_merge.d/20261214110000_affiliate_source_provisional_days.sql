-- 20261214110000: a day summarised before Shopify's journeys arrived is
-- marked provisional and asked for again until they land. Re-runnable:
-- add column if not exists, and the pending function is dropped before it is
-- recreated because a set-returning function cannot gain a column in place.
\ir ../migrations/20261214110000_affiliate_source_provisional_days.sql
