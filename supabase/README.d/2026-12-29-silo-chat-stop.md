## Stop ends a question (20261229040000)

- `silo_chat_progress.stopped_at`: set by the page, as the asker, when they
  press Stop. `silo-chat` reads it before each model call or retry, before a
  typed yes, no, retry or send is carried out, before a group of
  tools starts and before an answer is kept, then ends the request: free to the
  customer (`cancelled`), what it spent recorded, and the audit row says
  `stopped by the person`.
- A step that has begun always finishes. Before the column exists, or when a
  read fails, SILO answers as before.
- Verify: `silo_chat_stop` in `verify_v2_schema.d/`.
- Rollback: `alter table public.silo_chat_progress drop column stopped_at;`.
