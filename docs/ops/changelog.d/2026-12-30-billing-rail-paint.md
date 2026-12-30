## 2026-12-30 — Billing — No Invoice history or AI credit card before the billing rail is known

`v2/billing.html`. Both cards belong to the Stripe rail and both were in the
markup, so every load of a Shopify-billed workspace painted "Invoice history,
Loading…" and "AI credit, Workspace balance" and then removed them. Seen live on
a reload. They now ship hidden and the Stripe rail shows them.

The page read its rail with a copy of the reader that trusted a missing company
id, which the database answers as 'stripe'. It uses `SiloNav.readBillingRail()`
now, like Invoicing and Integrations. Stripe workspaces are unchanged.

New `v2/tests/browser/billing-rail-paint.test.js` records every frame, with six
mutations in CI. Static files only.
