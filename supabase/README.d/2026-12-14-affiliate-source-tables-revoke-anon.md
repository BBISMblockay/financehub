## New affiliate source tables: anon's default grants (20261214120000)

**A new table in `public` is exposed until the migration revokes it.** Supabase's
default privileges grant `anon`, `authenticated` and `service_role` every right
on anything created there. `20261213060000` revokes them;
`20261214080000` and `20261214110000` did not, and the production drift check
caught it within minutes (checks #438, #439, #355).

RLS held — every policy on the three tables calls `active_company_id()`, which
`anon` cannot execute, and the two counts tables have no write policy — so no
row was readable or writable. The grant was wrong anyway: RLS is the boundary,
and a table that also hands `anon` the privilege is one policy edit from an open
door.

`20261214120000` revokes all three from `anon` and `authenticated`, then grants
back `select` to `authenticated` on the counts tables (the nightly run writes
them with the service role) and full row access on the dismissals. It also makes
`affiliate_company_timezone()` a thin wrapper over `silo_company_timezone()`:
the Pacific fallback belongs to that one function (verify check #236), and
writing it a second time is how a tenant in another timezone quietly gets
Pacific day boundaries.

The suite reproduces Supabase's default table grants, so the next affiliate
table that forgets the revoke fails in CI instead of on production.
