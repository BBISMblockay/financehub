## 2026-12-08 — `silo_mcp_catalog.authorize_params` (20261208220000)

Extra query parameters a server's authorize request needs that its metadata does not advertise,
as a small JSON object of short strings, e.g. `{"access_type":"offline","prompt":"consent"}`.
`mcp-oauth-start` adds them to the sign-in URL for a first sign-in and for signing in again. A row
may add parameters and may never set one SILO itself sets (client, redirect, state, scope, resource,
PKCE): `silo_mcp_authorize_params_ok(jsonb)` backs a CHECK, and the function refuses the same list.
Set for `gmail`, whose authorization server issues a refresh token only when asked this way; without
it the connection expired every hour.
