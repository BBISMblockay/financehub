## A kept query's blank column keeps its type (`20261223003000`)

- `20261223003000_kept_query_blank_columns.sql`: `silo_api_keep_query()` merges column profiles through
  `silo_api_merge_columns()`, so a column blank in the newest run keeps the type an earlier run gave it. A column
  never seen with a value carries `blank: true`. Same signatures and grants.
