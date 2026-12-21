## The Products tab says "not synced yet" when that is the truth (2026-12-21)

- **Marketing Performance → Products:** a workspace the ad sync has not reached yet read
  "No catalog or product ads ran in this window", which is false — it is what Blake saw on the
  day #1891 shipped, before the first nightly. An empty window and a workspace with no product
  row at all give the same answer from `meta_product_spend()`, so the tab now takes one head
  count of `meta_product_performance_daily`, only when there is nothing to show, and says
  "Product spend has not synced yet. It arrives with the next ad sync." A refused count falls
  back to the old wording rather than guessing.
