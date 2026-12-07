## 2026-12-07 — Ask SILO — Typing "approved" on a card no longer costs a model round

PRESSING a card has always been free: the browser calls `silo-action-run` and no model is involved.
TYPING the same thing cost a full round, because "approved" reached the model like any other question
— measured in a live thread whose 21 rounds came to $1.99, one of them the word "approved" and the
model's only job to say press the card.

A message that is NOTHING BUT a verdict is now settled by SILO itself: an approval runs the one waiting
card through the same runner the button calls, a decline cancels it, and neither reaches the model. The
approval is still the person's own and goes through every check a press goes through —
`silo_action_approve()` records who approved it and refuses anyone who may not. What is skipped is the
model, not a check.

Narrow by construction, because a false positive here RUNS a write:

* both patterns are anchored to the WHOLE message, and that anchoring is the guard. A second clause, a
  second sentence, an address or a record name is refused by it, so none of them needs a rule of its own
  — and a test asserts the anchors on the pattern sources themselves, so widening one fails CI. The
  first draft carried a word blacklist and a length cap beside the anchors; mutation testing showed both
  were unreachable, which is why they are gone rather than kept as comfort.
* exactly ONE card of the caller's own may be waiting. Two is a choice, and a choice is not something a
  bare "yes" settles.
* an EXPIRED card is treated as no card, rather than offered to a runner that would refuse it and
  swallow a message that meant something else.
* the read is totally ordered, and the cancel is filtered on `status = 'proposed'`, so an approval made
  elsewhere is never overwritten.

Anything the route cannot settle falls through to the ordinary answer, which is the behaviour SILO has
today and is never made worse by this.

**The browser half matters as much.** The card already on the page is now painted by ONE painter
(`paintActionOutcome`, extracted from the press path) from the runner's own answer, which the server
passes through whole on `settled_action`. So a typed approval can never read differently from a pressed
one, the card stops offering a button for work that is already done, an outcome SILO cannot confirm
stays UNKNOWN instead of being painted as a failure somebody would retry, and the browser never runs the
action a second time. A write the outside system did but SILO could not record says so in the answer and
gives up the link, because nothing else is holding it.

**Review cycle 2 found one real fault, of a class this repo has written down twice:** the cancel
filtered its UPDATE on `status = 'proposed'` but judged the result by the absence of an error, and a
filtered UPDATE that matches nothing succeeds with zero rows and raises nothing. So a card approved
in another tab between the read and the write would have been reported as "Cancelled… nothing
changed" and painted "Left alone", about an action that may have just gone out. The UPDATE now asks
for the row (`.select('id')`) and the cancel is claimed only when exactly one row changed; a zero-row
race re-reads the row and says what the card is now, and deliberately does not paint the card,
because what became of it is the runner's to say and this path never called the runner. The fake
client was taught that PostgREST returns no body for an UPDATE without `select()`, so dropping that
call is a caught mutation rather than a silent one.

Files: `supabase/functions/silo-chat/action-intent-lib.mjs`, `supabase/functions/silo-chat/index.ts`,
`v2/silo-chat.html`, `supabase/functions/silo-chat/action-intent.test.mjs`,
`supabase/functions/silo-chat/handler.test.mjs`, new `v2/tests/browser/ask-silo-typed-verdict.test.js`,
`.github/workflows/v2-inventory-tests.yml`, `supabase/functions/CLAUDE.md`. 15 code mutations and 3 browser mutations proved. The refactor also found one stale mutation pattern in
`ask-silo-history-batches.test.js`, fixed here. No migration. `silo-chat` deploys on merge; nothing
else does.
