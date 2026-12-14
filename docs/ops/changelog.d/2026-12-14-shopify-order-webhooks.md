## 2026-12-14 — Today's sales, live from Shopify

Shopify now tells SILO the moment an order is created, edited, cancelled or
refunded, instead of SILO finding out on the next nightly run.

- `shopify-order-webhook` (public, HMAC-verified) records each delivery once
  and marks the SHOP-LOCAL DAY it touched dirty. Nothing in the body becomes a
  number: it names a day.
- `shopify-live-refresh` rebuilds those days through `rebuildSalesDays` —
  the code lifted unchanged out of `runIncrementalSales`, so a live number and
  a nightly number cannot be produced two different ways. Driven by a pg_cron
  minute job (the guarantee) and kicked by the webhook itself (which makes the
  usual case seconds).
- The nightly sync is untouched and stays the authority: it still rebuilds
  yesterday and today in full, and it is what fixes anything a webhook missed.
  A live refresh deliberately writes neither `last_order_sync_at` nor
  `last_sales_sync_at`, so the freshness alarm still judges the nightly run.
- Registration is per store with the Admin API (SILO's public app is on the
  legacy install flow and may not declare app-specific subscriptions), done by
  the nightly sync and re-checked weekly, because Shopify drops a store's
  subscriptions on reinstall and tells nobody. `read_orders` was already
  granted, so no Shopify re-review.
- Integrations shows `Live · N min ago` under each store that is subscribed;
  `shopify_live_freshness_v` is what any page reads for it.

Migration `20261214100000_shopify_order_webhooks.sql`.
