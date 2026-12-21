## The Products tab says "not synced yet" when that is the truth (2026-12-21)

- **Marketing Performance → Products:** a workspace the ad sync has not reached yet read
  "No catalog or product ads ran in this window", which is false — it is what Blake saw on the
  day #1891 shipped, before the first nightly. An empty window and a workspace with no product
  row at all give the same answer from `meta_product_spend()`, so the tab now takes one head
  count of `meta_product_performance_daily`, only when there is nothing to show. A row in another
  window PROVES catalog ads ran and were synced, so that keeps the old wording; zero rows anywhere
  proves nothing — the product call upserts zero rows for an account with no catalog ads at all,
  and can fail soft — so it asserts neither, and reads "No product-level spend recorded for this
  workspace." A refused count falls back to the window wording rather than guessing.
