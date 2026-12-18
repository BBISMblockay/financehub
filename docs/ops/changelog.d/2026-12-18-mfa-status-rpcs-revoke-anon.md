## 2026-12-18 — the two-step status RPCs stop being executable by anon

The production drift check has reported `CRITICAL: a SECURITY DEFINER function is executable by
anon and is not on the reviewed allowlist` since the 2026-12-15 scheduled run. Reading the live
grants named the two: `mfa_requirement_status()` and `mfa_switchable_companies()`, both from
20261215010000.

That migration wrote `revoke all on function … from public`, but Supabase's default privileges
grant EXECUTE on a new public function to **`anon` directly, not through PUBLIC**, so the revoke
missed it. This is the second time the same wording has produced the same finding — 20261212004500
closed it for `silo_mcp_workspace_client_forget` six days earlier. 20261218234000 revokes both
`from public, anon` and restates the `authenticated` and `service_role` grants.

Nothing was disclosed: both functions key entirely off `auth.uid()`, which is NULL for an
anonymous caller, so one returned no row and the other no rows. The grant was still the fault — a
SECURITY DEFINER function bypasses RLS completely, and its EXECUTE grant is its only boundary.

`scripts/tests/mfa-required-database.test.mjs` grew a check that hands anon the grant first, as the
platform default does (PGlite has no `ALTER DEFAULT PRIVILEGES`, so without that step a revoke
naming only PUBLIC would pass), then applies the migration and proves anon holds nothing while the
browser's role keeps both. Mutation `public-only-revoke` turns `from public, anon` back into
`from public` and fails the suite.
