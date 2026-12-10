## The demand plan (20261210003000)

`demand_plan_v` is the buy plan the Inventory Manager's Demand plan tab reads:
one row per product title, ranked by `risk_30d`. `demand_plan_variants_v` is
the same plan per variant SKU. `demand_lead_time_v` is where a lead time comes
from. `reorder_plan_v` is the older, unranked version of the same idea and is
deliberately left alone — Ask SILO answers from it.

- **The four sales windows are bounded on purpose.** The velocity window, the
  arrival window a year ago, the same window two years ago, and a 45-day probe
  around a year ago: 246 ms together, against 4,432 ms for the same figures
  from one 760-day scan. Do not widen them into a single range.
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
