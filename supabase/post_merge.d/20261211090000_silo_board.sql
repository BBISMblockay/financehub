-- 20261211090000: the suite board -- silo_board_blocks (declared SELECTs as
-- data, no write policy) plus launch_stock_readiness_v, the launch -> purchase
-- order -> stock snapshot join. Re-runnable: the view is dropped and rebuilt,
-- the table is create-if-not-exists, and the thirteen seeded blocks upsert on
-- block_key.
\ir ../migrations/20261211090000_silo_board_blocks.sql
