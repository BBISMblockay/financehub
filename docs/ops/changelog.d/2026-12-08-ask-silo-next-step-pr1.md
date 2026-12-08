## 2026-12-08 -- Ask SILO: a button instead of instructions, and failures come back as tickets

First PR of the "helpful, not blocking" plan. Measured before it: 18 of Blake's last 38 answers
ended in a refusal, a sign-in notice or a question back.

- **Sign in from the chat.** A request naming one connected app that needs signing in gets a
  Sign in button in the conversation, before any model call. Back from the sign-in, the same
  question is asked again without being retyped. "Answer without it" carries on anyway.
- **"Did it go?" is answered from the record.** A message that is only a question about the
  last card, or only "try again", is answered from SILO's own action record with no model round.
  Something that did not go out offers Try again, which raises a new card from what the old one
  held; an outcome SILO cannot confirm is never offered again.
- **A read is tried twice.** One silent retry for a connected-app read after a blip. Never for a
  refusal, never for a write.
- **Every answer is counted.** Each logged answer records which of six states it ended in
  (`diagnostics.context.outcome`), so the blocked rate is a number.
- **Failures are tickets.** A dead end, a card that failed and a pressed "This didn't help" are
  filed to `silo_chat_failure_tickets` (migration 20261208070000), readable by platform admins
  only. The chat says "Reported to SILO."

Files: `supabase/functions/silo-chat/next-step-lib.mjs` (+ test), `silo-chat/index.ts`,
`silo-action-run/handler.mjs` (mode `redraft`, `isReadBlip`, `reportIfFailed`),
`v2/silo-chat.html`, `v2/mcp-connect.js` (`signIn`), the migration with its verify, post-merge
and README fragments, `scripts/tests/ask-silo-failure-tickets-database.test.mjs`,
`v2/tests/browser/ask-silo-next-step.test.js`.

Not in this PR: a page for the ticket queue; Try again for cards that are not connected-tool
calls (they are rebuilt from SILO's own records by asking again).
