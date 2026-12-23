## 2026-12-23 — SILO canvas — SILO follows up what was done from a board

A bill approved, a question asked, a PO emailed or handed to someone left the board with nobody watching for the answer.

- **"SILO is following up"** stands under "Needs you": approved and not paid, asked and not answered, emailed and nothing
  moved, given to a teammate. It is read from the records each time (`silo_record_types.waiting_query`, data); nothing is
  stored. One that waited too long comes back to "Needs you". "Done since yesterday" lists what was finished. What was
  set aside can be brought back.
- **A vendor's reply finds its PO.** SILO searches the mailbox of the person reading the board, through their own Gmail
  connection, at most every ten minutes. An answer counts only from an address the email went to, after it was sent,
  naming that PO. It opens the arrival date with the date it gave, the vendor's words and a link to the email; a date
  SILO is not sure of is left for the person. Nothing is saved before the press.
- **A PO has someone on it.** `beacon_assign_po()` gives it as the caller, under the PO editing gate, to someone who can
  already open it, refusing a PO given to someone else meanwhile. An open row says who it is with.
- **"Get the next ones ready for me"** after an approval or an arrival date starts the Today watcher for it: bills past
  due without approval, POs a week from shipping with no arrival date. Workspace admins only, as every watch.
- **A pushed date is the date that is saved.** The arrival form opened on the saved date and ignored one just tried on the
  board; it now opens on it, and the what-if clears once saved. "Save this date" saves in one press, with Undo, when the
  record is still what the board showed; where it moved, the change is shown first.
- **A PO is known by its number**: "push 003 a week" finds TEST-PILOT-003 when only one has that number. With no date to
  push from, its arrival date is asked for on the board. Neither calls the model.
- **A task made from a row says why** ("PO-9 has no arrival date") and is shown, with "Mark it done", on that record.
- An Undo that is refused now says so; its words went to a card no longer on the page.

Files: `supabase/migrations/20261223080000_follow_through_on_boards.sql`, `v2/board-replies.mjs` (new),
`v2/board-work.mjs`, `v2/today-canvas.js`, `v2/today-canvas.css`, `v2/silo-builds.mjs`, `v2/today.html`. The migration
applies on merge; until it has, boards behave as before. Tests: `v2/tests/browser/board-follow.test.js`,
`v2/tests/unit/board-replies.test.js`, `scripts/tests/board-follow-through-database.test.mjs`, with mutations.
