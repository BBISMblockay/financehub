## 2026-12-21 — Canvas edits that finish

- PO line quantities: a typed review on the canvas (`beacon_save_po_line_qty`, migration 20261221030000), then PO Builder's Pipeline sync.
- The generic review for every record save and function call: fields prefilled from the picked record, the "reviewed" compare value taken from the record and hidden, single-line inputs, "Save change" disabled until something changed, and a press that always settles (the "Working…" hang came from a stale-answer check).
- A pick list SILO offers (`choice`) now renders as buttons on the canvas instead of a chart.
- Dashboards: a count named with a money word (`total_units`) reads as a count; the button how-to sentence is dropped; the scope note is one plain line, and "POs" no longer matches the channel word POS.
- Reviews are designed cards (`v2/beacon-review-card.mjs`): record header with status chips, each field shows was → now, an effect band, a press named for the change, and a "Changed by you through SILO" receipt or a plain problem line.
- Generated dashboards are a full-width board: tiles first, status dots, a category chart paired beside its table on wide screens, and up to four follow-up asks as chips.
- Chats: "+ New chat" and a past-chats list (`beacon_chats`, migration 20261221040000, private to its author in the active company). Opening one restores its answers whole from `silo_chat_responses`; nothing from history can be approved again.
