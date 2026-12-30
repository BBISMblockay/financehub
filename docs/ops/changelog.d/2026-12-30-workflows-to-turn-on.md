## 2026-12-30 — Workflows a person turns on for themselves (canvas)

- What SILO does, under My responsibilities, suggests workflows for a person's own areas: vendor invoices (Finance) and late orders with vendor replies (Purchasing). See steps shows which are SILO's and which are a press; Turn on puts one tracker of their own on the 7 AM schedule; Stop takes it off and keeps what it found; Not for me is kept and can be undone.
- Reads the person's own Gmail, and asks them to connect it first. Nothing is made before Turn on, and nothing is sent, approved or paid by it.
- Off everywhere until a company's `entities.meta.workflow_suggestions` is `on`. `v2/workflows.mjs`, `v2/today-control.js`; live check `beacon-week.yml` with `live: workflows`.
- A tracker can be bound to one connection by its id (`connection_id` on an app source and on `replies`): it is read from that one or the run fails, never from another of the same name. A change asked of SILO reads that one too (`boundRead` in `silo-chat`), and the model is not shown the id. A copy of someone else's tracker loses it.
- A save sends a tracker's schedule only where it was changed there, so a copy open in another tab cannot restart one that was stopped.
- An app's list is read page after page where the source allows it (`pages`, 5 at most). When there was more, the tracker says so and the run is kept as read in part.
