## 2026-12-22 — SILO canvas: create asks, access refusals, failed re-reads

- A "create a task" ask no longer opens an edit of an existing record: the review tool says an edit only changes a record that already exists.
- A row-level security refusal reads as "Your access does not allow this change, so nothing was saved" instead of the Postgres message.
- After an approved change, a re-read that fails clears the pre-change rows and says the picture could not be read (cycle-1 review of #1912).
- A function call with an unknown outcome no longer says "Nothing was sent" (cycle-1 review of #1912).
