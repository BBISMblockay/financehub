## Reconnect flags (`20261214220000`)

| Object | What it is |
|---|---|
| `silo_connection_expiry_v` | the ACTIVE workspace's expiring grants; definer wrapper, `company_entity_id = active_company_id()` is the boundary |
| `silo_connection_expiry_all_v` | every workspace's, for a platform admin; `is_platform_admin()` is the boundary |
| `silo_connection_expiry_watch()` | the daily cron job `connection_expiry_watch`; bells a workspace's admins at 30 / 14 / 3 days and on the day |

`reconnect_at` is `refresh_token_expires_at` where a table carries one, else
`token_expires_at` where the row holds **no** refresh token (that token is then
the whole grant), else nothing. A refreshable access token is never a flag.

Neither view selects a token value: a refresh token is read only as "is it
there". `days_left` rounds the way the two-step countdown rounds and is never
negative.

Tests: `scripts/tests/connection-expiry-database.test.mjs` (real Postgres, six
mutations) and `v2/tests/browser/connection-reconnect-flag.test.js`.
