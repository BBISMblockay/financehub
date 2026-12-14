## Affiliate payout block suggestions (20261214050000)

SILO suggests which sources to write a rule for, instead of waiting for a leak
to show up on an affiliate order.

- `affiliate_source_daily` — one row per day per sales channel and per
  referring site: orders, orders using any discount code, orders using one of
  this brand's affiliate codes, orders with no journey at all, and for a site
  its touches, first touches and late-last touches. Counts only: no customer,
  no order, no money. **Written by the nightly affiliate run with the service
  role** (`affiliate_summarise_order_sources`), which is why the table has a
  read policy and no write policy. Thirty days of a large store is ~900k
  journey visits, so the summariser works one day at a time and the page reads
  the summary; computing it on page load timed out at 60s.
- `affiliate_journey_host(jsonb)` — the one place a journey visit becomes a
  host: referrer URL else the visit's own source, lowercased *before* the
  scheme and `www.` are stripped, path dropped. NULL for anything not shaped
  like a host, because Shopify writes `direct`, `email` and
  `an unknown source` into the same field.
- `affiliate_payout_block_suggestions(p_days, p_min_orders)` — SECURITY
  INVOKER, so RLS answers for the caller's own workspace. Scores every source
  against **that brand's own baseline**: affiliate-code lift, journey position
  (starts a journey against arrives last after others) and discount-code lift,
  each with a floor of evidence. SILO's shipped coupon catalogue only raises
  confidence on a name it recognises — it can never know the next leak's
  domain. Excludes the brand's own Shopify domain and its programs'
  `store_url`, anything an active rule already covers, and anything dismissed.
- `affiliate_payout_block_dismissals` — "Not a leak". Suppresses the
  suggestion and nothing else; deleting the row brings it back. A
  discount-gateway, checkout or returns host has the same journey shape as a
  coupon site, and a built-in list of exceptions would be the hardcoding this
  project forbids, so those are dismissed in one press instead.

A suggestion is never a rule: Studio writes any rule it leads to with
`active = false`, like every other payout block.
