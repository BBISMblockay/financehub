## 2026-12-14 — A workspace is told before one of its grants dies

The OAuth grants behind QuickBooks, Shopify, the ad platforms and Klaviyo belong
to the customer, so SILO cannot renew them. It now says, before the day, that a
person has to sign in again.

- Migration `20261214220000_connection_expiry_flags.sql`
  - `silo_connection_expiry_v` — the active workspace's connections whose grant
    has an end date a person must act on, with days left and a state of
    `ok` / `due` (inside 30 days) / `expired`.
  - `silo_connection_expiry_all_v` — the same across every workspace, for a
    platform admin.
  - `silo_connection_expiry_watch()` on the daily cron clock
    (`connection_expiry_watch`): one bell to every `owner_admin` and `admin` of
    that workspace at 30, 14 and 3 days and on the day, once per connection per
    threshold, ever.
  - **Which date.** `token_expires_at` is the short-lived access token, which
    every sync refreshes by itself; belling on it would be noise.
    `refresh_token_expires_at` is the date a person must act on, and only
    QuickBooks and Shopify carry one. The generic rule for the rest: a row with
    no refresh token has its whole grant in its access token, so that date is
    its life — which is what catches Meta, where only a person re-authorising
    renews it. A refreshable token with no refresh-token expiry never needs a
    person and appears nowhere.
  - Both views are deliberate definer wrappers: they read token columns no page
    is granted, and report only *whether* a refresh token exists. The
    workspace view's own `company_entity_id = active_company_id()` and the
    platform view's `is_platform_admin()` are their tenant boundaries.
- `v2/integrations.html` — a banner above the connections, hidden unless a grant
  is inside thirty days.
- `v2/platform-admin.html` — a "Grants expiring" card on the Companies tab.

`silo_mcp_connections` is deliberately absent: a refused MCP call already marks
that row and the Ask SILO connector list already offers Sign in.

**Review cycle 1 and 2 found one gap, fixed here:** a connection is renewed IN
PLACE — a Meta reconnect, and a QuickBooks or Shopify re-grant, update the same
row with a new expiry. Keyed on the connection and threshold alone, the second
grant's 30 / 14 / 3-day bells collided with the first grant's and were swallowed
for ever, so nobody was warned a second time. The event key now carries the end
date too, and `verify_v2_schema` reports CRITICAL if it stops doing so.
