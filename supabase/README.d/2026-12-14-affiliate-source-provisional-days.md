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

`affiliate_source_day_state` now carries `orders`, `orders_with_evidence`,
`touches` and `provisional`. The question is whether the EVIDENCE arrived — how
many of the day's orders have a `shopify_attribution_orders` row — not whether
it yielded a countable site. A day short of answers is provisional and stays
pending until the rest arrive, however many nights that takes, for as long as
the backfill window reaches it; the caller's wall-clock budget is what bounds
the work. A day with no orders is done, and so is a day Shopify has answered
for in full, even when every journey in it is empty or points at the brand's
own store. The window guess stays only for what it is good at: re-reading
recent days in case an order arrives or is refunded after its own day was
summarised.

Two cases the touch count got wrong, both from review: one journey among a
thousand orders would have ended the day, leaving the other 999 uncounted; and
a day whose journeys all point at the brand's own store filters down to zero
touches with nothing actually missing. Days `20261214080000` had already
recorded are backfilled by counting their attribution rows the same way.
