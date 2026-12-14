## 2026-12-14 — A source day summarised before its journeys arrived is asked for again

Found on production within the hour of `20261214080000`: Shopify's journey
summary arrives a day or more after the order, so the first day the nightly
affiliate run summarises has no journey visits at all. The 3-day re-read window
covered Baseballism's 1.5-day lag and would not have covered a slower store —
that day's referring sites would have stayed silently absent for good.

- `20261214110000` — `affiliate_source_day_state` gains `orders`,
  `orders_with_evidence`, `touches` and `provisional`. A day some of whose
  orders have no attribution row yet is provisional and stays pending until the
  rest arrive, however many nights that takes, instead of relying on a window
  guess. Judged on whether Shopify answered, not on whether the answer yielded a
  countable site: one early journey no longer finishes a day, and a day of
  own-store journeys is not re-read for ever. Days already recorded are
  backfilled from the same two tables.
