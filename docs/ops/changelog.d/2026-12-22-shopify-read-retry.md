## 2026-12-22 — Shopify sync — One temporary Shopify error no longer skips a store

A single `503` on `orders.json` ended the whole sync for the largest store on
2026-12-22: `fetchWithRetry` retries a 429 and a network fault, and returned a
5xx straight to a caller that throws.

`getAll()`, the paged read every Shopify REST list goes through, now asks again
on a 500, 502, 503 or 504: four attempts in all, waiting 2, 5 and 15 seconds, or
what `Retry-After` asks for up to 15 seconds. A store that stays down fails with
the same message as before. The per-order paid-date lookup does not wait: it is
one call per order, a miss is asked again on the next sync, and waiting on each
during an outage would take hours. A 401, 403 or 404 is still refused at once, and
`fetchWithRetry` itself is unchanged because it also carries POSTs and the ad
platforms.

Files: `scripts/lib/shopify-sync-core.mjs` and its copies in
`ad-platform-sync-run`, `shopify-live-refresh` and `shopify-sync-run`; tests in
`scripts/tests/shopify-dev-store-orders.test.mjs`, for both versions of the core.
Merging deploys those three functions.
