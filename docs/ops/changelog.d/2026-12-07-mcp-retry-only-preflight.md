## 2026-12-07 — Ask SILO — The dialect retry can no longer repeat a send that already happened

(`supabase/functions/{silo-action-run,mcp-oauth-callback}/mcp-client.mjs`,
`supabase/functions/silo-action-run/stateless-elicitation.test.mjs`.)

Review of #1594, which Blake merged before the cycle finished, and the finding is real: **the retry
could have sent twice.** That PR retries a call once in the other MCP dialect when the failure names
the capabilities the server required — safe, because such a refusal comes before the server acts.
But the client built that same `refused` error from two different things: a refusal of the REQUEST
(an HTTP status, or a JSON-RPC `error` in place of a result), and a tool that RAN and then answered
with a result carrying `isError`. A sending tool whose own failure text happened to mention form
elicitation, or whose structured content carried `requiredCapabilities`, would have been called a
second time with a fresh request id — after the mail had gone.

`McpError` now carries `preflight`, true only where the server answered with a status or a JSON-RPC
error rather than a result, and **only a preflight refusal may be re-sent** — in `callTool` and in
`listTools`. A result is never one, whatever its words say: by then the tool has acted, and nothing
in a server's prose can be allowed to decide that. This is the same rule as the file's existing
`phase` distinction, which decides whether "nothing was sent" is a fact or a guess.

Two new checks — a tool result with `isError`, the words *"use a client that supports form
elicitation"* and structured `requiredCapabilities`, asserting exactly one call; and a JSON-RPC
error asserting it is marked judged-before-acting — and **four mutations proved to fail**: the
preflight bar removed (the reviewer's own case), an `isError` result marked preflight, and the
flag dropped from each of the two real refusals. 264 checks across `silo-action-run`,
`mcp-oauth-start` and `mcp-oauth-callback` pass.

**Review cycle 1 of this PR found the same class one layer out, and it was right:** the first patch
trusted any 4xx whose WORDS named the capability. A sending tool can accept a message, send it, and
then answer with a status because a later step failed — with "form elicitation" in its prose while
it does. So prose decides nothing now. A second attempt is authorised only by the refusal the
protocol defines: the reserved code, or a `requiredCapabilities` object the server put in `data`,
both of which say the call was judged rather than run. `rpc` keeps the server's own JSON-RPC error
beside the status so that decision rests on structure, and a 400 carrying nothing but a sentence
fails as a 400 and is never re-sent. Two further checks (a 400 returned *after* a simulated side
effect, asserting one call; and the structured-versus-prose table) and two more mutations — the
prose match restored, and the server's error dropped from the status — on top of the four above.

Deploys on merge; no migration.
