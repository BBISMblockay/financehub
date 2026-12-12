## 2026-12-12 — Workspace application: two production drift findings from #1654

- `silo_mcp_workspace_client_forget(text)` was executable by anon: the first migration revoked it
  from PUBLIC, but Supabase grants anon directly. `20261212004500` revokes it. The function always
  refused anyone but a signed-in admin, so nothing was reachable through it.
- The column-grant check in `verify_v2_schema.sql` called the withheld `client_secret` a gap. The
  grant is right; the column is now on the check's withheld list (base file re-frozen).
