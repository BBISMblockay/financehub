## 2026-12-07 — Ask SILO — One MCP dialect per server, measured from what that server answers

(`supabase/functions/{silo-action-run,mcp-oauth-callback}/mcp-client.mjs`,
`supabase/functions/silo-action-run/stateless-elicitation.test.mjs`.)

**A regression from the same day's Gmail fix, and it broke a vendor that was working.** A tracker
card came back:

```
400 {"jsonrpc":"2.0","error":{"code":-32020,"message":"Bad Request: the request headers and body
 disagree: an initialize request (legacy handshake) was sent with a modern MCP-Protocol-Version
 header"}}
```

Blake: *"now linear not sending?"*, then the direction for the fix — *"well we need to be generally
accepted not honed in on one vendor right?"*

MCP has two dialects in the wild and they do not mix. The older revisions open with a handshake —
`initialize`, a session id, `notifications/initialized`, then calls. The newest one has no handshake
at all: it is stateless, and every request carries who the client is and what it can do in
`params._meta`. The Gmail fix made the client ask for the **new** revision in the **old** handshake's
header, which is a shape no server should accept, and a strict one said so.

**The rule now: the handshake is always spoken in the old dialect, header and body agreeing, and the
dialect for everything after it is whatever THAT SERVER answered with — never what SILO prefers.**
A server that refuses the handshake outright is treated as a stateless one, because having no
handshake is exactly what that looks like from the outside. A refusal about the CREDENTIAL (401,
403) is still a refusal and is never retried as a shape problem; only a 400, a server judging the
shape, moves to the other dialect.

**And one retry, which the server itself asks for.** A refusal carrying `requiredCapabilities`, or
naming form elicitation, or `-32021`, means this server wants the stateless dialect's `_meta` — and
it judged the request *before* acting, so nothing was sent and saying the same thing properly is the
whole fix. It happens once, only from the old dialect to the new, only for a refusal, and it is
decided by **the server's own words rather than by which server it is**: no vendor appears in the
code, and the same path serves a tracker, a mailbox and whatever connects next. That also means the
Gmail path no longer depends on guessing which revision Google answers with; if it answers an older
one, the first refusal corrects the dialect.

`tools/list` follows the same rule, because a stateless server's list depends on it — the sending
tools are the ones it withholds from a client that cannot be asked.

15 checks, 6 of them new and one built from the real -32020 payload (it asserts a single handshake,
header and body agreeing, and that nothing in the exchange carries the newer header); **six
mutations proved to fail**, including the regression itself restored, `_meta` sent to an old server,
the promotion removed, a 401 promoted, a handshake error treated as fatal, and the promotion left
able to repeat.

Deploys on merge; no migration. Still queued, and this is the argument for it: **cache each
server's dialect on its connection** when a person connects it, so a stateless server that answers
the old handshake does not pay one refused round trip per call, and so a vendor's dialect is known
before a card is raised rather than when one fails.
