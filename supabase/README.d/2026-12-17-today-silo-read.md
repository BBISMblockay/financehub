## Today: SILO's read (20261217010000)

- `silo_today_reads`: one row per (company, user, check_key, watch_digest). Holds the Ask answer,
  the queries it ran and its proposed cards, copied from the caller's own `silo_chat_responses` row.
  Read by its owner only (`user_id = auth.uid()` and the active company); no write grant to
  `authenticated` -- every write goes through the three functions below.
- `silo_today_read_claim(check, digest, headline)`: `saved` / `reading` when this person already has
  the read, `capped` at the workspace's daily cap (`entities.meta.today_reads_per_day`, default 10,
  0..200; failed reads do not count), else `go` with a pending row. A pending row older than 10
  minutes may be claimed again.
- `silo_today_read_finish(id, request_id)`: settles the caller's own pending row from the caller's own
  chat response, or marks it failed.
- `silo_today_read_acted(id, label)`: records the pressed move once; feeds the next-day follow-up.
