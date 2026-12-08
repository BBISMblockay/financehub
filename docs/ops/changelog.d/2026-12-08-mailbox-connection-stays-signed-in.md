## 2026-12-08 — A connected mailbox stays signed in

- A Gmail connection asked for a sign-in again about every hour. Measured: the row held an access
  token and no refresh token. Google's authorization server issues a refresh token only when the
  authorize request carries `access_type=offline` (and again on a repeat consent only with
  `prompt=consent`), and publishes neither fact, so discovery could not learn it.
- New `silo_mcp_catalog.authorize_params` (migration `20261208220000`): what a server's sign-in needs
  beyond the standard, as data on its directory row. `mcp-oauth-start` adds it to the authorize URL.
  A row can never replace a parameter SILO sets. No host name in code.
- A connection made before this holds no refresh token: its owner signs in once more.
