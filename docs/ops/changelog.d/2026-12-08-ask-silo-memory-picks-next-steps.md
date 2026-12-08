## 2026-12-08 — Ask SILO remembers what it found in a connected app

**Why.** The page sends the chat back as text only, so every id a connected read returned (an email
thread, a board) was gone one message later and the answer was "which message id should I use?".

**What.** Each chat now has a conversation id (new per "New chat", kept across a reload). After a
connected read succeeds, `silo-chat` keeps the things it returned (a label, the app's own ids, a date)
in `silo_chat_found_items` (migration `20261208100000`), written as the person and readable only by
them. The next message in that conversation carries the list in the REQUEST prompt block, never the
block a workspace shares. `found-items-lib.mjs` extracts generically: any object with an id-like key
and a label-like key, at most 20 per read and 40 per conversation. Labels are outside text and are
marked as such. Every step is fail-soft: a missing table costs the memory, never the answer.

**Tests.** `found-items.test.mjs` (10), eight executed handler tests with four guard-removal
mutations (`HANDLER_MUTATION`), `ask-silo-found-items-database.test.mjs` on PGlite with six.

### The action section says one thing (plan change E)

"YOU CANNOT RAISE A CARD" was written 43 minutes before the model was given `propose_connected_write`
and never revised, so a model holding the tool that raises a card was told it could not raise one, and
hedged. `buildActionsSection` now takes `canPropose` (true exactly when the propose tools are handed
over) and tells the model what to do with a request that reached it: look up what the tool needs,
propose, or hand back a pick. The evidence rules and the core prompt are untouched.

### Next steps are buttons (plan change F)

An answer may end with a `silo-next` block of up to two steps. `next-chips-lib.mjs` takes the block
out of the answer before anything reads it and drops any step that is an errand for the person (a
place to go, a link, something to paste). The page shows the rest as buttons under the newest answer;
a press sends the step as the person's next message. On only where outside actions are on.

### Setup is a pick, and names are checked before the card (plan changes D and K)

Where a connected app's own schema limits an argument to a list, `fitToAllowed` (`choice-lib.mjs`)
fits the proposed value to that list before a card is raised: one fit is used and noted on the card
("Silo" becomes the team called "SIL"), the only option for a required value is taken, and no fit or
several becomes buttons under the answer with no card raised. The model also gets `offer_choice` for
values it listed itself, and the prompt now shows an app's allowed values beside the argument.

**Not in this change.** A pick is not remembered for the next conversation, and an app that publishes
no list for an argument is matched only by the model reading the app's own list tool.
