## 2026-12-22: Ask SILO finishes more vague asks and what-ifs

A bank run of the 31 hardest asks left 20 dead ends. The causes in SILO:

- `compose_silo_build` never published the shape of a what-if calculation, so one was refused 25
  rounds in a row (120 s). The shape is now in the tool, a refusal names the exact fault, a dropped
  block is reported instead of vanishing, and a build stops after four refused tries.
- A one-line ask that got a bare question or a refusal with nothing looked up is sent back once to
  look first and offer the records it could mean (`lookFirstNudge`). First message of a chat only.
- Reviewing PO costs with no quote on file opens the review with the costs blank.

The bank's scorer had three faults: a choice that named the right record, evidence from an earlier
turn of a chat, and a what-if on the canvas were all scored as dead ends.
