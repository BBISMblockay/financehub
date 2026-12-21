## The Products tab's empty state says only what it can prove (2026-12-21)

- **Marketing Performance → Products:** both halves of the old copy asserted something the browser
  cannot know. "No catalog or product ads ran in this window" is false on any day before the
  nightly ad sync reaches it, whatever rows older windows hold; "Product spend has not synced yet"
  is false for an account that runs no catalog ads, because the product call completes and writes
  nothing. Telling the two apart needs a per-window successful-sync watermark, and SILO keeps none
  — `product_rows_upserted` is returned and logged, never persisted. One line now:
  "No product-level spend recorded for this window." The head count that tried to distinguish them
  is gone, so an empty tab spends no read on a question it cannot answer.
