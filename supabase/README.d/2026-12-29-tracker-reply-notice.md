## 2026-12-29: a new emailed answer is told

- `20261230080000_tracker_reply_notice.sql`: `silo_build_store_run_v2` also tells a tracker's owner about a new emailed
  answer on a row already there. `silo_build_told.answer` is the hash of the message it came in, blank where the row itself
  was told. A run stored as 'partial' keeps the rows it read.
