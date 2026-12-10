## 2026-12-10 — A credential does not follow a server to another address

`fetch` follows redirects itself, and the Fetch standard drops only
`Authorization` when the hop is cross-origin: every other header is carried
across. So once #1632 let a credential travel in a header of the vendor's
choosing (`X-API-Key`), a redirect at a configured MCP address became a way to
hand a workspace's key to whatever origin that redirect named. Found by review
cycle 2 of #1632 and not fixed before it merged.

Every MCP request now goes out with `redirect: 'manual'`:

- a redirect to the SAME origin is followed in `rpc()` — a server moving
  `/mcp` to `/mcp/` is ordinary — with the credential header intact;
- a redirect to any other origin is refused, and nothing is sent there;
- a server that keeps redirecting is stopped after three hops rather than
  followed.

Uniform for a bearer token too: an MCP endpoint that redirects a POST is
anomalous whatever the credential looks like, and one rule leaves no path
behind. Both vendored copies of `mcp-client.mjs` carry it, as the byte-identical
check requires. Four assertions in
`supabase/functions/silo-action-run/credential-header.test.mjs`, and three
mutations (dropping `redirect: 'manual'`, allowing any origin, removing the hop
cap) each fail the suite.
