## 2026-12-19 — Beacon tooled up

- Beacon gets the person's whole skills list from the operation catalog every turn (what it does here,
  what is done on which page, what only the person presses), and the native review tools are always
  offered on the canvas; wording no longer decides which tools the model gets.
- The catalog lists the page actions it lacked (111 rows, all off), names what really saves for the 15
  rows that pointed at a table or a helper, and marks the 28 field edits as done in place.
- Declared record saves take free values (a date, short text), checked by the database on propose and
  apply and cast to the column's type.
- A PO with several lines saves from Beacon by PO Builder's rules (`beacon_save_po_draft_lines`), once
  per request, and opens in PO Builder.
- Field edits made in Beacon keep a receipt, read back as the person (`beacon_field_receipts`).
- Canvas tiles: KPI row first, one main chart, many-category charts drawn sideways with the rest as
  Other, raw ids and snake_case names made readable.
- A scenario bank (`scripts/beacon-bank/`, dispatch-only workflow) scores Beacon on 104 runs across
  roles and phrasings; a refusal in the first sentence counts as a dead end.
