## 2026-12-23: the Shopify sales sync stops asking for what it already has

The largest store's incremental sync took between 25 and 81 minutes for the same work, with the database busy for under
ten of them; the rest was spent waiting on Shopify. Two repeated costs are gone:

- **Paid dates.** Every rebuilt day asked Shopify for the payments of every draft or terms order on it: 2,636 requests a
  run, 2,618 of them for orders unchanged since the last time. A stored answer read after the order last changed is now
  reused (`loadReusablePaidDates`). A backfill still asks for all of them. The minute-by-minute refresh gains the same.
- **The look-back.** Every run looked two days behind its watermark, and each touched order re-reads its whole day. Runs
  now look back six hours, with the two-day pass once a day (`planIncrementalWindow`, stamped in
  `shopify_connections.meta.last_deep_order_sync_at`). On the 15:54 UTC run that is about 86,000 orders instead of 139,000.

The job record gains `timing`: time fetching orders, time writing order facts, and how often Shopify said to slow down.
