## `silo_mcp_workspace_clients` (20261211220000)

One OAuth application per vendor per workspace, for vendors whose authorization server supports
neither a client metadata document nor dynamic registration (the `own_client` route) — Gmail
today. An admin saves it once; every member then just signs in, and the token each sign-in
produces still belongs to that person on `silo_mcp_connections`.

- `client_secret` is service-role only: the browser's grant is per column and omits it, reads go
  through `silo_mcp_workspace_clients_v`, and the table has one policy, a workspace-scoped read.
- `issuer` and `redirect_uri` are part of what makes a stored client usable. `mcp-oauth-start`
  reuses one only while both still match, because a client id is bound to its authorization
  server and a vendor refuses a redirect it never accepted (#1542, #1543).
- `silo_mcp_workspace_client_save(slug, client_id, client_secret, issuer, redirect_uri)` upserts;
  an empty secret keeps the stored one, since the page can never read it back.
  `silo_mcp_workspace_client_forget(slug)` returns whether a row went.
- `silo_mcp_catalog.quota_note` states what the vendor limits per application, in their terms.
