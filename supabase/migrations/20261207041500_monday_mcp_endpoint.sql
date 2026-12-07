-- monday.com: the directory was pointing at a web login page, not at the MCP
-- server, so a sign-in that WORKED produced a connection every call refused.
--
-- 20261206071500 stored https://mcp.monday.com/sse. That address is not an MCP
-- resource at all: a GET redirects to https://mcp.monday.com/users/sign_in, it
-- returns no WWW-Authenticate header, and
-- /.well-known/oauth-protected-resource/sse answers an error document. The
-- real resource names itself, and names only itself:
--
--   WWW-Authenticate: Bearer resource_metadata=
--     "https://mcp.monday.com/.well-known/oauth-protected-resource/mcp"
--   {"resource":"https://mcp.monday.com/mcp",
--    "authorization_servers":["https://auth.monday.com/mcp"], ...}
--
-- So the token monday issued was good and was being presented to a Rails app
-- that knows nothing about bearer tokens, which answered
-- {"error":"You need to log in or sign up before continuing."} -- a 401, which
-- SILO correctly read as "the credential was refused". Measured 2026-12-07.
--
-- Every other address in the catalog was re-checked the same way on the same
-- day: each one either names itself in a protected-resource document that
-- matches the row, or answers a JSON-RPC error (an MCP server that is simply
-- unauthenticated). monday was the only row pointing somewhere that is not a
-- server.
--
-- A CONNECTION already made against the old address is NOT repointed here: its
-- stored server_url is part of what the person signed in to, and moving a
-- credential between addresses is the one thing the adoption guard exists to
-- refuse. Remove the connection and sign in again.

update public.silo_mcp_catalog
   set server_url = 'https://mcp.monday.com/mcp',
       verified_note = 'Client document; AS auth.monday.com/mcp. Authorize followed 2026-12-06. Address corrected 2026-12-07: /sse is monday''s web login, and the MCP resource is /mcp, which is what the server''s own protected-resource document names.',
       verified_at = '2026-12-07',
       updated_at = now()
 where slug = 'monday';
