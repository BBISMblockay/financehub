-- ── The header a connected server's credential travels in (20261209233000) ──
-- BROKEN means a stored header name is one SILO could not safely send, or the
-- credential of a vendor whose sign-in is closed to SILO would go out as a
-- bearer token and be refused every time.
-- Rows are read through to_jsonb, never as a column: a column name resolves at
-- PLAN time, so `where auth_header ...` in a branch that never runs still
-- aborts this whole file on a database where the migration has not applied yet
-- -- which is exactly the state the drift check's push-triggered run races.
select
  case
    when to_regclass('public.silo_mcp_catalog') is null
      then 'ok: silo_mcp_catalog not present'
    when not exists (
      select 1 from pg_attribute a
       where a.attrelid = to_regclass('public.silo_mcp_catalog')
         and a.attname = 'auth_header' and not a.attisdropped)
      then 'MISSING: silo_mcp_catalog.auth_header (20261209233000 not applied)'
    when not exists (
      select 1 from pg_attribute a
       where a.attrelid = to_regclass('public.silo_mcp_connections')
         and a.attname = 'auth_header' and not a.attisdropped)
      then 'MISSING: silo_mcp_connections.auth_header (20261209233000 not applied)'
    when not exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('public.silo_mcp_catalog')
         and c.conname = 'silo_mcp_catalog_auth_header_name' and c.convalidated)
      then 'BROKEN: a directory row could name any header at all'
    when not exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('public.silo_mcp_connections')
         and c.conname = 'silo_mcp_connections_auth_header_name' and c.convalidated)
      then 'BROKEN: a connection could name any header at all'
    -- The header is how the credential travels. The browser reads this table
    -- through its view and a column grant, and this one is not in that grant.
    when has_column_privilege('authenticated', 'public.silo_mcp_connections', 'auth_header', 'select')
      then 'CRITICAL: auth_header is inside the browser''s column grant'
    when position('paste_key' in (select pg_get_constraintdef(c.oid) from pg_constraint c
           where c.conrelid = to_regclass('public.silo_mcp_catalog')
             and c.conname = 'silo_mcp_catalog_route_check')) = 0
      then 'MISSING: the paste_key sign-in route (20261209233000 not applied)'
    -- A vendor measured as wanting its key in its own header must keep it. A
    -- restored backup or a later seed could drop it, and every call would then
    -- be refused with a credential that is perfectly good.
    when (select count(*) from public.silo_mcp_catalog c
           where c.slug = 'apparelmagic'
             and (to_jsonb(c) ->> 'auth_header' is distinct from 'X-API-Key'
                  or c.sign_in_route is distinct from 'paste_key')) > 0
      then 'BROKEN: apparelmagic must connect with a key in X-API-Key -- run 20261209233000_mcp_catalog_key_header.sql'
    else 'ok: a vendor''s credential header is data, and the key route is storable'
  end as silo_mcp_catalog_auth_header;
