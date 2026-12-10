## The demand plan (20261210003000)

`demand_plan_v` is the buy plan the Inventory Manager's Demand plan tab reads:
one row per product title, ranked by `risk_30d`. `demand_plan_variants_v` is
the same plan per variant SKU. `demand_lead_time_v` is where a lead time comes
from. `reorder_plan_v` is the older, unranked version of the same idea and is
deliberately left alone — Ask SILO answers from it.

- **Every sales window is bounded on purpose.** The velocity window, a 45-day
  probe around a year ago, and the two seasonal windows: against 4,432 ms for
  the same figures from one 760-day scan. Do not widen them into a single range.
- **The seasonal window follows each title's OWN lead time.** A title that
  ships in two weeks is judged on the weeks its units land in, not on the
  season the company median would have landed in -- that mistake does not show
  up as a wrong number, it quietly drops the title out of the buy list. Leads
  are rounded into 7-day buckets, and each window is read as ONE index range
  over the days any bucket can reach and then joined to the buckets in memory:
  measured on production, nine buckets read as nine 61-day ranges cost 1.5 s
  warm and 6.2 s cold, and as one span ~0.6 s. `window_start` / `window_end`
  report the days actually read.
- **An out-of-season title has no `suggested_order_qty`.** The verdict is
  decided once, so the status and the quantity cannot disagree; what the flat
  arithmetic would have asked for is reported separately as
  `would_have_ordered_qty`, which is what the refusal quotes.
- **The variant split follows the velocity window.** `window_days` says which
  of the workboard's 7 / 30 / 90 / 120 / 365-day columns it used, so a
  workspace that shortens its window to catch a mix that just moved gets that
  mix and not last quarter's.
- **Lead time has a source and a basis.** `lead_source` names the step it
  stopped at (title receipts → factory receipts → title planned → factory
  planned → company median) and `lead_basis` says `received` or `planned`.
  Planned dates run optimistic: 37 of 41 received POs arrived late, median
  actual 92 days against a planned 73.5.
- **`has_year_of_history` gates the seasonal verdict.** Without it an empty
  arrival window means "this title did not exist", which is not evidence.
- **Variants group by SKU, never by variant title.** One SKU appears under
  several variant names across stores, so the name splits a size in two and
  half of it reads as covered.
- Settings and exclusions are company data with an `is_admin_user()` write
  gate; a workspace with no settings row plans on 90/30/28/500/30.
