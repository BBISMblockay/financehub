## 2026-12-29 — Reports — Mapping a sales location no longer counts past days twice

When a company mapped or renamed a sales location, a past day that was synced again kept its old daily total and
gained a new one, so long-range sales reports added both. The daily sales summary now rebuilds every location of
a day together, for every company. Days already counted twice are corrected by the first Shopify sync after the
merge. Migration `20261229160000_sales_rollup_rebuilds_whole_days.sql`; no edge function.
