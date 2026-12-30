## 2026-12-30 — Invoicing — Nothing Stripe-related is on screen before the billing rail is known

`v2/invoicing.html`. A workspace billed through Shopify gets a notice instead of
Invoicing, but the page only drew it after `billing_source_for_company()`
answered. Until then its markup was on screen, so every load flashed "Stripe
customers", "Payments settle to your Stripe account" and New invoice (found on
the live App Review workspace). A read that failed was taken as Stripe, which
left the whole surface up for good.

The invoicing surface now sits in `<template>` elements and enters the page only
once the rail is known to be Stripe. The rail is read the way Billing reads it:
the function, then `billing_entitlement()`. If neither answers, the page offers
Try again and draws neither rail's page. Billing and onboarding behaviour for
Stripe workspaces is unchanged.

New `v2/tests/browser/invoicing-rail-paint.test.js` records every frame's text,
with four mutations wired into `v2-inventory-tests.yml`. Static files only;
nothing to apply or deploy beyond the pages build.
