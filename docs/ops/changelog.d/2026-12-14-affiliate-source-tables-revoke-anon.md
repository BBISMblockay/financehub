## 2026-12-14 — anon's default grants come off the three new affiliate source tables

`deployment-drift-check` went red within minutes of `20261214110000`: checks
#438, #439, #355 and #236. Supabase grants `anon` and `authenticated` every
right on a table created in `public`, and `20261214080000` /
`20261214110000` never took them off — `20261213060000` does exactly that for
its own two tables.

Nothing was readable and nothing was writable: RLS is on for all three and
every policy calls `active_company_id()`, which `anon` cannot execute, and
neither counts table has a write policy at all. The grant was still wrong.

- `20261214120000` — revokes everything from `anon` and `authenticated` on
  `affiliate_source_daily`, `affiliate_source_day_state` and
  `affiliate_payout_block_dismissals`, then grants back only what each role is
  meant to have. `affiliate_company_timezone()` now delegates to
  `silo_company_timezone()`, so the Pacific fallback is written in one place
  again. The migration refuses to be recorded as applied unless both hold.
