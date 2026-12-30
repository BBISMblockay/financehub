## 2026-12-30 — Workflows a person turns on for themselves (canvas)

- What SILO does, under My responsibilities, suggests workflows for a person's own areas: vendor invoices (Finance) and late orders with vendor replies (Purchasing). See steps shows which are SILO's and which are a press; Turn on puts one tracker of their own on the 7 AM schedule; Stop takes it off and keeps what it found; Not for me is kept and can be undone.
- Reads the person's own Gmail, and asks them to connect it first. Nothing is made before Turn on, and nothing is sent, approved or paid by it.
- Off everywhere until a company's `entities.meta.workflow_suggestions` is `on`. `v2/workflows.mjs`, `v2/today-control.js`; live check `beacon-week.yml` with `live: workflows`.
