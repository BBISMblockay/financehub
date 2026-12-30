## 2026-12-30 — Invoicing, Accounting, Integrations — Nothing Stripe-related is offered before the billing rail is known

`v2/invoicing.html`. A workspace billed through Shopify gets a notice instead of
Invoicing, but the page only drew it after `billing_source_for_company()`
answered. Until then its markup was on screen, so every load flashed "Stripe
customers", "Payments settle to your Stripe account" and New invoice (found on
the live App Review workspace). A read that failed was taken as Stripe, which
left the whole surface up for good.

The invoicing surface now sits in `<template>` elements and enters the page only
once the rail is known to be Stripe. `billing_entitlement()` is asked first, because it answers for the
workspace the server has active; `billing_source_for_company()` answers 'stripe'
for an id it does not know, a missing one included, so it is asked only about
`active_company_id()`, never the id the tab has cached (review findings, P2). If neither answers, the page offers
Try again and draws neither rail's page. Billing and onboarding behaviour for
Stripe workspaces is unchanged.

New `v2/tests/browser/invoicing-rail-paint.test.js` records every frame's text,
with seven mutations wired into `v2-inventory-tests.yml`. Static files only;
nothing to apply or deploy beyond the pages build.

The same fault stood in two more places, fixed the same way:

- **The Invoices tab in the Accounting strip.** The strip is drawn before the
  rail is read and was never redrawn, so a Shopify workspace kept the tab. A
  failed read, or a failed module-settings read before it, also counted as
  Stripe. `railHides()` now hides the tab unless the rail is known to be Stripe,
  the strip redraws when the rail answers, and the last answer is remembered per
  workspace (`silo:billing-rail:<company id>`), so a Stripe workspace has the tab
  from first paint. A load nobody answered hides it again, and a Shopify answer
  from either source replaces a remembered Stripe one.
- **The Stripe card on Integrations** had no gate at all. It ships hidden and is
  shown, and its records read, only for a Stripe workspace.

One reader, `SiloNav.readBillingRail()`, serves all three. New
`v2/tests/browser/billing-rail-surfaces.test.js`, with ten mutations in CI.
