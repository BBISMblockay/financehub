# supabase/functions/ — edge function rules

Per-function behaviour, secrets and history: [`docs/agents/edge-functions.md`](../../docs/agents/edge-functions.md).

## Deploying
- **Merging to `main` deploys the functions that merge changed, and any that import a file it changed** (`auto-apply-migrations.yml`, which
  runs `scripts/deploy-edge-functions.sh` in the same job, after that merge's migrations applied).
  A function the merge did not touch is never redeployed. **Agents still do not deploy by hand
  without Blake's explicit approval in the session**, and the only route either way is the "Deploy
  Edge Function" workflow from `main`, still dispatchable for a redeploy or for `all`. Never paste
  source through an API client (it truncated two `silo-chat` deploys).
- A NEW function whose caller has no Supabase JWT (webhook, OIDC, public form) must be added to
  `NO_JWT_FUNCTIONS` in `deploy-edge-function.yml`, or it rejects its callers before the handler runs.
  The drift check prints each function's `verify_jwt`; confirm it after deploying a public one.
- The drift check compares every deployed function with `main`. A red run right after a merge means a
  deploy is owed: report it and ask, never deploy on the check's word.
- **A shared import is bundled into each function that imports it.** `card-coding-prepare-scheduled`
  imports `../card-categorize/prepare.ts`: changing that file means BOTH need redeploying
  (with approval, as above).
- Not everything deployed has source here (`bright-action`, `oneoff-meta-sync` -- both inert and
  uninvoked as of 2026-11-11), and some DB triggers call functions by URL. Check `pg_trigger` before adding a
  trigger or notification, or you may double-send.

## Code
- **Verbatim copies are pinned by tests.** Some functions ship copies of `scripts/lib/` modules or of
  each other's libs (`ad-platform-sync-run/lib/`, `silo-chat/report-params-lib.mjs` ↔
  `v3/js/report-params.js`, `ai-credit-lib.mjs`, `google-oauth-lib.mjs`). Edit the original, re-copy,
  and let the test confirm. Never edit only the copy.
- Testable functions put the handler in `handler.ts`/`.mjs` (or a `*-lib.mjs`) with a thin `index.ts`,
  so node tests can execute it. `deno check` proves types, not behaviour.
- Use the caller's JWT and RLS for authorization; reach for the service role only for the write after
  that check, and say why.
- Never take a company id from the request body; read the caller's `active_company_id`.
- **Two-step login (20261014000000).** The Data API refuses an enrolled user's password-only session
  with a pre-request hook, but a function that checks the caller with `auth.getUser()` and then
  reads or writes ONLY with the service role never sends the caller's token to PostgREST. Such a
  function must call `checkMfaSession` (`mfa-gate.mjs`, a verbatim copy of
  `scripts/lib/mfa-gate.mjs`) right after `getUser` and before its first service-role call, and be
  added to the list in `scripts/tests/mfa-gate.test.mjs`. A function whose first step is a
  caller-token PostgREST call whose error aborts is already covered. The gate fails closed: apply
  the migration before deploying a gated function.
- **Third-party tokens (20261020030000, not yet enabled).** `verify_jwt = true` accepts the project's
  anon key and will accept a developer-platform OAuth token, both of which reach the handler. The
  Data API refuses those through the pre-request hook, but a function does not run it -- so every
  function that accepts a caller token must either make its FIRST read a caller-token PostgREST call
  whose error aborts (the hook then refuses it with `integration_revoked`, exactly as the MFA rule
  above), or call `checkIntegrationToken` (`integration-gate.mjs`, a verbatim copy of
  `scripts/lib/integration-gate.mjs`) right after `getUser` and before its first service-role call.
  It refuses a token with no `sub`, `role = anon`, `role = silo_revoked`, or a `client_id` claim --
  `mcp/` (20261030050000) is the one function that exists FOR integrations: it uses no service role at all, so every
  call it makes is refused or allowed by the database, and its own `checkShape` refuses first-party sessions instead. **Vendored into nineteen
  functions by PR1** (20261028070000): the seventeen of the two-step-login rule, plus `silo-chat` and
  `report-email-deliver`, which do work of their own before the caller's token ever reaches
  PostgREST. `scripts/tests/integration-gate.test.mjs` pins that list, the byte-for-byte copies and
  the placement -- add a new service-role-only function to it. Three functions INJECT it the way
  they inject `checkMfa` (`meta-oauth-start`, `meta-oauth-review`, `shopify-install-claim`), and
  `card-categorize` must, because `prepare.ts` is executed in a vm sandbox that cannot resolve an
  import; an unwired check refuses (503) rather than passing. Changing `prepare.ts` also means
  deploying `card-coding-prepare-scheduled` (the shared-import rule above), so the gate's deployment
  set is TWENTY functions. Until the hook is set no token can
  carry `client_id`, so only the anon-key case is live, and that is unchanged from today.
