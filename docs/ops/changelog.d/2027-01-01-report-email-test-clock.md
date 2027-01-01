## 2027-01-01: the scheduled report email test no longer depends on today's date

- Its example schedule is due 1 December 2026, and it compared retries with the real clock. From 23:30 UTC on
  31 December it failed, and with it the Unit check on every PR. The test now holds the clock. No product change.
