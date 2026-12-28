## 2026-12-24 — Sales — Shopify's gross, discounts and returns can be compared with SILO's, order by order

SILO's net sales matched Shopify while gross did not, and the nightly per-order report kept only net and total, so the
difference could not be placed on an order. The nightly run now also asks Shopify for gross sales, discounts and
returns, after the day's net ledger has published, and keeps them in `shopify_attribution_components`.
`shopify_attribution_component_check()` compares each one with SILO on its own, so a net that matches cannot hide a
gross and a discount that are out by the same amount.

**Comparison only.** No sales calculation, page, report or stored day changes, and nothing is backfilled: parts exist
from the first nightly run after the merge, for the days that run already collects. A figure Shopify does not give
is NULL and `unavailable`, never zero. Shopify's sign for discounts and returns is proved from each day's own net, not
assumed. If the extra read fails, the net ledger has already published and the reason is stored. Logs carry a status and
no amounts.

Files: `scripts/lib/shopify-attribution-components.mjs`, `scripts/lib/shopify-attribution-evidence.mjs` (one optional
callback after publish), `scripts/shopify-attribution-sync.mjs`,
`supabase/migrations/20261224234500_shopify_attribution_components.sql`, its verify, rebuild and README fragments, and
two suites in `attribution-tests.yml` with mutations. Review cycle 1: figures are tied to the exact publish, an order's
returns use the same refund rows as the daily sales, an unprovable sign is unavailable, and an order only SILO has is
shown. The migration applies on merge.
