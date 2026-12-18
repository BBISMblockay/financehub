-- The two two-step status RPCs were executable by anon (20261215010000).
--
-- That migration revoked them from PUBLIC and granted them to authenticated,
-- but Supabase's default privileges grant EXECUTE on new public functions to
-- `anon` DIRECTLY, not through PUBLIC, so a revoke naming only PUBLIC leaves
-- anon holding the grant. The same miss on the same wording produced
-- 20261212004500 six days ago, for silo_mcp_workspace_client_forget.
--
-- Nothing was disclosed. Both functions are SECURITY DEFINER but key entirely
-- off auth.uid(), which is NULL for an anonymous caller, so
-- mfa_requirement_status() returns no row and mfa_switchable_companies()
-- returns none. The grant itself is the fault: a SECURITY DEFINER function
-- bypasses RLS completely and the EXECUTE grant is its only boundary, which is
-- why the drift check reports an off-allowlist anon-executable definer as
-- CRITICAL. Reported by the production drift check from the 2026-12-15 run
-- onward; found by reading the live grants on 2026-12-18.
--
-- `authenticated` and `service_role` keep their grants, so v2/two-step.html --
-- the only caller of either -- is unaffected.
--
-- Versioned 20261218234000 because migrations 20261218223000, 20261218224000
-- and 20261218233001 were written ahead of the clock on 2026-12-18 and are
-- already applied; anything earlier would sort behind them.
revoke all on function public.mfa_requirement_status() from public, anon;
grant execute on function public.mfa_requirement_status() to authenticated, service_role;

revoke all on function public.mfa_switchable_companies() from public, anon;
grant execute on function public.mfa_switchable_companies() to authenticated, service_role;
