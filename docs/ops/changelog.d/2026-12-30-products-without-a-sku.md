## 2026-12-30: products with no SKU show in Products and Inventory

Catalog and stock syncs skipped any variant with no SKU. Walking the App Store review path on a
development store, 14 of its 17 products were missing. They are now filed under the product's title,
the same name their sales already carry (`variantKey` in `shopify-sync-core.mjs`, all four copies):
one row per title, stock summed. Items Shopify keeps no count for (gift cards) get no stock row.
A company with stock on products without a SKU sees its unit and value totals rise by that stock.

Also: Sales Overview's Total label was dark on its dark band and the header said "through the last
complete day" while showing today; Billing on the Shopify rail said a workspace was locked when it
was not.
