## 2026-12-29 — Integrations — Connecting a Shopify store starts its import by itself

Connecting a store used to leave its sync off with nothing queued, so no data came in until somebody found
"Start first import" on the Integrations page, and switching Sync on hid that button. Now installing SILO from
Shopify, or connecting from the Integrations page, switches sync on and starts the import. A store that was
uninstalled and installed again is imported again, a store somebody paused stays paused, and switching Sync on
for a store that has never been imported starts its import. The newest orders and the stock come in within a
minute or two, without waiting for the full import to be picked up.

Migration `20261229230000_shopify_connect_starts_import.sql`; edge functions `shopify-install-claim` and
`shopify-oauth-callback`.
