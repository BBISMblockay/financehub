## Today, kept answers (20261215100000)

`silo_today_kept`: one row per person per saved report they keep on Today. The
answer itself is an ordinary private `silo_chat_saved_reports` row (source
`ask_silo`); Today re-runs its last query as the reader through
`chat_run_readonly_query`. Rows are personal: read, insert and delete only your
own in the active company; no update; anon reads nothing. Verify fragment
`verify_v2_schema.d/silo_today_kept.sql`; test
`scripts/tests/silo-today-kept-database.test.mjs`.
