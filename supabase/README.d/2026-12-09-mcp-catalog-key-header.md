## A credential does not always travel in Authorization: Bearer (20261209233000)

`silo_mcp_catalog.auth_header` and `silo_mcp_connections.auth_header` name the
HTTP header a server wants its credential in. **Null means
`Authorization: Bearer`**, which is every row that existed before this and
everything an OAuth sign-in produces. A CHECK holds each to a header TOKEN
(`^[A-Za-z][A-Za-z0-9-]{1,40}$`) and refuses `authorization`, so a row can
neither introduce a second header nor rewrite the standard one.

- A fourth `sign_in_route`, **`paste_key`**: the vendor's authorization server
  refuses any client it has not approved itself, so the person connects with a
  key made in their own account. The tile opens the key form; `mcp-oauth-start`
  refuses the slug with `needs_key` rather than opening a page that can only
  say no.
- `silo_mcp_connection_save` adopts a pasted connection whose address IS a
  listed vendor's address: it takes that row's `auth_header` and `catalog_slug`.
  An unlisted server is unchanged -- no slug, no header, bearer.
- `credentialHeaders()` in `mcp-client.mjs` is the one place that decides how a
  credential is sent. A `token` is a string (bearer, as always) or
  `{ value, header }`; every function between it and the caller passes it along
  untouched, so no call path can be left behind.
- `auth_header` is NOT in the browser's column grant on `silo_mcp_connections`:
  it is how the token travels, and the page has no use for it.
