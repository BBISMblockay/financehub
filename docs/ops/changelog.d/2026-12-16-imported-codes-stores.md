## 2026-12-16 — Imported affiliate codes: connected where live, made in the other stores

Codes imported from another affiliate app showed "0 of 19 stores" in Affiliate Studio although they worked at checkout. The store sweep tried to make SILO's own discount over the app's ("already a different discount") and, in the other stores, had no percent to give. Now the store holding the app's discount is connected (`affiliate_code_shops.brand_discount_id`, migration 20261216180000, never switched by SILO), and SILO makes its code at the program's default percent in every other ticked store. Codes taken over from the brand are made in their missing stores too, at their own percent (Blake: "fine to create in all stores").

Import reps' code search now also asks Shopify for the exact code typed, so a code another app made (titled after the app) is found instead of "No code like that in your store".
