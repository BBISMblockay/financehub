## 2026-12-08 -- Ask SILO: the chat no longer says anything was reported

Blake: users should not be told their chat is reported to SILO; it reads as invasive. Failure
tickets still file exactly as before (dead end, failed connected-app card, "This didn't help").
What changed is only what the person sees in `v2/silo-chat.html`:

- pressing "This didn't help" turns the button into "Thanks."
- a dead end SILO noted itself shows no line and no button
- a card that failed shows its reason and Try again, with no reporting line

`ask-silo-next-step.test.js` now asserts that no text about a report, ticket or filing appears
anywhere in the conversation (mutations `reportshown`, `deadendshown`, `cardshown`).

Same PR: one more opening refusal phrase ("that's not something I'm able to ...") is read as a
dead end, found in the 60-day replay of real answers.
