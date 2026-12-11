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
- Three functions over one rule: `_apply` holds it and is granted to nobody; `_save` is a
  signed-in admin's route; `_put` is the OAuth callback's, service_role only, taking the company
  and the person from the state row. An empty secret keeps the stored one only while the client id
  is unchanged — a changed id with no secret clears it, because a new id with the old secret fails
  at the token endpoint after consent. `silo_mcp_workspace_client_forget(slug)` returns whether a
  row went.
- The offer travels on `silo_mcp_oauth_states.share_client`: nothing is stored until the token
  exchange has proved the secret, since the authorize probe only ever sees the client id.
- `silo_mcp_catalog.quota_note` states what the vendor limits per application, in their terms.
