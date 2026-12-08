-- ── MCP dialect remembered per connection (20261208090000) ──
-- Missing columns cost nothing but the fix itself (silo-action-run reads them
-- fail-soft). A browser role able to read or set them would be a new surface
-- on the table that holds credentials, so that is the BROKEN line.
select
  case
    when to_regclass('public.silo_mcp_connections') is null
      then 'ok: silo_mcp_connections absent, dialect check skipped'
    when not exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'silo_mcp_connections'
         and column_name = 'protocol_dialect')
      or not exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'silo_mcp_connections'
         and column_name = 'protocol_dialect_at')
      then 'MISSING: silo_mcp_connections.protocol_dialect (20261208090000 not applied)'
    when has_column_privilege('authenticated', to_regclass('public.silo_mcp_connections'), 'protocol_dialect', 'select')
      or has_column_privilege('authenticated', to_regclass('public.silo_mcp_connections'), 'protocol_dialect', 'update')
      or has_column_privilege('anon', to_regclass('public.silo_mcp_connections'), 'protocol_dialect', 'select')
      then 'BROKEN: a browser role may read or set silo_mcp_connections.protocol_dialect'
    when not exists (
      select 1 from pg_constraint
       where conrelid = to_regclass('public.silo_mcp_connections')
         and conname = 'silo_mcp_connections_protocol_dialect_check')
      then 'BROKEN: silo_mcp_connections.protocol_dialect has no CHECK'
    else 'ok: MCP dialect is remembered per connection, service role only'
  end as silo_mcp_connection_protocol_dialect;
