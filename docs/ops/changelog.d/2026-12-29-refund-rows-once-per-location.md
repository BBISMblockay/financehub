## 2026-12-29 — Reports — A refund is no longer subtracted twice after a sales location is mapped

When a company mapped or renamed a sales location, a refund on an order that synced again was saved under both
names, so net sales read too low. The Shopify sync now drops the old copy, for every company, and the copies
already saved are removed where they are certain to be copies. Migration `20261229170000_refund_rows_once_per_location.sql`; edge functions
`shopify-sync-run`, `shopify-live-refresh` and `ad-platform-sync-run`.
