## 2026-12-07 — Ask SILO — Gmail still would not send: the confirmation had been built for the wrong shape of server

(`supabase/functions/{silo-action-run,mcp-oauth-callback}/mcp-client.mjs`, new
`supabase/functions/silo-action-run/stateless-elicitation.test.mjs`.)

Three merged PRs the same day declared the capability Google's error asked for by name, and the
fourth real send came back with the SAME `400 -32021` — *"This action requires user confirmation,
which this client does not support"*. The cause, from Google's own guide
(developers.google.com/workspace/guides/mcp-elicitation, which carries that exact error):
**Google's Workspace MCP servers are stateless.** They keep no session, so `initialize` tells them
nothing and every declaration SILO made there was discarded. They require the client's capabilities
on EVERY `tools/list` and `tools/call`, inside `params._meta`, under
`io.modelcontextprotocol/clientCapabilities`, at protocol revision `2026-07-28` — and their
confirmation is NOT the spec's server-pushed `elicitation/create`: the call returns normally with
`resultType: "input_required"`, an `inputRequests` map and an opaque `requestState`, and the client
REPLAYS the same call carrying `inputResponses` beside that state.

So #1573, #1575 and #1580 were sound and tested against the shape the spec describes, which is not
the shape the server speaks. **The lesson is worth more than the fix: a fake server proves only
that SILO matches the shape SILO believes in.** Three green PRs, fourteen tests and two review
cycles, and the real server had never been spoken to. Where a vendor's error names a capability,
read that vendor's own guide before building to the spec.

**Both shapes are now served** — the pushed-question path is untouched and still passes its own
suite — and the new one is generic: `_meta` is the spec's own place for out-of-band fields and a
server that does not read it ignores it, so it goes on every call rather than on calls to one
vendor, and nothing in the file knows a vendor's name. The handshake now **negotiates**: it asks
for 2026-07-28, uses whatever revision the server answers with for the header and the `_meta` of
everything after, and drops to 2025-06-18 only for a server that ERRORS rather than answering,
which is what every vendor here did before.

**What SILO is allowed to answer stays as narrow as the one-yes rule it replaces.** Google's form
is not a tick but a list: *Allow once*, *Always allow for these recipients*, *Always allow this
tool*, *Don't allow*. Only the first is the press the person made on the card; the other two are a
standing permission at the server, for calls nobody has seen yet, and SILO never grants one on a
person's behalf. Deny options and anything saying always / every / all / future / remember /
don't ask are dropped, what is left must be unambiguous — one option, or exactly one that says
*once* — and a form offering no plain one-time yes DECLINES, naming the options it was given. A
choice asked alongside other fields declines too, rather than being half answered. A server that
keeps asking is stopped after three rounds. Any other shape of form still falls to the existing
path, so the "a press is one yes" rule from #1580 holds for both.

13 new checks against a fake stateless server built from Google's own documented payloads,
including one that refuses exactly as the real server did when the capability is absent from a
request; **seven mutations proved to fail** — the `_meta` removed, the revision put back to
2025-06-18, the "always" filter dropped, the replay loop disabled, the `requestState` left off the
replay, and the one-time preference replaced by "take the first yes", twice over. All 243 checks
across `silo-action-run`, `mcp-oauth-start` and `mcp-oauth-callback` pass, so the existing
elicitation path and the file-mirror check are intact.

Deploys on merge; no migration. **The live send remains unproven** — it needs one press on a fresh
card in Test Company, and this is the first build measured against the real protocol rather than
the documented one.
