-- 20261210204500: a card batch's settlement line posts even when the month's
-- coded lines net to zero, so a swept bank account still carries the entry.
-- Re-runnable: one create or replace of approve_card_import_batch.
\ir ../migrations/20261210204500_card_batch_settlement_line_always.sql
