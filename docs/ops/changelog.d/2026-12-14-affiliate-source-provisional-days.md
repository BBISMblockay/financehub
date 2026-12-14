## 2026-12-14 — A source day summarised before its journeys arrived is asked for again

Found on production within the hour of `20261214080000`: Shopify's journey
summary arrives a day or more after the order, so the first day the nightly
affiliate run summarises has no journey visits at all. The 3-day re-read window
covered Baseballism's 1.5-day lag and would not have covered a slower store —
that day's referring sites would have stayed silently absent for good.

- `20261214110000` — `affiliate_source_day_state` gains `orders`, `touches` and
  `provisional`; a day with orders and no journey visits stays pending until
  its journeys land, instead of relying on a window guess.
