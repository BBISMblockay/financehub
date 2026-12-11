## 20261211120000_silo_board_business_date.sql

Recreates `launch_stock_readiness_v` and re-ships all thirteen
`silo_board_blocks` rows under the same keys, correcting two things in
20261211090000:

- Every date is now the active company's own day, through
  `(select public.silo_business_today())`, not the database session's
  `current_date`. The scalar-subquery form is deliberate: the function is
  STABLE, so a bare call is not folded to a constant and is re-evaluated per
  row inside an aggregate FILTER.
- The owner's lead is seeded from `launch_calendar` and left-joined to
  `launch_stock_readiness_v`, so a dated launch with **no products on it** is
  reported rather than omitted. The view itself still inner-joins readiness
  rows, which is what it is for; anything that cares about an empty launch has
  to read `launch_calendar` and left join.

No schema change: same table, same policies, same grants, no new object.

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
