## 2026-12-14 — A live rebuild only touches days Shopify will answer for in full

Found in review of #1682, after it merged. `runLiveDayRefresh` rebuilds a day
by deleting its `sales_by_day` rows and writing back what Shopify returned —
and without `read_all_orders` Shopify answers 200 with only the last 60 days of
orders and no error at all. A webhook names its day from the ORDER, so an edit,
a fulfilment or a tag on a months-old order named a months-old day, and
rebuilding it would have replaced complete sales with a fraction or with
nothing. The nightly sync rebuilds only yesterday and today, so nothing would
have put it back.

`windowFullyReadable()` — the same rule that gates the history import's purge,
for the same reason — now decides which of a webhook's days the live path may
rebuild. A day it cannot fully read is left to the nightly run, and the refusal
happens before anything is fetched. A store with `read_all_orders` (every
Baseballism store) is unaffected.

No day had been rebuilt when this shipped: the webhooks had not yet been
registered on any store.
