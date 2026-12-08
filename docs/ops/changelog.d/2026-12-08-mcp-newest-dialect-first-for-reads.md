## 2026-12-08 -- Connected apps: reads ask in the newest MCP dialect first, and the answer is remembered

A connected mail server answered every search in Ask SILO with its content withheld
(`omittedContent`, reason `DATA_PROTECTION_POLICY`, a count and nothing else). SILO only reached
the newer, stateless MCP dialect when a server refused a call and named what it required, and a
read is never refused: it went out the old way, to a server that was never told what this client
can do. Blake: "when we update something should always be that vendor's latest and greatest."

- `mcp-client.mjs` `callTool` takes `dialect` (what the caller remembers) and `probe` (this call
  is a read). A read to a server with no note goes out in the newest dialect first; any refusal
  before the tool ran sends it back through the handshake, whose answer is the one that counts
  (so a 401 to the probe never marks a healthy sign-in expired). A timeout and a 429 stand.
- A write to a server with no note keeps the handshake path. The fallback re-sends, and only a
  read is safe to send twice to a server SILO has never spoken to.
- `silo-action-run` keeps the note on the connection (`protocol_dialect`, `protocol_dialect_at`,
  migration 20261208090000), reads and writes it fail-soft, and re-checks a `legacy` note after
  7 days so a vendor that moves on is picked up without a reconnect.

- Review, cycle 1: a WRITE on a remembered note is sent again only on a structured JSON-RPC
  refusal whose code means the request itself was not understood (-32700, -32600, -32601, -32020).
  A bare status proves nothing about whether a tool ran, so an approved send is never repeated on
  one. And the request deadline now covers the response BODY as well as the headers, so a server
  that answers a status and stalls is a timeout instead of a hang.

Unproven until tried live: that the mail server stops withholding once it is asked this way.
