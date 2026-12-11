## 2026-12-11 — Shopify app review: a development store's orders sync, and Billing names no processor before the rail is known

Shopify paused the public app (ref 156519) on two findings. Both were reproduced from the
reviewer's own session on production.

**2.1.4, the data did not sync.** The reviewer's store had 6 orders; the import fetched all 6 and
wrote 0 rows. A Shopify DEVELOPMENT store cannot take a real payment, so every order it has is a
test order — and SILO drops test orders, correctly, for a real store's books. The store itself now
says which kind it is (`shop.plan.partnerDevelopment`, GraphQL first, REST `plan_name` as the
fallback), cached on the connection as `meta.shop_plan`, and test orders count only on a store
Shopify calls a development store. Unknown means "a real store", so a failed read can only be
conservative, and the probe takes one attempt rather than the default retry ladder.

Two faults underneath it, found in the same run:

- `payouts_sync` failed on a store with no Shopify Payments and that **abandoned the rest of the
  run** — collections, draft orders, customers, inventory and the catalog never imported. 402, 403
  and 404 on the payouts endpoint are now a skip (the store has nothing there), a payouts failure is
  recorded rather than raised, and a non-scope skip no longer stores "missing Shopify scope" as its
  reason.
- a refused Shopify call with an empty body produced an `Error` with no message, which printed as
  the bare word `Error`. Every refusal now carries its status, path and body.

**1.2.1, an off-platform payment path.** The Billing page already hides every Stripe surface on the
Shopify rail, but "Secure checkout with Stripe." and "Card details stay with Stripe." were in the
page's MARKUP — on screen from first paint for every workspace, including a Shopify-billed one,
until two round trips later JS hid the card. The reviewer quoted both back at us. No payment
processor is named anywhere in the markup now: the plans card ships hidden, and the footnote and
disclosure are written by whichever rail answered.
