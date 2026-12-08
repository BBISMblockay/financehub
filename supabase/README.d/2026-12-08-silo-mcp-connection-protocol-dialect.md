## 2026-12-08 — `silo_mcp_connections.protocol_dialect` (20261208090000)

Two nullable columns, `protocol_dialect` (`modern` | `legacy`) and `protocol_dialect_at`: which MCP
dialect a connected server last answered in, and when that was learned. `silo-action-run` asks a
server nobody has a note on in the newest dialect first (reads only), falls back to the handshake
when refused, and writes down what worked; a `legacy` note older than 7 days is checked again.

Service role only. The columns are outside the browser's column grant and in no view. The function
reads and writes them fail-soft, so a database without them behaves exactly as before.
