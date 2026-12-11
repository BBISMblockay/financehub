## 2026-12-11 — The suite board reads the company's day, and an empty launch reaches it

Two findings from the review of #1650 that landed after it had merged. Both are
corrected by `supabase/migrations/20261211120000_silo_board_business_date.sql`,
which recreates `launch_stock_readiness_v` and re-ships the thirteen board
blocks under their own keys.

- **Every date on the board was the database session's date.** `current_date`
  is the session's day, which is UTC; `silo_business_today()` is the active
  company's own day, and 48 migrations in this repository already use it for
  this. A workspace west of UTC read a board from the future between the two
  midnights: a launch dated the company's today was labelled "went live", an
  order due the company's today joined the late queue, and the 14/45-day
  windows moved a day early. For a Pacific workspace that is most of the
  working day. The function is called as `(select public.silo_business_today())`
  rather than bare, because it is STABLE and a bare call inside an aggregate
  FILTER is re-evaluated per row — the shape that cost 47 seconds in the buy
  plan against 238 ms.
- **A dated launch with no products could not reach the owner's lead.**
  `launch_stock_readiness_v` inner-joins `launch_product_readiness`, so a
  launch nobody has linked a product to has no row in it, and the lead's
  "nothing on it yet" sentence was unreachable. The lead is now seeded from
  `launch_calendar` and left-joined to the view. On the workspace this was
  built against, that launch is the one three days out — and its title promises
  a free product that nothing in SILO can check against stock.

Held by two new checks and two new mutations in
`scripts/tests/silo-board-database.test.mjs` (13 checks, 23 mutations), plus a
verify fragment that fails if any shipped block or the view reads
`current_date` again.

One thing the review did not ask for and the live data demanded: an empty
launch must not OUTRANK a launch that cannot sell what it names. Measured on
the workspace this was built against, 21 of the 27 launches in the window have
no product linked at all, because a promo, a giveaway and an email send are all
launch rows. So the lead orders a blocked launch first, an empty one second,
and the owner's quiet line carries the count of empty launches either way --
which is how Friday's "free swinging bag on orders $50+", a launch with nothing
linked to check that promise against, reaches the board without burying the
eight products that genuinely cannot sell.

### Cycle 1 of this PR's own review found the same fault one level down

`created_at::date` casts a `timestamptz` through the **session's** timezone. A
request raised at 4pm in California already carries the next UTC date, so aged
against the company's own today it read "raised 1 day ago" on the day it was
raised, and an undated request sorted into the wrong place in the queue. Both
now convert through `silo_business_timezone()` first. Measured on production:
**22 of the 220 open requests are dated a day off** by the session cast. Held by
check M and the `sessionstamp` mutation.
