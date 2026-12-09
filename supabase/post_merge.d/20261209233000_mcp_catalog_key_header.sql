-- 20261209233000: a directory row carries the HEADER its credential travels in
-- (null = Authorization: Bearer) and may sit on a fourth sign-in route,
-- 'paste_key', for a vendor whose sign-in refuses SILO. ApparelMagic is the
-- first: its X-API-Key and its Authorization: Bearer are separate validators.
-- Re-runnable: add column if not exists, constraints dropped and re-added,
-- create or replace on the save RPC, an idempotent upsert for the row.
\ir ../migrations/20261209233000_mcp_catalog_key_header.sql
