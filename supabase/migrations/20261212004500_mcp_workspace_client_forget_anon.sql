-- The workspace-application forget RPC was executable by anon (20261211220000).
--
-- That migration revoked it from PUBLIC and granted it to authenticated, but
-- Supabase's default privileges grant EXECUTE on new public functions to anon
-- directly, not through PUBLIC, so the revoke missed it. The function still
-- refuses anybody who is not a signed-in admin of the active workspace, so
-- nothing could be forgotten through it; this closes the grant the drift check
-- reported (SECURITY DEFINER reachable by anon, not on the reviewed allowlist).
-- Found by the production drift check on 2026-12-12 and confirmed by Blake.
revoke all on function public.silo_mcp_workspace_client_forget(text) from public, anon;
grant execute on function public.silo_mcp_workspace_client_forget(text) to authenticated;
