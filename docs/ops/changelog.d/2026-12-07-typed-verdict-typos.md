## 2026-12-07 — Ask SILO — A typo in a typed verdict, and a button SILO does not have

Found on the first live test of the typed-verdict route, minutes after it deployed. Blake raised a
Linear card and typed **"approe"**. Two faults, one after the other:

**The typo missed the free route**, so the message went to the model and cost a round — the exact cost
this route exists to remove. A single word that is one edit (or one transposition: "confrim",
"cnacel") away from a long verdict now settles the card too. Three things keep that safe and each is
pinned by a test: it must be the WHOLE message and one word, so "please aprove" and "approe the other
one" are untouched; every word it forgives a typo in is **six letters or more**, which is what keeps
"go", "no", "ok" and "yes" exact — they have dozens of ordinary words one edit away, so a test fails
if a short one is ever added to those lists; and the caller still requires exactly one card of that
person's own to be waiting, with the database re-checking the approver. A typo of a short verdict is
deliberately NOT matched: it goes to the model, which costs a round rather than running a write.

**Then the model told him to press a button that does not exist** — *"that happens via the Approve
button on the card"*, about a card whose button reads **"Do it"**. Nothing in the prompt had ever told
it how a card is settled, so it invented the convention. `buildActionsSection` now states it: a card
is settled by pressing its button or by typing a plain verdict, both without the model; each button
carries that action's own verb ("Do it", "Send it", "Change it") and there is no button called
Approve anywhere in SILO; and if something that looks like a verdict reaches the model, the card is
not the only one waiting or the words carried something else — so it says the card is still waiting
and what settles it, instead of naming a control.

Files: `supabase/functions/silo-chat/action-intent-lib.mjs`,
`supabase/functions/silo-chat/actions-prompt-lib.mjs`,
`supabase/functions/silo-chat/action-intent.test.mjs`,
`supabase/functions/silo-chat/handler.test.mjs`. 3 mutations proved on the typo path (a short word
added to the list, matching the last word of a sentence, removing the loose path entirely). No
migration; `silo-chat` deploys on merge.

**Review cycle 1 found a real fault in the first version of this, and it is the interesting one.**
Forgiving one edit also forgave every ordinary English word one edit away from a verdict: "conform"
is one letter from "confirm", "discord" one from "discard", "cancer" one from "cancel". A one-word
message is exactly how someone asks about a topic, so typing "conform" would have approved a waiting
card and sent something outside SILO. The six-letter floor does not help, because those collisions
are all long words.

The fix is a refusal list, and it is not the usual unbounded blacklist: the verdict vocabulary is
CLOSED, so the set of strings one edit away from it is finite. Applying the same four edit rules to
those nine words gives 1,400-odd candidates, of which exactly **25 are English words** (intersected
with dwyl/english-words, 370,105 entries). All 25 are refused, including the harmless ones
("approves", "cancels"), because refusing them costs nothing — they go to the model exactly as they
did before. A test pins the vocabulary itself, so adding a word to it fails until the list is
regenerated; another names conform / conformed / cancer / discord / chancel / approver individually,
so deleting a generated entry cannot delete its test with it. Mutations `norefusals`, and removing
one entry, and changing the vocabulary are all caught.
