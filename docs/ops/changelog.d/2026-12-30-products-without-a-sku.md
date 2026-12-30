## 2026-12-30: products with no SKU show in Products and Inventory

Catalog and stock syncs skipped any variant with no SKU. Walking the App Store review path on a
development store, 14 of its 17 products were missing. They are now filed under the product's title,
the same name their sales already carry (`variantKey` in `shopify-sync-core.mjs`, all four copies):
one row per title, stock summed, marked `No SKU` in the variant title. A title that is a real SKU
anywhere in the company is still left out, and counted in the run's result. Items Shopify keeps no count for (gift cards) get no stock row.
This applies to stores connected from 2026-12-29 on. An earlier store keeps its totals until its connection carries
`meta.include_no_sku: true`; every stock sync records what that would add in `sync_jobs.result.no_sku_stock`.

Also: Sales Overview's Total label was dark on its dark band and the header said "through the last
complete day" while showing today; Billing on the Shopify rail said a workspace was locked when it
was not.
