-- 20261208220000: a directory row may name extra authorize parameters its
-- server needs (the mailbox server that only issues a refresh token when asked
-- for offline access). Re-runnable: add column if not exists, the CHECK is
-- dropped and re-added, the data statement is an idempotent update.
\ir ../migrations/20261208220000_silo_mcp_catalog_authorize_params.sql
