-- 20261213060000: sources that never pay an affiliate commission -- the rules
-- table, SILO's starter coupon list, basis blocked_source and the pass the
-- nightly run calls between resolve and accrual. Re-runnable: the catalogue
-- inserts are ON CONFLICT DO NOTHING and every constraint is dropped before
-- it is re-added.
\ir ../migrations/20261213060000_affiliate_payout_blocks.sql
