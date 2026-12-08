-- WHICH MCP DIALECT A CONNECTED SERVER SPEAKS, remembered on the connection.
--
-- Two dialects are in the wild (handshake + session; or stateless, with the
-- client's capabilities on every request). SILO reached the newer one only
-- when a server REFUSED a call and named what it required -- and a read is
-- never refused. Measured on production 2026-12-08: a mail server that needs
-- the newer dialect answered every search with its content withheld and only
-- a count, while a send on the same connection (refused, promoted) worked.
--
-- silo-action-run now asks a server nobody has a note on in the NEWEST dialect
-- first, for reads only, and writes down what worked. These two columns are
-- that note. Nothing else reads them.
--
-- NOT readable or writable from a browser: authenticated holds column-level
-- SELECT on this table (20261205073000) and these two are not in it, and no
-- view exposes them. Only the service role inside silo-action-run touches
-- them. A wrong value costs one refused round trip, never a call: the client
-- falls back and corrects the note.
--
-- Re-runnable: add column if not exists; the CHECK is dropped and re-added.

alter table public.silo_mcp_connections
  add column if not exists protocol_dialect text,
  add column if not exists protocol_dialect_at timestamptz;

alter table public.silo_mcp_connections
  drop constraint if exists silo_mcp_connections_protocol_dialect_check;
alter table public.silo_mcp_connections
  add constraint silo_mcp_connections_protocol_dialect_check
  check (protocol_dialect is null or protocol_dialect in ('modern', 'legacy'));

comment on column public.silo_mcp_connections.protocol_dialect is
  'The MCP dialect this server last answered in: modern (stateless, newest revision) or legacy (handshake + session). NULL = not yet learned. Written only by silo-action-run.';
comment on column public.silo_mcp_connections.protocol_dialect_at is
  'When protocol_dialect was learned. A legacy note older than 7 days is checked again, so a vendor that moves to the newer dialect is picked up.';
