## The sync's query budget

`service_role` carries `statement_timeout = 60s` (20261222014500).

PostgREST connects as `authenticator`, whose session carries 8s, and `set role`
does not change a session's timeout — so a role with no setting of its own runs
every statement on the browser's budget. That is what `service_role` did until
2026-12-22, which made the nightly sync's own writes fail whenever the disk was
slow.

The numbers in use, all from `pg_db_role_setting`:

| role | timeout | who it is |
|---|---|---|
| `anon` | 3s | signed-out page reads |
| `authenticated` | 8s | a signed-in page read |
| `service_role` | **60s** | the syncs and the platform's own jobs |
| `silo_integration` | 30s | a customer's API token |
| `silo_revoked` | 5s | a revoked token, long enough to be told why |
| `sammie_ro` | 120s | the read-only reporting account |

When changing one of these, `notify pgrst, 'reload config'` in the same
migration: PostgREST reads a role's settings when it builds its schema cache.
