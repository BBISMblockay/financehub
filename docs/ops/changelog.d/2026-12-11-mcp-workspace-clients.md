## 2026-12-11 — One registered application per workspace, so a colleague never needs the secret

A vendor whose sign-in is open to no client but one registered in the customer's own account
(Gmail is the one that matters) could only be connected by pasting that application's client id
and secret into the sign-in — and `mcp-oauth-start` read a stored client back only when signing
in AGAIN to the same connection. So the second person to connect their own mailbox had to be
handed a client secret by hand.

- `silo_mcp_workspace_clients` (migration `20261211220000`) holds one application per vendor per
  workspace, saved by an admin through `silo_mcp_workspace_client_save()` and removed with
  `silo_mcp_workspace_client_forget()`. The browser's grant is per column and does not name
  `client_secret`; reads go through `silo_mcp_workspace_clients_v`.
- A new connection to that vendor now signs in with the saved application, bound the same way a
  reconnect is: only while the vendor's discovered issuer and SILO's current redirect still match
  what it was registered against. An OAuth client identifies the application, not an account —
  each person still consents for themselves and gets their own token.
- A member pasting an application their own IT gave them is unchanged: the sign-in refuses nobody
  it accepted before. The offer box is simply not shown to anyone who cannot use it, and the save
  RPC asks the database for an admin whatever the page sends.
- The application is stored by the **callback**, after the token exchange has proved the secret —
  the authorize probe sees the client id alone, so a mistyped secret would otherwise have become
  the workspace default and failed for everybody. The offer rides on the single-use state row
  (`silo_mcp_oauth_states.share_client`) and the authority is re-asked at the callback, as it
  already is for a shared connection.
- Rotation: an empty secret keeps the stored one only while the client id is **unchanged**. A
  changed id with no secret clears it, because a new id paired with the old application's secret
  fails at the token endpoint after consent.
- `silo_mcp_catalog.quota_note` carries what a vendor limits per application, as data. Gmail's
  says 5,000 requests a day for the whole application, shared by everyone who signs in with it,
  and that SILO cannot read Google's counter.
- The Connect AI sign-in form gains "Everyone here signs in with this application", that limit,
  and a way to remove a saved one.

`scripts/tests/mcp-workspace-clients-database.test.mjs` applies the migration on PGlite twice;
11 mutations are proved to fail it. Nine new assertions in
`supabase/functions/mcp-oauth-start/mcp-oauth.test.mjs` cover reuse, both bindings, the member's
refusal and the save.
