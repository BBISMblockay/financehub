## 2026-12-14 — Today, live: a sync's run stamps are not a change

- 20261214090000: update events now ignore bookkeeping columns by name pattern
  (`*_checked_at`, `*batch_id`, `*run_id`, `synced_at`, …). The order sync's `sync_batch_id`
  and `paid_at_checked_at` had made every 500-order batch read as "500 orders updated".
