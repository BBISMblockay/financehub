## 2026-12-09 — ApparelMagic, and a credential that is not a bearer token

Blake, with a prospect's ApparelMagic setup in hand: "may require user to enter
keys similar to gmail. look into it and add to our mcp client directory." He
then read the code himself and found the gap: "Add by URL only sends Bearer
tokens today."

Measured against the real server, with no credential at all:

- `POST https://api.apparelmagic.com/mcp` with no auth answers 401 **naming
  four headers it accepts**; a made-up value in each gets a different refusal
  ("Invalid MCP OAuth credentials" for `Authorization: Bearer`, "Invalid MCP
  API key credentials" for `X-API-Key`). Separate validators, so a customer's
  key sent as a bearer token is refused however right it is.
- Its authorization server advertises `client_id_metadata_document_supported`,
  and its authorize endpoint refuses SILO's client document anyway — 400, with
  a page that says "This app is not set up to connect with ApparelMagic
  sign-in. To connect another tool, use an API key from Settings → AI."
  **Nothing a server says about itself is permission**, again.

So two facts about a vendor became data, and no vendor's name is in any code
path:

- `auth_header` on the directory row and on the connection it makes. Null means
  `Authorization: Bearer`, so every existing connection is byte-for-byte what
  it was. `credentialHeaders()` in `mcp-client.mjs` is the only place that
  decides, and `token` is either a string or `{ value, header }`.
- A fourth `sign_in_route`, `paste_key`. The tile opens the key form with the
  vendor's name, address and a link to where its key is made; a sign-in started
  for that slug is refused with `needs_key` instead of opening a page that can
  only refuse.

A pasted connection whose address is a listed vendor's address is now adopted
by that row — it gets the header and the slug (so the list draws its logo)
instead of being a stranger with the same URL.

ApparelMagic ships as a tile with its own logo under a new "Inventory and
production" group. Its token is made in ApparelMagic under AI Settings → MCP,
assigned to one ApparelMagic user, Read Only or Full Access, with an optional
expiry and shown once — which is the same shape as SILO's own model, where a
connection belongs to the person who made it and carries their authority at the
vendor.

No key was used at any point: every finding above came from unauthenticated
probes and made-up values.

Review cycle 1 found seven, every one fixed here:

- **An expired key had no way back.** The `paste_key` refusal was only on the
  tile press, not on signing in again — and an ApparelMagic key can be given
  an expiry, so a 401 would have marked the connection and offered the one
  button that can only reach their refusal page. Re-keying now opens the key
  form bound to that connection, keeping the tools chosen on it.
- **The key form kept the last vendor's address.** Pressing a key vendor, going
  back, then pressing one with no sign-in left the first vendor's name and
  address under the second's message. It now keeps what is typed only when the
  sign-in was started from the form itself.
- **A row could overwrite a protocol header with the credential.** Only
  `authorization` was reserved, and these headers are spread last, so
  `mcp-method` or `content-type` would have put the secret where the routing
  value belongs. Both the CHECK and `credentialHeaders()` now reserve all
  seven of the client's own.
- **An OAuth sign-in left a pasted key's header in place**, which would send a
  bearer token in `X-API-Key` on a row the page shows as healthy. The callback
  clears it.
- **`catalog_slug` was sticky** while the header followed the address, so a
  connection moved to the customer's own server kept the vendor's slug — and
  `mcp-oauth-start` reads the address off that row, which would have moved it
  back. The slug follows the address too.
- **`docs_url` had no check at either end**, and the key form is the first
  thing to put it in an href. Now `https://` only, in the database and in the
  page.
- **The call-site guard was blind to the shorthand `token,`** — the very shape
  this change replaced.

Tests: `scripts/tests/mcp-directory-database.test.mjs` 29 checks and 7
mutations, `credential-header.test.mjs` 6, the two sign-in suites, and
`v2/tests/browser/ask-silo-mcp-directory.test.js` 87 checks. Four more fixes
mutation-proved by hand.

