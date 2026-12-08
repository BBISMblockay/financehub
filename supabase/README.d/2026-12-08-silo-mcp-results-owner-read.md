## 2026-12-08 — `silo_mcp_results` read policy (20261208131500)

A stored connected-app answer is now read only by the person it was fetched for (`created_by =
auth.uid()` in the active company). The one exception is a connection's tool list (`tool_name =
'tools/list'`), which anyone who may use that connection can read, decided by
`silo_mcp_connections_v`. Before this the policy was the active company alone, so a colleague could
read what another person's mailbox search returned. Writers are unchanged: service role only.
