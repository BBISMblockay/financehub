## 2026-12-28 — Integrations — No more daily "Shopify needs you to sign in again" for stores that renew themselves

Stores connected through their own Shopify app get a new 24-hour token from SILO before each sync. The reconnect watch
read that token's end as the end of the grant, so their admins were alerted every day while syncs ran normally.

- **Those stores are flagged only when renewal has really stopped**: sync is on and the token is three days past its end.
- **The false alerts already in people's bells are cleared.**
- QuickBooks, Meta, Klaviyo and the other Shopify connections warn exactly as before.

Files: `supabase/migrations/20261228073000_self_renewing_shopify_not_a_reconnect.sql`. Tests:
`scripts/tests/connection-expiry-database.test.mjs`, with mutations.
