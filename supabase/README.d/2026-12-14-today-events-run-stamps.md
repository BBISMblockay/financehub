## Today, live: run stamps are not a change (20261214090000)

`silo_today_strip_stamps(jsonb)` drops bookkeeping columns by NAME PATTERN before
`silo_today_record_event()` compares old and new rows: `updated_at`, `synced_at`,
`last_synced_at`, `last_seen_at`, `refreshed_at`, `fetched_at`, anything ending
`_checked_at` / `_synced_at` / `_seen_at` / `_refreshed_at` / `_fetched_at` /
`_ingested_at` / `_imported_at` / `_polled_at`, and anything ending `batch_id` or
`run_id`. Found on production: the order sync rewrites `sync_batch_id` and
`paid_at_checked_at` every run, so every 500-order batch read as "500 orders updated".
Name a new sync bookkeeping column to match the pattern and it stays quiet.
