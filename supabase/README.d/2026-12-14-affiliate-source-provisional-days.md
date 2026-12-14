## Provisional source days (20261214110000)

Shopify's `customerJourneySummary` does not arrive with the order. Measured on
Baseballism 2026-12-14: yesterday's 1,723 orders had **no** journey evidence at
all, the day before had all of it, fetched about 1.5 days after the order day.

So the first day the nightly run summarises always has zero journey touches.
`affiliate_source_days_pending` re-read only the most recent 3 days, which
covers a 1.5-day lag on this store and would not cover a slower one: a day
whose journeys landed on the fourth day would keep its zeros for ever — right
channel counts, silently absent referring sites, and no journey-position
signal, which is the one that tells a coupon site from a real referrer.

`affiliate_source_day_state` now carries `orders`, `touches` and
`provisional`. A day with orders and not one journey visit is provisional and
stays pending until its journeys land, however many nights that takes. A day
with no orders is done; so is a day with touches. The window guess stays only
for what it is good at: re-reading recent days in case an order arrives or is
refunded after its own day was summarised.
