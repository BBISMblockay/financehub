## 2026-12-14 — A day's rebuild is one transaction

`rebuildSalesDays` replaced a day by deleting its sales rows and then upserting
the new ones in chunks of 500. Through PostgREST each of those is its own
transaction, so between the delete and the last chunk the day was genuinely,
visibly incomplete: on 2026-12-14 Dec 13 was read at $87,750 against a real
$135,669, which is what put a false "−$48k" on the Today band. The rebuild was
never wrong — only what a reader could see halfway through it. The live feed
made it a once-a-minute exposure rather than a twice-a-day one.

The rows are now staged into `sales_by_day_rebuild`, a service-role-only table
no reader looks at, and `shopify_commit_sales_day_rebuild(token, company, shop,
source, start, end)` deletes the window's rows and inserts the staged ones in a
single transaction. A reader sees the old day or the new day, never half of
either. The scope is unchanged: this shop, this source, these dates, sales rows
only — refund rows are dated by their own date, are immutable and additive, and
are refreshed by `row_hash` instead. An abandoned stage is cleaned up after six
hours. Migration `20261214190000`.

Atomic was not the whole promise, and the review of the PR caught the rest: the
nightly run and the minute refresh can rebuild one day at once, each from its
own fetch. Without a lock the later swap's DELETE starts before the earlier one
commits, so its snapshot never holds the earlier run's rows — it deletes the
old rows, upserts its own, and a line cancelled between the two fetches stays
sold for ever, with each swap still perfectly atomic. The swap now takes a
transaction-scoped advisory lock on company + shop + source before its delete.
`scripts/tests/sales-day-swap-concurrency.test.mjs` reproduces that race
against the unlocked function on real PostgreSQL, two sessions.

Not changed: the initial history backfill still purges a 60-day window and
upserts into it. That import creates days rather than replacing live ones, and
no reader is watching a window that does not exist yet.

Cycle 2 found the reverse order: with the lock in place a SLOWER rebuild can
still take it last and write its pre-cancellation rows back over a day a faster,
newer fetch had already corrected. Every row carries the stamp of the fetch that
built it, so the swap now declines any day already holding rows newer than the
fetch it is carrying — judged per day, so a run whose newest day was overtaken
still rebuilds the rest and yesterday keeps converging. The stamp is an
argument, and NULL means "do not judge", which keeps a by-hand repair possible.
Both orders are reproduced in the two-session suite.
