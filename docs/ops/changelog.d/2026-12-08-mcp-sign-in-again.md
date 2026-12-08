## 2026-12-08 — Sign in again without removing a connection

A connection that still works now carries a **Sign in again** button in the Ask SILO Tools list, beside
Tools and Turn off. Before, a fresh sign-in was offered only once a connection had already failed, so the
only way to get one on a healthy row was Remove, and Remove deletes a workspace's own client id and
secret with the row (live: a Gmail connection lost both on 2026-12-08). The press sends only the stored
connection's id to `mcp-oauth-start`, which already reuses that row's address, client and tool choices.

Static page change only (`v2/mcp-connect.js`). No migration, no function deploy.