- Email sender comes from `SILO_MAIL_FROM` (fallback `SILO <noreply@silo-baseballism.com>`).
- **Ask SILO (`silo-chat`):** prompt text lives in `prompt-lib.mjs`. `CORE_PROMPT` is cached and must
  stay byte-identical per request; never put per-request content in it. The prompt is sent as THREE cached
  blocks (core 1 h, workspace 1 h, request 5 min): anything that varies by question or by PERSON belongs in
  the request block, and anything identical for every question a workspace asks belongs in the workspace one. Since 2026-12-06 the workspace block's schema index carries the relations
  that workspace has actually queried (`silo_chat_relation_use`), not all 421 in the catalog, and
  `find_relations` reaches the rest as a tool result. A workspace with fewer than 12 relations on
  record keeps the complete index on purpose -- never narrow it further to save tokens without
  replaying the audit log first. The recorder (`silo_chat_note_relation_use(uuid, text[])`) is
  callable by every member and therefore PROVES each write against that request's own audit row --
  it is not a second service-role path, and silo-chat still reads the service key in exactly one
  place (AI credit). **The hour-long prefix is kept alive rather than rebuilt** (20261207041500): `silo-chat-prompt-warm`
  replays `tools + core + workspace` with `max_tokens: 0` in the 45-58 minute window, because a cache
  READ refreshes the entry for free while a write costs 33c. Two rules come with it. The tool
  definitions live in `tools-lib.mjs` and the prefix helpers in `prompt-cache-lib.mjs`, both imported by
  BOTH functions, so changing either means deploying both -- a half-deploy makes every keep-alive a free
  mismatch rather than breaking an answer. And anything that changes what the cached blocks CONTAIN must
  stay readable by the service role with an explicit company id: a `security_invoker` view that filters
  on `active_company_id()` returns nothing to the keep-alive, which is recorded as a mismatch and skipped.
  **And every read either path makes must be TOTALLY ordered** -- `order by created_at` over rows with
  tied timestamps is a nondeterministic read, so the cached block is not reproducible even by the same
  question's next round, and the fingerprint reports it as a mismatch rather than as the bug it is
  (2026-12-07: 30 notes, 23 distinct timestamps, every tick a mismatch). Add the primary key as the last
  sort key. `prompt_prefix_parts` on the audit row and `detail.parts` on a mismatch carry a hash per
  piece, so a disagreement names the tools list or the block rather than one digest for the whole prefix.
  **A message that is NOTHING BUT a verdict on a waiting card skips the model entirely**
  (`matchCardVerdict` in `action-intent-lib.mjs`): pressing a card was always free, typing "approved"
  cost a whole round. Its two patterns are anchored to the WHOLE message, and that anchoring is the
  guard -- a second clause, a second sentence, an address or a record name is refused by it, so none
  of them needs a rule of its own, and `action-intent.test.mjs` asserts the anchors on the pattern
  sources. The route admits it only when exactly ONE card of the caller's own is waiting (two is a
  choice), reads those rows in a total order, filters the cancel on `status = 'proposed'`, and leaves
  the approver check to the database. Unlike `matchActionIntent`, these patterns match a CLOSED list
  of phrases rather than a shape with a free-text slot, which is why they carry no word blacklist --
  do not add one, and do not relax the anchors. A ONE-WORD message one edit (or one transposition)
  away from a LONG verdict counts too, because a live typo ("approe") cost a round on the first day.
  Three things keep that safe and each is pinned: the whole message must be that one word; every word
  in `FUZZY_APPROVE`/`FUZZY_DECLINE` is six letters or more, which is what keeps "go", "no", "ok" and
  "yes" exact (a test fails if a short word is ever added); and the route still needs exactly one card.
  The prompt also states how a card is settled and that no button is called Approve -- each card's
  button carries its own verb -- because the model invented "the Approve button" for a card reading
  "Do it".
  **A request that is a one-line OUTWARD INSTRUCTION carries no schema map and runs on the small
  model** (`request-mode-lib.mjs`, `CHAT_ACTION_MODEL`, 2026-12-07): measured, 73c of one 92c card
  was writing a 97,447-token map the request never touched. Three rules come with it. The mode is
  decided BEFORE the first model call, because `ai_credit_open` resolves one `rate_id` and
  `ai_credit_settle` prices every round against it -- one model per request, never per round, and
  the meter must be opened with the model that will actually run. The classifier is gated on the
  same `connectionsSection` the tools are, so no wording can reach a system the full path would not
  have offered, and it only ever REMOVES tools. And its prefix hash is recorded as
  `prompt_prefix_sha256_action`, never `prompt_prefix_sha256`: `silo_chat_prompt_warm_candidates()`
  reads the last five of the latter, so a run of action requests would otherwise evict the hash the
  keep-alive needs and silently send the next real question back to a cold 36c write. A new model
  also needs a row in `ai_provider_rates` before it is routed to -- unpriced is a refusal when
  credit is enforced and silence when it is not.
  **ONE CARD AT A TIME FOR THE SAME THING** (2026-12-07): a non-verdict message while a card is
  waiting must never raise a duplicate. Live, the model did exactly that when a typo fell through to
  it, and the one-open-card index missed it because the second card spelled an argument differently.
  So the match is the TOOL on the CONNECTION, arguments excluded on purpose. One read of this
  person's own unexpired `proposed` cards feeds both the prompt (so the model does not try) and the
  propose branch (so it cannot) -- and that refusal must push a `tool_result` before it continues,
  because a `tool_use` with no result is refused by the provider. The list is per PERSON, so it
  rides in the request block and never in the hour-long workspace one.
  **AN EXPIRED CARD IS NOT AN OPEN ONE** (2026-12-08): both one-open-card indexes count a card as
  open by STATUS alone and are scoped to the COMPANY, and until `20261208020000` nothing ever moved
  a card off `proposed` -- so a card that died hours ago blocked the identical ask for everyone in
  that workspace, which is what read to Blake as "blockful". `silo_action_expire_overdue()` is the
  writer and `silo-action-run` calls it once at the top of `draftAction`, the single dispatcher, so
  one line covers every card path. Two rules come with it. The sweep is best-effort: a card that
  cannot be closed must never stop a draft that would otherwise work. And when something IS
  genuinely waiting, the duplicate path returns THE CARD, not a sentence about it -- a person told
  a card exists somewhere has nowhere to press, and with nothing to point at the model invents a
  place to look (live: "check your Gmail connection directly for a pending card"). The prompt says
  the card is below the answer in this chat and nowhere else.
  Brand and voice are company
  DATA (`silo_chat_notes`), never hardcoded. Schema facts belong in `silo_chat_schema_catalog`, not in
  the prompt.
- **Stripe:** every handler re-fetches the object from Stripe and syncs what came back. Never write a
  mirror row from what the code believes happened. An ambiguous failure (timeout, 5xx) keeps its
  idempotency key so the retry collapses onto the original, and the browser keeps that key in
  `sessionStorage` because the real retry is a reload. `onboarding_completed_at` does not mean
  onboarded; read `charges_enabled` / `details_submitted`.
