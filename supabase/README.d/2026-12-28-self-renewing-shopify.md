## Self-renewing Shopify logins (`20261228073000`)

Corrects the Shopify half of `20261214220000`. A `client_credentials` connection
holds no refresh token because SILO mints its 24-hour token from the credentials
in `shopify_client_credentials`; it is not a grant that is about to die.

| Shopify connection | `reconnect_at` |
|---|---|
| `client_credentials`, credentials stored | none, until the token is 3 days past its end with `sync_enabled` on (renewal is being refused) |
| `client_credentials`, no stored credentials | `token_expires_at` |
| anything else | unchanged |

The rule is written in `silo_connection_expiry_v`, `silo_connection_expiry_all_v`
and `silo_connection_expiry_watch()`; change all three together. The migration
also sets `resolved_at` on the false alerts already sent.

Tests: `scripts/tests/connection-expiry-database.test.mjs`.
