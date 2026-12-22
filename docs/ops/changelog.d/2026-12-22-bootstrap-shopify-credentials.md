## 2026-12-22 — The first Shopify import can renew its token

`integration-bootstrap.yml` now carries both Shopify apps' credentials. A
store's access token expires after about an hour and only the app that issued it
can renew it. Every other workflow that reads one already passed both pairs;
the first import did not, so any import that ran or retried past the hour failed
on "credentials are not configured on the server" until its five attempts were
spent. `scripts/tests/shopify-auth.test.mjs` now checks all four keys on every
one of these workflows.

Needs the four `SHOPIFY_*` secrets to exist in the GitHub `sync` environment.
On 2026-12-21 the nightly sync's log showed all four arriving empty.
