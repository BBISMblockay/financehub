## 2026-12-08 — Connected apps: a new-dialect request names its method and tool in headers

Found live: a Gmail forward card was refused for capabilities, moved to the new MCP dialect as
designed, and then failed with `400 -32020 "Header mismatch"`. Measured against the real server
with no credential: in the 2026-07-28 revision a request must carry `mcp-method` equal to the
body's method, and a `tools/call` must also carry `mcp-name` equal to `params.name`. SILO sent
only the version header.

- `modernRoutingHeaders()` in `silo-action-run/mcp-client.mjs` derives both headers from the body
  being sent, so they cannot disagree with it. Never sent in the old dialect.
- The test's stateless server now refuses the way the real one does.
- No migration. The merge deploys `silo-action-run` and `mcp-oauth-callback` (verbatim copy).
- Not yet proven with a real credential: one press of a Gmail card after deploy.
