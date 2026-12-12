## 2026-12-12 — Today: a naming gap is not a stock problem (20261212100000)

Blake, on the live board: Tech Travel Collection "reads as false claims cause is ready technically".
All eight products were in the stock snapshot under the names they sell under (Game Day Comfort …),
1,009 units, and the board matched on the launch's own names.

- `launch_product_readiness.listing_title` (+ confirmed by / at): the name a product sells under,
  confirmed once by a person. `launch_stock_readiness_v` reads stock under it.
- `silo_launch_listing_candidates(launch_id)`, one launch at a time: same garment, same age group, same colourway in SKU or title,
  scored with the reason in words; ties are shown as ties. All eight right on production, ~0.6 s.
- `silo_confirm_launch_listings(jsonb)`: SECURITY INVOKER, all-or-nothing, every listing must be in
  the reader's own snapshot, fails if any row did not change (the shape of an RLS refusal).
- Today: "cannot sell" now means in the snapshot with no units; a product the snapshot does not
  know by name is "not linked", the stock hand-off is weak rather than broken, and a new `match`
  block offers the likely listings under the decision with one Confirm press.
